"""3 (yoki undan ko'p) kamerani ovoz bo'yicha sinxronlash.

Usul:
  1. Har bir klipdan ovoz "barmoq izi" olinadi (audio.onset_envelope).
  2. Turli kameralardagi har bir juft klip solishtiriladi (cross-correlation):
     qaysi siljishda ovozlar eng yaxshi mos kelishi va bu qanchalik ishonchli.
  3. Eng ishonchli moslashuvlardan boshlab kliplar guruhlarga birlashtiriladi
     (union-find). Eng katta guruh asosiy timeline bo'ladi.
  4. Asosiy guruhga ulanmagan kliplar kamera soati (fayl vaqti) bo'yicha
     taxminiy joyiga qo'yiladi va "sinxron yo'q" (qizil) deb belgilanadi.
"""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from typing import Callable, Optional

import numpy as np
from scipy import signal

from .audio import FEATURE_RATE, envelope_from_rms, rms_envelope
from .probe import AudioInfo, MediaInfo, list_videos, probe, probe_audio

COARSE = 10                  # 1 kHz -> 100 Hz qo'pol qidiruv uchun
# Ishonch = eng baland cho'qqi / ikkinchi cho'qqi. O'lchovlar (sinov to'plami):
# mos kelmaydigan juftlar 1.0-1.4, to'g'ri juftlar 1.7-9.9.
GOOD_RATIO = 2.2             # bundan yuqori: aniq (yashil)
CHECK_RATIO = 1.5            # bu oraliqda: tekshiring (sariq); pastida: rad etiladi
MIN_Z = 20.0                 # cho'qqi umumiy fondan kamida shuncha baland bo'lishi kerak
MIN_OVERLAP_S = 8.0          # kamida shuncha soniya ustma-ust tushishi kerak
CONTINUATION_TOL_S = 2.0     # kamera soati bo'yicha fayllar orasidagi ruxsat etilgan uzilish

SYNCED, CHECK, UNSYNCED = "synced", "check", "unsynced"


@dataclass
class Clip:
    info: MediaInfo
    camera: int
    env: np.ndarray = field(repr=False, default_factory=lambda: np.zeros(0, np.float32))
    rms: np.ndarray = field(repr=False, default_factory=lambda: np.zeros(0, np.float32))
    loud: Optional[np.ndarray] = field(repr=False, default=None)
    l1k: Optional[np.ndarray] = field(repr=False, default=None)
    start: Optional[float] = None       # timeline'dagi boshlanishi (soniya)
    status: str = UNSYNCED
    z: float = 0.0                      # eng yaxshi moslashuv ishonchi (cho'qqilar nisbati)
    method: str = ""
    note: str = ""
    bad: list = field(default_factory=list)   # smart_cut.Segment ro'yxati
    stats: object = field(default=None, repr=False)   # video_analysis.VideoStats
    cam_sharp: Optional[float] = None

    @property
    def name(self) -> str:
        return self.info.path.name

    @property
    def duration(self) -> float:
        return self.info.duration

    @property
    def confidence(self) -> int:
        """Inson uchun tushunarli ishonch foizi (0-100)."""
        if self.status == UNSYNCED:
            return 0
        if self.method == "reference":
            return 100
        return int(max(0, min(99, 50 + (self.z - CHECK_RATIO) / (3.0 - CHECK_RATIO) * 49)))


@dataclass
class Match:
    a: int
    b: int
    offset: float        # b.start - a.start (soniya)
    z: float


_CAM_RE = re.compile(r"(?:kamera|camera|kam|cam|камера)\s*[-_ #]?\s*(\d+)|(\d+)\s*[-_ ]?\s*(?:kamera|camera|kam|cam|камера)",
                     re.IGNORECASE)


def camera_number(rel: Path) -> Optional[int]:
    """'1-kamera', 'Kamera 2', 'cam3' kabi papka nomidan kamera raqamini topadi.
    Avval "kamera" so'zi bor papka qidiriladi, bo'lmasa nomida raqam bor birinchi papka."""
    dirs = rel.parts[:-1]
    for part in dirs:
        m = _CAM_RE.search(part)
        if m:
            return int(m.group(1) or m.group(2))
    for part in dirs:
        m = re.search(r"(\d+)", part)
        if m:
            return int(m.group(1))
    return None


