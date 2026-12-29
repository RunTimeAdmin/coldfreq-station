"""Make the speech chip voice from a buzz, a hiss and four filters, in the style of the 1980s chips. No chip data is used.

Usage: python tools/make-chip-voice.py public/voice/chip
"""
import sys, wave
import numpy as np
R = 12000
# sound: (F1, F2, F3, buzz, hiss, hiss centre, hiss width, ms). Formants are textbook averages for a man's voice.
P = {"IY": (280, 2250, 2950), "IH": (400, 1950, 2550), "EH": (540, 1800, 2480), "AA": (730, 1100, 2440), "AO": (570, 850, 2410), "UW": (320, 950, 2240), "UH": (450, 1050, 2240),
     "AE": (660, 1720, 2410), "AH": (630, 1200, 2390), "ER": (480, 1300, 1650), "EY": (450, 2000, 2550), "OW": (480, 900, 2300)}
P = {k: (*v, 1, 0, 3000, 1000, 110) for k, v in P.items()} | {
    "W": (300, 650, 2200, .7, 0, 3000, 1000, 70), "Y": (270, 2150, 2950, .7, 0, 3000, 1000, 60), "R": (330, 1100, 1450, .75, 0, 3000, 1000, 80), "L": (360, 1100, 2700, .7, 0, 3000, 1000, 70),
    "M": (270, 1000, 2200, .4, 0, 3000, 1000, 85), "N": (270, 1500, 2500, .4, 0, 3000, 1000, 90), "V": (250, 1100, 2100, .4, .12, 3500, 3000, 65), "DH": (280, 1350, 2500, .4, .1, 3500, 3000, 50),
    "Z": (260, 1500, 2500, .35, .4, 4300, 900, 95), "S": (300, 1600, 2500, 0, .75, 4300, 900, 125), "SH": (300, 1800, 2500, 0, .8, 2700, 800, 120), "F": (300, 1100, 2100, 0, .28, 3500, 3500, 110),
    "TH": (300, 1400, 2500, 0, .25, 4000, 3000, 100), "JH": (280, 1900, 2500, .2, .7, 2700, 900, 80),
    "_": (400, 1500, 2500, 0, 0, 3000, 1000, 50), "T": (350, 1750, 2600, 0, .7, 3900, 1500, 28), "K": (350, 1900, 2500, 0, 1.6, 2300, 400, 30), "KO": (450, 1100, 2300, 0, 1.6, 1500, 350, 30), "HO": (480, 950, 2300, .1, .35, 1100, 500, 30), "HI": (300, 2200, 2900, .1, .3, 2900, 800, 30), "B": (250, 900, 2200, .5, .15, 900, 900, 25), "D": (280, 1700, 2600, .4, .4, 3600, 1500, 25)}
WORDS = {"0": "Z:110 IH:60 IY:60 R:90 OW:150 UH:90", "1": "W:90 AH:170 N:150", "2": "_:20 T:50 HI:25 UW:110 UW:150", "3": "TH:120 R:80 IY:230", "4": "F:130 AO:190 ER:60 R:130", "5": "F:120 AA:140 IH:70 IY:50 V:110",
         "6": "S:140 IH:110 _:60 K:35 S:150", "7": "S:130 EH:120 V:70 EH:70 N:130", "8": "EY:110 IY:110 _:70 T:50", "9": "N:110 AA:150 IH:70 IY:50 N:130",
         "end": "EH:200 N:130 _:20 D:45 _:20", "break": "_:20 B:45 R:85 EY:110 IY:90 _:60 K:50",
         "intro": "DH:50 IH:80 S:110 _:20 IH:80 Z:100 _:40 _:40 KO:30 HO:80 OW:130 L:80 D:30 D:20 F:90 R:65 IY:120 _:60 K:35 HI:60 _:110 "
                  "DH:50 AH:60 N:75 EH:100 _:45 K:30 S:75 _:35 T:30 M:75 EH:100 S:100 IH:65 _:20 JH:80 M:75 EY:80 IY:65 B:25 IY:100 F:85 AO:90 R:70 Y:55 UW:170",
         "preamble": "_:40 KO:30 HO:80 OW:130 L:80 D:30 D:20 F:90 R:65 IY:120 _:60 K:35 HI:60 _:110 KO:30 HO:80 OW:130 L:80 D:30 D:20 F:90 R:65 IY:120 _:60 K:35 HI:60 _:130 D:30 UW:130 N:80 AA:110 _:40 T:35 AE:120 N:80 S:120 ER:170"}
def res(x, f, bw):  # one filter whose pitch moves sample by sample
    r = np.exp(-np.pi * bw / R); c = -r * r; b = 2 * r * np.cos(2 * np.pi * np.asarray(f) / R); a = 1 - b - c; y = np.zeros(len(x)); p = q = 0.0
    for i in range(len(x)): y[i] = a[i] * x[i] + b[i] * p + c * q; q = p; p = y[i]
    return y
def chip(text, pitch=92):
    seq = [(s.split(":")[0], int(s.split(":")[1])) for s in text.split()]; step = R // 100; rows = []
    for s, ms in seq: rows += [P[s][:7]] * max(1, round(ms / 10))
    t = np.array(rows + [rows[-1][:3] + (0, 0) + rows[-1][5:7]] * 4, float); y = t.copy()
    for i in range(1, len(t)):  # the chip glides to each new sound in 10 ms steps
        y[i, :3] += (y[i - 1, :3] - t[i, :3]) * .62; y[i, 3:5] += (y[i - 1, 3:5] - t[i, 3:5]) * .35
    y = np.repeat(y, step, 0); n = len(y); f0 = pitch * np.linspace(1.03, .94, n); ph = np.cumsum(f0 / R) % 1
    buzz = np.where(ph < .4, np.sin(np.pi * ph / .4) ** 2, 0); buzz = np.r_[0, np.diff(buzz)] * 9
    breath = np.random.default_rng(3).standard_normal(n) * np.repeat(np.array([s.startswith("H") for s, ms in seq for _ in range(max(1, round(ms / 10)))] + [False] * 4, float), step)
    v = buzz * y[:, 3] + breath * .3
    for f, bw in ((y[:, 0], 70), (y[:, 1], 95), (y[:, 2], 140), (np.full(n, 3500), 250)): v = res(v, f, bw)
    h = np.random.default_rng(2).standard_normal(n) * y[:, 4]; out = np.zeros(n); w = y[:, 6]
    r = np.exp(-np.pi * w / R); p = q = 0.0; b = 2 * r * np.cos(2 * np.pi * y[:, 5] / R)
    for i in range(n): out[i] = h[i] * (1 - r[i]) + b[i] * p - r[i] ** 2 * q; q = p; p = out[i]
    return v / (np.abs(v).max() + 1e-9) + out * .55
def save(file, y):
    y = y - y.mean(); y[:60] *= np.linspace(0, 1, 60); y[-200:] *= np.linspace(1, 0, 200); y *= .85 / np.abs(y).max()
    with wave.open(file, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(R)
        w.writeframes((y * 32767).astype("<i2").tobytes())
for name, text in WORDS.items(): save(f"{sys.argv[1]}/{name}.wav", chip(text))
