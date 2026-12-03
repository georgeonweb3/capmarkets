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
///   [9..17]  amount_in, u64 LE. Units depend on direction: USDC micro
///            (6dp) for buys (0, 1); raw YES/NO token amount for sells
///            (2, 3) and flips (4, 5).
///   [17..25] min_output, u64 LE. The pm-AMM's slippage floor: the swap
///            fails unless the trader receives at least this much of the
///            output asset. For sells (2, 3) the output asset is USDC,
///            so this is a guaranteed USDC floor in micro units.
pub const SWAP_IX_DATA_LEN: usize = 25;

/// v2 guards all six directions, with per-direction cap accounting:
///
///   0, 1 (buys, USDC -> YES/NO): unchanged from v1. The USDC spent is a
///     loss if the position goes to zero, so it counts against the cap.
///     Cap check runs before the CPI; spend is recorded after it.
///   2, 3 (sells, YES/NO -> USDC): always allowed (a sell can only
///     reduce the USDC at risk). After a successful CPI the day's spend
///     is credited by `min_output` — see the accounting note on `trade`.
///   4, 5 (flips, YES <-> NO): allowed, no spend change. No USDC enters
///     or leaves the trader, so the USDC at risk is unchanged.
///   >5: not a pm-AMM direction; refused with `UnsupportedDirection`.
pub const DIR_USDC_TO_YES: u8 = 0;
pub const DIR_USDC_TO_NO: u8 = 1;
pub const DIR_YES_TO_USDC: u8 = 2;
pub const DIR_NO_TO_USDC: u8 = 3;
pub const DIR_YES_TO_NO: u8 = 4;
pub const DIR_NO_TO_YES: u8 = 5;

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

    /// Trade through the guard. `declared_amount` is the swap's
    /// `amount_in` as declared by the client: USDC micro (6dp) for buys,
    /// raw YES/NO token amount for sells and flips. (v1 named this arg
    /// `amount_in_micro`; the wire format is unchanged — one u64 in the
    /// same position — so existing clients keep working.)
    /// `swap_ix_data` is the pm-AMM swap instruction data from the SDK
    /// (`client.ix.swap(...)`); the swap's accounts arrive as remaining
    /// accounts, in the IDL order:
    ///   signer, market, collateral_mint, yes_mint, no_mint, vault,
    ///   user_collateral, user_yes, user_no, dao_usdc, creator_usdc
    ///   (optional: the pm-AMM program ID when the trader IS the market
    ///   creator, else the creator's USDC ATA), token_program.
    ///
    /// The guard does NOT trust the client: it parses `swap_ix_data`
    /// itself, checks the discriminator is the pm-AMM swap, checks the
    /// direction byte is a real pm-AMM direction (0-5), and checks the
    /// amount inside the instruction equals `declared_amount`. A client
    /// that lies about the amount cannot bypass the cap this way, on
    /// any direction.
    ///
    /// Cap accounting (v2 — realized sells net against the day's spend):
    ///
    ///   Buys (0, 1): the cap check runs BEFORE the CPI, the same
    ///     ordering as v1. If the buy would breach the daily cap the
    ///     instruction fails with `CapExceeded` and zero funds move.
    ///     Only after the swap succeeds is the spend recorded.
    ///   Sells (2, 3): no cap check — a sell only reduces the USDC at
    ///     risk, so it passes even when the trader is at the cap. After
    ///     a successful CPI, `spent_today` is credited by the swap's
    ///     `min_output` (bytes [17..25]), saturating at zero.
    ///   Flips (4, 5): no cap check, no spend change. No USDC leg, so
    ///     the USDC at risk does not move.
    ///   Every successful trade increments `trades`.
    ///
    /// Why the sell credit is `min_output` and not the actual proceeds:
    /// the pm-AMM enforces `min_output` as a floor — the swap fails
    /// unless the trader receives at least that much USDC — so after a
    /// successful CPI the trader's actual proceeds are >= the credit.
    /// Crediting only the floor is conservative: `spent_today` after a
    /// sell is >= the trader's true net spend, so the cap binds
    /// earlier than true realized loss, never later. The guard can
    /// never undercount risk this way. The cost of the conservatism is
    /// that a client setting `min_output = 0` earns no credit; setting
    /// an honest floor (the SDK estimator with a small buffer) earns
    /// nearly the full proceeds. Measuring the actual balance delta
    /// across the CPI would credit exactly, and is the v3 refinement.
    ///
    /// Day rollover runs before any direction-specific accounting: the
    /// first trade of a new UTC day (buy, sell, or flip) resets
    /// `spent_today` to zero, so a sell on a fresh day credits against
    /// zero and stays zero (saturating), exactly as a buy on a fresh
    /// day starts from zero.
    pub fn trade(
        ctx: Context<Trade>,
        declared_amount: u64,
        swap_ix_data: Vec<u8>,
    ) -> Result<()> {
        // 1. Verify the swap instruction data is really a pm-AMM swap
        //    for exactly the declared amount.
        require!(
            swap_ix_data.len() == SWAP_IX_DATA_LEN,
            CapMarketsError::InvalidSwapData
        );
        require!(
            swap_ix_data[0..8] == PM_AMM_SWAP_DISCRIMINATOR,
            CapMarketsError::InvalidSwapData
        );
        let direction = swap_ix_data[8];
        let is_buy = direction == DIR_USDC_TO_YES || direction == DIR_USDC_TO_NO;
        let is_sell = direction == DIR_YES_TO_USDC || direction == DIR_NO_TO_USDC;
        let is_flip = direction == DIR_YES_TO_NO || direction == DIR_NO_TO_YES;
        require!(
            is_buy || is_sell || is_flip,
            CapMarketsError::UnsupportedDirection
        );
        let ix_amount_in = u64::from_le_bytes(
            swap_ix_data[9..17]
                .try_into()
                .map_err(|_| CapMarketsError::InvalidSwapData)?,
        );
        require!(
            ix_amount_in == declared_amount,
            CapMarketsError::AmountMismatch
        );
        // The slippage floor. Only used for sells, where it is a
        // guaranteed USDC amount; parsed here so the credit below
        // reads the same verified bytes the pm-AMM will enforce.
        let min_output = u64::from_le_bytes(
            swap_ix_data[17..25]
                .try_into()
                .map_err(|_| CapMarketsError::InvalidSwapData)?,
        );

        let cap = &mut ctx.accounts.trader_cap;

        // Day rollover: a new UTC day resets the spend counter. Runs
        // before any direction handling below.
        let day = Clock::get()?.unix_timestamp / 86_400;
        if cap.day != day {
            cap.day = day;
            cap.spent_today_usdc = 0;
        }

        // 2. Cap check, buys only, BEFORE the CPI. Sells and flips
        //    cannot increase the USDC at risk, so they always pass.
        if is_buy {
            require!(
                cap.spent_today_usdc
                    .saturating_add(declared_amount)
                    <= cap.daily_cap_usdc,
                CapMarketsError::CapExceeded
            );
        }

        // 3. CPI into the pm-AMM swap. The trader signed the outer
        //    instruction, so their signer privilege propagates through
        //    the CPI; no PDA signature is needed on the pm-AMM side.
        //    If the pm-AMM refuses (e.g. slippage), the whole
        //    instruction fails and no accounting below is recorded.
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

        // 4. Record the trade. Buys add their USDC spend; sells credit
        //    the guaranteed floor back (conservative: actual proceeds
        //    >= min_output, see the doc comment); flips move no USDC.
        if is_buy {
            cap.spent_today_usdc = cap.spent_today_usdc.saturating_add(declared_amount);
        } else if is_sell {
            cap.spent_today_usdc = cap.spent_today_usdc.saturating_sub(min_output);
        }
        cap.trades = cap.trades.saturating_add(1);
        msg!(
            "Trade through guard: dir {} spent_today {} / cap {} micro-USDC (trade #{})",
            direction,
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
    #[msg("Direction byte is not a pm-AMM swap direction (0-5).")]
    UnsupportedDirection,
    #[msg("Declared amount does not match the amount inside the swap instruction.")]
    AmountMismatch,
}
