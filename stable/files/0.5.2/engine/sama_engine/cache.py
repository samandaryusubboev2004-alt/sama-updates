"""Tahlil natijalarini diskda saqlash (kesh).

Bitta fayl bir marta tahlil qilinadi: keyingi safar ("ter" dan keyin "treyler",
sezgirlikni o'zgartirib qayta ishga tushirish) natija darhol keshdan olinadi.
Fayl o'zgarsa (hajmi yoki vaqti), kesh avtomatik yangilanadi.

Joyi: Windows — %LOCALAPPDATA%\\SamaProduction\\cache, boshqalarda ~/.cache/sama-production
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Callable

import numpy as np

VERSION = "1"


def cache_dir() -> Path:
    base = os.environ.get("SAMA_CACHE") or (
        Path(os.environ["LOCALAPPDATA"]) / "SamaProduction" / "cache" if os.environ.get("LOCALAPPDATA")
        else Path.home() / ".cache" / "sama-production")
    p = Path(base)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _key(path: Path, kind: str) -> str:
    st = path.stat()
    raw = f"{VERSION}|{kind}|{path.resolve()}|{st.st_size}|{int(st.st_mtime)}"
    return hashlib.sha1(raw.encode()).hexdigest()


def cached(path: Path, kind: str, compute: Callable[[], dict[str, np.ndarray]]) -> dict[str, np.ndarray]:
    """compute() natijasini (nomlangan massivlar) keshdan oladi yoki hisoblab saqlaydi."""
    if os.environ.get("SAMA_NO_CACHE"):
        return compute()
    f = cache_dir() / f"{_key(path, kind)}.npz"
    if f.exists():
        try:
            with np.load(f) as z:
                return {k: z[k] for k in z.files}
        except Exception:
            f.unlink(missing_ok=True)
    data = compute()
    tmp = f.with_name(f.stem + ".tmp.npz")
    np.savez_compressed(tmp, **data)
    os.replace(tmp, f)
    return data
