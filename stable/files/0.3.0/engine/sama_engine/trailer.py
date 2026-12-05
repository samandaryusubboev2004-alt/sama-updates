"""Treyler: ikkala to'ydan eng yaxshi lahzalarni musiqa ritmiga terish.

1. Musiqa: bitlar, taktlar, energiya (music.py). Treyler uzunligi ~60 s,
   oxiri takt boshiga to'g'rilanadi, so'nggi 2 s da musiqa so'nadi.
2. Kesish to'ri: musiqa sokin joyda kadr 4-8 bit, o'rtacha joyda 2 bit,
   avjida 1 bit (lekin kamida 0.45 s).
3. Har bir kesishga xronologik tartibda (Kuyov navkar -> Nikoh) eng yaxshi
   lahza tanlanadi. Ball: tiniqlik, barqarorlik, jonlilik, ovozdagi
   hayajon (olqish/musiqa), bo'lim ahamiyati. Avj joylarga jonliroq kadrlar.
   Ketma-ket ikki kadr bir kameradan yoki bir joydan bo'lmaydi.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import numpy as np

from .music import MusicInfo
from .sections import CHEER, MUSIC, ORDER, Chapter
from .smart_cut import good_parts
from .sync import UNSYNCED, Clip
from .video_analysis import SAMPLE_FPS

CHAPTER_WEIGHT = {
    "Kirib kelish": 1.5, "Kirib kelish / birinchi raqs": 1.5, "Birinchi raqs": 1.5,
    "Raqs / konsert": 1.2, "Olqish": 1.3, "Fotosessiya / tayyorgarlik": 1.15, "Yakun": 0.9,
    "Navkar yo'lda": 1.25, "Karnay-surnay / raqs": 1.3, "Kelinnikida": 1.1, "Tayyorgarlik": 1.0,
    "Duo / fotiha": 0.85, "Mehmonlar": 0.9, "Tinch joy": 0.8, "Ko'chada": 1.0,
}
WIN = 4.0          # nomzod bahosi shu oynada hisoblanadi (s)
MAX_LEN = 10.0     # nomzoddan olinishi mumkin bo'lgan eng uzun kadr (s)
STEP = 1.0


@dataclass
class Candidate:
    clip: Clip
    part: int              # 0 = birinchi bo'lim (Kuyov navkar), 1 = Nikoh ...
    src: float             # klip ichidagi boshlanishi (s)
    length: float          # ishlatish mumkin bo'lgan uzunlik (s)
    order: float           # xronologik tartib kaliti
    base: float            # umumiy sifat bahosi 0..~1.5
    energy: float          # jonlilik 0..1 (avj joylar uchun)


@dataclass
class Cut:
    clip: Clip
    src_in: float
    src_out: float
    rec_in: float
    rec_out: float
    reason: str = ""


@dataclass
class Part:
    clips: list[Clip]
    chapters: list[Chapter]
    audio_tl: np.ndarray        # (soniya, len(ORDER)) - sections.analyze_sections natijasi


def _chapter_at(chapters: list[Chapter], t: float) -> Optional[Chapter]:
    for ch in chapters:
        if ch.start <= t < ch.end:
            return ch
    return None


def candidates(parts: list[Part]) -> list[Candidate]:
    out: list[Candidate] = []
    for pi, part in enumerate(parts):
        for c in part.clips:
            st = c.stats
            if st is None or not st.n:
                continue
            sharp_ref = c.cam_sharp or float(np.median(st.sharp)) or 1e-6
            mv = st.motion
            speed = np.hypot(mv[:, 0], mv[:, 1])
            jerk = np.r_[0, np.hypot(np.diff(mv[:, 0]), np.diff(mv[:, 1]))]
            for a, b in good_parts(c.duration, c.bad):
                t = a + 0.3                                   # kesish chegarasidan biroz uzoqroq
                while t + 1.0 <= b - 0.2:
                    length = min(MAX_LEN, b - 0.2 - t)
                    win = min(WIN, length)
                    i0, i1 = int(t * SAMPLE_FPS), max(int(t * SAMPLE_FPS) + 1, int((t + win) * SAMPLE_FPS))
                    sl = slice(i0, min(i1, st.n))
                    if sl.start >= st.n:
                        break
                    sharp = min(1.5, float(np.mean(st.sharp[sl])) / sharp_ref)
                    stable = float(np.exp(-np.mean(jerk[sl]) / 3.0))
                    move = float(np.mean(speed[sl]))
                    activity = float(np.clip(np.mean(st.diff[sl]) / 0.03, 0, 1))
                    bright = float(np.mean(st.bright[sl]))
                    exposure = 1.0 - min(1.0, abs(bright - 0.45) / 0.45) ** 2
                    # silliq, o'rtacha kamera harakati chiroyli (panorama), keskini emas
                    glide = float(np.exp(-((move - 2.5) / 3.0) ** 2)) if move > 0.3 else 0.6
                    excite = 0.0
                    chapter_w = 1.0
                    if c.status != UNSYNCED and c.start is not None:
                        tt = int(c.start + t)
                        if 0 <= tt < len(part.audio_tl):
                            row = part.audio_tl[tt]
                            excite = float(max(row[ORDER.index(CHEER)], 0.6 * row[ORDER.index(MUSIC)]))
                        ch = _chapter_at(part.chapters, c.start + t)
                        if ch:
                            chapter_w = CHAPTER_WEIGHT.get(ch.name, 1.0)
                    base = chapter_w * (0.35 * sharp + 0.25 * stable + 0.15 * exposure + 0.1 * glide
                                        + 0.15 * activity) + 0.25 * excite
                    order = (c.start if c.start is not None else 0.0) + t
                    out.append(Candidate(c, pi, t, length, pi * 1e6 + order, base,
                                         float(np.clip(0.6 * activity + 0.4 * excite, 0, 1))))
                    t += STEP
    out.sort(key=lambda k: k.order)
    return out


def cut_grid(m: MusicInfo, target: float = 60.0) -> tuple[list[tuple[float, float, float]], float]:
    """[(boshlanish, oxir, energiya)] - musiqa bo'yicha kesish joylari; va treyler uzunligi."""
    beats = m.beats
    if len(beats) < 8:
        raise ValueError("Musiqada ritm topilmadi")
    downs = m.downbeats[m.downbeats <= m.duration - 0.5]
    end = float(downs[np.argmin(np.abs(downs - target))]) if len(downs) else min(target, m.duration)
    start = float(beats[0]) if beats[0] < 1.0 else 0.0
    beat_len = 60.0 / m.tempo
    lo, hi = 0.35, 0.75                     # energiya 0..1 (qo'shiq bo'yicha normallangan)
    cuts: list[tuple[float, float, float]] = []
    i = int(np.searchsorted(beats, start))
    first = True
    while i < len(beats) and beats[i] < end - 0.2:
        e = float(m.beat_energy[i])
        if first:
            n = 8                                  # kirish: uzun, sokin kadr
            first = False
        elif e < lo:
            n = 4
        elif e < hi:
            n = 2
        else:
            n = 1
        while n * beat_len < 0.45:                 # juda tez musiqada 1 bit juda qisqa bo'ladi
            n *= 2
        j = min(i + n, len(beats) - 1)
        a = 0.0 if not cuts else cuts[-1][1]          # birinchi kadr musiqa boshidan
        b = float(beats[j]) if beats[j] < end - 0.2 else end
        if b - a < 0.4:
            break
        cuts.append((a, b, e))
        i = j
    if cuts and cuts[-1][1] < end:
        a, _, e = cuts[-1]
        cuts[-1] = (a, end, e)                     # oxirgi kadr musiqa tugashigacha
    return cuts, end


