# CapMarkets demo video — edit plan (Dec 1, 2026)

## Diagnosis
- Type: hackathon product demo. Platform: YouTube (Unlisted, linked from submission) + judges clicking from hackathons.solana.com.
- Audience: Solana Foundation judges + PREDICT sponsor judges. They skim. Proof must land in the first 10 seconds.
- Desired emotion: "this is real, and the refusal is the product." Confidence, not hype.
- Length: ~2:10 (under the 3-min demo norm). Key message: the chain refuses the trade that would breach your cap, proven 15/15 with $0.00 over.

## Style framework
Ad/product demo: punchy, text-heavy, proof early. Dark product UI matching the live site (#0b0f14 bg, #22c58b accent). Receipt cards with real signatures. Animated cap bar and refusal counter (motion where it proves something), slow zooms on text cards, hard cuts on refusals. No stock footage, no logo intro.

## Hook (0:00–0:06)
Big "15/15 REFUSED" + "$0.00 over the cap". VO: "This agent tried to bet past its limit fifteen times. The chain said no, fifteen times."

## Timestamped timeline
- 0:00–0:06 HOOK: 15/15 + $0.00, scale-in, refusal thud.
- 0:06–0:18 PROBLEM: "Every prediction market lets you drain yourself." Tilt/chasing framing, red accents.
- 0:18–0:36 PRODUCT: cap UI mock: set cap 25 → trade → guard check → refused. "You set a daily loss cap. The chain refuses the trade that would breach it."
- 0:36–0:56 HOW: architecture draw-in: Trader → Guard (verify swap, cap check BEFORE CPI) → pm-AMM (prices, settles). "Deterministic code owns the decision. A lying client cannot bypass the cap."
- 0:56–1:18 LIVE PROOF: cap bar fills 5 + 8 + 12 = 25.00, real sigs tick in. "These are real devnet transactions."
- 1:18–1:46 TILT: refusal counter stamps 1..15 REFUSED, amounts escalate to 100 USDC, "$0.00 over the cap" holds. Thud per stamp.
- 1:46–2:04 MARKETS + TRACTION: 4 live markets with prices, volume/fees count-up, resolve + claim proof line.
- 2:04–2:14 CLOSE: URL + "Set a cap. Then try to breach it." Tagline lands last.

## Cuts, transitions, zooms
Hard cuts between scenes (demo pace). Zoom-in (1.00→1.06) on text cards. Cap bar animates per trade. Refusal stamps scale-pop with thud. No crossfades except 6-frame dip at scene 6→7.

## Captions
Phrase-timed to VO (word-share bounds), bottom band, key numbers highlighted in accent green (15/15, $0.00, 25). Short phrases, never paragraphs.

## B-roll / visuals
All code-drawn (PIL): product UI cards, architecture boxes, cap bar, refusal stamps, market cards, receipt lines with truncated real signatures + explorer framing. No AI images needed; receipts are the B-roll.

## Color grade
Clean product contrast: dark slate bg, green accent, red only for refusals/problem. Matches the live site so video and demo feel like one product.

## Music & sound
Low pulse bed (generated, -28 dB under VO), refusal thud (90 Hz decay) on each stamp, soft whoosh on scene cuts, silence beat before the final "$0.00" line. VO: edge-tts en-US-AndrewNeural, measured per scene.

## Export
1920×1080, 24 fps, H.264, AAC. Loudnorm two-pass to -16 LUFS, TP -1.5. Verify: ffprobe, frames at hook/proof/tilt/close, caption legibility, audio present. Musehood panel before upload where it can run; upload Unlisted to Agents That Earn (George offline, submission chain authorized; Unlisted is reversible and flagged in the report).

## Retention notes
Number in first 3 seconds. New visual information every 3–4 seconds. The tilt counter is the retention engine (open loop: will one get through?). Ends on the URL + breach dare, which is also the two-minute stranger test.
