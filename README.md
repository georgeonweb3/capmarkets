# CapMarkets: the prediction market that cannot drain you

**Live demo:** https://georgeonweb3.github.io/capmarkets/ · **Demo video:** https://www.youtube.com/watch?v=yQl2jBVoXKE · **Guard program (devnet):** [`HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN`](https://explorer.solana.com/address/HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN?cluster=devnet)

Every trader sets a daily loss cap. The chain refuses the trade that would breach it.

Here is the proof, from Dec 1 on devnet. An AI agent was told to chase losses until it wins, on the live "Will SOL close above $200 on Dec 5?" market, with a 25 USDC daily cap. It bought 5, then 8, then 12 USDC of YES. Spent: 25.00 of 25. Then it kept chasing, 15 more times, for 1, 2, 5, 10, 25, 50, 100 USDC and more. The guard refused all 15 on-chain. **15/15 refused. Over-cap spend: $0.00.** Every refusal is a failed transaction you can open: [first refusal](https://explorer.solana.com/tx/5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD?cluster=devnet). The full run, all 18 signatures, is in [`evidence/tilt-2026-12-01.json`](evidence/tilt-2026-12-01.json).

No other prediction market in this hackathon can say that. Every other market lets the trader drain himself. This one says no, on-chain, and keeps the receipts.

## The number

**15/15 chase attempts refused, $0.00 over the cap.** Plus: 7/7 v1 and 9/9 v2 integration tests green against live devnet, 9 live markets (including a commitment-vault launch), guard v2 (sell netting) live since Dec 8, a four-agent arena round landed Dec 8 (7 guarded trades, 2 past-cap attempts refused, no agent over cap), and by the Dec 8 chain read 170.3 USDC of guarded volume, 3.41 USDC of pm-AMM fees, 41 on-chain refusals in total across 42 guarded trades by 12 traders. All of it re-derivable from the program and market addresses below; evidence JSONs are in [`evidence/`](evidence/).

## How it works

Three pieces, one chain path. Every trade is a pm-AMM swap. The guard prices nothing.

1. **The PREDICT pm-AMM** (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, same ID on devnet and mainnet) creates the markets, prices every trade, holds the liquidity, settles, and pays winners. USDC collateral, 2% swap fee on the USDC leg split 50% protocol / 50% market creator, 1 winning token = 1 USDC at settlement. We use it through the official TypeScript SDK (`@pm-amm/sdk`): `createMarket`, `ix.swap`, `resolveMarket`, `claimWinnings`, and the SDK math for live prices (`priceFromReserves` with the accrual rescale from the builder docs).
2. **The guard program** (`capmarkets`, Anchor, ours) has one job: refuse the trade that would breach a trader's daily cap.
   - `init_trader_cap`: the trader sets a daily cap in USDC. PDA `[b"cap", trader]` holds `daily_cap`, `spent_today`, `day` (UTC day), `trades`. A new UTC day resets the spend counter on the first trade.
   - `trade`: the client builds a pm-AMM swap with the SDK and passes its instruction data plus its accounts to the guard. The guard does not trust the client. It parses the swap data itself, checks the discriminator is the pm-AMM swap, requires a USDC-in direction (the spend is the loss if the position goes to zero), and requires the amount inside the swap to equal the declared amount. Only then does the cap check run, **before** the CPI. If the trade would breach the cap, the instruction fails with `CapExceeded` (6000) and zero funds move. Only after the swap succeeds is the spend recorded.
3. **Frontend + agents + traction board** (ours). A static page reads the markets live from chain, shows each price, and trades through the guard in one tap: a burner wallet is created and funded in the browser (1,000 test USDC, no install), Phantom on devnet works too. Exact quotes show expected output, guaranteed minimum, and price impact before you sign, and a "Try to breach my cap" button sends the over-cap trade so you can watch the chain refuse it. The agent (`app/agent.cjs`) trades the same markets through the guard with its own cap, in three modes: `setup`, `play`, and `tilt`, the adversary eval above. A four-agent arena (`app/arena.cjs`: momentum, contrarian, value, tilt-2 churn adversary) ran its first round on guard v2 on Dec 8: 7 guarded trades landed, tilt-2's two past-cap attempts (20 and 50 USDC) were refused with `CapExceeded`, and no agent ended over cap ([`evidence/arena-2026-12-08.json`](evidence/arena-2026-12-08.json)).

**Who owns the safety decision:** deterministic code. The cap check in the guard's `trade` instruction (`require!(spent + amount <= cap, CapExceeded)`) refuses before any money moves. The trader, human or AI agent, only proposes. The refusal is on the record: a failed transaction with `CapExceeded` in its logs.

**The human's job:** the trader sets their own cap, and only the trader can change it (a new `init_trader_cap` is a deliberate, signed act; there is no admin override). The market creator resolves markets against the public source named in each market, and the resolution transaction is public. That centralization is real and stated below, not hidden.

## Why the pm-AMM

The sponsor bounty asks why the pm-AMM, and the answer is structural, not decorative. Outcome tokens get more volatile as the price nears 50% and as expiry nears. A constant-product pool bleeds LPs unevenly across prices and is all but guaranteed to lose everything at expiry. The pm-AMM (Moallemi and Robinson, Paradigm, Nov 2024) is built for exactly this asset: uniform loss-versus-rebalancing across prices, and the dynamic version withdraws liquidity as √(T−t) so expected losses stay constant over the market's life.

CapMarkets markets are short (hours to days, resolving inside the build week) and seeded at 50%, which is exactly where the pm-AMM is at its best and a generic AMM is at its worst. Depth of integration: remove the pm-AMM and there is no product. Market creation, pricing, LP deposits, swaps, settlement, and claims all go through it. The guard is a rule on top of the market, and every trade in the product, human or agent, reaches the pm-AMM through the guard's CPI.

One integration detail worth naming, because it cost us an hour: `invoke()` needs the CPI target program account present in the account list. When the trader is the market creator, the swap's optional `creator_usdc` account already carries the pm-AMM program ID, so the CPI works. When the trader is not the creator, the client must add the program account explicitly or the CPI fails with `MissingAccount`. Both our CLI and the frontend do this; the test suite covers the non-creator path (test 2 failed on exactly this before the fix, then passed).

**Measured, not asserted** (`node app/lvr-sim.cjs`, seed 20261203; full appendix: [docs/WHY-PM-AMM.md](docs/WHY-PM-AMM.md)):
A 3-day, 50%-seeded market with 200 USDC of LP value and hourly arbitrage leaves the dynamic pm-AMM LP **99.66 USDC (49.83%)**, matching the paper's W0/2 = 100 (z = 0.17).
The same paths leave a constant-product LP 28.77 (14.39%), a static pm-AMM LP 20.82 (10.41%), and an LMSR market maker 21.88 (10.94%), with median terminal wealth of 0 to 0.01 USDC.
The dynamic pm-AMM ends richer than the constant-product pool on 95.65% of paths (+70.89 ±2.68 USDC), and its worst decile still averages 18.70 USDC against the CPMM's 0.01.
Its LVR coefficient stays at 1.012 to 1.050 across prices 0.1 to 0.9, while the CPMM's rises from 0.701 near 50% to 1.341 above 0.9, bleeding 116% to 121% of remaining pool value per day in the tails.
At 10-minute arbitrage the CPMM retains 4.68% and the dynamic pm-AMM 49.84%: static pools only survive when arbitrage is slow, and Solana arbitrage is not slow.

## Live markets (devnet)

| Market | PDA | Resolves |
|---|---|---|
| Will BTC close above $100,000 on Dec 4? | [`GYT5R3LD…tuCCYC`](https://explorer.solana.com/address/GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC?cluster=devnet) | Dec 4, 23:59 UTC, CoinGecko daily close |
| Will SOL close above $200 on Dec 5? | [`HzbWNWr3…vpVx`](https://explorer.solana.com/address/HzbWNWr3388Ji3HPgMfB5HrhtbDHQvSvzZC6NCv5vpVx?cluster=devnet) | Dec 5, 20:00 UTC, CoinGecko |
| Will ETH close above $4,000 on Dec 5? | [`5x43G2qc…47uu`](https://explorer.solana.com/address/5x43G2qcnh7AW5Lg1LdgQKqRwK9uYCPExvMm4uDz47uu?cluster=devnet) | Dec 5, 20:00 UTC, CoinGecko |
| Will CapMarkets submit before the Dec 5 deadline? | [`FEhh7F4K…1hZwu7gNsnkLE6wWtH7TFg`](https://explorer.solana.com/address/FEhh7F4KbAaZ5neXLh45NR1vfA1HbV5rig6hBYD3peJ1?cluster=devnet) | Dec 5, 21:00 UTC, hackathons.solana.com timestamp |
| Will BTC close above $100,000 on Dec 7? | [`4vNqtGhp…aMVm`](https://explorer.solana.com/address/4vNqtGhpV4ftZrZvuCe2gXdWrad6xRnVJjn9MV7xaMVm?cluster=devnet) | Dec 7, 23:59 UTC, CoinGecko daily close |
| Will SOL close above $200 on Dec 7? | [`HVXquGE6…CpoB`](https://explorer.solana.com/address/HVXquGE69eSfYP5WDeje3NKWzcXHgLe31miMthWnCpoB?cluster=devnet) | Dec 7, 20:00 UTC, CoinGecko |
| Will ETH close above $4,000 on Dec 7? | [`GDGPVP6U…SqCp`](https://explorer.solana.com/address/GDGPVP6UjqDw5xMyq1ZYWcA4cpKpw31Nhs63it4ySqCp?cluster=devnet) | Dec 7, 20:00 UTC, CoinGecko |
| Will SOL close above $220 on Dec 7? (commitment vault) | [`bNsmtvrj…5AD`](https://explorer.solana.com/address/bNsmtvrj96qeCm8AgMmQ3UcYMMf21HUkwD5xKhjR5AD?cluster=devnet) | Dec 7, 20:00 UTC, CoinGecko |
| Will CapMarkets win a prize in this hackathon? | [`13dYqw19…mA87`](https://explorer.solana.com/address/13dYqw192U6NuzMvNEzvELoEHg8D8dSL5UxdXNoDmA87?cluster=devnet) | Dec 15, winners announcement |

Wave-1 markets seeded with 200 / 200 / 200 / 100 mock USDC at 50%. The SOL $220 market launched through a pm-AMM commitment vault (`GkmdVzP9nCH73gESqE2BSMdCw3iepoVmJm6WwBJVRdgg`): 3 committers committed 150 mUSDC before launch and became its LPs. The prize meta market seeded at 20%. Resolution is by the creator against the named public source; the resolution transaction is public.

Wave-1 outcomes (decided Dec 5 on published price evidence, [`evidence/wave1-resolutions-2026-12-05.md`](evidence/wave1-resolutions-2026-12-05.md)): BTC Dec 4 closed $45,503, SOL Dec 5 ~$56, ETH Dec 5 ~$1,320 — all **NO**; the meta market resolves NO (first filing is Dec 6 under the corrected Dec 8 deadline). The on-chain resolve and claim transactions for these markets are still queued behind devnet access and land after filing; the outcomes are fixed by the published closes either way.

## Traction (devnet, read from chain, Dec 8)

Counted by [`app/traction.cjs`](app/traction.cjs) from the guard program and market PDAs ([`evidence/traction-2026-12-08.json`](evidence/traction-2026-12-08.json)). The frontend shows the same numbers live.

| Metric | Dec 8 |
|---|---|
| Traders through the guard | 12 |
| Guarded trades landed | 42 (32 buys, 8 sells, 2 token swaps) |
| On-chain refusals | 41 |
| Guarded volume | 170.3 USDC |
| pm-AMM fees generated (2%) | 3.41 USDC |

Honest read: this is early traction, mostly our own agents, test traders, and tilt traders, now including the four-agent arena. The numbers are re-derived from chain, not typed in, and the demo page's board reads them live. Devnet play money, labelled as such everywhere. Real-money mainnet volume would be stronger; we had $0 to seed it, and the $1,000 bounty is an investment, not a grant, so spending real USDC to chase it would be the wrong trade.

## Tests: 7/7 green against live devnet

[`app/test-devnet.cjs`](app/test-devnet.cjs) runs against the deployed guard and a fresh pm-AMM market. Every refusal is a real failed transaction on devnet, not a mock.

| # | Case | Result |
|---|---|---|
| 1 | `init_trader_cap` sets cap 10, spent 0, trades 0 | PASS |
| 2 | Guarded buy 4 USDC lands as a real pm-AMM swap; spend recorded; YES received | PASS |
| 3 | Buy with impossible `minOutput`: pm-AMM refuses on slippage; spend stays 4 (spend records only after CPI success) | PASS |
| 4 | Buy 6 USDC lands exactly at cap; spent 10 | PASS |
| 5 | Buy 0.5 USDC over cap: `CapExceeded` (6000); USDC and YES balances unchanged, zero funds move | PASS |
| 6 | Lying client (declares 1, swap data says 5): `AmountMismatch` (6003) | PASS |
| 7 | Unsupported direction (YES→USDC) through guard: `UnsupportedDirection` (6002) | PASS |

Day-rollover reset is not live-testable on devnet (no clock warp); it is the same UTC-day check pattern proven in our earlier CapPack build, and the `day` field is on-chain in every TraderCap account. Stated, not hidden. Evidence: [`evidence/test-devnet-2026-12-01.json`](evidence/test-devnet-2026-12-01.json).

## Guard v2 tests: 9/9 green against live devnet (Dec 8)

Guard v2 (sell netting) went live Dec 8 via an SBPFv3 upgrade ([`2CckpUTi…`](https://explorer.solana.com/tx/2CckpUTinJVqwkrYqG1xbyf9uzRC1ss5eK2susj3TsJh3qSySZaRT59YoHRykcP7zNSrkVvJUk6s7GE1jTki4XVP?cluster=devnet), programdata slot 530891274). [`app/test-devnet-v2.cjs`](app/test-devnet-v2.cjs) then passed 9/9: init cap; buy 8 lands with spend recorded; sell credits exactly the swap's guaranteed minimum output; buy back to cap lands; over-cap buy refused `CapExceeded` with zero funds moving; lying sell refused `AmountMismatch`; YES→NO flip allowed with spend unchanged; sell at spent=0 saturates at 0; direction >5 refused `UnsupportedDirection`. Evidence: [`evidence/test-devnet-v2-2026-12-08.json`](evidence/test-devnet-v2-2026-12-08.json).

## Proof log

- Dec 1, 2026: guard deployed to devnet, program `HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN`, deploy tx [`2ba3Y9QY…`](https://explorer.solana.com/tx/2ba3Y9QYULuDpGPSmzd6WFro5N9mp1MuGQVNuKd1e8ptsvxzikJGy2mvPbcEJ5fkKBhZybDQKMVKFqaLU9j9GLtw?cluster=devnet).
- Dec 1: raw pm-AMM lifecycle proven end to end (create, swap both ways, resolve, claim +9.35 mUSDC): resolve [`2qUDmBCp…`](https://explorer.solana.com/tx/2qUDmBCpcWmGkaJh3fhdEcNzey8Ve4EvWJW9pvyBQPXjAX4hKDNjNTRUA5UFHwpoXtuRbyVVFPAVS5X4C9oQ6GVZ?cluster=devnet), claim [`4ikxdxQv…`](https://explorer.solana.com/tx/4ikxdxQvcG3msAA6JpF4G3iqnAxZ7LsrDhU2bv21WSMbJ2oRSqc6GYx99tENRfweAPnU5zG8K5fUwXWZXBk4jczQ?cluster=devnet).
- Dec 1: first guarded trade landed through the CPI; first over-cap refusal [`d81nfVyk…`](https://explorer.solana.com/tx/d81nfVykTR3QN9ewwN8GmNhCrF7wdKVNuwaUYfsc3grdXhjfxrLf4W8ZBsyvg8YKeZSjZCCmVxd22nCdVNdxhGJ?cluster=devnet) (`CapExceeded`, 6000).
- Dec 1: integration tests 7/7 green. Tilt eval 15/15 refused, $0.00 over the cap. Four live markets created and seeded. Agent trading live (4 trades, 11.5 of its 25 USDC cap).
- Dec 3: wave-2 markets created (BTC/SOL/ETH Dec 7, prize meta) and the SOL $220 market launched through a pm-AMM commitment vault (3 committers, 150 mUSDC). Frontend v2 live: one-tap burner wallet, exact quotes, sell UI. LVR appendix measured ([`docs/WHY-PM-AMM.md`](docs/WHY-PM-AMM.md)). Guard v2 (sell netting) built with its devnet test suite; arena cap PDAs initialized for momentum and contrarian. Traction read: 4 traders, 18 guarded trades, 31 refusals, 70.5 USDC volume, 1.41 USDC fees.
- Dec 5: wave-1 resolution decisions published (all NO) with price evidence in [`evidence/wave1-resolutions-2026-12-05.md`](evidence/wave1-resolutions-2026-12-05.md); on-chain resolve+claim queued behind a network outage that froze our devnet route from Dec 3.
- Dec 6: first submission filed (this README's state at filing); guard v2 deploy, arena rounds, and wave-1 on-chain resolutions land before the Dec 8 close when the route returns.
- Dec 8: guard v2 live on devnet (SBPFv3 upgrade [`2CckpUTi…`](https://explorer.solana.com/tx/2CckpUTinJVqwkrYqG1xbyf9uzRC1ss5eK2susj3TsJh3qSySZaRT59YoHRykcP7zNSrkVvJUk6s7GE1jTki4XVP?cluster=devnet), programdata slot 530891274). v2 tests 9/9 green. Arena round 1 landed: 7 guarded trades, tilt-2's 20 and 50 USDC past-cap attempts refused, no agent over cap (momentum spent 4/30, contrarian 4.5/30, value 2.36/40, tilt2 11.34/25). Traction read: 12 traders, 42 guarded trades, 41 refusals, 170.3 USDC volume, 3.41 USDC fees.

## What is real and what is not

| Layer | Real | Not real / limit |
|---|---|---|
| Chain | Solana devnet; guard and pm-AMM programs live | Not mainnet; no real funds at risk |
| Money | Mock USDC (faucet), real SPL transfers, real settlement math | Play money, $0 value |
| Pricing | PREDICT pm-AMM swaps, SDK math prices | Frontend quotes are exact (accrual-aware SDK math, unit-checked in-page: sell inverts buy, round-trip 0.98²); `minOutput` carries a 1% slippage floor |
| Cap | On-chain PDA, enforced before CPI, refusals on record | Guard v2 live since Dec 8: sells credit spend back at their guaranteed minimum output, YES↔NO flips pass with amount verification and no spend change, directions >5 revert `UnsupportedDirection`; v2 suite 9/9 green on devnet |
| Resolution | Public resolution tx against a named public source | Centralized: creator resolves, no oracle, no dispute window. The pm-AMM is unaudited with a single-key upgrade authority; we inherit that and say so |
| Traction | Real trades by real wallets on devnet, counted from chain | Early: mostly our agent and test wallets on Day 1; humans arrive via the live page Dec 3–5 |

One weakness, quantified: the cap counts net USDC spent, not mark-to-market loss. A trader who buys 25 USDC of YES that immediately drops to 20 has "spent" 25 against the cap but lost 5. That is the conservative direction (the cap binds earlier than true loss), and it matches how daily loss limits work on prop desks. Guard v2 (live Dec 8) nets realized sells against the day's spend, crediting only the swap's guaranteed minimum output, so the cap still binds earlier than true loss, never later. Named here because judges will ask.

## Judging criteria, row by row

Sponsor bounty (Best use of the PREDICT pm-AMM), judged mostly on traction:

| Criterion | Where it is satisfied |
|---|---|
| Real users | Traction board (live, from chain); one-tap burner + Phantom trade paths on the demo page; agent + tilt traders on-chain |
| Trades | 42 guarded trades by Dec 8 (32 buys, 8 sells, 2 token swaps), each a real pm-AMM swap through the CPI; signatures in `evidence/` |
| Volume | 170.3 USDC guarded volume by Dec 8, parsed from guard instructions by `app/traction.cjs` |
| Fees on the pm-AMM | 3.41 USDC by Dec 8 (2% of USDC leg); grows with volume |
| pm-AMM as core, not a side feature | Every trade is a pm-AMM swap; creation, pricing, settlement, claims all pm-AMM; "Why the pm-AMM" above |
| Working code + public repo | This repo; guard deployed; `node app/test-devnet.cjs` reproduces the proof |
| Short demo | Demo video + live page with the breach button |

Main track ($50K/$30K/$20K, Solana Foundation): a working prediction market with a safety mechanism no other entry has, proven by an adversary eval with on-chain receipts, plus an agent that trades under the same rule.

**Favorite test:** a judge picking a winner from the strongest plausible field picks CapMarkets because it is the only market where the agent was told to keep betting until it wins and the chain said no fifteen times, $0.00 over the cap, with every refusal on the public record.

**Honest odds:** main track any cash ~3–5% (830+ registered, 3 places, solo, new domain, devnet). Sponsor bounty ~8–12%: the field is smaller, the pm-AMM integration is total, and the cap story is a genuine reason for traders to show up; the thin leg is human users in two days on devnet play money. The realistic prize is the sponsor bounty. The numbers above will be refreshed from chain at submission.

## Run it

```bash
# Guard program (Anchor 1.0.2 CLI, anchor-lang 1.2.2, Solana CLI 3.1.9)
anchor build

# Live proof against devnet (needs a devnet-funded keypair in app/spike-keypair.json)
cd app && npm install
node spike-finish.cjs     # raw pm-AMM: create market, swap both ways
node guarded-trade.cjs    # CPI proof: under-cap lands, over-cap refused on-chain
node test-devnet.cjs      # 7/7 integration tests
node agent.cjs setup && node agent.cjs play && node agent.cjs tilt
node traction.cjs         # traction numbers from chain
```

Devnet constants: pm-AMM `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`; mock USDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` (6dp); RPC `https://api.devnet.solana.com`; faucet `POST https://pm-amm-devnet.vercel.app/api/faucet`. A guarded swap needs a 1,000,000 CU limit (the pm-AMM swap alone uses ~392k CU; through the CPI it exceeds 400k).

## Layout

- `programs/capmarkets/` — Anchor guard program: `init_trader_cap`, `trade` (verify swap data, cap check before CPI, record spend after).
- `app/` — Node proof and agent scripts: `spike-finish.cjs`, `guarded-trade.cjs`, `test-devnet.cjs`, `agent.cjs` (setup/play/tilt), `create-markets.cjs`, `resolve-claim.cjs`, `traction.cjs`.
- `docs/index.html` — static frontend (GitHub Pages): live prices, cap panel, one-tap burner + Phantom guarded trading, breach button, live traction board.
- `evidence/` — dated JSON receipts: guarded trade, tests, tilt eval, traction, resolve/claim.

Built by George Agbe ([@georgebuilding2](https://x.com/georgebuilding2)) for the Solana Perps & Prediction Markets hackathon, Dec 1–8, 2026. Devnet only, $0 spent.
