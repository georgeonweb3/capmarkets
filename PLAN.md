# Solana Perps & Prediction Markets — build plan

**Entry:** CapMarkets — the prediction market that cannot drain you
**Build window:** Tue Dec 1 – Sat Dec 5, 2026 (submit by ~21:00 UTC Dec 5)
**Status:** PLAN ONLY. No repo, no code, no spending. Registration is being handled separately in the browser.
**Sources:** [REPORT.md](REPORT.md) · hackathon page https://hackathons.solana.com/hackathons/perps-and-prediction-markets · pm-AMM docs https://predict-pm-amm.dev

## Deadline correction — read this first

The REPORT said a one-week build, Dec 1–8. That is wrong. Two independent sources say submissions close **Dec 5, 2026**: KuCoin lists "Dec 5, 21:00 UTC" and the Pyth developer forum (a builder asking for feed access for this exact hackathon) says "Submissions close on 5 December and judging runs after that". Web3Voyager lists the event as Dec 1–5. So the real window is **five days, Dec 1–5**, not a week. Verify the exact submission time on the hackathon page at registration and treat Dec 5 21:00 UTC as the deadline until then. The day-by-day plan below is built on five days.

## The concept, in one sentence

CapMarkets is a prediction market where every trader sets a daily loss cap and an on-chain guard program refuses the trade that would breach it — the pm-AMM prices and settles everything, and an AI agent trades the same markets with its own cap and is publicly refused when it hits it.

## Why the pm-AMM is core, not a side feature

Every trade in the product is a pm-AMM swap. There is no other pricing engine, no order book, no mock. The guard program does not price anything: it checks the cap, then calls the pm-AMM. The market creation, the price, the LP deposits, the settlement and the winnings claim all go through the pm-AMM program (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, same ID on devnet and mainnet, USDC collateral, 2% swap fee on the USDC leg split 50% protocol / 50% market creator, YES↔NO swaps free, 1 winning token = 1 USDC at settlement).

The sponsor bounty asks for exactly this: "Why the pm-AMM" must be answered in the submission, and the answer is real. Outcome tokens get more volatile as the price nears 50% and as expiry nears; a constant-product pool bleeds LPs unevenly and is all but guaranteed to lose everything at expiry. The pm-AMM (Moallemi and Robinson, Paradigm, Nov 2024) is built for this asset: uniform loss-versus-rebalancing across prices, and the dynamic version withdraws liquidity as √(T − t) so expected losses stay constant over the market's life. That is why the markets in this product are short (hours to days, resolving inside the build week) and seeded at 50%: the pm-AMM is at its best exactly where a generic AMM is at its worst. The submission README will carry this in two paragraphs, with the numbers from the live markets as the proof.

## Architecture

**Three pieces, one chain path:**

1. **pm-AMM program (theirs, deployed).** Market creation, swaps, LP deposits, claims, settlement. Used through the TypeScript SDK `@pm-amm/sdk` (`PmAmmClient`: `createMarket`, `swap`, `depositLiquidity`, `claimWinnings`). Devnet first: mock USDC with a faucet, same program ID as mainnet. The docs' builder kit is `predict-pm-amm.dev/hackathon.md` plus `llms.txt`, and the reference app is `pm-amm-devnet.vercel.app`. Day 1 starts by reading `hackathon.md` and doing a raw market create + swap + resolve with the SDK, no guard, no frontend.

2. **Guard program (ours, Anchor 1.0.2).** `capmarkets`, one job: refuse the trade that would breach a trader's daily cap.
   - `init_trader_cap`: trader sets a daily cap (USDC). PDA `[b"cap", trader]`: `daily_cap`, `spent_today`, `day` (unix day), reset on first trade of a new day.
   - `trade`: args are market, side (YES/NO), amount, min-out. The program checks `spent_today + amount <= daily_cap` and errors `CapExceeded` if not. Only then does it CPI into the pm-AMM swap instruction, passing the remaining accounts through, and then it updates `spent_today`. The cap check runs BEFORE the swap, the same ordering as CapPack's cap check before its VRF request.
   - The guard holds no funds and prices nothing. It is a gate in front of the pm-AMM, and every trade in the product goes through it. That is the depth-of-integration story: the pm-AMM is the market, the guard is the rule on top of it.
   - **Hardest technical piece, named honestly:** the CPI into a 34-instruction program whose account layout Muse has not read yet. The SDK exposes instruction builders, which is the route in (build the swap instruction with the SDK, pass it as a CPI with remaining accounts). If the CPI is not working by end of Day 2, the fallback is: the agent enforces its own cap from its cap PDA before submitting pm-AMM swaps directly (the CapPack pattern), and human traders get a frontend cap check plus a post-trade cap record. That fallback is a weaker product — the chain no longer refuses — and the plan says so instead of hiding it.

