"""Aqlli kesish: har bir klipdagi yaroqsiz joylarni topish.

Natija: Segment ro'yxati (boshlanish, oxir, sabab). Sezgirlik 0..100:
past = faqat aniq yaroqsiz joylar kesiladi, yuqori = qattiqroq tanlanadi.

Sabablar:
  qorong'i        - kadr deyarli qora (qopqoq yopiq, chiroq o'chgan)
  kuygan          - kadr oqarib ketgan
  xira            - fokus yo'q (shu kameraning odatiy tiniqligiga nisbatan)
  silkingan       - kamera qattiq tebranmoqda
  ko'tarib ketilgan - keskin burilish / kamera ko'tarib yurilmoqda
                      (odatda yerga, shiftga yoki chetga qaragan joylar)
  bexosdan        - juda qisqa yozuv (tugma bexosdan bosilgan)
  harakatsiz      - uzoq vaqt hech narsa o'zgarmaydi (ixtiyoriy)
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .video_analysis import SAMPLE_FPS, VideoStats

DARK, BLOWN, BLUR, SHAKE, CARRY, ACCIDENT, STATIC = (
    "qorong'i", "kuygan", "xira", "silkingan", "ko'tarib ketilgan", "bexosdan", "harakatsiz")
PRIORITY = [ACCIDENT, DARK, BLOWN, CARRY, SHAKE, BLUR, STATIC]


@dataclass
class Segment:
    start: float
    end: float
    reason: str

    @property
    def duration(self) -> float:
        return self.end - self.start


@dataclass
class CutSettings:
    sensitivity: int = 55               # 0..100
    remove_static: bool = False
    min_bad: float = 0.8                # bundan qisqa yaroqsiz joy kesilmaydi (s)
    min_good: float = 1.2               # bundan qisqa yaxshi bo'lak ham tashlanadi (s)
    min_clip: float = 2.5               # bundan qisqa klip butunlay "bexosdan"
    static_len: float = 20.0


def _smooth(x: np.ndarray, sec: float) -> np.ndarray:
    k = max(1, int(round(sec * SAMPLE_FPS)))
    if k == 1 or len(x) == 0:
        return x
    return np.convolve(x, np.ones(k) / k, mode="same")


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j < n and mask[j]:
                j += 1
            out.append((i, j))
            i = j
        else:
            i += 1
    return out


def detect(stats: VideoStats, duration: float, camera_sharp: float | None,
           cfg: CutSettings = CutSettings()) -> list[Segment]:
    """Bitta klipdagi yaroqsiz joylar. camera_sharp - shu kamera kliplarining
    odatiy (median) tiniqligi; bitta klipning o'zi butunlay xira bo'lsa ham
    aniqlash uchun kerak."""
    if duration < cfg.min_clip:
        return [Segment(0.0, duration, ACCIDENT)]
    n = stats.n
    if n == 0:
        return []
    s = np.clip(cfg.sensitivity, 0, 100) / 100.0

    flags: dict[str, np.ndarray] = {}
    flags[DARK] = _smooth(stats.bright, 0.4) < (0.04 + 0.06 * s)
    flags[BLOWN] = (_smooth(stats.bright, 0.4) > (0.94 - 0.06 * s)) & (_smooth(stats.clipped, 0.4) > 0.6)

    ref = camera_sharp if camera_sharp else float(np.median(stats.sharp))
    usable = ~(flags[DARK] | flags[BLOWN])
    flags[BLUR] = (_smooth(stats.sharp, 0.6) < ref * (0.12 + 0.25 * s)) & usable

    mv = stats.motion
    speed = np.hypot(mv[:, 0], mv[:, 1])                       # piksel / namuna
    jerk = np.zeros(n)
    jerk[1:] = np.hypot(np.diff(mv[:, 0]), np.diff(mv[:, 1]))  # yo'nalish keskin o'zgarishi
    flags[SHAKE] = _smooth(jerk, 1.0) > (9.0 - 5.0 * s)
    flags[CARRY] = (_smooth(speed, 1.0) > (14.0 - 6.0 * s)) & (_smooth(jerk, 1.0) > (5.0 - 2.5 * s))
    flags[SHAKE] &= ~flags[CARRY]

    if cfg.remove_static:
        still = _smooth(stats.diff, 2.0) < 0.002
        static = np.zeros(n, bool)
        for a, b in _runs(still):
            if (b - a) / SAMPLE_FPS >= cfg.static_len:
                static[a:b] = True
        flags[STATIC] = static

    bad = np.zeros(n, bool)
    for v in flags.values():
        bad |= v

    # yaxshi joylar orasidagi qisqa "yomon" chaqnashlarni e'tiborsiz qoldirish
    for a, b in _runs(bad):
        if (b - a) / SAMPLE_FPS < cfg.min_bad:
            bad[a:b] = False
    # yomon joylar orasida qolgan juda qisqa yaxshi bo'laklarni ham tashlash
    for a, b in _runs(~bad):
        if (b - a) / SAMPLE_FPS < cfg.min_good and a > 0 and b < n:
            bad[a:b] = True

    segs: list[Segment] = []
    step = 1.0 / SAMPLE_FPS
    for a, b in _runs(bad):
        counts = {r: int(flags[r][a:b].sum()) for r in flags}
        reason = max(PRIORITY, key=lambda r: (counts.get(r, 0), -PRIORITY.index(r)))
        start = max(0.0, a * step - step / 2)
        end = min(duration, b * step - step / 2)
        if b == n:
            end = duration
        if a == 0:
            start = 0.0
        segs.append(Segment(round(start, 3), round(end, 3), reason))
    # klip boshida/oxirida qolgan juda qisqa yaxshi bo'lak ham bexosdan bo'lgan deb hisoblanadi
    if segs and segs[0].start < cfg.min_good and segs[0].start > 0:
        segs[0].start = 0.0
    if segs and duration - segs[-1].end < cfg.min_good and segs[-1].end < duration:
        segs[-1].end = duration
    return segs


def good_parts(duration: float, bad: list[Segment]) -> list[tuple[float, float]]:
    parts, t = [], 0.0
    for seg in sorted(bad, key=lambda s: s.start):
        if seg.start > t:
            parts.append((t, seg.start))
        t = max(t, seg.end)
    if t < duration:
        parts.append((t, duration))
    return parts
