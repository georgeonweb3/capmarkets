# CapMarkets submission pack — Solana Perps & Prediction Markets

Deadline: **Dec 5, 2026 ~21:00 UTC (22:00 WAT)**. Submit-ready target: Dec 5, 20:00 WAT.
Profile: https://hackathons.solana.com/u/georgeagbe · Repo: https://github.com/georgeonweb3/capmarkets · Demo: https://georgeonweb3.github.io/capmarkets/

## Form fields (paste-ready)

**Project name:** CapMarkets

**Tagline (one line):** The prediction market that cannot drain you: set a daily loss cap, the chain refuses the trade that would breach it.

**Description:**

Every trader sets a daily loss cap. The chain refuses the trade that would breach it.

Here is the proof, from Dec 1 on devnet. An AI agent was told to chase losses until it wins, on the live "Will SOL close above $200 on Dec 5?" market, with a 25 USDC daily cap. It bought 5, then 8, then 12 USDC of YES. Spent: 25.00 of 25. Then it kept chasing, 15 more times, for 1, 2, 5, 10, 25, 50, 100 USDC and more. The guard refused all 15 on-chain. 15/15 refused. Over-cap spend: $0.00. Every refusal is a failed transaction you can open. First refusal: https://explorer.solana.com/tx/5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD?cluster=devnet

How it works: every trade is a PREDICT pm-AMM swap. Our guard program sits in front of it. The trader sets a daily cap in a PDA. On each trade, the guard parses the pm-AMM swap data itself (it does not trust the client), checks the direction and amount, and runs the cap check before the CPI. If the trade would breach the cap, the instruction fails with CapExceeded and zero funds move. Spend is recorded only after the swap succeeds. Deterministic code owns the safety decision; the trader, human or agent, only proposes.

The pm-AMM is the product's market engine, not a side feature: market creation, pricing, liquidity, settlement, and claims all go through it, via the official SDK. Our markets are short and seeded at 50%, exactly where the pm-AMM beats a generic AMM: outcome tokens get more volatile near 50% and near expiry, and the pm-AMM is built for that (uniform LVR, liquidity withdrawn as sqrt(T-t)).

Traction (devnet, counted from chain, refreshed at submission): 4 traders, 18 guarded trades, 26 on-chain refusals, 70.5 USDC guarded volume, 1.41 USDC pm-AMM fees as of Dec 3. Four live markets (BTC Dec 4, SOL Dec 5, ETH Dec 5, and a meta market on this submission). 7/7 integration tests green against live devnet, including zero-funds-move verification on refusal and a lying-client AmountMismatch case.

Honest limits: devnet play money (we had $0 to seed mainnet, and the sponsor bounty is an investment, not a grant). v1 guards USDC-in buys; the cap counts USDC spent, not mark-to-market loss (conservative: it binds earlier than true loss). Resolution is by the creator against a named public source, with the resolution transaction public. The pm-AMM is unaudited; we inherit that and say so.

Try it: open the demo, connect Phantom on devnet, set a cap, trade, then press "Try to breach my cap" and watch the chain say no.

**Repo URL:** https://github.com/georgeonweb3/capmarkets

**Demo URL:** https://georgeonweb3.github.io/capmarkets/

**Demo video URL:** https://www.youtube.com/watch?v=yQl2jBVoXKE

**Guard program:** HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN (devnet)

**Live markets (devnet):**
- BTC: GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC
- SOL: HzbWNWr3388Ji3HPgMfB5HrhtbDHQvSvzZC6NCv5vpVx
- ETH: 5x43G2qcnh7AW5Lg1LdgQKqRwK9uYCPExvMm4uDz47uu
- Meta: FEhh7F4KbAaZ5neXLh45NR1vfA1HbV5rig6hBYD3peJ1

**Why the pm-AMM (sponsor answer):** Outcome tokens get more volatile as the price nears 50% and as expiry nears. A constant-product pool bleeds LPs unevenly and is all but guaranteed to lose everything at expiry. The pm-AMM (Moallemi and Robinson, Paradigm) is built for exactly this asset: uniform loss-versus-rebalancing across prices, liquidity withdrawn as sqrt(T-t) so expected losses stay constant. CapMarkets markets are short and seeded at 50%, where the pm-AMM is strongest. Remove the pm-AMM and there is no product: creation, pricing, swaps, settlement, and claims all run through it, and every trade reaches it through the guard's CPI.

## Resolution runbook (Dec 4–5)

1. Dec 4, after 23:59 UTC: read BTC daily close (CoinGecko). Resolve: `node app/resolve-claim.cjs GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC yes|no` (creator key). Claim agent winnings if any.
2. Dec 5, after 20:00 UTC: same for SOL (HzbWNWr3…) and ETH (5x43G2qc…) against CoinGecko closes.
3. After submission lands (before 21:00 UTC Dec 5): resolve meta market YES (FEhh7F4K…), claim.
4. Refresh traction: `node app/traction.cjs`, update README + form numbers, commit + push.
5. Agent play rounds daily Dec 2–5 (cap resets each UTC day): `node app/agent.cjs play`.

## X post copy (for George to post, Dec 3–4)

Post 1:
I built a prediction market that refuses to let you blow up.

You set a daily loss cap. The chain enforces it.

My agent tilted today: 15 chase attempts past its cap. 15 refusals on-chain. $0.00 over.

Live on Solana devnet, built on the PREDICT pm-AMM: georgeonweb3.github.io/capmarkets

Post 2 (reply):
How it works: every trade is a pm-AMM swap. A guard program checks your cap BEFORE the trade executes. Breach it and the transaction fails with CapExceeded. Zero funds move.

4 markets live now, including "Will CapMarkets submit before the Dec 5 deadline?" Come try to breach your cap.

## Submission checklist

- [ ] Video uploaded Unlisted, URL in form + README
- [ ] Traction refreshed from chain (Dec 5), README updated, pushed
- [ ] BTC market resolved (Dec 4), SOL/ETH resolved (Dec 5 20:00 UTC)
- [ ] Form submitted on hackathons.solana.com before Dec 5 21:00 UTC (browser step: parent agent)
- [ ] Meta market resolved YES after submission lands
- [ ] George reminded 1h before close if he is back (standing rule)
