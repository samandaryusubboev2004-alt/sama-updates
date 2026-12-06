"""Sinxronlangan kliplarga aqlli kesishni qo'llash."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from statistics import median
from typing import Callable

from .smart_cut import CutSettings, detect
from .sync import Clip
from .video_analysis import analyze


def apply_cleanup(clips: list[Clip], cfg: CutSettings, hwaccel: str | None = None,
                  workers: int = 3, progress: Callable[[str], None] = print) -> None:
    stats = {}

    def run(c: Clip):
        return id(c), analyze(c.info.path, hwaccel)

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for k, (cid, st) in enumerate(ex.map(run, clips), 1):
            stats[cid] = st
            if k % 5 == 0 or k == len(clips):
                progress(f"  Video tahlili: {k}/{len(clips)}")

    # har bir kameraning odatiy tiniqligi: shu kamera kliplari medianasi
    cam_sharp: dict[int, float] = {}
    for cam in {c.camera for c in clips}:
        vals = [float(median(stats[id(c)].sharp)) for c in clips if c.camera == cam and stats[id(c)].n]
        if vals:
            cam_sharp[cam] = median(vals)

    for c in clips:
        c.stats = stats[id(c)]
        c.cam_sharp = cam_sharp.get(c.camera)
        c.bad = detect(stats[id(c)], c.duration, cam_sharp.get(c.camera), cfg)
