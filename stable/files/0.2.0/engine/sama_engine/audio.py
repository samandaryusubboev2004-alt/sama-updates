"""Ovozdan sinxronlash uchun "barmoq izi" (onset envelope) yasash.

Butun ovozni xotirada saqlash o'rniga (3 soatlik fayl gigabaytlar bo'ladi),
uni 1 ms qadamli energiya o'zgarishi signaliga aylantiramiz. Bu sinxronlash
uchun yetarli aniqlik beradi (1 kadr = 40 ms, 25 fps da).
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
from .tools import FFMPEG

DECODE_RATE = 8000      # ffmpeg ovozni shu chastotada beradi
FEATURE_RATE = 1000     # natijaviy signal: 1 namuna = 1 ms
_HOP = DECODE_RATE // FEATURE_RATE


def _onset_envelope(path: Path, max_seconds: float | None = None) -> np.ndarray:
    """Faylning ovozidan onset (keskin o'zgarish) signalini qaytaradi.

    Ovoz bo'lmasa yoki deyarli jim bo'lsa, bo'sh massiv qaytadi.
    """
    cmd = [FFMPEG, "-v", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1",
           "-ar", str(DECODE_RATE), "-af", "highpass=f=120,lowpass=f=3800"]
    if max_seconds:
        cmd += ["-t", f"{max_seconds:.3f}"]
    cmd += ["-f", "s16le", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    chunks: list[np.ndarray] = []
    rest = np.zeros(0, dtype=np.float32)
    assert proc.stdout is not None
    while True:
        buf = proc.stdout.read(DECODE_RATE * 2 * 30)   # 30 soniyalik bo'laklar
        if not buf:
            break
        x = np.frombuffer(buf[: len(buf) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
        x = np.concatenate([rest, x])
        n = len(x) // _HOP
        frames = x[: n * _HOP].reshape(n, _HOP)
        rest = x[n * _HOP:]
        chunks.append(np.sqrt((frames ** 2).mean(axis=1) + 1e-10))
    proc.wait()
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    rms = np.concatenate(chunks)
    if float(np.percentile(rms, 95)) < 1e-4:     # amalda jimjitlik
        return np.zeros(0, dtype=np.float32)

    # log-energiya -> faqat ko'tarilishlar (onset) -> mahalliy normallash.
    # Shovqin "tagi" (floor): tinch joylarda mikrofonning o'z shovqini log
    # shkalada haddan tashqari kuchayib ketmasligi uchun.
    floor = max(1e-4, float(np.percentile(rms, 5)))
    loud = 20.0 * np.log10(rms + floor)
    onset = np.maximum(np.diff(loud, prepend=loud[0]), 0.0)
    # 10 ms silliqlash: kameralar orasidagi mayda farqlarni yumshatadi
    k = np.ones(10, dtype=np.float32) / 10
    onset = np.convolve(onset, k, mode="same")
    onset -= onset.mean()
    std = onset.std()
    if std < 1e-6:
        return np.zeros(0, dtype=np.float32)
    return (onset / std).astype(np.float32)


def onset_envelope(path: Path) -> np.ndarray:
    """Keshlangan versiya."""
    from .cache import cached
    return cached(path, "onset2", lambda: {"env": _onset_envelope(path)})["env"]
