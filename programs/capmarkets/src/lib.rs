use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke;

/// The pm-AMM program (same ID on devnet and mainnet). Verified from
/// https://predict-pm-amm.dev/hackathon.md and llms.txt, Nov 26 2026.
pub const PM_AMM_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

/// pm-AMM `swap` discriminator, read from the IDL embedded in
/// @pm-amm/sdk (node_modules/@pm-amm/sdk/dist/index.cjs, "swap"):
/// [248, 198, 158, 145, 225, 117, 135, 200].
pub const PM_AMM_SWAP_DISCRIMINATOR: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];

/// Swap instruction data layout (25 bytes total):
///   [0..8]   discriminator (above)
///   [8]      direction: 0 UsdcToYes, 1 UsdcToNo, 2 YesToUsdc, 3 NoToUsdc,
///            4 YesToNo, 5 NoToYes (Anchor enum, declaration order)
///   [9..17]  amount_in, u64 LE (raw 6dp micro units)
///   [17..25] min_output, u64 LE
pub const SWAP_IX_DATA_LEN: usize = 25;

/// v1 only guards USDC-in buys (direction 0 or 1): the amount spent is
/// USDC, so it is a loss if the position goes to zero. Selling and
/// token-to-token swaps are out of v1 scope.
pub const DIR_USDC_TO_YES: u8 = 0;
pub const DIR_USDC_TO_NO: u8 = 1;

pub const CAP_SEED: &[u8] = b"cap";

// Program ID: the generated keypair pubkey (target/deploy/
// capmarkets-keypair.json), set before the first `anchor build`.
declare_id!("HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN");

#[program]
pub mod capmarkets {
    use super::*;

    /// A trader sets their daily loss cap (raw micro-USDC, 6 decimals).
    /// PDA `[b"cap", trader]`: owner, daily cap, spent today, UTC day, trades.
    pub fn init_trader_cap(
        ctx: Context<InitTraderCap>,
        daily_cap_usdc_micro: u64,
    ) -> Result<()> {
        let cap = &mut ctx.accounts.trader_cap;
        cap.owner = ctx.accounts.trader.key();
        cap.daily_cap_usdc = daily_cap_usdc_micro;
        cap.spent_today_usdc = 0;
        cap.day = Clock::get()?.unix_timestamp / 86_400;
        cap.trades = 0;
        msg!(
            "Trader cap set: {} micro-USDC/day for {:?}",
            daily_cap_usdc_micro,
            cap.owner
        );
        Ok(())
    }

    /// Trade through the guard. `amount_in_micro` is the USDC the trader
    /// spends on this swap (raw 6dp micro units). `swap_ix_data` is the
    /// pm-AMM swap instruction data from the SDK
    /// (`client.ix.swap(...)`); the swap's accounts arrive as remaining
    /// accounts, in the IDL order:
    ///   signer, market, collateral_mint, yes_mint, no_mint, vault,
    ///   user_collateral, user_yes, user_no, dao_usdc, creator_usdc
    ///   (optional: the pm-AMM program ID when the trader IS the market
    ///   creator, else the creator's USDC ATA), token_program.
    ///
    /// The guard does NOT trust the client: it parses `swap_ix_data`
    /// itself, checks the discriminator is the pm-AMM swap, checks the
    /// direction is a USDC-in buy, and checks the amount inside the
    /// instruction equals the declared `amount_in_micro`. Only then does
    /// the cap check run, BEFORE the CPI, the same ordering as CapPack's
    /// cap check before its VRF request. If this trade would breach the
    /// daily cap the instruction fails with `CapExceeded` and zero funds
    /// move. Only after the check passes do we invoke the pm-AMM swap,
    /// then record the spend.
    pub fn trade(
        ctx: Context<Trade>,
        amount_in_micro: u64,
        swap_ix_data: Vec<u8>,
    ) -> Result<()> {
        // 1. Verify the swap instruction data is really a pm-AMM swap
        //    for exactly the declared amount. A client that lies about
        //    the amount cannot bypass the cap this way.
        require!(
            swap_ix_data.len() == SWAP_IX_DATA_LEN,
            CapMarketsError::InvalidSwapData
        );
        require!(
            swap_ix_data[0..8] == PM_AMM_SWAP_DISCRIMINATOR,
            CapMarketsError::InvalidSwapData
        );
        let direction = swap_ix_data[8];
        require!(
            direction == DIR_USDC_TO_YES || direction == DIR_USDC_TO_NO,
            CapMarketsError::UnsupportedDirection
        );
        let ix_amount_in = u64::from_le_bytes(
            swap_ix_data[9..17]
                .try_into()
                .map_err(|_| CapMarketsError::InvalidSwapData)?,
        );
        require!(
            ix_amount_in == amount_in_micro,
            CapMarketsError::AmountMismatch
        );

        let cap = &mut ctx.accounts.trader_cap;

        // Day rollover: a new UTC day resets the spend counter.
        let day = Clock::get()?.unix_timestamp / 86_400;
        if cap.day != day {
            cap.day = day;
            cap.spent_today_usdc = 0;
        }

        require!(
            cap.spent_today_usdc
                .saturating_add(amount_in_micro)
                <= cap.daily_cap_usdc,
            CapMarketsError::CapExceeded
        );

        // CPI into the pm-AMM swap. The trader signed the outer
        // instruction, so their signer privilege propagates through the
        // CPI; no PDA signature is needed on the pm-AMM side.
        let ix = Instruction {
            program_id: PM_AMM_PROGRAM_ID,
            accounts: ctx
                .remaining_accounts
                .iter()
                .map(|a| AccountMeta {
                    pubkey: *a.key,
                    is_signer: a.is_signer,
                    is_writable: a.is_writable,
                })
                .collect(),
            data: swap_ix_data,
        };
        invoke(&ix, ctx.remaining_accounts)?;

        cap.spent_today_usdc = cap.spent_today_usdc.saturating_add(amount_in_micro);
        cap.trades = cap.trades.saturating_add(1);
        msg!(
            "Trade through guard: spent_today {} / cap {} micro-USDC (trade #{})",
            cap.spent_today_usdc,
            cap.daily_cap_usdc,
            cap.trades
        );
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitTraderCap<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(
        init,
        payer = trader,
        space = 8 + 32 + 8 + 8 + 8 + 8,
        seeds = [CAP_SEED, trader.key().as_ref()],
        bump
    )]
    pub trader_cap: Account<'info, TraderCap>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(mut, seeds = [CAP_SEED, trader.key().as_ref()], bump)]
    pub trader_cap: Account<'info, TraderCap>,
    // Remaining accounts: the pm-AMM swap instruction's accounts, in
    // IDL order (see the `trade` docs). Passed through verbatim; the
    // pm-AMM itself validates them (creator_usdc owner == market
    // authority when present). The trader signed the outer instruction,
    // so their signer privilege propagates through the CPI.
}

#[account]
pub struct TraderCap {
    pub owner: Pubkey,
    pub daily_cap_usdc: u64,
    pub spent_today_usdc: u64,
    pub day: i64,
    pub trades: u64,
}

#[error_code]
pub enum CapMarketsError {
    #[msg("Daily cap exceeded: this trade would breach the trader's daily loss cap.")]
    CapExceeded,
    #[msg("Swap instruction data is not a valid pm-AMM swap for this trade.")]
    InvalidSwapData,
    #[msg("Only USDC-in buys (UsdcToYes / UsdcToNo) are guarded in v1.")]
    UnsupportedDirection,
    #[msg("Declared amount does not match the amount inside the swap instruction.")]
    AmountMismatch,
}
