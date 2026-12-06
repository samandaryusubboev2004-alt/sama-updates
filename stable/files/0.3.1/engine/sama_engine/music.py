"""Musiqa tahlili: temp (BPM), bitlar, taktlar va energiya.

Usul: spektral oqim (spectral flux) -> avtokorrelyatsiya bilan temp ->
dinamik dasturlash bilan bitlarni kuzatish (D. Ellis, 2007).
"""
from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from .tools import FFMPEG

SR = 11025
HOP = 110                 # ~10 ms: 100.2 kadr/soniya
NFFT = 512
# spektral oqim cho'qqisi zarbadan ~0.78*NFFT/SR oldin chiqadi (oyna zarbaga yetganda);
# sinov qo'shiqlarida o'lchangan va tuzatiladi
LATENCY = 0.78 * NFFT / SR
BASS_HZ = 250
FPS = SR / HOP


@dataclass
class MusicInfo:
    path: Path
    duration: float
    tempo: float                # BPM
    beats: np.ndarray           # bit vaqtlari (s)
    downbeats: np.ndarray       # takt boshlari (s), 4/4 deb hisoblanadi
    beat_energy: np.ndarray     # har bir bitdagi nisbiy balandlik 0..1


def _decode(path: Path) -> np.ndarray:
    cmd = [FFMPEG, "-v", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR),
           "-f", "s16le", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, "<i2").astype(np.float32) / 32768.0


def _flux(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bas (zarb: baraban, doira) va to'liq diapazon spektral oqimi aralashmasi.
    Basga ustunlik berilmasa, bit kuzatuvchi bitlar orasidagi tarelkalarga
    (hi-hat) yopishib qolishi mumkin."""
    n = 1 + (len(x) - NFFT) // HOP
    if n <= 0:
        return np.zeros(0), np.zeros(0)
    win = np.hanning(NFFT).astype(np.float32)
    kb = max(2, int(BASS_HZ / (SR / NFFT)))
    bass = np.zeros(n, np.float32)
    full = np.zeros(n, np.float32)
    rms = np.zeros(n, np.float32)
    prev = None
    view = np.lib.stride_tricks.sliding_window_view(x, NFFT)[::HOP]
    for start in range(0, n, 4096):                      # bo'laklab: xotira tejaladi
        idx = np.arange(start, min(n, start + 4096))
        frames = view[idx] * win
        mag = np.log1p(100 * np.abs(np.fft.rfft(frames, axis=1)))
        d = np.maximum(np.diff(mag, axis=0, prepend=mag[:1] if prev is None else prev[None]), 0)
        bass[idx] = d[:, :kb].sum(axis=1)
        full[idx] = d.sum(axis=1)
        rms[idx] = np.sqrt((frames ** 2).mean(axis=1))
        prev = mag[-1]

    def norm(f: np.ndarray) -> np.ndarray:
        f = np.maximum(f - np.convolve(f, np.ones(31) / 31, mode="same"), 0)   # mahalliy o'rtacha olinadi
        return f / (f.std() + 1e-9)
    return norm(bass) + 0.6 * norm(full), rms


def _tempo(onset: np.ndarray) -> float:
    """Avtokorrelyatsiya bo'yicha bitlar orasidagi masofa (kadrlarda)."""
    seg = onset[: int(FPS * 120)]                         # birinchi 2 daqiqa yetarli
    ac = np.correlate(seg, seg, mode="full")[len(seg) - 1:]
    lags = np.arange(len(ac))
    lo, hi = int(FPS * 60 / 190), int(FPS * 60 / 55)
    bpm = 60 * FPS / np.maximum(lags, 1)
    weight = np.exp(-0.5 * (np.log2(bpm / 115.0) / 0.9) ** 2)     # 115 BPM atrofini afzal ko'radi
    score = np.zeros_like(ac)
    score[lo:hi] = ac[lo:hi] * weight[lo:hi]
    lag = int(np.argmax(score))
    # parabolik aniqlashtirish
    if lo < lag < hi - 1:
        a, b, c = ac[lag - 1], ac[lag], ac[lag + 1]
        den = a - 2 * b + c
        if den < 0:
            return lag + 0.5 * (a - c) / den
    return float(lag)


def _track(onset: np.ndarray, period: float, tightness: float = 100.0) -> np.ndarray:
    n = len(onset)
    score = onset.astype(np.float64).copy()
    back = -np.ones(n, dtype=np.int64)
    lo, hi = int(round(period / 2)), int(round(period * 2))
    for t in range(lo, n):
        prev = np.arange(max(0, t - hi), t - lo + 1)
        if len(prev) == 0:
            continue
        pen = -tightness * np.log((t - prev) / period) ** 2
        cand = score[prev] + pen
        k = int(np.argmax(cand))
        if cand[k] > 0:
            score[t] += cand[k]
            back[t] = prev[k]
    # oxirgi bitni oxirgi davr ichidagi eng yaxshi nuqtadan tanlash
    tail = np.arange(max(0, n - int(period * 1.5)), n)
    t = int(tail[np.argmax(score[tail])])
    beats = []
    while t >= 0:
        beats.append(t)
        t = int(back[t])
    return np.array(beats[::-1])


def analyze_music(path: Path) -> MusicInfo:
    x = _decode(path)
    onset, rms = _flux(x)
    period = _tempo(onset)
    beats_f = _track(onset, period)
    beats = beats_f / FPS + LATENCY
    # har bitdagi energiya (silliqlangan, 0..1)
    e = np.array([rms[max(0, b - int(period / 2)): b + int(period / 2) + 1].mean() for b in beats_f])
    e = np.convolve(e, np.ones(4) / 4, mode="same")
    lo, hi = np.percentile(e, 5), np.percentile(e, 95)
    energy = np.clip((e - lo) / (hi - lo + 1e-9), 0, 1)
    # takt boshi: har 4-bitdan qaysi fazada onset kuchliroq
    strength = onset[np.clip(beats_f, 0, len(onset) - 1)]
    phase = int(np.argmax([strength[p::4].mean() if len(strength[p::4]) else 0 for p in range(4)]))
    return MusicInfo(path=path, duration=len(x) / SR, tempo=60 * FPS / period, beats=beats,
                     downbeats=beats[phase::4], beat_energy=energy)