def _pool(x: np.ndarray, k: int) -> np.ndarray:
    n = len(x) // k
    return x[: n * k].reshape(n, k).mean(axis=1) if n else np.zeros(0, x.dtype)


def match_pair(ea: np.ndarray, eb: np.ndarray) -> Optional[tuple[float, float]]:
    """b klip a klipga nisbatan qayerda boshlanishini topadi (GCC-PHAT).

    PHAT "oqartirish" musiqaning takrorlanuvchi ritmi (har 0.5 s dagi baraban)
    yaratadigan soxta cho'qqilarni so'ndiradi va faqat o'ziga xos tovushlar
    (chapak, qadah, qichqiriq) bo'yicha moslashtiradi.

    Qaytaradi: (offset_soniya, ishonch) yoki None. offset = b.start - a.start.
    ishonch = eng baland cho'qqi / keyingi eng baland cho'qqi (±1 s dan tashqarida).
    """
    if len(ea) < MIN_OVERLAP_S * FEATURE_RATE or len(eb) < MIN_OVERLAP_S * FEATURE_RATE:
        return None
    ca, cb = _pool(ea, COARSE), _pool(eb, COARSE)
    n = len(ca) + len(cb) - 1
    nfft = 1 << int(np.ceil(np.log2(n)))
    x = np.fft.rfft(ca, nfft) * np.conj(np.fft.rfft(cb, nfft))
    x /= np.abs(x) + 1e-9
    corr = np.roll(np.fft.irfft(x, nfft), len(cb) - 1)[:n]
    lags = np.arange(-(len(cb) - 1), len(ca))          # lag = b ning a ichidagi boshlanishi
    overlap = np.minimum(len(ca), lags + len(cb)) - np.maximum(0, lags)
    valid = overlap >= MIN_OVERLAP_S * FEATURE_RATE / COARSE
    if not valid.any():
        return None
    score = np.where(valid, corr, 0.0)
    vals = score[valid]
    med = float(np.median(vals))
    mad = float(np.median(np.abs(vals - med))) * 1.4826 + 1e-12
    i = int(np.argmax(score))
    z = (score[i] - med) / mad
    guard = int(FEATURE_RATE / COARSE)
    rest = score.copy()
    rest[max(0, i - guard): i + guard + 1] = -np.inf
    rest[~valid] = -np.inf
    second = float(rest.max()) if np.isfinite(rest).any() else med
    ratio = float((score[i] - med) / max(second - med, 1e-12))
    if z < MIN_Z:
        ratio = min(ratio, CHECK_RATIO - 0.01)
    coarse_lag = int(lags[i]) * COARSE

    # aniqlashtirish: 1 ms qadamda ±30 ms atrofida
    best, best_lag = -np.inf, coarse_lag
    for lag in range(coarse_lag - 30, coarse_lag + 31):
        a0, b0 = max(0, lag), max(0, -lag)
        m = min(len(ea) - a0, len(eb) - b0)
        if m <= 0:
            continue
        v = float(np.dot(ea[a0:a0 + m], eb[b0:b0 + m])) / np.sqrt(m)
        if v > best:
            best, best_lag = v, lag
    return best_lag / FEATURE_RATE, ratio


class _UF:
    def __init__(self, n: int):
        self.parent = list(range(n))
        self.off = [0.0] * n            # tugunning ildizga nisbatan siljishi

    def find(self, x: int) -> tuple[int, float]:
        if self.parent[x] == x:
            return x, 0.0
        root, o = self.find(self.parent[x])
        self.parent[x] = root
        self.off[x] += o
        return root, self.off[x]

    def union(self, a: int, b: int, offset: float) -> bool:
        """b.start - a.start = offset deb birlashtiradi."""
        ra, oa = self.find(a)
        rb, ob = self.find(b)
        if ra == rb:
            return False
        # rb ildizi ra ga ulanadi: pos(rb) = pos(a) + offset - ob = oa + offset - ob
        self.parent[rb] = ra
        self.off[rb] = oa + offset - ob
        return True


