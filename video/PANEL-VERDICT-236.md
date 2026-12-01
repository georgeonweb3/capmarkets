# Musehood panel verdict — CapMarkets demo video

Task run id: 236 · Verdict: **GO WITH FIXES** · Dec 1, 2026

Style verdict: FAIL as a $50K demo, pass only as a clean explainer. Code-drawn cards clash with the live proof claim; Piper synthetic voice clashes with a money trust claim. Hook claim is quantified and moves a judge; force drops because no live UI appears in the first 10 seconds. Proof reads half real (5+8+12=25.00, stamps 1–100, real sigs checkable), staged where cards replace the Phantom flow and representative prices sit under "4 live markets". Sponsor tailoring fails: says "pm-AMM", not "PREDICT pm-AMM" precisely.

Fixes applied in v2 cut:
1. Real receipts scene before tilt (panel fallback "Public Signature Explorer Cut"): actual refusal tx sig + on-chain log lines fetched from devnet RPC, live market prices fetched at build time with capture timestamp, demo URL. Phantom screen capture needs George's wallet/browser (parent route); the receipts scene shows the same proof from public chain data.
2. Worked numbers in first 10 seconds: "Cap 25 USDC. 12 landed. 50 refused." on the hook card and in voice.
3. Exact sponsor words on card and voice: "Solana", "PREDICT pm-AMM", "Guard checks cap BEFORE CPI into PREDICT pm-AMM".
4. Live captured devnet prices with capture time on screen, scene labelled devnet snapshot; "15 tilt test refusals, 26 total devnet refusals"; volume/fees shown with source (guard program txs via traction.cjs).
5. Voice: George offline; panel fallback "Piper Fallback Cut with live capture retained" applies. Piper retained, flagged for George to re-record if he returns before Dec 5.
6. Verify after re-render: frames checked, demo URL fetched 200, explorer sigs are real (fetched from RPC for the receipts scene).

## Favorite test re-answer (v2 cut, Dec 1)

A judge picking a winner from the strongest plausible field picks CapMarkets because it is the only entry where the agent was told to keep betting until it wins and the chain said no fifteen times, $0.00 over the cap, with the refusal transaction and its CapExceeded log shown on screen and every number re-derivable from the guard program address.

Conditions named: mainnet window stays closed (devnet only, $0 spent; no mainnet seed money; the sponsor bounty is an investment, not a grant). Deadline: Dec 5, 2026 ~21:00 UTC; internal submit-ready Dec 5, 20:00 WAT. George-only items: X posts (copy prepared), optional human voice re-record, final form submit click (parent browser route prepared).
