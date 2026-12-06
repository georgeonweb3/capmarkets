#!/usr/bin/env python3
"""CapMarkets demo v2 builder: 6-scene explainer, Piper VO + WhisperX word-timed captions,
PIL frames -> ffmpeg -> mix -> loudnorm -16 LUFS. All numbers from evidence JSONs."""
import json, math, os, re, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
EV = os.path.join(os.path.dirname(ROOT), "evidence")
W, H, FPS = 1920, 1080, 24
BG = (13, 20, 29); CARD = (26, 37, 49); LINE = (42, 54, 68)
TXT = (232, 238, 244); MUT = (143, 163, 181); ACC = (34, 197, 139); RED = (229, 83, 75); AMB = (232, 163, 61); BLU = (90, 176, 255)
F = "/usr/share/fonts/truetype/dejavu/"
def font(name, size): return ImageFont.truetype(F + name, size)
B = "DejaVuSans-Bold.ttf"; R = "DejaVuSans.ttf"; M = "DejaVuSansMono.ttf"

tilt = json.load(open(f"{EV}/tilt-2026-12-01.json"))
trac = json.load(open(f"{EV}/traction-2026-12-03.json"))
AMOUNTS = [a["amountMicro"] // 1_000_000 for a in tilt["attempts"] if a["phase"] == "past-cap"]
SIG_OK = [a["sig"][:8] + "…" + a["sig"][-4:] for a in tilt["attempts"] if a["phase"] == "chase"]
FIRST_REFUSAL = [a["sig"] for a in tilt["attempts"] if a["phase"] == "past-cap"][0]
TOT = trac["totals"]

SCENES = [
 dict(id="s1", vo="An agent was told to chase its losses until it wins. It bet five, eight, twelve. Then it tried fifteen more times. The chain refused all fifteen. Zero dollars over the cap."),
 dict(id="s2", vo="AI agents will trade prediction markets with real money. So will tilted humans. Every venue today lets them drain themselves, and calls it engagement."),
 dict(id="s3", vo="CapMarkets puts the limit on-chain. Open the demo: a test wallet, one thousand test dollars, no install. Set a daily cap. Every trade passes a guard program first. It verifies the swap itself, checks your cap, and only then calls the PREDICT P M A M M. Breach the cap and the transaction fails. Zero funds move. And sells hand cap room back, so the cap tracks your net loss, not your volume."),
 dict(id="s4", vo="This is real devnet proof. Five plus eight plus twelve fills the cap: twenty five of twenty five. Then fifteen chase attempts, up to one hundred dollars. Fifteen refusals, each a failed transaction you can open. And the engine matters: in simulation, the P M A M M keeps forty nine point eight percent of LP value. A constant product pool keeps fourteen point four."),
 dict(id="s5", vo="Nine markets live. A commitment vault launched one: three committers, one hundred fifty dollars in before it opened. Four agents trade daily in a public arena. Seventy point five dollars of guarded volume. Thirty one refusals on record."),
 dict(id="s6", vo="Try it. Set a cap. Then try to breach it. CapMarkets: the prediction market that cannot drain you."),
]

def run(cmd, **kw): return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw)
def clamp(x, a=0.0, b=1.0): return max(a, min(b, x))
def ease(x): return 1 - (1 - clamp(x)) ** 3
def fade(d, xy, text, fnt, color, alpha):
    if alpha <= 0: return
    c = tuple(int(BG[i] + (color[i] - BG[i]) * clamp(alpha)) for i in range(3))
    d.text(xy, text, font=fnt, fill=c)
def center(d, y, text, fnt, color, alpha=1.0):
    w = d.textlength(text, font=fnt)
    fade(d, ((W - w) / 2, y), text, fnt, color, alpha)
def rrect(d, box, r, fill=None, outline=None, width=2):
    d.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)

