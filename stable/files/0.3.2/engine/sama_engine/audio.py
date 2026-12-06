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


def _rms(path: Path, max_seconds: float | None = None) -> np.ndarray:
    """Faylning ovoz energiyasi (RMS), 1 ms qadamda. Ovoz bo'lmasa - bo'sh massiv."""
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
    return np.concatenate(chunks).astype(np.float32)


def _onset_envelope(path: Path, max_seconds: float | None = None) -> np.ndarray:
    """Faylning ovozidan onset (keskin o'zgarish) signalini qaytaradi.

    Ovoz bo'lmasa yoki deyarli jim bo'lsa, bo'sh massiv qaytadi.
    """
    rms = _rms(path, max_seconds)
    return envelope_from_rms(rms) if len(rms) else rms


def envelope_from_rms(rms: np.ndarray) -> np.ndarray:
    """1 ms qadamli RMS energiyadan onset signali (sinov uchun alohida)."""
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


def rms_envelope(path: Path) -> np.ndarray:
    """Keshlangan RMS (1 ms). Sinxron uchun hamma belgilar shundan olinadi."""
    from .cache import cached
    return cached(path, "rms1", lambda: {"rms": _rms(path)})["rms"]


LOUD_RATE = 20          # balandlik belgisi: 1 namuna = 50 ms


def loud_feature(rms: np.ndarray, rate: int = LOUD_RATE, detrend_s: float = 4.0) -> np.ndarray:
    """Ovoz balandligining tez o'zgarishlari (dB), 50 ms qadamda.

    Zalda aks-sado, olomon shovqini va kamera avtomatik kuchaytirgichi (AGC)
    keskin "onset"larni yo'q qiladi, lekin musiqa va gaplarning balandlik
    "naqshi" (qo'shiqlar, pauzalar, qarsaklar) saqlanib qoladi. Sekin
    o'zgarishlar (detrend_s dan uzunroq) olib tashlanadi - AGC shularni buzadi.
    """
    if len(rms) == 0 or float(np.percentile(rms, 95)) < 1e-4:
        return np.zeros(0, dtype=np.float32)
    hop = FEATURE_RATE // rate
    floor = max(1e-4, float(np.percentile(rms, 5)))
    loud = 20.0 * np.log10(rms.astype(np.float64) + floor)
    n = len(loud) // hop
    if n < 2:
        return np.zeros(0, dtype=np.float32)
    x = loud[: n * hop].reshape(n, hop).mean(axis=1)
    w = max(1, int(detrend_s * rate))
    c = np.cumsum(np.concatenate([[0.0], x]))
    lo = np.clip(np.arange(n) - w // 2, 0, n)
    hi = np.clip(np.arange(n) + w // 2 + 1, 0, n)
    x = x - (c[hi] - c[lo]) / (hi - lo)
    x -= x.mean()
    sd = x.std()
    if sd < 1e-6:
        return np.zeros(0, dtype=np.float32)
    return (x / sd).astype(np.float32)
