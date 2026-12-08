# CapMarkets filing — v2-landed text updates (fill numbers from evidence JSON only)

Use these to replace the matching paragraphs in FILING-2026-12-06.md once
guard-v2-live.json shows live=true and evidence/test-devnet-v2-2026-12-08.json
+ evidence/arena-2026-12-08.json + fresh traction exist. If v2 has NOT landed
by filing time, file FILING-2026-12-06.md exactly as written (it already
states the v2-pending position honestly).

## Replace the "Guard v2 (built Dec 3–4, deploy in flight)" paragraph with:

Guard v2 is live (upgraded Dec 8, programdata slot [SLOT], upgrade tx
[TX]). Sells are guarded too: a sell always passes (it reduces risk) and
credits the day's spend back by the swap's guaranteed minimum output, so
the cap tracks net loss, not gross spend. YES↔NO swaps pass through with
amount verification and no spend change. The v2 devnet suite passes
[N]/9 against the live program (buy→sell→rebuy-to-cap, over-cap still
refused with zero funds moving, lying sell refused AmountMismatch,
sell-at-zero saturates at 0) — evidence/test-devnet-v2-2026-12-08.json in
the repo. The tilt-2 churn adversary ran in the arena: it bought, sold,
and rebought probing whether cap room can be laundered into a bigger net
loss, and ended the round inside its net cap ([ARENA_TILT2_LINE]). The v1
tilt proof above — 15/15 chase buys refused, $0.00 over — remains live
on-chain.

## Replace the traction paragraph's numbers with the fresh chain read:

Traction (devnet, counted from chain, refreshed Dec 8): [TRADERS] traders,
[TRADES] guarded trades, [REFUSALS] refusals on record, [VOLUME] USDC of
USDC-leg guarded volume, [FEES] USDC of pm-AMM fees (app/traction.cjs,
evidence/traction-2026-12-08.json; the demo page's traction board reads
the same numbers live from chain). The agent arena ran [ROUNDS] round(s)
on Dec 8: four capped agents (momentum, contrarian, value, tilt-2
adversary), [ARENA_TRADES] arena trades, [ARENA_REFUSALS] arena refusals,
every agent inside its cap at round end. Humans trade through the demo
page's one-tap burner wallet. Agent volume is labelled as agent volume
everywhere it appears.

## Replace the wave-2 sentence with (after resolve-claim lands):

Wave-2 markets resolved on-chain Dec 8 against CoinGecko closes
(BTC Dec 7 $[BTC_CLOSE] vs the $100,000 line; SOL $[SOL_CLOSE] vs $200 and
vs the $220 vault line; ETH $[ETH_CLOSE] vs $4,000), with resolve and
claim transactions public in the repo evidence. The meta market on this
entry winning a prize resolves Dec 15.

## Demo paragraph tweak (sell netting now active):

...press "Try to breach my cap" and watch the chain say no. Phantom on
devnet works too. Sells return cap room at the swap's guaranteed minimum,
shown in the quote before you sign.

## Checklist state to report with the filing

- Guard v2 deployed: upgrade tx [TX], slot [SLOT], guard-v2-live.json live=true
- v2 tests: [N]/9 (evidence/test-devnet-v2-2026-12-08.json)
- Arena: [ARENA_TRADES] trades / [ARENA_REFUSALS] refusals (evidence/arena-2026-12-08.json)
- Traction: [TRADERS] traders, [TRADES] trades, [REFUSALS] refusals, [VOLUME] USDC, [FEES] USDC fees
- Repo push commit: [COMMIT]