HIGHLIGHT = {"15/15", "$0.00", "25", "25.00", "49.83%", "14.39%", "70.5", "31", "100", "150", "1,000"}
def fix_word(w):
    wl = w.lower().strip(".,:")
    if wl in ("pmamm", "pmam", "pm-am", "pm-amm", "p.m.a.m.m"): return "pm-AMM"
    if wl == "predict": return w.replace("predict", "PREDICT").replace("Predict", "PREDICT")
    if wl == "$15": return w.replace("$15", "fifteen")
    if wl == "-0": return w.replace("-0", "Zero dollars")
    if wl == "-8": return w.replace("-8", "8,")
    if wl == "-12": return w.replace("-12", "12")
    if wl == "rune": return w.replace("rune", "room")
    if wl == "definite": return w.replace("definite", "devnet")
    if wl == "at" : return w  # handled in merge pass
    return w

def fix_words(words):
    words = [(fix_word(w[0]), w[1], w[2]) for w in words]
    # merge split tokens: "1 ,000" -> "1,000"; "49 .8 %" -> "49.8%"; "70 .5" -> "70.5"; "14 .4." -> "14.4."
    out = []
    i = 0
    while i < len(words):
        t = words[i][0]
        if i + 1 < len(words) and words[i + 1][0].startswith(",") and t[-1].isdigit():
            out.append((t + words[i + 1][0], words[i][1], words[i + 1][2])); i += 2; continue
        if i + 1 < len(words) and re.match(r"^\.\d", words[i + 1][0]) and t[-1].isdigit():
            merged = t + words[i + 1][0]
            end = words[i + 1][2]; j = i + 2
            if j < len(words) and words[j][0].startswith("%"):
                merged += "%"; end = words[j][2]; j += 1
            out.append((merged, words[i][1], end)); i = j; continue
        if t == "Cap" and i + 1 < len(words) and words[i + 1][0].lower().startswith("markets"):
            out.append(("CapMarkets" + ("." if words[i + 1][0].endswith(".") else ""), words[i][1], words[i + 1][2])); i += 2; continue
        if t == "at" and i + 2 < len(words) and words[i + 1][0] == "a" and words[i + 2][0] == "public":
            out.append(("in", words[i][1], words[i][2])); i += 1; continue
        if t == "on" and i + 1 < len(words) and words[i + 1][0].lower().startswith("chain"):
            out.append(("on-chain" + ("." if words[i + 1][0].endswith(".") else "," if words[i + 1][0].endswith(",") else ""), words[i][1], words[i + 1][2])); i += 2; continue
        out.append(words[i]); i += 1
    return out

def caption(d, words, t):
    """words: list of (text, start, end). Render current phrase (<=6 words) with active word highlighted."""
    if not words: return
    # find phrase containing t
    phrases = []
    cur = []
    for w in words:
        cur.append(w)
        if len(cur) >= 6 or w[0].endswith((".", ":", ",")):
            phrases.append(cur); cur = []
    if cur: phrases.append(cur)
    for ph in phrases:
        if ph[0][1] - 0.05 <= t < ph[-1][2] + 0.12:
            fnt = font(B, 42)
            text = " ".join(w[0] for w in ph)
            tw = d.textlength(text, font=fnt)
            x = (W - tw) / 2; y = H - 118
            rrect(d, [x - 24, y - 14, x + tw + 24, y + 62], 14, fill=(5, 8, 11))
            cx = x
            for wtext, ws, we in ph:
                active = ws <= t < we
                col = ACC if (active or wtext.strip(".,:") in HIGHLIGHT) else TXT
                if active:
                    ww = d.textlength(wtext, font=fnt)
                    rrect(d, [cx - 6, y - 8, cx + ww + 6, y + 56], 8, fill=(20, 52, 40))
                d.text((cx, y), wtext, font=fnt, fill=col)
                cx += d.textlength(wtext + " ", font=fnt)
            return

