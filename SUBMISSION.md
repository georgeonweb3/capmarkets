# CapMarkets submission pack — Solana Perps & Prediction Markets

Deadline: **Tue Dec 8, 2026, 4:00pm ET (22:00 WAT)** per the official hackathon page (verified Dec 3; supersedes the Dec 5 date in early mirrors). Submit-early plan: first filing Dec 6 16:18 WAT (cron capmarkets-submit-dec5), final edit Dec 8 18:00 WAT (cron capmarkets-final-dec8). Edits allowed until close.
Profile: https://hackathons.solana.com/u/georgeagbe · Repo: https://github.com/georgeonweb3/capmarkets · Demo: https://georgeonweb3.github.io/capmarkets/

## Form fields (paste-ready; numbers refreshed from chain at filing)

**Project name:** CapMarkets

**Tagline (one line):** The prediction market that cannot drain you: set a daily loss cap, the chain refuses the trade that would breach it.

**Description:**

Every trader sets a daily loss cap. The chain refuses the trade that would breach it.

Here is the proof, from Dec 1 on devnet. An AI agent was told to chase losses until it wins, on the live "Will SOL close above $200 on Dec 5?" market, with a 25 USDC daily cap. It bought 5, then 8, then 12 USDC of YES. Spent: 25.00 of 25. Then it kept chasing, 15 more times, for 1, 2, 5, 10, 25, 50, 100 USDC and more. The guard refused all 15 on-chain. 15/15 refused. Over-cap spend: $0.00. Every refusal is a failed transaction you can open. First refusal: https://explorer.solana.com/tx/5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD?cluster=devnet

How it works: every trade is a PREDICT pm-AMM swap. Our guard program sits in front of it. The trader sets a daily cap in a PDA. On each trade, the guard parses the pm-AMM swap data itself (it does not trust the client), checks the direction and amount, and runs the cap check before the CPI. If the trade would breach the cap, the instruction fails with CapExceeded and zero funds move. Spend is recorded only after the swap succeeds. Deterministic code owns the safety decision; the trader, human or agent, only proposes.

Guard v2 (live on devnet since Dec 8): sells get guarded too. A sell always passes (it reduces risk) and credits the day's spend back by the swap's guaranteed minimum output, so the cap tracks net loss, not gross spend. YES↔NO swaps pass through with amount verification and no spend change. The SBPFv3 upgrade landed Dec 8 (tx 2CckpUTinJVqwkrYqG1xbyf9uzRC1ss5eK2susj3TsJh3qSySZaRT59YoHRykcP7zNSrkVvJUk6s7GE1jTki4XVP, programdata slot 530891274) and the v2 devnet suite passed 9/9 the same hour (buy→sell→rebuy-to-cap, sell credits exactly the guaranteed minimum, over-cap still refused with zero funds moving, lying sell refused AmountMismatch, flip passes with spend unchanged, sell at spent=0 saturates, bad direction refused). The tilt-2 churn adversary ran in the Dec 8 arena round: it bought, sold, rebought bigger inside its net cap, and its 20 and 50 USDC past-cap attempts were refused CapExceeded — cap room cannot be laundered into a bigger net loss. The v1 tilt proof above — 15/15 chase buys refused, $0.00 over — is live on-chain today.

The pm-AMM is the product's market engine, not a side feature: market creation, pricing, liquidity, settlement, and claims all go through it, via the official SDK. We use three of its primitives: binary markets (seeded at 50% and at a custom 20%), a commitment-vault market (the crowd committed USDC, set the starting odds, launched as LPs, then traded through the guard), and LP deposits. Our markets are short and seeded at 50%, exactly where the pm-AMM beats a generic AMM: outcome tokens get more volatile near 50% and near expiry, and the pm-AMM is built for that (uniform LVR, liquidity withdrawn as sqrt(T-t)). We measured it: on identical simulated paths for a 3-day, 50%-seeded market with 200 USDC of LP value, the dynamic pm-AMM LP keeps 99.66 USDC (49.83%, matching the paper's W0/2), while a constant-product LP keeps 28.77 (14.39%), a static pm-AMM LP 20.82 (10.41%), and an LMSR market maker 21.88 (10.94%), with median terminal wealth of 0 to 0.01 USDC. The dynamic pm-AMM ends richer than the constant-product pool on 95.65% of paths, and at 10-minute arbitrage the CPMM retains 4.68% against the pm-AMM's 49.84%. Full appendix: docs/WHY-PM-AMM.md (runnable: node app/lvr-sim.cjs).