def load_clips(folder: Path, progress: Callable[[str], None] = print, workers: int = 4) -> list[Clip]:
    clips: list[Clip] = []
    for p in list_videos(folder):
        cam = camera_number(p.relative_to(folder))
        if cam is None:
            progress(f"  ! Kamera papkasi aniqlanmadi, o'tkazib yuborildi: {p.name}")
            continue
        try:
            info = probe(p)
        except Exception as e:      # buzilgan fayl butun ishni to'xtatmasin
            progress(f"  ! O'qib bo'lmadi: {p.name} ({e})")
            continue
        clips.append(Clip(info=info, camera=cam))

    def load_env(c: Clip) -> None:
        if c.info.has_audio:
            c.rms = rms_envelope(c.info.path)
            c.env = envelope_from_rms(c.rms) if len(c.rms) else c.rms

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, _ in enumerate(ex.map(load_env, clips), 1):
            if i % 10 == 0 or i == len(clips):
                progress(f"  Ovoz tahlili: {i}/{len(clips)}")
    return clips


def synchronize(clips: list[Clip], progress: Callable[[str], None] = print) -> list[Clip]:
    n = len(clips)
    if n == 0:
        return clips
    pairs = [(i, j) for i in range(n) for j in range(i + 1, n)
             if clips[i].camera != clips[j].camera and len(clips[i].env) and len(clips[j].env)]
    progress(f"  Solishtiriladigan juftlar: {len(pairs)}")

    def run(pair: tuple[int, int]) -> Optional[Match]:
        i, j = pair
        r = match_pair(clips[i].env, clips[j].env)
        if r is None or r[1] < CHECK_RATIO:
            return None
        return Match(i, j, r[0], r[1])

    matches: list[Match] = []
    with ThreadPoolExecutor(max_workers=4) as ex:
        for k, m in enumerate(ex.map(run, pairs), 1):
            if m:
                matches.append(m)
            if k % 200 == 0:
                progress(f"  ... {k}/{len(pairs)}")

    # Bitta kameraning ketma-ket fayllari: kamera uzun yozuvni bo'lib yozadi
    # (masalan, har 4 GB da), keyingi fayl oldingisi tugagan zahoti boshlanadi.
    # Kamera soati bo'yicha shunday bo'lsa, ular aniq "davomi" sifatida ulanadi.
    continuations: list[Match] = []
    for cam in {c.camera for c in clips}:
        idx = sorted((i for i in range(n) if clips[i].camera == cam and clips[i].info.creation_time),
                     key=lambda i: clips[i].info.creation_time)
        for a, b in zip(idx, idx[1:]):
            gap = (clips[b].info.creation_time.timestamp()
                   - clips[a].info.creation_time.timestamp() - clips[a].duration)
            if abs(gap) <= CONTINUATION_TOL_S:
                continuations.append(Match(a, b, clips[a].duration, GOOD_RATIO))
    if continuations:
        progress(f"  Ketma-ket fayllar: {len(continuations)}")

    # eng ishonchlilaridan boshlab birlashtirish (ovoz moslashuvi birinchi)
    uf = _UF(n)
    matches.sort(key=lambda m: -m.z)
    for m in matches + continuations:
        if uf.union(m.a, m.b, m.offset):
            for idx in (m.a, m.b):
                clips[idx].z = max(clips[idx].z, m.z)

    groups: dict[int, list[int]] = {}
    for i in range(n):
        root, off = uf.find(i)
        groups.setdefault(root, []).append(i)
        clips[i].start = off
    main_root = max(groups, key=lambda r: (len({clips[i].camera for i in groups[r]}),
                                           sum(clips[i].duration for i in groups[r])))
    main = groups[main_root]
    for i in main:
        c = clips[i]
        c.method = "ovoz"
        c.status = SYNCED if c.z >= GOOD_RATIO else CHECK
    if len(main) == 1:      # hech narsa ulanmadi
        clips[main[0]].status = UNSYNCED

    # har bir kamera soatining asosiy timeline'ga nisbatan farqi
    cam_offset: dict[int, float] = {}
    by_cam: dict[int, list[float]] = {}
    for i in main:
        c = clips[i]
        if c.info.creation_time and c.status != UNSYNCED:
            by_cam.setdefault(c.camera, []).append(c.start - c.info.creation_time.timestamp())
    for cam, vals in by_cam.items():
        cam_offset[cam] = median(vals)
    any_offset = median(cam_offset.values()) if cam_offset else None

    end_of_main = max((clips[i].start + clips[i].duration for i in main), default=0.0)
    tail: dict[int, float] = {}
    for root, members in groups.items():
        if root == main_root:
            continue
        # guruhni kamera soati bo'yicha joylash
        est = []
        for i in members:
            c = clips[i]
            off = cam_offset.get(c.camera, any_offset)
            if c.info.creation_time and off is not None:
                est.append(c.info.creation_time.timestamp() + off - c.start)
        for i in members:
            c = clips[i]
            c.status = UNSYNCED
            if est:
                c.start = c.start + median(est)
                c.method = "fayl vaqti"
                c.note = ("Ovoz bo'yicha topilmadi, kamera soati bo'yicha joylandi"
                          if c.info.has_audio else "Ovoz yozilmagan, kamera soati bo'yicha joylandi")
            else:
                pos = tail.get(c.camera, end_of_main + 10.0)
                c.start = pos
                tail[c.camera] = pos + c.duration + 2.0
                c.method = "oxiriga qo'yildi"
                c.note = "Na ovoz, na fayl vaqti bo'yicha joylab bo'lmadi: sequence oxiriga qo'yildi"

    t0 = min(c.start for c in clips)
    for c in clips:
        c.start -= t0
    return clips


