"""ffmpeg / ffprobe yo'li.

O'rnatilgan dasturda ular sama-engine.exe yonida turadi; sinov paytida
SAMA_FFMPEG_DIR yoki tizimdagi PATH ishlatiladi.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


def _find(name: str) -> str:
    exe = name + (".exe" if os.name == "nt" else "")
    dirs = []
    if os.environ.get("SAMA_FFMPEG_DIR"):
        dirs.append(Path(os.environ["SAMA_FFMPEG_DIR"]))
    if getattr(sys, "frozen", False):
        dirs.append(Path(sys.executable).parent)
    for d in dirs:
        if (d / exe).is_file():
            return str(d / exe)
    return shutil.which(name) or name


FFMPEG = _find("ffmpeg")
FFPROBE = _find("ffprobe")
