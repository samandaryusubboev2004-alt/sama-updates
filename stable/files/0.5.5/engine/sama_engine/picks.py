"""Treyler uchun qo'lda tanlangan kadrlar ("Treyler kadrlar" papkasi).

Montajchi yoqqan videolarini (butun fayl yoki Premiere'dan kesib chiqarilgan
bo'lak) shu papkaga aralash tashlaydi. Treyler avval shulardan yig'iladi,
yetmasa qolgani to'y videolaridan to'ldiriladi.

Tartib - suratga olingan vaqt bo'yicha:
* fayl kamera faylining nusxasi bo'lsa (nomi va hajmi bir xil) - o'sha klip
  "tanlangan" deb belgilanadi, joyi sinxrondan ma'lum;
* aks holda kamera soati (creation_time) bo'yicha to'y bo'limiga joylanadi;
* soati yo'q yoki to'y kunidan tashqari (masalan Premiere'dan eksport
  qilingan bo'lak) - fayl nomi tartibida treyler bo'ylab tekis taqsimlanadi.
"""
from __future__ import annotations

from pathlib import Path
from statistics import median
from typing import Optional

from .align import clock
from .probe import probe
from .sync import UNSYNCED, Clip, list_videos

PICK_NAMES = ("treyler", "trailer", "трейлер")
NEAR_S = 6 * 3600          # bo'lim vaqtidan shuncha uzoq bo'lsa - "vaqti noma'lum"


def is_picks_dir(name: str) -> bool:
    low = name.lower()
    return any(k in low for k in PICK_NAMES)


def find_picks_dir(root: Path) -> Optional[Path]:
    try:
        for d in sorted(root.iterdir()):
            if d.is_dir() and is_picks_dir(d.name) and any(True for _ in list_videos(d)):
                return d
    except OSError:
        pass
    return None


def _part_clock(part) -> Optional[tuple[float, float]]:
    """Bo'lim boshining kamera soati (s) va uzunligi."""
    offs, end = [], 0.0
    for c in part.clips:
        t = clock(c)
        if c.start is not None:
            end = max(end, c.start + c.duration)
            if t is not None and c.status != UNSYNCED:
                offs.append(t - c.start)
    return (median(offs), end) if offs else None


def load_picks(folder: Path, parts: list, progress=print) -> list[Clip]:
    """Papkadagi videolarni o'qib, har biriga .pick=True va .order_hint beradi.
    Kamera faylining nusxasi bo'lsa - qaytarilmaydi, asl klip belgilanadi."""
    originals = {}
    for pi, part in enumerate(parts):
        for c in part.clips:
            try:
                originals[(c.info.path.name.lower(), c.info.path.stat().st_size)] = c
            except OSError:
                pass
    clocks = [_part_clock(p) for p in parts]
    fresh: list[Clip] = []
    unknown: list[Clip] = []
    marked = 0
    for p in list_videos(folder):
        try:
            key = (p.name.lower(), p.stat().st_size)
        except OSError:
            continue
        orig = originals.get(key)
        if orig is not None:
            orig.pick = True
            marked += 1
            continue
        try:
            info = probe(p)
        except Exception as e:
            progress(f"  ! O'qib bo'lmadi: {p.name} ({e})")
            continue
        c = Clip(info=info, camera=1, status=UNSYNCED)
        c.pick = True
        c.order_hint = None
        t = clock(c)
        best = None
        if t is not None:
            for pi, pc in enumerate(clocks):
                if pc is None:
                    continue
                t0, length = pc
                rel = t - t0
                dist = 0.0 if 0 <= rel <= length else min(abs(rel), abs(rel - length))
                if dist < NEAR_S and (best is None or dist < best[0]):
                    best = (dist, pi, min(max(rel, 0.0), length))
        if best is not None:
            c.order_hint = best[1] * 1e6 + best[2]
        else:
            unknown.append(c)
        fresh.append(c)
    for j, c in enumerate(sorted(unknown, key=lambda x: x.info.path.name.lower())):
        c.order_hint = ("q", (j + 0.5) / len(unknown))      # treyler bo'ylab tekis
    progress(f"  Treyler kadrlar: {marked + len(fresh)} ta video"
             + (f" ({marked} tasi kamera faylining nusxasi)" if marked else "")
             + (f", {len(unknown)} tasining vaqti noma'lum - nomi tartibida" if unknown else ""))
    return fresh