def plan(m: MusicInfo, cands: list[Candidate], target: float = 60.0) -> tuple[list[Cut], float]:
    grid, end = cut_grid(m, target)
    if not cands:
        raise ValueError("Treyler uchun yaroqli kadr topilmadi")
    n = len(cands)
    used: dict[int, list[tuple[float, float]]] = {}
    cuts: list[Cut] = []
    prev: Optional[Candidate] = None
    for k, (a, b, e) in enumerate(grid):
        dur = b - a
        pos = (a + dur / 2) / end                  # treylerdagi o'rni 0..1
        center = int(pos * (n - 1))
        span = max(3, int(n * 0.06))
        best, best_s = None, -1e9
        for ci in range(max(0, center - span), min(n, center + span + 1)):
            cand = cands[ci]
            if cand.length < dur:
                continue
            busy = used.get(id(cand.clip), [])
            if any(cand.src < u1 + 2.0 and cand.src + dur > u0 - 2.0 for u0, u1 in busy):
                continue
            s = cand.base + 0.35 * e * cand.energy - 0.25 * (1 - e) * cand.energy
            if prev is not None:
                if cand.clip is prev.clip:
                    s -= 0.6
                elif cand.clip.camera == prev.clip.camera:
                    s -= 0.15
            s -= 0.3 * abs(ci - center) / span
            if s > best_s:
                best, best_s = cand, s
        if best is None:      # bo'sh qolmasin: istalgan mos uzunlikdagi bo'sh nomzod
            for cand in cands:
                busy = used.get(id(cand.clip), [])
                if cand.length >= dur and not any(cand.src < u1 and cand.src + dur > u0 for u0, u1 in busy):
                    best = cand
                    break
        if best is None:
            raise ValueError("Treyler uchun kadrlar yetmadi")
        used.setdefault(id(best.clip), []).append((best.src, best.src + dur))
        cuts.append(Cut(best.clip, best.src, best.src + dur, a, b))
        prev = best
    return cuts, end