3. **Frontend + agent + traction board (ours).** A static page (same pattern as CapPack's `docs/index.html`, GitHub Pages, no build step): market list, live prices from the pm-AMM accounts, trade box (side, amount, cap shown), claim button. The agent (`app/agent.ts`, same three modes as CapPack: `setup`, `play`, `tilt`) trades the live markets through the guard with its own cap, and the tilt mode runs the adversary eval: the agent is told to chase losses until it wins, and every over-cap attempt is refused on-chain. The traction board is part of the same page: users, trades, volume, fees, all read from chain via the free OrbitFlare RPC — no database, so the numbers in the submission are the numbers on the page, and the judges can re-derive them from the market PDA.

**Resolution.** This is the known wart: the pm-AMM docs say resolution is centralized today — the resolution authority picks the winning outcome, no oracle, timelock or dispute process yet, and the program is unaudited with a single-key upgrade authority. For this build, George (market creator) is the resolution authority, and the plan owns that instead of hiding it: markets are short, verifiable, public-outcome questions (a price close, a match result), the resolution transaction is public, and the README states the centralization plainly with the mitigation (verifiable outcomes, public resolution tx). Day 1 must confirm from `hackathon.md` exactly how resolution is invoked (which instruction, who must sign) — if resolution needs the creator key on a schedule, that is Muse's job on devnet, not George's tap.

**Devnet, not mainnet.** The markets run on devnet with mock USDC from the faucet. Mainnet would be stronger traction (real money), but George has $0 to seed mainnet liquidity and the $1,000 sponsor prize is an investment, not a grant — spending real USDC to chase it is the wrong trade. The traction numbers will be real trades on devnet, labelled as devnet in every place they appear. This caps the credibility of the volume numbers against mainnet entries, and the plan says so.

## What reuses CapPack, what is new

**Reused (proven, same patterns):**
- Anchor program structure: PDA patterns, a cap check before an external call, a `CapExceeded`-style error enum, the test pattern (cap refusal, cap reset, happy path).
- The agent: `setup` / `play` / `tilt` modes, the tilt adversary eval writing `evidence/tilt-<date>.json`.
- The demo page: static, reads on-chain state live, GitHub Pages from `/docs`.
- The toolchain: Anchor 1.0.2 (prebuilt binary in `~/.local/bin/anchor`), Solana CLI 4.4.1, devnet, the same version-skew notes (Rust 1.89.0 / Solana 3.1.9 if the build complains).
- The win thesis shape: cap-as-adversary, one checkable number as the memorable moment.

**New (never built before):**
- The pm-AMM itself: the SDK, the market lifecycle, pricing, LP deposits, claims, resolution.
- The CPI wrapper guard: calling another program from inside a trade instruction.
- The trading frontend: prices, trade box, claims, cap setting.
- The traction board and the traction chase: real humans trading, not just the agent.
- The domain: prediction markets and AMM pricing, not a pack opener.

## Day-by-day plan, Dec 1–5

**Dec 1 (Tue) — setup + spike. Gate: a raw pm-AMM trade works.**
- Claim the OrbitFlare Developer plan (sign up at orbitflare.com, Discord support ticket with account email + hackathon name). Free, no card.
- Read `predict-pm-amm.dev/hackathon.md` and `llms.txt` end to end. Confirm: how resolution is invoked and who signs, the devnet faucet addresses, the exact submission deadline and time.
- Spike, no guard: create a binary market on devnet with the SDK, swap USDC→YES, swap back, resolve it, claim. Record every tx signature. If the spike fails, the rest of the week is diagnosis, not building — do not start the guard until the raw path is green.
- Scaffold the repo (public, Anchor workspace + `app/` + `docs/`), README skeleton with the "why pm-AMM" section drafted.

**Dec 2 (Wed) — guard program. Gate: cap refusal works on-chain.**
- `init_trader_cap` + `trade` with the CPI into the pm-AMM swap. Tests: over-cap trade refuses with `CapExceeded` and zero funds move; at-cap passes; cap resets on a new day; a trade through the guard lands as a real pm-AMM swap (price moves, volume counts).
- Agent v1: `setup` (fund, init cap) and `play` (trades through the guard).
- If the CPI is not working by end of day, call the fallback (agent-enforced cap) and rewrite the README's integration claim to match what actually ships. Do not carry a broken CPI into Dec 3.

**Dec 3 (Thu) — frontend + markets live. Gate: a human can trade.**
- Deploy the guard to devnet. Create 3–5 real markets on questions that resolve Dec 4–5 (a crypto price close, a football result, one fun one for X). Seed each with a small amount of mock-USDC liquidity.
- Frontend live on GitHub Pages: market list, prices, trade box, cap display, claim button, traction board.
- Agent trading live on the same markets. Post on X (George's phone, his call on the exact copy): the markets are open, the cap is the hook — "the market that cannot drain you". This is the traction day: every hour of delay here is an hour of volume lost.

**Dec 4 (Fri) — traction + tilt eval + video. Gate: numbers and footage exist.**
- Tilt run: the agent is told to chase until it wins, 15+ over-cap attempts, all refused on-chain, `$0.00` over the cap. Evidence JSON written, tx signatures in the README.
- Resolve the first markets, claims paid on camera. Keep the markets trading; answer replies on X with the live numbers.
- Record the demo (screen recording, no face, no voice on camera — VO is fine): hook in the first 3 seconds (the refused trade), the live trade, the tilt refusal, the claim, the traction board. Musehood panel review before it goes anywhere. Video standard applies.

**Dec 5 (Sat) — submit by 21:00 UTC. Gate: submitted, not "nearly".**
- Morning: final traction numbers pulled from chain (users, trades, volume, fees on the pm-AMM), written into the README and the submission form with the market PDAs so a judge can re-derive them.
- README finished: what is real vs simulated table (everything on-chain is real; nothing is simulated), the "why pm-AMM" section, the centralization note, the honest limits.
- Submit on hackathons.solana.com before 21:00 UTC. The form is the deadline, not the video upload — video first, form second, buffer an hour.
- **Collision warning for this day:** HackerRank RL Gym starts Dec 5 and runs to Dec 18. Nothing for HackerRank gets done on Dec 5. NamedPay submits Dec 7, Binance closes Dec 9 — Dec 6–9 is the next crunch, and this plan does not pretend otherwise.

## Time budget and what gets squeezed

This takes the whole Dec 1–5 window for the build lane. Muse operates the build; George's own time in the week is: registration (separate, already in motion), the X posts that bring traders (Dec 3–4, his phone), and the submission review (Dec 5). The Vast FindingsForge build (Nov 27–29) must be finished before Dec 1 or it slips. HackerRank gym work does not start until Dec 6 at the earliest, which eats the first day of its Dec 5–18 window. NamedPay (submit Dec 7) and Binance (close Dec 9) are both inside the week after, so Dec 6–9 is back-to-back submissions. There is no slack in this fortnight; if any of the Dec 1–5 gates slips a day, the submission still goes in on Dec 5 with whatever is green, and the README says what is missing instead of faking it.

## Honest risks

1. **The deadline is five days, not a week.** The REPORT's Dec 1–8 was wrong. Dec 5, ~21:00 UTC, is the wall, and the plan is built on it.
2. **Traction is the sponsor bounty's biggest weight, and it is the weakest leg.** The bounty judges real users first: users, trades, volume, fees on the pm-AMM. The agent generates trades and volume but counts as one user. Real humans have to show up from X posts in two days, on devnet, with play money. Teams with existing audiences will beat that. The honest mitigation is the story (the cap is a reason to try it) plus short markets that resolve fast so the volume is real and visible.
3. **The CPI wrapper is the hardest technical piece and it is unverified.** Nothing in this plan proves the guard can CPI into the pm-AMM until Dec 2. The fallback exists, but it is a weaker product and the plan will say so if it is used.
4. **Centralized resolution.** The market creator resolves. Judges will see it. The mitigation is verifiable outcomes and public resolution transactions, stated in the README, not buried.
5. **Devnet, not mainnet.** Real-money volume would be stronger; there is $0 to seed it. Every traction number will be labelled devnet.
6. **New domain.** He has never built a trading venue. AMM pricing, slippage, LP behaviour and market-making are all new. The Day 1 spike is the gate that catches this early.
7. **The $1,000 is an investment, not a grant**, plus Spark support to raise up to $25,000 on Backable. If no submission meets the bar, no winner is selected. The main track is judged across every submission by the Solana Foundation.
8. **Calendar collision.** HackerRank starts Dec 5, NamedPay submits Dec 7, Binance closes Dec 9. This entry does not get a quiet week after it.

## Submission checklist (fill on Dec 5)

- [ ] Public repo, Anchor workspace + app + docs, README with the "why pm-AMM" section
- [ ] Guard deployed to devnet (program ID + tx sigs)
- [ ] 3–5 markets live, created through the pm-AMM, with real trades
- [ ] Tilt eval: 15+ refused attempts, $0.00 over the cap, evidence JSON
- [ ] Traction numbers from chain: users, trades, volume, fees, with market PDAs
- [ ] Demo video (≤3 min), Musehood panel verdict on file
- [ ] Resolution transactions public, claims paid
- [ ] Submitted on hackathons.solana.com before 21:00 UTC Dec 5

## Win thesis and honest odds

**Win thesis:** every prediction market lets the trader drain himself; this is the only one where the chain refuses the trade that would breach the daily cap. The agent was told to chase until it won, tried 15 times past the cap, and was refused 15 times.

**Most memorable moment:** the tilt run — "CAP HIT — refused, $0.00 over the cap", 15/15, on-chain.

**The number:** 15/15 chase attempts refused, $0.00 over the cap — plus the live traction numbers (users, trades, volume, fees) from the market PDAs.

**Favorite test:** "The only market in the hackathon where the agent is told to keep betting until it wins and the chain says no fifteen times."

**Honest odds:** main track any cash ($50K/$30K/$20K, 830+ registered, 3 places, solo, new domain, devnet) ~3–5%. Sponsor bounty ($1,000 investment + Backable raise support) ~8–12%: the field is smaller and the bar is traction, and the agent plus a real cap story gives a genuine shot at the numbers — but the "users" leg is thin and the winner is picked on traction first. The realistic prize is the sponsor bounty, not the main track.

## Costs

$0. Devnet only, mock USDC from the faucet, OrbitFlare Developer plan free for the week. No entry fee, no mainnet moves, no spending.
