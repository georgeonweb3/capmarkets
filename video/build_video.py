#!/usr/bin/env python3
"""CapMarkets demo video builder: PIL frames -> ffmpeg segments -> mix -> loudnorm -16 LUFS."""
import json, math, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
W, H, FPS = 1920, 1080, 24
BG = (11, 15, 20); CARD = (19, 26, 34); LINE = (42, 54, 68)
TXT = (230, 237, 243); MUT = (139, 154, 167); ACC = (34, 197, 139); RED = (248, 113, 113); AMB = (251, 191, 36)
F = "/usr/share/fonts/truetype/dejavu/"
def font(name, size): return ImageFont.truetype(F + name, size)
B = "DejaVuSans-Bold.ttf"; R = "DejaVuSans.ttf"; M = "DejaVuSansMono.ttf"

SCENES = [
 dict(id="s1", vo="This agent tried to bet past its limit fifteen times. The chain said no, fifteen times. Cap: twenty five U S D C. Twelve landed. Fifty refused.",
      caps=[("This agent tried to bet past its limit",0),("fifteen times.",0),("The chain said no, fifteen times.",1),("Cap 25 USDC. 12 landed. 50 refused.",2)]),
 dict(id="s2", vo="Every prediction market lets you drain yourself. Chasing losses is how traders blow up. Tilt is the number one killer.",
      caps=[("Every prediction market lets you drain yourself.",0),("Chasing losses is how traders blow up.",1),("Tilt is the number one killer.",2)]),
 dict(id="s3", vo="CapMarkets flips it, on Solana. You set a daily loss cap. An on-chain guard checks every trade before it reaches the market. Breach the cap, and the trade is refused. Zero funds move.",
      caps=[("CapMarkets flips it, on Solana.",0),("You set a daily loss cap.",1),("An on-chain guard checks every trade",2),("before it reaches the market.",2),("Breach the cap, the trade is refused.",3),("Zero funds move.",4)]),
 dict(id="s4", vo="The guard verifies the swap itself, so a lying client cannot bypass the cap. The guard checks the cap before the C P I into the PREDICT P M A M M. Deterministic code owns the decision. The P M A M M prices and settles every trade.",
      caps=[("The guard verifies the swap itself.",0),("A lying client cannot bypass the cap.",1),("Guard checks cap BEFORE CPI into PREDICT pm-AMM.",2),("Deterministic code owns the decision.",3),("The pm-AMM prices and settles every trade.",4)]),
 dict(id="s5", vo="Live on Solana devnet. The agent buys five, then eight, then twelve. Spent: twenty five of twenty five. These are real transactions.",
      caps=[("Live on Solana devnet.",0),("The agent buys 5, then 8, then 12.",1),("Spent: 25.00 of 25.",2),("These are real transactions.",3)]),
 dict(id="s5b", vo="These are real receipts, read from the chain. The refusal transaction and its Cap Exceeded log. Live prices, captured from devnet.",
      caps=[("Real receipts, read from the chain.",0),("The refusal transaction, its CapExceeded log.",1),("Live prices, captured from devnet.",2)]),
 dict(id="s6", vo="Then it tilts. It chases. One, two, five, ten, twenty five, fifty, a hundred. Fifteen attempts. Fifteen refusals. Zero dollars over the cap.",
      caps=[("Then it tilts. It chases.",0),("1, 2, 5, 10, 25, 50, 100...",1),("Fifteen attempts. Fifteen refusals.",2),("Zero dollars over the cap.",3)]),
 dict(id="s7", vo="Four live markets. Fifty nine U S D C of guarded volume. Real fees on the PREDICT P M A M M. Markets resolve and winners claim, on-chain.",
      caps=[("Four live markets.",0),("59 USDC of guarded volume.",1),("Real fees on the PREDICT pm-AMM.",2),("Markets resolve, winners claim, on-chain.",3)]),
 dict(id="s8", vo="Try it live. Set a cap. Then try to breach it. CapMarkets: the market that cannot drain you.",
      caps=[("Try it live.",0),("Set a cap. Then try to breach it.",1),("CapMarkets: the market that cannot drain you.",2)]),
]
AMOUNTS = [1,2,5,10,25,3,7,15,50,4,6,9,20,30,100]
SIGS = ["5CBikBCU…ZrU2U","2S7vgPnr…Ssgh","NwUeXY9q…f3C7m"]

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
def caption(d, text, alpha):
    if alpha <= 0: return
    fnt = font(B, 44); w = d.textlength(text, font=fnt)
    x = (W - w) / 2
    rrect(d, [x - 26, H - 132, x + w + 26, H - 58], 14, fill=(5, 8, 11))
    fade(d, (x, H - 118), text, fnt, TXT, alpha)

