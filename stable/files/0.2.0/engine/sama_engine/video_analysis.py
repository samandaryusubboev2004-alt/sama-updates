"""Videoni kichik o'lchamda o'qib, har bir lahza uchun ko'rsatkichlar hisoblash.

Har soniyada SAMPLE_FPS ta kadr 160x90 kulrang ko'rinishda olinadi va:
  - yorqinlik (qorong'i / kuygan)
  - tiniqlik (Laplacian dispersiyasi: xira / fokus yo'q)
  - kamera harakati (phase correlation: silkinish, keskin burilish)
  - kadrlar farqi (harakatsiz bo'sh joylar)
hisoblanadi. Hisob-kitob uchun 4K videoni to'liq o'lchamda saqlash shart emas.
"""
from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from .tools import FFMPEG

SAMPLE_FPS = 5
W, H = 160, 90


@dataclass
class VideoStats:
    t: np.ndarray          # har bir namuna vaqti (s)
    bright: np.ndarray     # 0..1
    clipped: np.ndarray    # juda oq piksellar ulushi 0..1
    sharp: np.ndarray      # Laplacian dispersiyasi
    motion: np.ndarray     # (N, 2) piksellardagi siljish oldingi namunaga nisbatan
    diff: np.ndarray       # o'rtacha kadrlar farqi 0..1

    @property
    def n(self) -> int:
        return len(self.t)


def _frames(path: Path, hwaccel: str | None):
    cmd = [FFMPEG, "-v", "error", "-nostdin"]
    if hwaccel:
        cmd += ["-hwaccel", hwaccel]          # Windows: "d3d11va" yoki "cuda" (NVIDIA)
    cmd += ["-i", str(path), "-an", "-vf",
            f"fps={SAMPLE_FPS},scale={W}:{H}:flags=area,format=gray",
            "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    size = W * H
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(H, W).astype(np.float32) / 255.0
    finally:
        proc.stdout.close()
        proc.wait()


# Kamera harakatini 5 ta bo'lak (butun kadr + 4 chorak) bo'yicha alohida
# hisoblab, medianasini olamiz: odamlar yurishi faqat bitta-ikkita bo'lakka
# ta'sir qiladi, kamera harakati esa hammasiga.
_BLOCKS = [(slice(0, H), slice(0, W)),
           (slice(0, H // 2), slice(0, W // 2)), (slice(0, H // 2), slice(W // 2, W)),
           (slice(H // 2, H), slice(0, W // 2)), (slice(H // 2, H), slice(W // 2, W))]
_WINS = [np.outer(np.hanning(b[0].stop - b[0].start), np.hanning(b[1].stop - b[1].start)).astype(np.float32)
         for b in _BLOCKS]


def _spectra(f: np.ndarray) -> list[np.ndarray]:
    out = []
    for (ys, xs), win in zip(_BLOCKS, _WINS):
        blk = f[ys, xs]
        out.append(np.fft.rfft2((blk - blk.mean()) * win))
    return out


def _shift(a_fft: np.ndarray, b_fft: np.ndarray, shape: tuple[int, int]) -> tuple[float, float]:
    h, w = shape
    r = a_fft * np.conj(b_fft)
    r /= np.abs(r) + 1e-9
    c = np.fft.irfft2(r, s=shape)
    y, x = np.unravel_index(int(np.argmax(c)), c.shape)
    if y > h // 2:
        y -= h
    if x > w // 2:
        x -= w
    return float(x), float(y)


def _global_motion(prev: list[np.ndarray], cur: list[np.ndarray]) -> tuple[float, float]:
    est = []
    for (ys, xs), a, b in zip(_BLOCKS, prev, cur):
        sx, sy = _shift(a, b, (ys.stop - ys.start, xs.stop - xs.start))
        est.append((sx, sy))
    arr = np.array(est)
    return float(np.median(arr[:, 0])), float(np.median(arr[:, 1]))


def _analyze(path: Path, hwaccel: str | None = None) -> VideoStats:
    t, bright, clipped, sharp, motion, diff = [], [], [], [], [], []
    prev = prev_fft = None
    for i, f in enumerate(_frames(path, hwaccel)):
        t.append(i / SAMPLE_FPS)
        bright.append(float(f.mean()))
        clipped.append(float((f > 0.97).mean()))
        lap = (-4 * f[1:-1, 1:-1] + f[:-2, 1:-1] + f[2:, 1:-1] + f[1:-1, :-2] + f[1:-1, 2:])
        sharp.append(float(lap.var()))
        cur_fft = _spectra(f)
        if prev is None:
            motion.append((0.0, 0.0))
            diff.append(0.0)
        else:
            motion.append(_global_motion(prev_fft, cur_fft))
            diff.append(float(np.abs(f - prev).mean()))
        prev, prev_fft = f, cur_fft
    if not t:
        z = np.zeros(0, np.float32)
        return VideoStats(z, z, z, z, np.zeros((0, 2), np.float32), z)
    return VideoStats(np.array(t), np.array(bright), np.array(clipped), np.array(sharp),
                      np.array(motion, dtype=np.float32), np.array(diff))


def analyze(path: Path, hwaccel: str | None = None) -> VideoStats:
    """Keshlangan tahlil: bir fayl bir marta tahlil qilinadi."""
    from .cache import cached

    def compute() -> dict:
        st = _analyze(path, hwaccel)
        return {"t": st.t, "bright": st.bright, "clipped": st.clipped, "sharp": st.sharp,
                "motion": st.motion, "diff": st.diff}
    d = cached(path, f"video{SAMPLE_FPS}x{W}", compute)
    return VideoStats(d["t"], d["bright"], d["clipped"], d["sharp"], d["motion"].reshape(-1, 2), d["diff"])