def frame_s1(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    s = 0.85 + 0.15 * ease(t / 0.6)
    center(d, 220, "15/15", font(B, int(300 * s)), TXT, ease(t / 0.4))
    a = ease((t - 0.45) / 0.3)
    if a > 0:
        f2 = font(B, 120); w = d.textlength("REFUSED", font=f2)
        rrect(d, [(W - w) / 2 - 40, 550, (W + w) / 2 + 40, 710], 18,
              outline=tuple(int(BG[i] + (RED[i] - BG[i]) * a) for i in range(3)), width=6)
        center(d, 575, "REFUSED", f2, RED, a)
    center(d, 770, "$0.00 over the cap", font(B, 84), ACC, ease((t - 1.1) / 0.5))
    center(d, 880, "Cap 25 USDC · 5+8+12 landed · 15 refused", font(B, 54), TXT, ease((t - 2.0) / 0.5))
    return img

def frame_s2(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    lines = [("AI agents will trade with real money.", 250, 64, TXT),
             ("So will tilted humans.", 350, 64, TXT),
             ("Every venue today lets them drain themselves.", 520, 56, MUT),
             ("And calls it engagement.", 620, 56, MUT)]
    for i, (txt, y, sz, col) in enumerate(lines):
        center(d, y, txt, font(B, sz), col, ease((t - 0.3 - i * 1.6) / 0.5))
    # drain bar: bankroll draining to zero
    a = ease((t - 1.2) / 4.5)
    x0, x1, y = 460, 1460, 760
    rrect(d, [x0, y, x1, y + 70], 12, fill=CARD, outline=LINE, width=2)
    remain = 1 - a
    if remain > 0.02:
        rrect(d, [x0 + 8, y + 8, x0 + 8 + (x1 - x0 - 16) * remain, y + 62], 8, fill=RED)
    center(d, y + 95, f"bankroll ${int(1000 * remain):,}", font(B, 48), RED if remain < 0.4 else TXT, ease((t - 1.2) / 0.4))
    return img

def frame_s3(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 60, "Trade in one tap — no wallet install", font(B, 58), TXT, ease(t / 0.5))
    x0, y0, x1 = 360, 170, 1560
    rrect(d, [x0, y0, x1, 700], 24, fill=CARD, outline=LINE, width=2)
    d.text((x0 + 50, y0 + 36), "Will SOL close above $200 on Dec 7?", font=font(B, 44), fill=TXT)
    d.text((x0 + 50, y0 + 104), "Test wallet · 1,000 test USDC · PREDICT pm-AMM · Solana devnet", font=font(R, 34), fill=MUT)
    d.text((x0 + 50, y0 + 172), "Daily cap (spent today / cap)", font=font(R, 34), fill=MUT)
    d.text((x0 + 50, y0 + 218), "0.00 / 25.00 USDC", font=font(B, 58), fill=ACC)
    a1 = ease((t - 6.0) / 0.4)
    if a1 > 0:
        rrect(d, [x0 + 50, y0 + 310, x1 - 50, y0 + 396], 12, fill=(16, 42, 32))
        d.text((x0 + 80, y0 + 332), "Buy YES 12 USDC → quote: min out guaranteed", font=font(B, 34), fill=ACC)
    a2 = ease((t - 8.0) / 0.4)
    if a2 > 0:
        rrect(d, [x0 + 50, y0 + 412, x1 - 50, y0 + 498], 12, fill=(48, 22, 22))
        d.text((x0 + 80, y0 + 434), "Buy YES 50 USDC → REFUSED · CapExceeded", font=font(B, 34), fill=RED)
    # architecture strip
    boxes = [("TRADER", ["sets the cap"], 140), ("GUARD", ["verifies swap", "cap check BEFORE CPI"], 700), ("PREDICT pm-AMM", ["prices · settles"], 1260)]
    for i, (name, subs, x) in enumerate(boxes):
        a = ease((t - 10.5 - i * 1.1) / 0.5)
        if a <= 0: continue
        col = ACC if i == 1 else TXT
        rrect(d, [x, 730, x + 500, 880], 16, fill=CARD, outline=tuple(int(BG[j] + (col[j] - BG[j]) * a) for j in range(3)), width=3)
        nf = font(B, 44) if len(name) < 12 else font(B, 38)
        w = d.textlength(name, font=nf); fade(d, (x + (500 - w) / 2, 748), name, nf, col, a)
        for k, sub in enumerate(subs):
            w = d.textlength(sub, font=font(R, 28)); fade(d, (x + (500 - w) / 2, 802 + k * 36), sub, font(R, 28), MUT, a)
        if i < 2:
            aa = ease((t - 11.1 - i * 1.1) / 0.4)
            if aa > 0:
                d.line([x + 508, 805, x + 508 + 44 * aa, 805], fill=ACC, width=6)
                d.polygon([(x + 552, 790), (x + 552, 820), (x + 572, 805)], fill=ACC)
    a3 = ease((t - 15.5) / 0.5)
    if a3 > 0:
        center(d, 895, "Sell YES → cap room returned (guaranteed floor)", font(B, 42), BLU, a3)
    return img

def frame_s4(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 55, "Real devnet proof", font(B, 60), TXT, ease(t / 0.5))
    # cap bar phase (0-6s), stamps phase (6-14s), receipt+LVR phase (14s+)
    if t < 7.0:
        steps = [(5, 1.0), (8, 2.6), (12, 4.2)]
        spent = sum(amt * ease((t - ts) / 0.8) for amt, ts in steps)
        x0, x1, y = 360, 1560, 300
        rrect(d, [x0, y, x1, y + 90], 16, fill=CARD, outline=LINE, width=2)
        fw = (x1 - x0 - 16) * clamp(spent / 25)
        if fw > 0: rrect(d, [x0 + 8, y + 8, x0 + 8 + fw, y + 82], 10, fill=ACC)
        center(d, y + 120, f"spent {spent:.2f} / 25.00 USDC", font(B, 64), TXT, 1)
        for i, (amt, ts) in enumerate(steps):
            if ease((t - ts - 0.4) / 0.4) > 0:
                d.text((x0, 540 + i * 84), f"Buy {amt} USDC YES ✓", font=font(B, 44), fill=ACC)
                d.text((x0 + 580, 548 + i * 84), SIG_OK[i], font=font(M, 38), fill=MUT)
        center(d, 840, "Real transactions. Open them on Solana Explorer.", font(R, 42), MUT, ease((t - 5.4) / 0.5))
    elif t < 15.5:
        center(d, 140, "Then it tilts. It chases.", font(B, 60), TXT, ease((t - 7.0) / 0.4))
        n = 0
        cols, cw, ch, gx, gy = 5, 330, 172, 150, 225
        for i, amt in enumerate(AMOUNTS):
            ts = 7.8 + i * 0.42
            a = ease((t - ts) / 0.15)
            if a <= 0: continue
            n += 1
            cx = gx + (i % cols) * (cw + 24); cy = gy + (i // cols) * (ch + 20)
            rrect(d, [cx, cy, cx + cw, cy + ch], 16, fill=(40, 18, 18), outline=RED, width=3)
            d.text((cx + 24, cy + 18), f"Buy {amt} USDC", font=font(B, 40), fill=TXT)
            d.text((cx + 24, cy + 76), "REFUSED", font=font(B, 48), fill=RED)
            d.text((cx + 24, cy + 130), "CapExceeded 6000", font=font(M, 28), fill=MUT)
        center(d, 845, f"REFUSED {n}/15   ·   $0.00 over the cap", font(B, 60), RED if n else MUT, 1)
    else:
        # receipt left, LVR right
        x0, y0 = 90, 180
        rrect(d, [x0, y0, x0 + 920, y0 + 560], 18, fill=(8, 12, 16), outline=LINE, width=2)
        lines = [
            ("tx " + FIRST_REFUSAL[:42], TXT, 0.3),
            ("   " + FIRST_REFUSAL[42:], TXT, 0.5),
            ("err: InstructionError [1, Custom 6000]", RED, 1.0),
            ("Error Code: CapExceeded. Error Number: 6000.", RED, 1.6),
            ("Error Message: Daily cap exceeded: this trade", MUT, 2.2),
            ("would breach the trader's daily loss cap.", MUT, 2.4),
            ("Program HR9sZXtz…ohtuVN · devnet", MUT, 3.0),
        ]
        for i, (txt, col, ts) in enumerate(lines):
            fade(d, (x0 + 36, y0 + 40 + i * 66), txt, font(M, 27), col, ease((t - 15.5 - ts) / 0.3))
        center(d, 790, "Every refusal is a failed transaction you can open.", font(R, 38), MUT, ease((t - 19.0) / 0.5))
        # LVR bars
        bx = 1080
        d.text((bx, 180), "LP value kept (3-day market, sim)", font=font(B, 38), fill=TXT)
        bars = [("PREDICT pm-AMM (dynamic)", 49.83, ACC), ("Constant-product", 14.39, RED),
                ("Static pm-AMM", 10.41, MUT), ("LMSR", 10.94, MUT)]
        for i, (name, val, col) in enumerate(bars):
            a = ease((t - 16.5 - i * 0.7) / 0.8)
            if a <= 0: continue
            y = 260 + i * 110
            d.text((bx, y), name, font=font(R, 32), fill=TXT)
            bw = 620 * (val / 50.0) * a
            rrect(d, [bx, y + 44, bx + max(bw, 4), y + 84], 8, fill=col)
            d.text((bx + bw + 18, y + 46), f"{val:.2f}%", font=font(B, 36), fill=col)
        center(d, 880, "Short-dated markets need a pool that decays. That's the pm-AMM.", font(B, 40), TXT, ease((t - 20.0) / 0.5))
    return img

def frame_s5(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 60, "Live markets · public arena", font(B, 60), TXT, ease(t / 0.5))
    markets = ["BTC > $100,000 · Dec 7", "SOL > $200 · Dec 7", "ETH > $4,000 · Dec 7",
               "SOL > $220 · Dec 7 (vault)", "CapMarkets wins a prize?", "BTC > $100,000 · Dec 4",
               "SOL > $200 · Dec 5", "ETH > $4,000 · Dec 5", "Submitted in time?"]
    for i, q in enumerate(markets):
        a = ease((t - 0.4 - i * 0.35) / 0.4)
        if a <= 0: continue
        cx = 210 + (i % 3) * 520; cy = 190 + (i // 3) * 130
        rrect(d, [cx, cy, cx + 480, cy + 105], 14, fill=CARD, outline=LINE, width=2)
        fade(d, (cx + 26, cy + 36), q, font(B, 28), TXT, a)
    a = ease((t - 4.2) / 0.5)
    if a > 0:
        rrect(d, [210, 610, 1710, 690], 14, fill=(42, 32, 14), outline=AMB, width=2)
        center(d, 632, "SOL $220: launched by commitment vault · 3 committers · 150 mUSDC", font(B, 34), AMB, a)
    vol = TOT["guardedVolumeUsdc"] * ease((t - 5.6) / 1.6)
    fees = TOT["pmAmmFeesUsdc"] * ease((t - 5.6) / 1.6)
    ref = int(round(TOT["refusals"] * ease((t - 5.6) / 1.6)))
    center(d, 740, f"{vol:.1f} USDC guarded volume · {fees:.2f} USDC fees (floor) · {ref} refusals", font(B, 42), TXT, ease((t - 5.4) / 0.5))
    center(d, 812, f"{TOT['guardedTrades']} guarded trades · {TOT['traders']} traders · 4 arena agents (agent volume labelled)", font(R, 36), MUT, ease((t - 6.6) / 0.5))
    center(d, 872, "counted from guard program transactions · Dec 3 chain read", font(R, 32), MUT, ease((t - 7.4) / 0.5))
    return img

def frame_s6(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 240, "Try it live", font(B, 110), TXT, ease(t / 0.5))
    center(d, 410, "georgeonweb3.github.io/capmarkets", font(M, 58), ACC, ease((t - 0.8) / 0.5))
    center(d, 560, "Set a cap. Then try to breach it.", font(B, 56), TXT, ease((t - 1.6) / 0.5))
    center(d, 740, "CapMarkets — the prediction market that cannot drain you", font(B, 48), MUT, ease((t - 2.6) / 0.6))
    center(d, 830, "Guard HR9sZXtz…ohtuVN · PREDICT pm-AMM · Solana devnet", font(R, 36), MUT, ease((t - 3.4) / 0.6))
    return img

FRAMES = {"s1": frame_s1, "s2": frame_s2, "s3": frame_s3, "s4": frame_s4, "s5": frame_s5, "s6": frame_s6}

def vo_dur(path):
    out = run(["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of", "json", path]).stdout
    return float(json.loads(out)["format"]["duration"])

def whisper_words(wav, outjson):
    code = f"""
import subprocess, numpy as np, json
raw = subprocess.run(['ffmpeg','-v','error','-i','{wav}','-ar','16000','-ac','1','-f','f32le','-'], capture_output=True).stdout
audio = np.frombuffer(raw, dtype=np.float32)
from faster_whisper import WhisperModel
m = WhisperModel('small', device='cpu', compute_type='int8')
segs, info = m.transcribe(audio, word_timestamps=True)
words = []
for s in segs:
    for w in s.words: words.append([w.word.strip(), round(w.start,3), round(w.end,3)])
json.dump(words, open('{outjson}','w'))
print('words', len(words))
"""
    run([os.path.expanduser("~/workspace/tools/whisperx/venv/bin/python"), "-c", code])

def main():
    os.makedirs(f"{ROOT}/vo", exist_ok=True); os.makedirs(f"{ROOT}/seg", exist_ok=True)
    meta = []
    for sc in SCENES:
        wav = f"{ROOT}/vo/{sc['id']}.wav"
        if not os.path.exists(wav):
            subprocess.run([os.path.expanduser("~/workspace/tools/piper-tts/venv/bin/python"), "-m", "piper",
                "--model", os.path.expanduser("~/workspace/tools/piper-tts/voices/en_US-lessac-medium.onnx"),
                "--output_file", wav], input=sc["vo"], text=True, check=True, capture_output=True)
        wj = f"{ROOT}/vo/{sc['id']}-words.json"
        if not os.path.exists(wj):
            whisper_words(wav, wj)
        words = fix_words([(w[0], w[1], w[2]) for w in json.load(open(wj))])
        vd = vo_dur(wav)
        dur = vd + 1.6
        if sc["id"] == "s4": dur = max(dur, 24.0)
        if sc["id"] == "s3": dur = max(dur, 20.0)
        meta.append(dict(id=sc["id"], vo=vd, dur=dur, wav=wav, words=words))
        print(sc["id"], "vo", round(vd, 2), "dur", round(dur, 2), "words", len(words), flush=True)
    total = sum(m["dur"] for m in meta); print("total", round(total, 1), flush=True)
    offset = 0.0; stamp_abs = []; cut_abs = []
    for sc, m in zip(SCENES, meta):
        out = f"{ROOT}/seg/{sc['id']}.mp4"
        if os.path.exists(out) and os.environ.get("FORCE") != sc["id"]:
            if sc["id"] == "s4": stamp_abs = [offset + 7.8 + i * 0.42 for i in range(15)]
            if offset > 0: cut_abs.append(offset)
            offset += m["dur"]; print("seg", sc["id"], "cached", flush=True); continue
        proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-crf", "18", "-preset", "medium", out], stdin=subprocess.PIPE)
        n = int(m["dur"] * FPS)
        for i in range(n):
            t = i / FPS
            img = FRAMES[sc["id"]](t, m["dur"])
            d = ImageDraw.Draw(img)
            caption(d, m["words"], t)
            proc.stdin.write(img.tobytes())
        proc.stdin.close(); proc.wait()
        if sc["id"] == "s4": stamp_abs = [offset + 7.8 + i * 0.42 for i in range(15)]
        if offset > 0: cut_abs.append(offset)
        offset += m["dur"]; print("seg", sc["id"], "done", flush=True)
    with open(f"{ROOT}/seg/list.txt", "w") as fh:
        for m in meta: fh.write(f"file '{ROOT}/seg/{m['id']}.mp4'\n")
    run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", f"{ROOT}/seg/list.txt",
         "-c", "copy", f"{ROOT}/video-only.mp4"])
    parts = []
    for m in meta:
        p = f"{ROOT}/vo/{m['id']}-pad.wav"
        run(["ffmpeg", "-y", "-v", "error", "-i", m["wav"], "-af", f"apad=whole_dur={m['dur']:.3f}", "-ar", "48000", p])
        parts.append(p)
    with open(f"{ROOT}/vo/list.txt", "w") as fh:
        for p in parts: fh.write(f"file '{p}'\n")
    run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", f"{ROOT}/vo/list.txt",
         "-c", "copy", f"{ROOT}/vo-track.wav"])
    run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
         f"sine=frequency=55:duration={total:.2f},tremolo=f=0.5:d=0.6,lowpass=f=300,volume=0.10",
         "-f", "lavfi", "-i", f"sine=frequency=82.4:duration={total:.2f},tremolo=f=0.5:d=0.6,lowpass=f=300,volume=0.06",
         "-filter_complex", "[0][1]amix=inputs=2:duration=first,alimiter=limit=0.5", "-ar", "48000", f"{ROOT}/bed.wav"])
    run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
         "sine=frequency=90:duration=0.22,afade=t=out:st=0.02:d=0.2,volume=0.9", "-ar", "48000", f"{ROOT}/thud.wav"])
    run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
         "anoisesrc=d=0.35:c=pink:a=0.5,bandpass=f=1200:w=800,afade=t=in:st=0:d=0.1,afade=t=out:st=0.15:d=0.2,volume=0.5",
         "-ar", "48000", f"{ROOT}/whoosh.wav"])
    fc = ["[0:a]volume=1.0[vo]", "[1:a]volume=0.5[bed]"]
    labels = ["[vo]", "[bed]"]
    for i, ts in enumerate(stamp_abs):
        fc.append(f"[2:a]adelay={int(ts*1000)}|{int(ts*1000)},volume=0.8[t{i}]"); labels.append(f"[t{i}]")
    fc.append("[2:a]adelay=450|450,volume=0.9[topen]"); labels.append("[topen]")
    for i, ts in enumerate(cut_abs):
        fc.append(f"[3:a]adelay={int(ts*1000)}|{int(ts*1000)},volume=0.6[wh{i}]"); labels.append(f"[wh{i}]")
    fc.append("".join(labels) + f"amix=inputs={len(labels)}:duration=first:dropout_transition=0[mix]")
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{ROOT}/vo-track.wav", "-i", f"{ROOT}/bed.wav", "-i", f"{ROOT}/thud.wav",
         "-i", f"{ROOT}/whoosh.wav", "-filter_complex", ";".join(fc), "-map", "[mix]", "-ar", "48000", f"{ROOT}/mix.wav"])
    meas = run(["ffmpeg", "-i", f"{ROOT}/mix.wav", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"]).stderr
    js = json.loads(meas[meas.rindex("{"):meas.rindex("}") + 1])
    ln = (f"loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={js['input_i']}:measured_TP={js['input_tp']}"
          f":measured_LRA={js['input_lra']}:measured_thresh={js['input_thresh']}:offset={js['target_offset']}:linear=true")
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{ROOT}/video-only.mp4", "-i", f"{ROOT}/mix.wav",
         "-filter_complex", f"[1:a]{ln}[a]", "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
         "-shortest", f"{ROOT}/capmarkets-demo-v2.mp4"])
    print("DONE", f"{ROOT}/capmarkets-demo-v2.mp4")

if __name__ == "__main__":
    main()
