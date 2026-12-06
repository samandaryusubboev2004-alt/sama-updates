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

from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from .music import MusicInfo
from . import trailer_styles as TS
from .trailer_styles import Style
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
PICK_BONUS = 0.8   # "Treyler kadrlar" papkasidagi (qo'lda tanlangan) kadrlarga ustunlik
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
    lo: float = 0.0        # shu yaroqli bo'lakning chegaralari (o'tishlar uchun zaxira)
    hi: float = 0.0


@dataclass
class Cut:
    clip: Clip
    src_in: float
    src_out: float
    rec_in: float
    rec_out: float
    reason: str = ""
    level: str = "mid"                 # intro | low | mid | high
    speed: float = 1.0                 # 0.5 = 2 barobar sekin (Premiere'da qo'llanadi)
    zoom: list = field(default_factory=list)      # [(soniya kadr boshidan, masshtab %)]
    trans_in: Optional[tuple] = None   # (tur, soniya) - shu kadr boshidagi o'tish
    glitch: bool = False
    hit: bool = False                  # kuchli zarbdagi kadr (avj, takt boshi)
    look: Optional[dict] = None        # shu kadr uchun alohida rang (stil rangining o'rniga)
    strip: Optional[float] = None      # qora fonda tor vertikal chiziq: markazi (0..1)
    head: float = 0.0                  # src_in oldidagi yaroqli zaxira (s)
    tail: float = 0.0                  # src_out keyingi yaroqli zaxira (s)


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
                    hint = getattr(c, "order_hint", None)
                    if getattr(c, "pick", False):
                        base += PICK_BONUS
                    if isinstance(hint, float):
                        okey = hint + t
                    elif hint is not None:
                        okey = None                            # keyin: treyler bo'ylab tekis
                    else:
                        okey = pi * 1e6 + (c.start if c.start is not None else 0.0) + t
                    cand = Candidate(c, pi, t, length, okey if okey is not None else 0.0, base,
                                     float(np.clip(0.6 * activity + 0.4 * excite, 0, 1)), a, b)
                    if okey is None:
                        cand.order = float("nan")
                        cand.quantile = hint[1]
                    out.append(cand)
                    t += STEP
    known = sorted(k.order for k in out if not np.isnan(k.order))
    for k in out:
        if np.isnan(k.order):                                  # vaqti noma'lum tanlangan kadr
            q = getattr(k, "quantile", 0.5)
            k.order = (known[min(len(known) - 1, int(q * len(known)))] + 1e-3 * k.src) if known else q * 1e6 + k.src
    out.sort(key=lambda k: k.order)
    return out