def cap_at(sc, t, dur):
    # word-share bounds: split VO duration by caption word counts
    caps = sc["caps"]; words = [len(c[0].split()) for c in caps]; tot = sum(words)
    acc = 0.0
    for i, (text, _) in enumerate(caps):
        share = words[i] / tot; start = acc * dur; end = (acc + share) * dur; acc += share
        if start <= t < end:
            a = min(clamp((t - start) / 0.25), clamp((end - t) / 0.25))
            return text, a
    return None, 0

def frame_s1(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    s = 0.85 + 0.15 * ease(t / 0.6)
    f1 = font(B, int(300 * s)); center(d, 230, "15/15", f1, TXT, ease(t / 0.4))
    a = ease((t - 0.45) / 0.3)
    f2 = font(B, 120); w = d.textlength("REFUSED", font=f2)
    if a > 0:
        box = [(W - w) / 2 - 40, 560, (W + w) / 2 + 40, 720]
        rrect(d, box, 18, outline=tuple(int(BG[i] + (RED[i] - BG[i]) * a) for i in range(3)), width=6)
        center(d, 585, "REFUSED", f2, RED, a)
    center(d, 780, "$0.00 over the cap", font(B, 84), ACC, ease((t - 1.1) / 0.5))
    center(d, 885, "Cap 25 USDC · 12 landed · 50 refused", font(B, 54), TXT, ease((t - 2.0) / 0.5))
    return img

def frame_s2(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    lines = [("Every prediction market", 300), ("lets you drain yourself.", 410),
             ("Chasing losses is how traders blow up.", 590), ("Tilt is the number one killer.", 700)]
    for i, (txt, y) in enumerate(lines):
        a = ease((t - 0.3 - i * 1.4) / 0.5)
        center(d, y, txt, font(B, 72 if i < 2 else 56), TXT if i < 2 else MUT, a)
    a = ease((t - 0.8) / 0.5)
    if a > 0: d.rectangle([W/2 - 320, 520, W/2 - 320 + 640 * a, 528], fill=RED)
    return img

def frame_s3(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 90, "CapMarkets: the market that cannot drain you", font(B, 56), TXT, ease(t / 0.5))
    x0, y0, x1 = 460, 230, 1460
    rrect(d, [x0, y0, x1, 830], 24, fill=CARD, outline=LINE, width=2)
    d.text((x0 + 50, y0 + 40), "Will SOL close above $200 on Dec 5?", font=font(B, 44), fill=TXT)
    d.text((x0 + 50, y0 + 115), "YES 54% · NO 46% · PREDICT pm-AMM · Solana devnet", font=font(R, 36), fill=MUT)
    d.text((x0 + 50, y0 + 195), "Your daily loss cap", font=font(R, 36), fill=MUT)
    d.text((x0 + 50, y0 + 245), "25.00 USDC", font=font(B, 64), fill=ACC)
    a1 = ease((t - 2.2) / 0.4)
    if a1 > 0:
        rrect(d, [x0 + 50, y0 + 350, x1 - 50, y0 + 430], 12, fill=(16, 42, 32))
        d.text((x0 + 80, y0 + 368), "Buy 12 USDC YES  ✓  landed", font=font(B, 40), fill=ACC)
    a2 = ease((t - 4.2) / 0.3)
    if a2 > 0:
        rrect(d, [x0 + 50, y0 + 450, x1 - 50, y0 + 530], 12, fill=(48, 22, 22))
        d.text((x0 + 80, y0 + 468), "Buy 50 USDC YES  ✗  REFUSED · CapExceeded", font=font(B, 40), fill=RED)
    center(d, 880, "Breach the cap, the trade is refused. Zero funds move.", font(B, 48), TXT, ease((t - 4.6) / 0.5))
    return img

def frame_s4(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 100, "How it works", font(B, 64), TXT, ease(t / 0.5))
    boxes = [("TRADER", "human or AI agent\nsets the cap", 140), ("GUARD", "verifies the swap\nchecks cap BEFORE CPI", 700), ("PREDICT pm-AMM", "prices · settles\npays winners", 1260)]
    for i, (name, sub, x) in enumerate(boxes):
        a = ease((t - 0.4 - i * 1.2) / 0.5)
        if a <= 0: continue
        col = ACC if i == 1 else TXT
        rrect(d, [x, 330, x + 500, 620], 20, fill=CARD, outline=tuple(int(BG[j] + (col[j] - BG[j]) * a) for j in range(3)), width=3)
        nf = font(B, 64) if len(name) < 12 else font(B, 46)
        w = d.textlength(name, font=nf); fade(d, (x + (500 - w) / 2, 390), name, nf, col, a)
        for k, ln in enumerate(sub.split("\n")):
            w = d.textlength(ln, font=font(R, 36)); fade(d, (x + (500 - w) / 2, 480 + k * 50), ln, font(R, 36), MUT, a)
        if i < 2:
            ax = x + 500; aa = ease((t - 1.0 - i * 1.2) / 0.4)
            if aa > 0:
                d.line([ax + 8, 475, ax + 8 + 44 * aa, 475], fill=ACC, width=6)
                d.polygon([(ax + 52, 460), (ax + 52, 490), (ax + 72, 475)], fill=ACC)
    center(d, 720, "Deterministic code owns the decision.", font(B, 56), TXT, ease((t - 4.4) / 0.5))
    center(d, 800, "A lying client cannot bypass the cap.", font(R, 44), MUT, ease((t - 5.2) / 0.5))
    return img

def frame_s5(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 110, "Live proof: the agent trades under its cap", font(B, 58), TXT, ease(t / 0.5))
    steps = [(5, 1.2), (8, 3.0), (12, 4.8)]
    spent = 0.0
    for amt, ts in steps:
        spent += amt * ease((t - ts) / 0.8)
    x0, x1, y = 360, 1560, 420
    rrect(d, [x0, y, x1, y + 90], 16, fill=CARD, outline=LINE, width=2)
    fw = (x1 - x0 - 16) * clamp(spent / 25)
    if fw > 0: rrect(d, [x0 + 8, y + 8, x0 + 8 + fw, y + 82], 10, fill=ACC)
    center(d, y + 120, f"spent {spent:.2f} / 25.00 USDC", font(B, 64), TXT, 1)
    for i, (amt, ts) in enumerate(steps):
        a = ease((t - ts - 0.4) / 0.4)
        if a > 0:
            d.text((x0, 640 + i * 80), f"Buy {amt} USDC YES ✓", font=font(B, 42), fill=ACC)
            d.text((x0 + 560, 648 + i * 80), SIGS[i], font=font(M, 36), fill=MUT)
    center(d, 885, "Real devnet transactions. Open them.", font(R, 42), MUT, ease((t - 6.2) / 0.5))
    return img

def frame_s5b(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 80, "Real receipts, read from chain", font(B, 58), TXT, ease(t / 0.5))
    x0, y0, x1 = 210, 210, 1710
    rrect(d, [x0, y0, x1, 760], 20, fill=(8, 12, 16), outline=LINE, width=2)
    lines = [
        ("tx 5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88", TXT, 0.4),
        ("   A8cxyA3cLgLb9v4aBTToe3pPDGD", TXT, 0.6),
        ("err: InstructionError [1, Custom 6000]", RED, 1.2),
        ("Program log: AnchorError thrown in src/lib.rs:117.", MUT, 1.8),
        ("Error Code: CapExceeded. Error Number: 6000.", RED, 2.2),
        ("Error Message: Daily cap exceeded: this trade would breach", MUT, 2.6),
        ("the trader's daily loss cap.", MUT, 2.8),
        ("Program HR9sZXtz… consumed 7851 of 999850 compute units", MUT, 3.4),
    ]
    for i, (txt, col, ts) in enumerate(lines):
        fade(d, (x0 + 40, y0 + 40 + i * 62), txt, font(M, 34), col, ease((t - ts) / 0.3))
    center(d, 810, "SOL market YES 54.0% · BTC 50.5% · ETH 49.6%", font(B, 46), ACC, ease((t - 4.2) / 0.5))
    center(d, 880, "live prices captured Dec 1, 12:52 UTC · explorer.solana.com ?cluster=devnet", font(R, 36), MUT, ease((t - 4.8) / 0.5))
    return img

STAMP_TIMES = []
def frame_s6(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 70, "Then it tilts. It chases.", font(B, 60), TXT, ease(t / 0.5))
    center(d, 152, "15 tilt test refusals · 26 total devnet refusals", font(R, 34), MUT, ease((t - 0.3) / 0.5))
    n = 0
    cols, cw, ch, gx, gy = 5, 330, 190, 150, 210
    for i, amt in enumerate(AMOUNTS):
        ts = 1.6 + i * 0.85
        a = ease((t - ts) / 0.18)
        if a <= 0: continue
        n += 1
        cx = gx + (i % cols) * (cw + 24); cy = gy + (i // cols) * (ch + 24)
        pop = 1 + 0.08 * (1 - a)
        rrect(d, [cx, cy, cx + cw, cy + ch], 16, fill=(40, 18, 18), outline=RED, width=3)
        d.text((cx + 24, cy + 22), f"Buy {amt} USDC", font=font(B, 40), fill=TXT)
        d.text((cx + 24, cy + 84), "REFUSED", font=font(B, 48), fill=RED)
        d.text((cx + 24, cy + 142), "CapExceeded", font=font(M, 30), fill=MUT)
    center(d, 850, f"REFUSED {n}/15   ·   $0.00 over the cap", font(B, 64), RED if n else MUT, 1)
    return img

def frame_s7(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 90, "Live markets · devnet snapshot", font(B, 60), TXT, ease(t / 0.5))
    markets = [("Will BTC close above $100,000 on Dec 4?", "YES 50.5%"), ("Will SOL close above $200 on Dec 5?", "YES 54.0%"),
               ("Will ETH close above $4,000 on Dec 5?", "YES 49.6%"), ("Will CapMarkets submit before the deadline?", "YES 51.2%")]
    for i, (q, p) in enumerate(markets):
        a = ease((t - 0.4 - i * 0.7) / 0.4)
        if a <= 0: continue
        y = 220 + i * 130
        rrect(d, [300, y, 1620, y + 105], 14, fill=CARD, outline=LINE, width=2)
        fade(d, (340, y + 30), q, font(B, 38), TXT, a)
        pw = d.textlength(p, font=font(B, 38)); fade(d, (1620 - pw - 40, y + 30), p, font(B, 38), ACC, a)
    vol = 59.0 * ease((t - 3.6) / 1.6); fees = 1.18 * ease((t - 3.6) / 1.6)
    center(d, 800, f"{vol:.1f} USDC guarded volume · {fees:.2f} USDC pm-AMM fees · 26 refusals", font(B, 46), TXT, ease((t - 3.4) / 0.5))
    center(d, 880, "prices captured Dec 1, 12:52 UTC · counted from guard program transactions", font(R, 36), MUT, ease((t - 5.0) / 0.5))
    return img

def frame_s8(t, dur):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    center(d, 260, "Try it live", font(B, 110), TXT, ease(t / 0.5))
    center(d, 430, "georgeonweb3.github.io/capmarkets", font(M, 58), ACC, ease((t - 0.8) / 0.5))
    center(d, 580, "Set a cap. Then try to breach it.", font(B, 56), TXT, ease((t - 1.6) / 0.5))
    center(d, 760, "CapMarkets: the market that cannot drain you.", font(B, 52), MUT, ease((t - 2.6) / 0.6))
    return img

FRAMES = {"s1": frame_s1, "s2": frame_s2, "s3": frame_s3, "s4": frame_s4, "s5": frame_s5, "s5b": frame_s5b, "s6": frame_s6, "s7": frame_s7, "s8": frame_s8}

def vo_dur(path):
    out = run(["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of", "json", path]).stdout
    return float(json.loads(out)["format"]["duration"])

def main():
    os.makedirs(f"{ROOT}/vo", exist_ok=True); os.makedirs(f"{ROOT}/seg", exist_ok=True)
    meta = []
    for sc in SCENES:
        mp3 = f"{ROOT}/vo/{sc['id']}.wav"
        if not os.path.exists(mp3):
            subprocess.run(["python3", "-m", "piper", "--model",
                os.path.expanduser("~/workspace/tools/piper-tts/voices/en_US-lessac-medium.onnx"),
                "--output_file", mp3], input=sc["vo"], text=True, check=True, capture_output=True)
        vd = vo_dur(mp3)
        dur = vd + 1.4
        if sc["id"] == "s6": dur = max(dur, 1.6 + 15 * 0.85 + 2.2)
        if sc["id"] == "s5": dur = max(dur, 8.0)
        if sc["id"] == "s5b": dur = max(dur, 9.5)
        if sc["id"] == "s3": dur = max(dur, 7.5)
        if sc["id"] == "s4": dur = max(dur, 8.5)
        meta.append(dict(id=sc["id"], vo=vd, dur=dur, mp3=mp3))
        print(sc["id"], "vo", round(vd, 2), "dur", round(dur, 2))
    total = sum(m["dur"] for m in meta); print("total", round(total, 1))
    # render segments
    offset = 0.0; stamp_abs = []
    for sc, m in zip(SCENES, meta):
        out = f"{ROOT}/seg/{sc['id']}.mp4"
        proc = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-crf", "18", "-preset", "medium", out], stdin=subprocess.PIPE)
        n = int(m["dur"] * FPS)
        for i in range(n):
            t = i / FPS
            img = FRAMES[sc["id"]](t, m["dur"])
            d = ImageDraw.Draw(img)
            text, a = cap_at(sc, t, m["vo"])
            if text: caption(d, text, a)
            proc.stdin.write(img.tobytes())
        proc.stdin.close(); proc.wait()
        if sc["id"] == "s6": stamp_abs = [offset + 1.6 + i * 0.85 for i in range(15)]
        offset += m["dur"]; print("seg", sc["id"], "done")
    # concat video
    with open(f"{ROOT}/seg/list.txt", "w") as fh:
        for m in meta: fh.write(f"file '{ROOT}/seg/{m['id']}.mp4'\n")
    run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", f"{ROOT}/seg/list.txt",
         "-c", "copy", f"{ROOT}/video-only.mp4"])
    # VO track: pad each to scene dur, concat
    parts = []
    for m in meta:
        p = f"{ROOT}/vo/{m['id']}-pad.wav"
        run(["ffmpeg", "-y", "-v", "error", "-i", m["mp3"], "-af", f"apad=whole_dur={m['dur']:.3f}", "-ar", "48000", p])
        parts.append(p)
    with open(f"{ROOT}/vo/list.txt", "w") as fh:
        for p in parts: fh.write(f"file '{p}'\n")
    run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", f"{ROOT}/vo/list.txt",
         "-c", "copy", f"{ROOT}/vo-track.wav"])
    # bed + thuds
    run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
         f"sine=frequency=55:duration={total:.2f},tremolo=f=0.5:d=0.6,lowpass=f=300,volume=0.10",
         "-f", "lavfi", "-i", f"sine=frequency=82.4:duration={total:.2f},tremolo=f=0.5:d=0.6,lowpass=f=300,volume=0.06",
         "-filter_complex", "[0][1]amix=inputs=2:duration=first,alimiter=limit=0.5", "-ar", "48000", f"{ROOT}/bed.wav"])
    run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
         "sine=frequency=90:duration=0.22,afade=t=out:st=0.02:d=0.2,volume=0.9", "-ar", "48000", f"{ROOT}/thud.wav"])
    fc = ["[0:a]volume=1.0[vo]", "[1:a]volume=0.5[bed]"]
    labels = ["[vo]", "[bed]"]
    for i, ts in enumerate(stamp_abs):
        fc.append(f"[2:a]adelay={int(ts*1000)}|{int(ts*1000)},volume=0.8[t{i}]"); labels.append(f"[t{i}]")
    fc.append(f"[2:a]adelay=450|450,volume=0.9[topen]"); labels.append("[topen]")
    fc.append("".join(labels) + f"amix=inputs={len(labels)}:duration=first:dropout_transition=0[mix]")
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{ROOT}/vo-track.wav", "-i", f"{ROOT}/bed.wav", "-i", f"{ROOT}/thud.wav",
         "-filter_complex", ";".join(fc), "-map", "[mix]", "-ar", "48000", f"{ROOT}/mix.wav"])
    # loudnorm two-pass to -16 LUFS
    meas = run(["ffmpeg", "-i", f"{ROOT}/mix.wav", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"]).stderr
    js = json.loads(meas[meas.rindex("{"):meas.rindex("}") + 1])
    ln = (f"loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={js['input_i']}:measured_TP={js['input_tp']}"
          f":measured_LRA={js['input_lra']}:measured_thresh={js['input_thresh']}:offset={js['target_offset']}:linear=true")
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{ROOT}/video-only.mp4", "-i", f"{ROOT}/mix.wav",
         "-filter_complex", f"[1:a]{ln}[a]", "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
         "-shortest", f"{ROOT}/capmarkets-demo.mp4"])
    print("DONE", f"{ROOT}/capmarkets-demo.mp4")

if __name__ == "__main__":
    main()
