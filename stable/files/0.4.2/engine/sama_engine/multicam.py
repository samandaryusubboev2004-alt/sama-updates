"""Kamera tanlash: har bir lahzada qaysi kamera ekranda ko'rinadi.

Qoidalar (montajchi bilan kelishilgan):
  * Har 1 soniyada har bir kameraga ball qo'yiladi: kadr tiniqligi, yorug'ligi,
    barqarorligi (silkinmagani) va kadrdagi harakat (raqs, kirib kelish).
  * Yozmayotgan yoki yaroqsiz (kesilgan) joydagi kamera tanlanmaydi.
  * "Zaxira" kamera (Ronin, 1-kamera: doim yozib turadi) kamroq ko'rsatiladi -
    boshqalar o'chganda yoki yomon kadr berganda u qo'yiladi.
  * Montaj sakrab ketmasligi uchun: kadr kamida MIN_HOLD soniya turadi, boshqa
    kamera aniq yaxshiroq bo'lsagina o'tiladi, bitta kamera MAX_HOLD dan uzoq
    tursa yaxshi muqobilga o'tiladi. Musiqali (raqs) joylarda tezroq almashadi.

Natija - Shot ro'yxati. XML'da har bir kamera o'z yo'lagida qoladi: tanlangan
bo'lak yoqilgan, qolganlari o'chirilgan (Premiere'da bir bosishda almashtiriladi).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from statistics import median
from typing import Optional

import numpy as np

from .sync import UNSYNCED, Clip
from .video_analysis import SAMPLE_FPS

BACKBONE_FACTOR = 0.8        # zaxira kameraning bali shunga ko'paytiriladi
SWITCH_RATIO = 1.25          # yangi kamera shuncha marta yaxshi bo'lsa o'tiladi
ROTATE_RATIO = 0.8           # uzoq turganda: muqobil kamida shuncha yaxshi bo'lsin
MIN_SHOT = 3                 # bundan qisqa bo'laklar qo'shniga qo'shiladi


@dataclass
class Style:
    min_hold: int
    max_hold: int


CALM = Style(min_hold=8, max_hold=40)       # nutq, marosim
LIVELY = Style(min_hold=4, max_hold=15)     # musiqa, raqs


@dataclass
class Shot:
    start: float
    end: float
    camera: int


def backbone_camera(clips: list[Clip]) -> Optional[int]:
    """Zaxira kamera: 1-kamera bo'lsa o'sha, aks holda eng ko'p yozgani."""
    cams = {c.camera for c in clips if c.status != UNSYNCED}
    if not cams:
        return None
    if 1 in cams:
        return 1
    return max(cams, key=lambda k: sum(c.duration for c in clips if c.camera == k))