def music_window(m: MusicInfo, length: float, mode: str = "peak") -> tuple[MusicInfo, float]:
    """Treyler uchun qo'shiqning eng yaxshi joyini tanlash (takt boshidan).

    peak - eng baland, kuchli joy (naqarot/avj), avj boshlanishidan ("drop") kiriladi;
    rise - sokinroq joydan boshlanib avjga ko'tariladigan bo'lak (hikoya kabi).
    Qo'shiq treylerdan unchalik uzun bo'lmasa - boshidan olinadi.
    Qaytaradi: shu joydan boshlangan MusicInfo va siljish (s)."""
    if m.duration < length + 5 or len(m.downbeats) < 2:
        return m, 0.0
    e = m.beat_energy
    best, best_s = 0.0, -1e9
    for d in m.downbeats:
        if d + length > m.duration - 0.5:
            break
        sel = np.flatnonzero((m.beats >= d - 1e-6) & (m.beats < d + length))
        if len(sel) < 8:
            continue
        w = e[sel]
        half = len(w) // 2
        if mode == "rise":
            sc = float(np.mean(w)) + 0.5 * float(np.mean(w[half:]) - np.mean(w[:half]))
            sc += 0.3 * float(np.mean(w[-max(4, len(w) // 5):]))        # kuchli tugasin
        else:
            i0 = int(sel[0])
            before = e[max(0, i0 - 8):i0]
            jump = float(np.mean(w[:4]) - np.mean(before)) if len(before) else 0.0
            sc = float(np.mean(w)) + 0.25 * max(0.0, jump)
        sc -= 0.02 * d / max(m.duration, 1.0)                           # teng bo'lsa - oldinrog'i
        if sc > best_s + 1e-6:
            best, best_s = float(d), sc
    if best <= 0.5:
        return m, 0.0
    keep = m.beats >= best - 1e-6
    return MusicInfo(m.path, m.duration - best, m.tempo, m.beats[keep] - best,
                     m.downbeats[m.downbeats >= best - 1e-6] - best, m.beat_energy[keep]), best


def _level(e: float, first: bool) -> str:
    if first:
        return "intro"
    return "low" if e < 0.35 else "mid" if e < 0.75 else "high"


def cut_grid(m: MusicInfo, target: float = 60.0, style: Optional[Style] = None
             ) -> tuple[list[tuple[float, float, float]], float]:
    """[(boshlanish, oxir, energiya)] - musiqa bo'yicha kesish joylari; va treyler uzunligi.
    Energiya stil hisobga olingan holda (ko'tariluvchi stilda vaqt bilan o'sadi)."""
    st = style or TS.get(None)
    beats = m.beats
    if len(beats) < 8:
        raise ValueError("Musiqada ritm topilmadi")
    downs = m.downbeats[m.downbeats <= m.duration - 0.5]
    end = float(downs[np.argmin(np.abs(downs - target))]) if len(downs) else min(target, m.duration)
    start = float(beats[0]) if beats[0] < 1.0 else 0.0
    beat_len = 60.0 / m.tempo
    n_intro, n_low, n_mid, n_high = st.beats
    cuts: list[tuple[float, float, float]] = []
    i = int(np.searchsorted(beats, start))
    first = True
    while i < len(beats) and beats[i] < end - 0.2:
        e = float(m.beat_energy[i])
        if st.build:                               # boshida sokin, oxiriga qarab avj
            pos = float(beats[i]) / max(end, 1e-6)
            e = float(np.clip(0.35 * e + 1.1 * pos - 0.15, 0, 1))
        lvl = _level(e, first)
        first = False
        n = {"intro": n_intro, "low": n_low, "mid": n_mid, "high": n_high}[lvl]
        while n * beat_len < st.min_shot:          # juda tez musiqada 1 bit juda qisqa bo'ladi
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


def _part_of(c: Candidate) -> int:
    return int(c.order // 1e6)


def plan(m: MusicInfo, cands: list[Candidate], target: float = 60.0, style: Optional[Style] = None,
         fps: float = 25.0) -> tuple[list[Cut], float]:
    st = style or TS.get(None)
    if st.length:
        target = st.length
    grid, end = cut_grid(m, target, st)
    if not cands:
        raise ValueError("Treyler uchun yaroqli kadr topilmadi")
    n = len(cands)
    used: dict[int, list[tuple[float, float]]] = {}
    cuts: list[Cut] = []
    prev: Optional[Candidate] = None
    grid = list(grid)
    k = -1
    while k + 1 < len(grid):
        k += 1
        a, b, e = grid[k]
        dur = b - a
        pos = (a + dur / 2) / end                  # treylerdagi o'rni 0..1
        center = int(pos * (n - 1))
        span = max(3, int(n * 0.06))
        best, best_s = None, -1e9
        wide = span * 3                            # tanlangan kadrlar uzoqroqdan ham olinadi
        for ci in range(max(0, center - wide), min(n, center + wide + 1)):
            cand = cands[ci]
            if cand.length < dur:
                continue
            if abs(ci - center) > span:
                if not getattr(cand.clip, "pick", False):
                    continue
                if prev is not None and cand.order < prev.order:    # vaqtda orqaga qaytmasin
                    continue
            if prev is not None and _part_of(cand) < _part_of(prev):  # bo'limlar tartibi buzilmasin
                continue
            busy = used.get(id(cand.clip), [])
            if any(cand.src < u1 + 2.0 and cand.src + dur > u0 - 2.0 for u0, u1 in busy):
                continue
            s = cand.base + 0.35 * e * cand.energy - 0.25 * (1 - e) * cand.energy
            s -= 0.3 * len(busy)                   # bir klipdan ko'p marta olinmasin (xilma-xil bo'lsin)
            if prev is not None:
                if cand.clip is prev.clip:
                    s -= 0.6
                elif cand.clip.camera == prev.clip.camera:
                    s -= 0.15
            s -= 0.3 * min(abs(ci - center), span) / span + 0.15 * max(0, abs(ci - center) - span) / span
            if s > best_s:
                best, best_s = cand, s
        if best is None:      # bo'sh qolmasin: istalgan mos uzunlikdagi bo'sh nomzod
            for cand in cands:
                busy = used.get(id(cand.clip), [])
                if cand.length >= dur and not any(cand.src < u1 and cand.src + dur > u0 for u0, u1 in busy):
                    best = cand
                    break
        if best is None:      # shuncha uzun yaroqli kadr yo'q: joyni bit bo'yicha ikkiga bo'lamiz
            inner = m.beats[(m.beats > a + 0.4) & (m.beats < b - 0.4)]
            if len(inner):
                mid = float(inner[np.argmin(np.abs(inner - (a + b) / 2))])
                grid[k:k + 1] = [(a, mid, e), (mid, b, e)]
                k -= 1
                continue
            # bitta bitdan ham qisqa bo'lmaydi: oxirgi chora - ishlatilgan kadrni qayta olish
            free = [c for c in cands if c.length >= dur and (prev is None or c.clip is not prev.clip)]
            if not free:
                raise ValueError("Treyler uchun kadrlar yetmadi")
            best = max(free, key=lambda c: c.base)
        used.setdefault(id(best.clip), []).append((best.src, best.src + dur))
        cut = Cut(best.clip, best.src, best.src + dur, a, b, level=_level(e, k == 0))
        cut.head = max(0.0, best.src - best.lo)
        cut.tail = max(0.0, best.hi - (best.src + dur))
        cuts.append(cut)
        prev = best
    decorate(cuts, m, st, fps)
    if st.special == "klip":
        decorate_klip(cuts, m, st, fps)
    return cuts, end


def _speed_floor(clip: Clip, fps: float) -> float:
    """Kadr chastotasi past klipni ko'p sekinlashtirsa, tutilib qoladi: 50p klip 25p
    sequence'da 0.5 gacha silliq, 25p klip esa 0.7 dan pastga tushirilmaydi."""
    cf = float(clip.info.fps or fps) or fps
    return float(np.clip(0.7 * fps / cf, 0.5, 1.0))


def decorate(cuts: list[Cut], m: MusicInfo, st: Style, fps: float = 25.0) -> None:
    """Stil bo'yicha har kadrga tezlik, zoom va o'tish berish."""
    beat_len = 60.0 / m.tempo
    downs = m.downbeats
    hits = 0
    flip = False
    for k, c in enumerate(cuts):
        dur = c.rec_out - c.rec_in
        lvl = c.level
        sp = st.slow if lvl in ("intro", "low") else st.slow_mid if lvl == "mid" else 1.0
        if sp < 1.0:
            c.speed = round(max(sp, _speed_floor(c.clip, fps)), 2)
        # zoom
        mode = st.zoom if st.zoom != "mix" else ("punch" if lvl == "high" else "push")
        if mode == "push" and dur >= 0.8:
            a, b = (100.0, 100.0 + st.zoom_amt) if not flip else (100.0 + st.zoom_amt, 100.0)
            c.zoom = [(0.0, a), (dur, b)]
            flip = not flip
        elif mode == "push":                                     # qisqa kadr: yengil zarb-zoom
            c.zoom = [(0.0, 100.0 + st.zoom_amt), (min(0.3, dur * 0.6), 100.0)]
        elif mode == "punch" and lvl in ("mid", "high"):
            if lvl == "high" or flip:
                c.zoom = [(0.0, 100.0 + st.punch_amt), (min(0.3, dur * 0.5), 100.0)]
            flip = not flip
        elif mode == "punch" and dur >= 1.5:                    # sokin joyda yumshoq yaqinlashish
            c.zoom = [(0.0, 100.0), (dur, 104.0)]
        c.glitch = st.glitch_fx and lvl == "high" and dur <= 0.8 and k % 2 == 1
        if k == 0:
            continue
        # o'tish (shu kadr boshida)
        kind = st.trans[{"intro": 0, "low": 0, "mid": 1, "high": 2}[lvl]]
        on_down = len(downs) and float(np.min(np.abs(downs - c.rec_in))) < 0.05
        if on_down and lvl == "high":
            c.hit = True
        if on_down and lvl == "high" and st.hit != TS.CUT:
            hits += 1
            if (hits - 1) % max(1, st.hit_every) == 0:
                kind = st.hit
        if kind == TS.CUT:
            continue
        prev = cuts[k - 1]
        if kind == TS.WHITE:
            sec = 4 / fps
        elif kind == TS.XD:
            sec = min(beat_len if lvl in ("intro", "low") else beat_len / 2, 0.8)
        else:                                               # qora, plagin
            sec = min(max(beat_len / 2, 0.4), 0.7)
        half = min(prev.tail, c.head, (prev.rec_out - prev.rec_in) / 2, dur / 2)
        if sec / 2 > half:
            sec = 2 * half
        if sec * fps < 2:
            continue                                        # zaxira yo'q - oddiy kesish
        c.trans_in = (kind, round(sec, 3))


HIGH_KEY = {"Exposure": 1.2, "Contrast": 45, "Whites": 40, "Blacks": -45, "Saturation": 0}
STRIP_POS = (0.5, 0.3, 0.7, 0.42, 0.6)


def decorate_klip(cuts: list[Cut], m: MusicInfo, st: Style, fps: float = 25.0) -> None:
    """Namuna videodagi tuzilma:
    1) kirish (~4 bit): qora fonda tor vertikal chiziqli kadrlar, chiziq joyi har bitda boshqa;
    2) o'rta (~40%): oq-qora yorqin (high-key) qism, oq chaqnash bilan boshlanadi, blur o'tishlar;
    3) oxiri: rangli qism qora chaqnash bilan boshlanadi, zarbda oq chaqnash, punch zoom, silkinish.
    Hamma kadrda asta yaqinlashish (zoom)."""
    n = len(cuts)
    if n < 6:
        return
    n_strip = min(4, max(2, n // 8))
    b_end = n_strip + max(3, int(0.4 * n))
    beat_len = 60.0 / m.tempo
    for k, c in enumerate(cuts):
        dur = c.rec_out - c.rec_in
        c.speed = 1.0
        c.trans_in = None
        if k < n_strip:                                   # 1) chiziqlar
            c.strip = STRIP_POS[k % len(STRIP_POS)]
            c.look = dict(HIGH_KEY, Saturation=60, Exposure=0.3)
            c.zoom = [(0.0, 100.0), (dur, 100.0 + st.zoom_amt * 0.6)]
            c.hit = False
            continue
        c.zoom = [(0.0, 100.0), (dur, 100.0 + st.zoom_amt)] if k % 2 == 0 else \
                 [(0.0, 100.0 + st.zoom_amt), (dur, 100.0)]
        if k < b_end:                                     # 2) oq-qora yorqin qism
            c.look = dict(HIGH_KEY)
            c.hit = False
            if k == n_strip:
                c.trans_in = (TS.WHITE, round(6 / fps, 3))
            elif k % 2 == 0 and min(cuts[k - 1].tail, c.head) > 0.2:
                c.trans_in = (TS.FX + "blur", round(min(0.4, beat_len * 0.5), 3))
            continue
        if k == b_end:                                    # 3) rangli qism - qora chaqnash bilan
            c.trans_in = (TS.BLACK, round(4 / fps, 3))
            c.hit = True
        elif c.hit and (k - b_end) % 4 == 0:
            c.trans_in = (TS.WHITE, round(4 / fps, 3))
        if c.hit:
            c.zoom = [(0.0, 100.0 + st.punch_amt), (min(0.3, dur * 0.5), 100.0)]
    for k in range(1, n):                                 # o'tish uchun zaxira yetmasa - oddiy kesish
        c, prev = cuts[k], cuts[k - 1]
        if c.trans_in and min(prev.tail, c.head) < c.trans_in[1] / 2:
            c.trans_in = None
