# CapMarkets demo v2 — edit plan (Dec 5, 2026)

## Diagnosis
- Type: hackathon/bounty product demo (PREDICT pm-AMM bounty + Solana Perps & Prediction Markets hackathon). Platform: YouTube (Unlisted, linked from submission form) + judges clicking from hackathons.solana.com. First filing Dec 6 16:18 WAT; bounty close Dec 8 22:00 WAT.
- Audience: Solana Foundation judges + PREDICT sponsor judges. They skim; proof must land in the first 10 seconds. Traction is the bounty's biggest judging weight, then Why pm-AMM, then Narrative.
- Desired emotion: "this is real, and the refusal is the product." Confidence, receipts, no hype.
- Length: ~85s (task target 60–90s). The SUBMISSION.md v2 script is a ~3-min live-capture walkthrough; this cut compresses its six beats (hook, one-tap trade, sell netting, breach, vault+arena, LVR) into the AI-explainer 6-scene structure so judges get the whole story inside 90 seconds. The live demo link carries the full walkthrough.
- Key message: the chain refuses the trade that would breach your cap — proven 15/15, $0.00 over, every number re-derivable from the guard program.

## Style framework
Ad/product demo: punchy, text-heavy, proof early (per video standard). 6-scene explainer structure from the @0xileri tutorial verdict: hook → problem → mechanism → proof → traction → CTA. Visuals are code-drawn product cards in the live site's palette (bg #0d141d, accent #22c58b, red #e5534b, amber #e8a33d, blue #5ab0ff — read from docs/index.html), UI mock scene modeled on the real frontend labels ("Trade in one tap", "Daily cap (spent today / cap)", "Buy YES / Sell YES"). No AI-generated clips are used, so the tutorial's no-text-in-AI-clips rule is satisfied by construction; captions are a separate timed layer drawn over the visuals, never baked into source clips. Screen capture of the live frontend is blocked (VM egress down, probed Dec 5: HTTP 000), so the UI scene is a faithful mock from the frontend source and every number comes from evidence JSONs.

## Hook (0:00–0:05)
"15/15 REFUSED" scale-in + "$0.00 over the cap" + refusal thud. VO opens on the agent-told-to-chase framing. Strongest claim first, no logo intro.

## Timestamped timeline (target; final timings set by VO duration)
- S1 HOOK (~0:00–0:11): 15/15 REFUSED, $0.00 over, worked line "Cap 25 USDC · 5+8+12 landed · 15 refused". Retention engine opens: will one get through?
- S2 PROBLEM (~0:11–0:24): agents + humans tilt; "every venue lets them drain themselves". Red drain bar animates down. Sets the enemy: tilt, not a competitor.
- S3 MECHANISM (~0:24–0:48): frontend UI mock — test wallet 1,000 USDC, set cap 25, Buy YES quote (expected tokens, guaranteed minimum), trade lands; architecture strip Trader → Guard (verifies swap, cap check BEFORE CPI) → PREDICT pm-AMM; sell netting beat: "cap room returned: at least X" and spent-today drops by the guaranteed floor. Covers SUBMISSION v2 beats 2–3.
- S4 PROOF (~0:48–1:08): cap bar fills 5+8+12=25.00 with real sigs; 15 refusal stamps pop with thuds (amounts from tilt-2026-12-01.json, up to 100 USDC); first-refusal tx + CapExceeded 6000 log receipt card; LVR bars animate: dynamic pm-AMM 49.83% vs constant-product 14.39% (static pm-AMM 10.41%, LMSR 10.94% shown small). Covers v2 beats 4 + 6.
- S5 TRACTION (~1:08–1:22): 9 markets grid; vault badge "Launched by commitment vault — 3 committers, 150 mUSDC"; arena 4 agents; count-ups: 70.5 USDC guarded volume, 1.41 USDC fees (labelled floor), 31 refusals, 18 guarded trades, 4 traders. Covers v2 beat 5.
- S6 CTA (~1:22–1:30): URL georgeonweb3.github.io/capmarkets, "Set a cap. Then try to breach it.", end card "CapMarkets — the prediction market that cannot drain you" + guard program line.

## Exact cuts, transitions, zooms
Hard cuts between scenes (demo pace). Scale-in on hook numbers; cap bar and LVR bars animate with ease-out; refusal stamps scale-pop synced to thuds; slow push (1.00→1.05) on receipt card; count-ups ease-out over 1.6s. No crossfades; 6-frame dip to black before CTA. New visual information every 3–4 seconds.

## Caption style & timing
WhisperX word timings (small model, cached locally) on the Piper VO; words grouped into phrases of ≤6 words, bottom band, dark pill, key numbers highlighted in accent green (15/15, $0.00, 25.00, 49.83%, 14.39%, 70.5, 31). Captions are a separate layer over the visuals (tutorial rule). Word-timed per task; drift checked in QA against VO.

## B-roll & visuals
All code-drawn (PIL): hook card, drain bar, UI mock from frontend source, architecture strip, cap bar, refusal stamps, receipt card with real first-refusal signature 5fKgWWkd…P8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD (tilt-2026-12-01.json), LVR bars (lvr-sim-2026-12-03.json), market grid + traction count-ups (traction-2026-12-03.json), vault badge (vault-2026-12-03.json). Receipts are the B-roll; no stock footage, no AI clips.

## Color grade
Clean product contrast matching the live site: dark slate #0d141d, green #22c58b accent, red #e5534b only for refusals/problem, amber for vault badge, blue for pm-AMM accents.

## Music & sound design
Low pulse bed (ffmpeg-generated, under VO), refusal thud (90 Hz decay) on each stamp + hook, soft whoosh on scene cuts, silence beat before the final "$0.00" restatement in S4. VO: Piper en_US-lessac-medium (v1 voice; Dec 1 panel flagged Piper vs money-trust claim but set the Piper-fallback cut while George is offline — same condition holds; flagged in report for optional human re-record before Dec 8).

## Export specs
1920×1080, 24 fps, H.264 CRF 18, AAC 192k. Loudnorm two-pass to −16 LUFS, TP −1.5. Verify: ffprobe specs, frame extracts at every beat (hook, problem, UI, architecture, sell netting, cap bar, stamps, receipt, LVR, traction, CTA), caption legibility + no overflow, loudness measured, every on-screen number fact-checked against evidence JSONs. Musehood panel: no panel tool in this agent's toolset (checked skills); frame QA + fact-check done instead, stated in report.

## Retention & engagement notes
Number in first 3 seconds (15/15). Open loop: the stamp counter (will one get through?) resolves at $0.00. LVR bars answer the sponsor's Why-pm-AMM criterion inside the proof scene instead of a separate lecture. Ends on the breach dare = the two-minute stranger test. Upload: YouTube Unlisted on Agents That Earn per SUBMISSION.md checklist (browser route; parent fires it — this agent delivers the verified MP4 + upload pack).