def _per_second(c: Clip, cam_diff: float) -> np.ndarray:
    """Klipning har bir soniyasi uchun ball (0..1). Stat bo'lmasa - 0.5."""
    n = int(math.floor(c.duration))
    if n <= 0:
        return np.zeros(0)
    st = c.stats
    if st is None or not st.n:
        return np.full(n, 0.5)
    k = SAMPLE_FPS
    m = min(st.n // k, n)

    def sec(x: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=float)[: m * k]
        return x.reshape(m, k).mean(axis=1) if m else np.zeros(0)

    ref = c.cam_sharp or float(np.median(st.sharp)) or 1.0
    sharp = np.clip(sec(st.sharp) / ref, 0, 1.5) / 1.5
    bright = 1.0 - np.clip(np.abs(sec(st.bright) - 0.45) / 0.4, 0, 1)
    mv = np.asarray(st.motion, dtype=float)
    jerk = np.zeros(len(mv))
    if len(mv) > 1:
        jerk[1:] = np.hypot(np.diff(mv[:, 0]), np.diff(mv[:, 1]))
    steady = 1.0 - np.clip(sec(jerk) / 8.0, 0, 1)
    act = np.clip(sec(st.diff) / (2.0 * cam_diff), 0, 1) if cam_diff > 0 else np.full(m, 0.5)
    score = 0.35 * sharp + 0.2 * bright + 0.25 * steady + 0.2 * act
    if m < n:                     # stat qisqa bo'lsa (oxirgi soniyalar) - oxirgi qiymat
        score = np.concatenate([score, np.full(n - m, score[-1] if m else 0.5)])
    return score


def _scores(clips: list[Clip], length: int) -> dict[int, np.ndarray]:
    """{kamera: ball[soniya]} ; NaN - kamera bu soniyada yaroqsiz yoki yozmayapti."""
    cams = sorted({c.camera for c in clips})
    out = {k: np.full(length, np.nan) for k in cams}
    for cam in cams:
        diffs = [float(np.median(c.stats.diff)) for c in clips
                 if c.camera == cam and c.stats is not None and c.stats.n]
        cam_diff = median(diffs) if diffs else 0.0
        for c in clips:
            if c.camera != cam or c.status == UNSYNCED or c.start is None:
                continue
            sc = _per_second(c, cam_diff)
            first = int(math.ceil(c.start - 1e-6))           # klip to'liq qoplagan soniyalar
            for g in range(first, min(length, int(math.floor(c.start + c.duration + 1e-6)))):
                local = g - c.start
                li = int(local)
                if li >= len(sc) or local + 1 > c.duration + 1e-6:
                    break
                if any(b.start - 0.2 < local + 1 and local < b.end + 0.2 for b in c.bad):
                    continue
                v = sc[li]
                cur = out[cam][g]
                out[cam][g] = v if np.isnan(cur) else max(cur, v)
    return out


def _style_at(t: int, chapters: list | None) -> Style:
    for ch in chapters or []:
        if ch.start <= t < ch.end:
            return LIVELY if getattr(ch, "kind", "") in ("musiqa", "music") else CALM
    return CALM


def choose(clips: list[Clip], length: float, chapters: list | None = None,
           backbone: Optional[int] = None) -> list[Shot]:
    """Timeline (0..length soniya) bo'yicha kameralar ketma-ketligi."""
    T = int(math.ceil(length))
    if T <= 0 or not clips:
        return []
    sc = _scores(clips, T)
    if backbone is None:
        backbone = backbone_camera(clips)
    if backbone in sc:
        sc[backbone] = sc[backbone] * BACKBONE_FACTOR
    cams = sorted(sc)

    def ok(cam: int, t: int) -> bool:
        return 0 <= t < T and not np.isnan(sc[cam][t])

    def ahead(cam: int, t: int, n: int) -> int:
        k = 0
        while k < n and ok(cam, t + k):
            k += 1
        return k

    pick: list[Optional[int]] = [None] * T
    cur: Optional[int] = None
    held = 0
    for t in range(T):
        style = _style_at(t, chapters)
        avail = [k for k in cams if ok(k, t)]
        if not avail:
            cur, held = None, 0
            continue
        # uzoq davom etadigan kameralar afzal (kesish keyingi soniyada qaytmasin)
        steady = [k for k in avail if ahead(k, t, style.min_hold) >= min(style.min_hold, 3)] or avail
        best = max(steady, key=lambda k: sc[k][t])
        if cur not in avail:
            cur, held = best, 0
        elif best != cur and held >= style.min_hold and sc[best][t] > sc[cur][t] * SWITCH_RATIO:
            cur, held = best, 0
        elif held >= style.max_hold:
            others = [k for k in steady if k != cur and sc[k][t] >= sc[cur][t] * ROTATE_RATIO]
            if others:
                cur, held = max(others, key=lambda k: sc[k][t]), 0
        pick[t] = cur
        held += 1

    # qisqa bo'laklarni qo'shnisiga qo'shish (agar qo'shni kamera o'sha joyda yozayotgan bo'lsa)
    runs = _runs(pick)
    for i, (a, b, cam) in enumerate(runs):
        if cam is None or b - a >= MIN_SHOT:
            continue
        for j in (i - 1, i + 1):
            if 0 <= j < len(runs) and runs[j][2] is not None and all(ok(runs[j][2], t) for t in range(a, b)):
                for t in range(a, b):
                    pick[t] = runs[j][2]
                break
    shots = [Shot(float(a), float(b), cam) for a, b, cam in _runs(pick) if cam is not None]
    if shots and shots[-1].end >= T:
        shots[-1].end = float(length)
    return shots


def _runs(pick: list) -> list[tuple[int, int, Optional[int]]]:
    out = []
    a = 0
    for t in range(1, len(pick) + 1):
        if t == len(pick) or pick[t] != pick[a]:
            out.append((a, t, pick[a]))
            a = t
    return out


def summary(shots: list[Shot]) -> dict:
    """Hisobot uchun: kameralar ulushi va kadrlar uzunligi."""
    if not shots:
        return {}
    total = sum(s.end - s.start for s in shots) or 1.0
    share = {}
    for s in shots:
        share[s.camera] = share.get(s.camera, 0.0) + s.end - s.start
    lens = sorted(s.end - s.start for s in shots)
    return {"shots": len(shots), "median_len": lens[len(lens) // 2],
            "share": {str(k): round(v / total * 100) for k, v in sorted(share.items())}}
