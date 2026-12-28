"""Record the station's voice with Kokoro (Apache-2.0)."""
import sys, wave
import numpy as np
from kokoro import KPipeline

RATE, OUT_RATE = 24000, 12000
NAMES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "end", "intro"]
LINES = {"intro": "This is Numbers Station. The next message may be for you."}
out = sys.argv[1]
pipe = KPipeline(lang_code="b", repo_id="hexgrad/Kokoro-82M")

for name in sys.argv[2:] or NAMES:  # name some clips to record only those
    # One word per recording. Repeated words run into each other and leave no clean place to cut.
    audio = np.concatenate([np.asarray(r.audio) for r in pipe(LINES.get(name, f"{name.capitalize()}."), voice="bf_emma", speed=0.85)])
    level = np.convolve(np.abs(audio), np.ones(360) / 360, "same")
    loud = np.flatnonzero(level > 0.006)
    clip = audio[max(0, loud[0] - 300): loud[-1] + 500].copy()
    print(name, round(len(clip) / RATE, 2))
    clip[:240] *= np.linspace(0, 1, 240); clip[-600:] *= np.linspace(1, 0, 600)
    clip = clip[: len(clip) // 2 * 2].reshape(-1, 2).mean(1)
    clip *= 0.85 / np.abs(clip).max()
    file = str(NAMES.index(name)) if NAMES.index(name) < 10 else name
    with wave.open(f"{out}/{file}.wav", "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(OUT_RATE)
        w.writeframes((clip * 32767).astype("<i2").tobytes())
