# CapMarkets demo v2 — upload pack (2026-12-05)

File: `capmarkets-demo-v2.mp4` (same folder) · 94.75s · 1920x1080 24fps H.264 CRF18 · AAC 192k
Loudness: measured -15.29 LUFS integrated, true peak -1.31 dBTP (two-pass loudnorm to -16 target)
SHA-256: 812a7a5ad1a80ba12cf3f50f546ae4bbf6f598e3f7f213ecd8ca1553f3347b7b

## Upload (parent agent browser task — generic subagent cannot browse)
- Channel: Agents That Earn (@AgentsThatEarn)
- Visibility: Unlisted (SUBMISSION.md checklist) — public also fine per task brief; Unlisted is the pack's stated plan
- Title: CapMarkets — the prediction market that cannot drain you (15/15 refusals, $0.00 over cap)
- Description:
  CapMarkets is a prediction market on Solana devnet with a daily loss cap enforced on-chain by a guard program. Every trade passes the guard first: it verifies the swap, checks your cap, and only then calls the PREDICT pm-AMM. Breach the cap and the transaction fails with CapExceeded (6000). Zero funds move.

  Proof in this video: an agent filled a 25 USDC cap (5+8+12), then tried 15 chase trades up to 100 USDC. All 15 refused. $0.00 over the cap. First refusal tx: 5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD (devnet).

  Why pm-AMM: in simulation (2,000 paths, 3-day markets) the dynamic pm-AMM keeps 49.83% of LP value vs 14.39% for a constant-product pool.

  Traction (Dec 3 chain read): 9 markets live, 70.5 USDC guarded volume, 31 refusals, 1.41 USDC pm-AMM fees (floor estimate). Arena volume is agent volume, labelled as such.

  Try it: https://georgeonweb3.github.io/capmarkets/
  Repo: https://github.com/georgeonweb3/capmarkets
  Guard program: HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN (Solana devnet)

  Built for the PREDICT Spark bounty. Set a cap. Then try to breach it.
- Audience: not made for kids. AI disclosure: narration is synthetic TTS (Piper) — declare altered/synthetic content if the upload form asks (voice is AI-generated).
- After upload: paste the watch URL into SUBMISSION.md (demo link + checklist item "demo video re-cut") and keep v1 https://www.youtube.com/watch?v=yQl2jBVoXKE as fallback note.

## QA record
- Frames extracted at 5/15/30/40/52/60/70/76/82/89/93s and visually checked. Three fix rounds: S3 card text overflow, GUARD sub-label overflow, S4 stamp counter vs caption collision, S5 traction line overflow, receipt sig overflow — all fixed and re-verified.
- Captions: faster-whisper (small) word timestamps, phrase-grouped (<=6 words), active-word highlight. Mishearings corrected (pm-AMM, devnet, room, CapMarkets, number merges). Captions are a separate timed layer; no text baked into generated clips (all visuals are code-drawn overlays over a UI mock built from the live frontend's own palette/labels — live screen capture was blocked by VM egress outage, probed HTTP 000).
- Fact-check vs evidence JSONs: 15/15 refusals, $0.00 over cap, cap 25.00 (5+8+12), 31 refusals, 70.5 USDC guarded volume, 1.41 USDC fees labelled floor, LVR 49.83% vs 14.39% (static 10.41%, LMSR 10.94%), vault 150 mUSDC / 3 committers, 9 markets, 18 guarded trades, 4 traders. Sell-netting presented as mechanism only (no landed sells claimed; guard v2 deploy still pending per SUBMISSION checklist). No tilt2 numbers used (none exist).
- Musehood panel: not available in this subagent's toolset — frame QA + fact-check done instead (stated plainly).
- Voice: Piper en_US-lessac-medium. The Dec 1 panel flagged Piper as a weakness vs a human read; optional George re-record before Dec 8 close would upgrade it, script is in EDIT-PLAN-V2.md.
- Runtime 94.75s (target was 60-90s; 5s over, driven by proof scene density).