# ---------------------------------------------------------------- zapis (toza ovoz)
ZAPIS_MIN_S = 15 * 60        # bundan qisqa audio - zapis emas (qo'shiq)


@dataclass
class Zapis:
    info: AudioInfo
    start: float = 0.0       # timeline'dagi boshlanishi (soniya; manfiy bo'lishi mumkin)
    matched: int = 0         # zapisga aniq moslashgan kliplar soni
    total: int = 0

    @property
    def path(self) -> Path:
        return self.info.path


def sync_to_zapis(clips: list[Clip], path: Path, progress: Callable[[str], None] = print,
                  min_duration: float = ZAPIS_MIN_S, workers: int = 4) -> Optional[Zapis]:
    """Kameralarni to'ydagi ovoz qurilmasidan yozilgan toza zapisga bog'laydi.

    Har bir klip zapisga alohida solishtiriladi va o'z joyiga qo'yiladi. Shu tufayli
    soatlar farqi (drift) ham to'g'rilanadi: har bir fayl zapisdagi aniq joyiga
    tushadi. Zapisga topilmagan kliplar oddiy sinxron natijasida qoladi.
    """
    try:
        info = probe_audio(path)
    except Exception as e:
        progress(f"  ! Zapisni o'qib bo'lmadi: {path.name} ({e})")
        return None
    if info.duration < min_duration:
        progress(f"  ! {path.name} juda qisqa ({info.duration / 60:.0f} daq) - zapis emas, e'tiborsiz qoldirildi")
        return None
    progress(f"  Zapis: {path.name} ({info.duration / 3600:.0f} soat {info.duration % 3600 / 60:.0f} daq)")
    zenv = envelope_from_rms(rms_envelope(path))
    if not len(zenv):
        progress("  ! Zapisda ovoz yo'q (jimjitlik)")
        return None

    cand = [c for c in clips if len(c.env)]

    def run(c: Clip):
        return match_pair(zenv, c.env)

    res: dict[int, tuple[float, float]] = {}
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 4))) as ex:
        for k, (c, r) in enumerate(zip(cand, ex.map(run, cand)), 1):
            if r is not None and r[1] >= GOOD_RATIO:
                res[id(c)] = r
            if k % 5 == 0 or k == len(cand):
                progress(f"  Zapisga solishtirish: {k}/{len(cand)}")
    z = Zapis(info=info, total=len(clips), matched=len(res))
    if not res:
        progress("  ! Kameralar zapisga mos kelmadi - zapissiz davom etamiz")
        return None

    # zapisning timeline'dagi joyi: allaqachon sinxron kliplar bo'yicha (median)
    est = [c.start - res[id(c)][0] for c in clips if id(c) in res and c.status != UNSYNCED]
    if not est:
        est = [-res[id(c)][0] for c in clips if id(c) in res][:1]
    z.start = median(est)
    for c in clips:
        r = res.get(id(c))
        if r is None:
            continue
        c.start = z.start + r[0]
        c.z = max(c.z, r[1])
        c.status = SYNCED
        c.method = "zapis"
        c.note = ""
    t0 = min(c.start for c in clips)
    for c in clips:
        c.start -= t0
    z.start -= t0
    progress(f"  Zapisga bog'landi: {z.matched}/{z.total} klip")
    return z
