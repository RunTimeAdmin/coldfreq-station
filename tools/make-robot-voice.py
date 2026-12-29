"""Make the robot voice: Kokoro speech (Apache-2.0) rebuilt from a flat buzz and ten slow-moving filter numbers.

Usage: python tools/make-robot-voice.py public/voice/robot
"""
import sys, wave
import numpy as np
from kokoro import KPipeline
from scipy.signal import lfilter, resample_poly
from scipy.linalg import solve_toeplitz
R = 8000
def lpc(x, order=10):
    x = x * np.hamming(len(x)); a = np.correlate(x, x, "full")[len(x) - 1:][: order + 1]
    a[0] = a[0] * 1.002 + 1e-9
    k = solve_toeplitz(a[:-1], a[1:]); return np.r_[1, -k], np.sqrt(max(a[0] - k @ a[1:], 0) / len(x))
def robot(x, pitch=88, hold=0.024):
    x = np.r_[x[0], x[1:] - 0.9 * x[:-1]]; n = int(R * hold); out = np.zeros(len(x)); z = np.zeros(10); phase = 0.0; rng = np.random.default_rng(1)
    for i in range(0, len(x) - n, n):
        f = x[max(0, i - n // 2): i + n + n // 2]; a, g = lpc(f)
        ac = np.correlate(f, f, "full")[len(f) - 1:]; lag = ac[R // 350: R // 70]; crossings = np.mean(np.abs(np.diff(np.sign(f)))) / 2
        voiced = len(lag) and lag.max() > 0.3 * ac[0] and crossings < 0.35
        g = 2 ** (np.round(np.log2(g + 1e-6) * 2) / 2)  # loudness in 3 dB steps
        if voiced:
            e = np.zeros(n)
            for j in range(n):
                phase += pitch / R
                if phase >= 1: phase -= 1; e[j] = np.sqrt(R / pitch)
        else: e = rng.standard_normal(n)
        out[i: i + n], z = lfilter([1], a, e * g, zi=z)
    return lfilter([1], [1, -0.9], out)
def save(p, y, rate):
    y = y - np.mean(y); y[:60] *= np.linspace(0, 1, 60); y[-200:] *= np.linspace(1, 0, 200); y *= 0.85 / np.abs(y).max()
    with wave.open(p, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes((y * 32767).astype("<i2").tobytes())
W = "zero one two three four five six seven eight nine".split()
L = {**{str(i): w.capitalize() + "." for i, w in enumerate(W)}, "end": "End.", "break": "Break.", "preamble": "Cold Freak. Cold Freak. Do not answer.", "intro": "This is Cold Freak. The next message may be for you."}
p = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M")
for n, t in L.items():
    a = np.concatenate([np.asarray(r.audio) for r in p(t, voice="am_michael", speed=1.02 if n in ("intro", "preamble") else 0.88)]); lv = np.convolve(np.abs(a), np.ones(360) / 360, "same"); q = np.flatnonzero(lv > 0.006)
    a = a[max(0, q[0] - 300): q[-1] + 500]; save(f"{sys.argv[1]}/{n}.wav", resample_poly(robot(resample_poly(a, 1, 3)), 3, 2), 12000)