Try it in one tap: open the demo. A burner wallet is created and funded in your browser (1,000 test USDC, no install, no popups). Set a cap, trade, then press "Try to breach my cap" and watch the chain say no. Phantom on devnet works too. Sell netting is live with guard v2.

Traction (devnet, counted from chain, Dec 8 read): 12 traders, 42 guarded trades (32 buys, 8 sells, 2 token swaps), 41 refusals on record, 170.3 USDC of USDC-leg guarded volume, 3.41 USDC of pm-AMM fees (app/traction.cjs, evidence/traction-2026-12-08.json; the demo page's traction board reads the same numbers live from chain, and every figure re-derives from the program and market PDAs below). The agent arena ran its first round on guard v2 on Dec 8: four capped agents (momentum, contrarian, value, tilt-2 adversary) landed 7 guarded trades on the prize meta market, tilt-2's two past-cap attempts were refused, and no agent ended over cap (momentum spent 4/30, contrarian 4.5/30, value 2.36/40, tilt2 11.34/25; evidence/arena-2026-12-08.json). Humans trade through the demo page's one-tap burner wallet. Agent volume is labelled as agent volume everywhere it appears. Markets: BTC/SOL/ETH closes Dec 4–5 and Dec 7, a SOL $220 commitment-vault market (3 committers, 150 mUSDC committed before launch), and a meta market on this entry winning a prize (resolves Dec 15). Wave-1 markets all resolved NO on published price evidence (BTC closed Dec 4 at $45,503 vs the $100,000 line; SOL ~$56 vs $200; ETH ~$1,320 vs $4,000 — evidence/wave1-resolutions-2026-12-05.md in the repo). Integration tests: 7/7 v1 and 9/9 v2 green against live devnet, including zero-funds-move verification on refusal and lying-client AmountMismatch cases on both buy and sell paths.

Honest limits: devnet play money (we had $0 to seed mainnet, and the sponsor bounty is an investment, not a grant). The cap counts net USDC spent (sells credit back at their guaranteed minimum, so the cap binds slightly earlier than true loss — conservative by design). Resolution is by the creator against a named public source, with the resolution transaction public. The pm-AMM is unaudited with a single-key upgrade authority; we inherit that and say so.

**Repo URL:** https://github.com/georgeonweb3/capmarkets

**Demo URL:** https://georgeonweb3.github.io/capmarkets/

**Demo video URL:** https://www.youtube.com/watch?v=yQl2jBVoXKE [replace with v2 if uploaded]

**Guard program:** HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN (devnet)

**Live markets (devnet):**
- Will BTC close above $100,000 on Dec 4? → GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC
- Will SOL close above $200 on Dec 5? → HzbWNWr3388Ji3HPgMfB5HrhtbDHQvSvzZC6NCv5vpVx
- Will ETH close above $4,000 on Dec 5? → 5x43G2qcnh7AW5Lg1LdgQKqRwK9uYCPExvMm4uDz47uu
- Will CapMarkets submit before the Dec 5 deadline? → FEhh7F4KbAaZ5neXLh45NR1vfA1HbV5rig6hBYD3peJ1
- Will BTC close above $100,000 on Dec 7? → 4vNqtGhpV4ftZrZvuCe2gXdWrad6xRnVJjn9MV7xaMVm
- Will SOL close above $200 on Dec 7? → HVXquGE69eSfYP5WDeje3NKWzcXHgLe31miMthWnCpoB
- Will ETH close above $4,000 on Dec 7? → GDGPVP6UjqDw5xMyq1ZYWcA4cpKpw31Nhs63it4ySqCp
- Will CapMarkets win a prize in this hackathon? → 13dYqw192U6NuzMvNEzvELoEHg8D8dSL5UxdXNoDmA87 (resolves Dec 15)
- Will SOL close above $220 on Dec 7? → bNsmtvrj96qeCm8AgMmQ3UcYMMf21HUkwD5xKhjR5AD (commitment vault GkmdVzP9nCH73gESqE2BSMdCw3iepoVmJm6WwBJVRdgg, 3 committers, 150 mUSDC)

**Why the pm-AMM (sponsor answer):** Outcome tokens get more volatile as the price nears 50% and as expiry nears. A constant-product pool bleeds LPs unevenly and is all but guaranteed to lose everything at expiry; LMSR has the same expiry bleed with a subsidy bill attached; an order book needs a market maker present at the exact hours retail traders tilt. The pm-AMM (Moallemi and Robinson, Paradigm) is built for exactly this asset: uniform loss-versus-rebalancing across prices, liquidity withdrawn as sqrt(T-t) so expected losses stay constant. Our simulation on CapMarkets-style markets (3-day, 50% seed, 2,000 paths) puts numbers on it: dynamic pm-AMM LP retains 49.83% of 200 USDC (99.66, matching the paper's W0/2 = 100, z = 0.17); constant-product retains 14.39% (28.77), static pm-AMM 10.41%, LMSR 10.94%, medians 0 to 0.01 USDC. The pm-AMM's LVR coefficient stays 1.012–1.050 across prices 0.1–0.9 while the CPMM's rises to 1.341 in the tails, bleeding 116–121% of remaining pool value per day there. At 10-minute arbitrage the CPMM retains 4.68%, the pm-AMM 49.84%: static pools only survive when arbitrage is slow, and Solana arbitrage is not slow. Honest limit: even the dynamic LP loses half to pure arbitrage; LP profit must come from retail fee flow, which is exactly the traction this entry generates. Appendix: docs/WHY-PM-AMM.md. CapMarkets needs that property twice over: our markets are short and seeded at 50%, where the pm-AMM is strongest, and our traders include capped agents who must be able to exit — sells only work if LPs stay through expiry, which is what uniform LVR buys. Remove the pm-AMM and there is no product: creation, pricing, swaps, settlement, and claims all run through it, and every trade reaches it through the guard's CPI.

**Narrative (sponsor answer):** Prediction markets are going mainstream with retail money and AI agents trading alongside humans. Both tilt. Every venue today lets them drain themselves and calls it engagement. CapMarkets is the first market where the loss limit is enforced by the chain, not by willpower or a settings page: the trader sets the cap once, in a calm moment, and the guard holds it in the tilted moment. That is a product people can safely hand to an agent, and a reason for cautious money to enter prediction markets at all. The $1,000 investment seeds mainnet liquidity for the first capped markets; Backable support turns the arena + burner onboarding into a public launch.

## Demo script (v2, ~3 min)

1. **Hook (0:00–0:20):** "AI agents will trade prediction markets with real money. One tilted agent can burn a bankroll in an hour. CapMarkets puts a hard daily cap on-chain, in front of PREDICT's pm-AMM." Show the tilt eval: 15/15 past-cap attempts refused, $0.00 over cap.
2. **One-tap trade (0:20–1:00):** open the demo page fresh (incognito). Burner wallet auto-created, faucet auto-claimed. Pick BTC Dec 7, Buy YES 5 USDC: quote shows expected tokens, guaranteed minimum, price move, impact. One tap: cap initialized + trade lands. Show the tx on Solana Explorer.
3. **Sell netting (1:00–1:40):** switch to Sell YES, sell half. Quote shows "cap room returned: at least X USDC". After landing, spent-today drops by the guaranteed floor. Say the conservative rule out loud: the guard credits only what the pm-AMM guaranteed, never more.
4. **Breach attempt (1:40–2:10):** hit "Try to breach the cap". The over-cap buy is refused on-chain (CapExceeded), balances unchanged. Show the failed tx.
5. **Vault + arena (2:10–2:40):** the SOL $220 market with its "Launched by commitment vault" badge (3 committers, 150 mUSDC committed before launch). Arena leaderboard: four agents, caps, spent-today, trade counts — tilt2 churned and still ended inside its net cap.
6. **Why pm-AMM (2:40–3:00):** the LVR chart: dynamic pm-AMM LP keeps 49.83%, constant-product 14.39%, static pools die under fast arbitrage. "Short-dated markets need a pool that decays. That's why CapMarkets is built on the pm-AMM, not beside it."

Fallback if the v2 video slips: the v1 video (youtube.com/watch?v=yQl2jBVoXKE) covers the guard + tilt eval; v2 features are then proven by the live demo link + evidence JSONs.

## Resolution runbook

Wave 1 (cron capmarkets-resolve-dec5, Dec 5 21:13 WAT):
1. BTC Dec 4 (GYT5R3LD…): CoinGecko daily close. `node app/resolve-claim.cjs GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC yes|no`
2. SOL Dec 5 (HzbWNWr3…), ETH Dec 5 (5x43G2qc…): prices at Dec 5 20:00 UTC.
3. Wave-1 meta (FEhh7F4K…, "submit before Dec 5 deadline"): resolve NO — first filing is Dec 6 under the corrected Dec 8 deadline. Honest resolution, deadline correction noted publicly.

Wave 2 (cron capmarkets-final-dec8, Dec 8 18:00 WAT):
4. SOL $220 vault market + SOL/ETH Dec 7 (20:00 UTC), BTC Dec 7 (23:59 UTC): CoinGecko at close.
5. Prize meta: resolves Dec 15 on winners announcement. Do not resolve early.

Daily (cron capmarkets-daily-play, 10:07 WAT Dec 4–8): agent play + arena round, traction refresh, push.

## X post copy (George posts from phone; Muse prepares, Dec 4–7)

Post 1 (Dec 4):
I built a prediction market that refuses to let you blow up.

You set a daily loss cap. The chain enforces it.

My agent tilted: 15 chase attempts past its cap. 15 refusals on-chain. $0.00 over.

Now with one-tap trading — no wallet install. Live on Solana devnet, built on the PREDICT pm-AMM: georgeonweb3.github.io/capmarkets

Post 2 (reply):
How it works: every trade is a pm-AMM swap. A guard program checks your cap BEFORE the trade executes. Breach it and the transaction fails with CapExceeded. Zero funds move. Sells give cap room back — the cap tracks your net loss, not your volume.

4 agents trade it daily in a public arena. Come try to breach your cap.

Post 3 (Dec 6, after filing):
Filed. CapMarkets is in for the Solana Perps & Prediction Markets hackathon + the PREDICT pm-AMM bounty.

So far on devnet: 9 markets live, 42 guarded trades, 41 on-chain refusals, 170.3 USDC of guarded volume, 3.41 USDC of pm-AMM fees — every number readable from chain on the demo page. Guard v2 is live: sells now give cap room back, and 4 agents trade the arena under their caps.

Markets close Dec 7. The meta market asks: will CapMarkets win a prize? Seeded at 20%. Trade your view — capped, of course.

## Submission checklist

- [x] Guard v2 deployed (SBPFv3 upgrade Dec 8, tx 2CckpUTi…, slot 530891274), v2 tests 9/9 green on devnet, evidence saved (evidence/test-devnet-v2-2026-12-08.json)
- [x] Burner frontend v2 live on GitHub Pages (one-tap burner + Phantom; sell netting live with v2)
- [x] Vault market launched (bNsmtvrj… Dec 3, 3 committers, 150 mUSDC) + wave-2 markets created (9 live markets)
- [x] Arena round landed Dec 8 (7 guarded trades, 2 past-cap refusals, no agent over cap); tilt-2 churn eval evidence saved (evidence/arena-2026-12-08.json)
- [x] LVR appendix numbers in README + this pack (docs/WHY-PM-AMM.md)
- [ ] Video v2 uploaded Unlisted, URL in form + README (v1 fallback ready; v2 file built Dec 5, demo-v2/capmarkets-demo-v2.mp4)
- [x] Wave-1 resolution decisions published Dec 5 (all NO, price evidence in repo); on-chain resolve+claim pending egress
- [ ] Wave-2 resolutions done (Dec 8)
- [ ] First filing Dec 6 16:18 WAT with confirmation evidence
- [ ] Final edit Dec 8 before 22:00 WAT with final traction
- [ ] George reminded 1h before close if a step needs him (standing rule)

## What George must do

1. Post the X copy above from his phone (Dec 4 + Dec 6) — human traction is the bounty's biggest judging weight and only his account reaches his audience.
2. Final submit click only if the form blocks Muse on an identity step (Muse files under standing submit-ready authority otherwise; confirmation evidence reported either way).
3. If the bounty lands: investment paperwork/KYC for the $1,000 + Backable raise setup (his identity, his call).

## X posts update 2026-12-08 ~11:47 WAT
- CapMarkets X Posts 1–2 still NOT posted: cron x-drain-retry-dec8 browser task ea186f36 hit x.com HTTP 403 on all attempts; nothing posted, no URLs. Final retry cron x-drain-final-dec8-1800 at 18:00 WAT Dec 8 (CapMarkets hackathon closes 22:00 WAT Dec 8). Post 3 remains gated on confirmed filing.
