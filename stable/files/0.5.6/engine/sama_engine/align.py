"""Kamera soati yordamida sinxronlash (zapisga yoki asosiy kameraga).

Nega kerak: to'yda zal aks-sadosi, baland musiqa, olomon shovqini va kameraning
avtomatik kuchaytirgichi (AGC) tufayli qisqa klipning ovozini 3 soatlik zapisdan
ishonchli topib bo'lmaydi - soxta o'xshashliklar ko'p. Lekin bitta kameraning
fayllari orasidagi vaqt kamera soatidan aniq ma'lum. Shuning uchun:

1. Har bir klip zapis bilan solishtiriladi (hamma mumkin bo'lgan joylar uchun ball).
2. Bitta kameraning hamma kliplari ballari kamera soati bo'yicha surilib qo'shiladi:
   to'g'ri joyda ular bir-birini kuchaytiradi, soxta joylar esa tarqoq qoladi.
   Natija - butun kameraning zapisdagi joyi (yuzlab klip birga "ovoz beradi").
3. Har bir klip shu taxminiy joy atrofida (±3 s) aniqlashtiriladi, soat
   siljishi (drift) to'g'rilanadi, oxirida 1 ms aniqlikda tekislanadi.
4. Ovozi tasdiqlamagan klip kamera soati bo'yicha joylanadi ("tekshiring").
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from statistics import median
from typing import Callable, Optional

import numpy as np

from .audio import FEATURE_RATE, LOUD_RATE, envelope_from_rms, loud_feature, rms_envelope
from .probe import probe_audio
from .sync import CHECK, SYNCED, UNSYNCED, ZAPIS_MIN_S, Clip, Zapis, synchronize

R = LOUD_RATE                 # 20 namuna/s
MIN_LEN_S = 8.0               # bundan qisqa ovoz bilan solishtirilmaydi
DRIFT_TOL_S = 0.75            # kamera soati yig'ilganda ruxsat etilgan noaniqlik
LOCAL_S = 3.0                 # klipni kamera joyi atrofida qidirish oralig'i
LOCK_Z = 7.0                  # kamera joyi umumiy fondan shuncha baland bo'lsin
LOCK_RATIO = 1.35             # va ikkinchi eng yaxshi joydan shuncha baland
CONFIRM_Z = 4.5               # klip o'z joyida tasdiqlandi (ovoz bo'yicha)
SOLO_RATIO = 2.0              # soatsiz klip yolg'iz topilsa: cho'qqilar nisbati
SOLO_Z = 9.0


@dataclass
class Ref:
    """Ma'lumotnoma signal (zapis yoki yig'ilgan kliplar) uch xil ko'rinishda."""
    loud: np.ndarray          # 50 ms balandlik - qidirish uchun
    env: np.ndarray           # 1 ms onset - aniqlashtirish uchun
    l1k: np.ndarray           # 1 ms balandlik - aniqlashtirish uchun


@dataclass
class Placed:
    start: float              # ma'lumotnoma (zapis) vaqtida, soniya
    status: str
    z: float
    method: str
    note: str = ""


# ------------------------------------------------------------------ yordamchilar
def maximum_filter1d(x: np.ndarray, size: int) -> np.ndarray:
    """Sirg'aluvchi maksimum (faqat numpy: o'rnatilgan dvigatelda scipy.ndimage bo'lmasligi mumkin)."""
    h = size // 2
    out = x.copy()
    for s in range(1, h + 1):
        np.maximum(out[s:], x[:-s], out=out[s:])
        np.maximum(out[:-s], x[s:], out=out[:-s])
    return out
def clock(c: Clip) -> Optional[float]:
    t = c.info.creation_time
    # fayl vaqti butun soniyagacha kesilgan bo'ladi: o'rtasini olamiz
    return t.timestamp() + (0.5 if t.microsecond == 0 else 0.0) if t is not None else None


def clip_features(c: Clip) -> None:
    """c.rms, c.env (1 ms onset) va c.loud (50 ms balandlik) ni tayyorlaydi."""
    if getattr(c, "loud", None) is not None:
        return
    rms = c.rms if len(getattr(c, "rms", ())) else (rms_envelope(c.info.path) if c.info.has_audio else np.zeros(0, np.float32))
    c.rms = rms
    c.loud = loud_feature(rms) if len(rms) else np.zeros(0, np.float32)
    c.l1k = loud_feature(rms, rate=FEATURE_RATE, detrend_s=2.0) if len(rms) else np.zeros(0, np.float32)
    if not len(c.env) and len(rms):
        c.env = envelope_from_rms(rms)


def xcorr_z(ref: np.ndarray, b: np.ndarray, min_overlap: Optional[int] = None) -> tuple[np.ndarray, int]:
    """GCC-PHAT: b ning ref ichidagi har bir boshlanish joyi uchun ball (z-shkala).

    Qaytaradi (z, lag0): z[k] - b ning ref dagi boshlanishi lag = k + lag0 da."""
    n = len(ref) + len(b) - 1
    nf = 1 << int(np.ceil(np.log2(n)))
    x = np.fft.rfft(ref, nf) * np.conj(np.fft.rfft(b, nf))
    x /= np.abs(x) + 1e-9
    c = np.roll(np.fft.irfft(x, nf), len(b) - 1)[:n]
    lag0 = -(len(b) - 1)
    lags = np.arange(n) + lag0
    ov = np.minimum(len(ref), lags + len(b)) - np.maximum(0, lags)
    valid = ov >= (max(MIN_LEN_S * R, 0.5 * len(b)) if min_overlap is None else min_overlap)
    if not valid.any():
        return np.zeros(0, np.float32), lag0
    v = c[valid]
    med = float(np.median(v))
    mad = float(np.median(np.abs(v - med))) * 1.4826 + 1e-12
    z = np.where(valid, (c - med) / mad, 0.0).astype(np.float32)
    return z, lag0


def _peak(z: np.ndarray, excl: int) -> tuple[int, float, float]:
    """(indeks, cho'qqi, ikkinchi cho'qqi ±excl dan tashqarida)."""
    i = int(np.argmax(z))
    rest = z.copy()
    rest[max(0, i - excl): i + excl + 1] = -np.inf
    second = float(rest.max()) if np.isfinite(rest).any() else 0.0
    return i, float(z[i]), second


def _parabola(z: np.ndarray, k: int) -> float:
    """Cho'qqining namunalar orasidagi aniq joyi (-0.5..0.5)."""
    if 0 < k < len(z) - 1:
        y0, y1, y2 = float(z[k - 1]), float(z[k]), float(z[k + 1])
        den = y0 - 2 * y1 + y2
        if den < 0:
            return max(-0.5, min(0.5, 0.5 * (y0 - y2) / den))
    return 0.0


def _robust_z(a: np.ndarray, v: float) -> float:
    med = float(np.median(a))
    mad = float(np.median(np.abs(a - med))) * 1.4826 + 1e-12
    return (v - med) / mad


def _curve(ref: np.ndarray, x: np.ndarray, c0: int, span: int) -> np.ndarray:
    out = np.full(2 * span + 1, -np.inf)
    for j, lag in enumerate(range(c0 - span, c0 + span + 1)):
        a0, b0 = max(0, lag), max(0, -lag)
        m = min(len(ref) - a0, len(x) - b0)
        if m >= MIN_LEN_S * FEATURE_RATE / 2:
            out[j] = float(np.dot(ref[a0:a0 + m], x[b0:b0 + m])) / np.sqrt(m)
    return out


def fine_lag(ref: Ref, c: Clip, coarse_s: float, span_ms: int = 40) -> float:
    """1 ms aniqlikda tekislash: uchta mustaqil baho medianasi.

    Zal aks-sadosi kamera ovozidagi "zarb"larni kechiktirib yoyadi: oddiy eng
    baland nuqta kamerani 2-3 kadr erta qo'yadi. Shuning uchun:
      1) qo'pol baho (50 ms) parabola bilan aniqlangan;
      2) onset egri chizig'ining keskin pasayish cheti (to'g'ri tovush kelgan payt);
      3) 1 ms balandlik egri chizig'i cho'qqisi.
    Bittasi adashsa ham median to'g'ri qoladi."""
    est = [coarse_s]
    c0 = int(round(coarse_s * FEATURE_RATE))
    if len(ref.env) and len(c.env):
        cv = _curve(ref.env, c.env, c0, span_ms)
        if np.isfinite(cv).any():
            cv = np.where(np.isfinite(cv), cv, np.nanmin(cv[np.isfinite(cv)]))
            cs = np.convolve(cv, np.ones(5) / 5, "same")
            d = 6
            D = np.full(len(cs), -np.inf)
            D[d:-d] = cs[:-2 * d] - cs[2 * d:]
            D[cs < cs.max() - 0.5 * (cs.max() - np.median(cs))] = -np.inf
            if np.isfinite(D).any():
                est.append((c0 - span_ms + int(np.argmax(D))) / FEATURE_RATE)
    if ref.l1k is not None and len(ref.l1k) and c.l1k is not None and len(c.l1k):
        cv = _curve(ref.l1k, c.l1k, c0, span_ms)
        if np.isfinite(cv).any():
            est.append((c0 - span_ms + int(np.argmax(cv))) / FEATURE_RATE)
    return float(np.median(est))


def _start_offsets(cams: list[Clip]) -> list[float]:
    """Kamera fayl vaqti boshlanishmi yoki tugashmi? Bir kameraning fayllari
    ustma-ust tushmasligi kerak - shu bo'yicha tanlaymiz."""
    have = sorted((c for c in cams if clock(c) is not None), key=clock)

    def overlaps(shift_end: bool) -> int:
        st = [(clock(c) - (c.duration if shift_end else 0.0), c.duration) for c in have]
        st.sort()
        return sum(1 for (a, d), (b, _) in zip(st, st[1:]) if b < a + d - 2.0)

    end = len(have) > 1 and overlaps(True) < overlaps(False)
    return [(-c.duration if end else 0.0) for c in cams]


# ------------------------------------------------------------------ bitta kamera
def place_camera(cams: list[Clip], ref: Ref,
                 progress: Callable[[str], None], label: str) -> dict[int, Placed]:
    """Bitta kameraning kliplarini ma'lumotnoma signaliga joylaydi."""
    out: dict[int, Placed] = {}
    feats = [(c, xcorr_z(ref.loud, c.loud)) for c in cams if len(c.loud) >= MIN_LEN_S * R]
    feats = [(c, zl) for c, zl in feats if len(zl[0])]
    timed = [c for c in cams if clock(c) is not None]
    locked = False
    locked_votes = 0
    if timed and feats:
        t0 = min(clock(c) for c in timed)
        best = None
        prior = _start_offsets(cams)
        hyps = {"prior": {id(c): s for c, s in zip(cams, prior)},
                "start": {id(c): 0.0 for c in cams},
                "end": {id(c): -c.duration for c in cams}}
        tol = int(DRIFT_TOL_S * R)
        dil = {id(c): maximum_filter1d(np.maximum(z, -2.0), 2 * tol + 1) for c, (z, _) in feats if clock(c) is not None}
        for name, sh in hyps.items():
            pos = {id(c): clock(c) - t0 + sh[id(c)] for c in timed}
            lo = min(lag0 - int(round(pos[id(c)] * R)) for c, (z, lag0) in feats if id(c) in dil)
            hi = max(lag0 + len(z) - int(round(pos[id(c)] * R)) for c, (z, lag0) in feats if id(c) in dil)
            acc = np.zeros(hi - lo, np.float32)
            for c, (z, lag0) in feats:
                if id(c) not in dil:
                    continue
                o = lag0 - int(round(pos[id(c)] * R)) - lo
                acc[o:o + len(z)] += dil[id(c)]
            i, pk, second = _peak(acc, int(10 * R))
            zz = _robust_z(acc, pk)
            ratio = (pk - float(np.median(acc))) / max(second - float(np.median(acc)), 1e-9)
            # "prior" (fayllar ustma-ust tushmasligi bo'yicha) birinchi; boshqasi faqat aniq ustun bo'lsa
            if best is None or zz > best[0] * 1.15:
                best = (zz, ratio, (i + lo) / R, pos, name)
        zz, ratio, origin, pos, hname = best
        locked = zz >= LOCK_Z and ratio >= LOCK_RATIO
        if not locked:
            # zaxira: yolg'iz aniq topilgan kliplar kameraning joyini "ovoz berib" belgilaydi
            solo = []
            for c, (z, lag0) in feats:
                if clock(c) is None:
                    continue
                i, pk, second = _peak(z, R)
                if pk >= SOLO_Z and pk / max(second, 1e-9) >= SOLO_RATIO:
                    solo.append((c, (i + lag0) / R, pk / max(second, 1e-9)))
            for name, sh in hyps.items():
                p2 = {id(c): clock(c) - t0 + sh[id(c)] for c in timed}
                cands = [s - p2[id(c)] for c, s, _ in solo]
                for o in cands:
                    votes = [x for x in cands if abs(x - o) <= 1.5]
                    strong = any(r >= 3.0 for c, s, r in solo if abs(s - p2[id(c)] - o) <= 1.5)
                    if len(votes) >= 2 or (votes and strong and len(solo) == 1):
                        if not locked or len(votes) > locked_votes:
                            locked, locked_votes = True, len(votes)
                            origin, pos, hname = float(median(votes)), p2, name
        progress(f"  {label}: kamera soati bo'yicha joyi {'topildi' if locked else 'topilmadi'} "
                 f"(ishonch {zz:.0f}, nisbat {ratio:.2f}" + (f", {locked_votes} klip tasdiqladi" if locked_votes else "") + ")")
    if locked:
        zmap = {id(c): zl for c, zl in feats}

        def local(c: Clip, expect: float, span: float) -> Optional[tuple[float, float]]:
            if id(c) not in zmap:
                return None
            z, lag0 = zmap[id(c)]
            e = int(round(expect * R)) - lag0
            a, b = max(0, e - int(span * R)), min(len(z), e + int(span * R) + 1)
            if b <= a:
                return None
            k = a + int(np.argmax(z[a:b]))
            return (k + lag0 + _parabola(z, k)) / R, float(z[k])

        # 1-o'tish: soat bo'yicha joy atrofida
        expect = {id(c): origin + pos[id(c)] for c in timed}
        found = {}
        for c in timed:
            r = local(c, expect[id(c)], LOCAL_S)
            if r and r[1] >= CONFIRM_Z:
                found[id(c)] = r
        # soat siljishi (drift): qoldiq = a + b * vaqt
        pts = [(pos[id(c)], found[id(c)][0] - expect[id(c)], found[id(c)][1]) for c in timed if id(c) in found]
        a_, b_ = 0.0, 0.0
        if len(pts) >= 3 and max(p for p, _, _ in pts) - min(p for p, _, _ in pts) > 300:
            P = np.array([p for p, _, _ in pts]); Rr = np.array([r for _, r, _ in pts]); W = np.array([w for _, _, w in pts])
            keep = np.ones(len(P), bool)
            for _ in range(3):
                b_, a_ = np.polyfit(P[keep], Rr[keep], 1, w=np.sqrt(W[keep]))
                keep = np.abs(Rr - (a_ + b_ * P)) < 0.5
                if keep.sum() < 3:
                    b_, a_ = 0.0, float(np.median(Rr))
                    break
            if abs(b_) > 2e-3:          # soatda 7 s dan ko'p siljish - ishonchsiz
                b_, a_ = 0.0, float(np.median(Rr))
        elif pts:
            a_ = float(median([r for _, r, _ in pts]))
        # 2-o'tish: siljish to'g'rilangan joy atrofida
        for c in timed:
            e = expect[id(c)] + a_ + b_ * pos[id(c)]
            r = local(c, e, 1.2)
            if r and r[1] >= CONFIRM_Z - 0.5:
                st = fine_lag(ref, c, r[0])
                out[id(c)] = Placed(st, SYNCED, 3.0 + min(r[1], 50) / 10, "ovoz + kamera soati")
            else:
                # zaif bo'lsa ham ovozdagi eng yaqin cho'qqi soatdan (1 s aniqlik) yaxshiroq
                w = local(c, e, 0.8)
                if w and w[1] >= 3.0:
                    e = fine_lag(ref, c, w[0])
                note = ("Ovoz aniq tasdiqlamadi, kamera soati bo'yicha joylandi" if c.info.has_audio
                        else "Ovoz yozilmagan, kamera soati bo'yicha joylandi")
                out[id(c)] = Placed(e, CHECK, 1.8, "kamera soati", note)
    # soatsiz (yoki kamera topilmagan) kliplar: yolg'iz qidiruv
    for c, (z, lag0) in feats:
        if id(c) in out:
            continue
        i, pk, second = _peak(z, R)
        ratio = pk / max(second, 1e-9)
        if pk >= SOLO_Z and ratio >= SOLO_RATIO:
            st = fine_lag(ref, c, (i + lag0 + _parabola(z, i)) / R)
            out[id(c)] = Placed(st, SYNCED, 2.2 + ratio / 4, "ovoz")
        elif pk >= SOLO_Z * 0.8 and ratio >= 1.5:
            out[id(c)] = Placed((i + lag0) / R, CHECK, 1.6, "ovoz", "Ovoz shovqinli, sinxronni ko'z bilan tasdiqlang")
    return out


# ------------------------------------------------------------------ hammasi
def _apply(clips: list[Clip], placed: dict[int, Placed]) -> None:
    for c in clips:
        p = placed.get(id(c))
        if p is None:
            continue
        c.start, c.status, c.z, c.method, c.note = p.start, p.status, p.z, p.method, p.note


def _tail_unplaced(clips: list[Clip], placed: dict[int, Placed]) -> None:
    """Joyi topilmaganlar: oxiriga, kamera bo'yicha ketma-ket (qizil)."""
    end = max((c.start + c.duration for c in clips if id(c) in placed), default=0.0)
    tail: dict[int, float] = {}
    for c in sorted(clips, key=lambda c: (clock(c) or 0.0, c.name)):
        if id(c) in placed:
            continue
        pos = tail.get(c.camera, end + 10.0)
        c.start, c.status, c.method = pos, UNSYNCED, ""
        c.note = "Ovoz bo'yicha topilmadi" if c.info.has_audio else "Ovoz yozilmagan"
        tail[c.camera] = pos + c.duration + 2.0


def _normalize(clips: list[Clip], zapis: Optional[Zapis]) -> None:
    t0 = min([c.start for c in clips] + ([zapis.start] if zapis else []))
    for c in clips:
        c.start -= t0
    if zapis:
        zapis.start -= t0


def _assemble(clips: list[Clip], starts: dict[int, float]) -> tuple[Ref, float]:
    """Kliplarni timeline bo'yicha bitta signalga yig'adi (asosiy kamera uchun)."""
    t0 = min(starts.values())
    end = max(starts[id(c)] + c.duration for c in clips if id(c) in starts) - t0
    loud = np.zeros(int(end * R) + 2, np.float32)
    env = np.zeros(int(end * FEATURE_RATE) + 2, np.float32)
    l1k = np.zeros(int(end * FEATURE_RATE) + 2, np.float32)
    for c in clips:
        if id(c) not in starts:
            continue
        a = starts[id(c)] - t0
        for arr, x, rate in ((loud, c.loud, R), (env, c.env, FEATURE_RATE), (l1k, c.l1k, FEATURE_RATE)):
            if x is not None and len(x):
                i = int(round(a * rate))
                seg = x[: max(0, len(arr) - i)]
                arr[i:i + len(seg)] = seg
    return Ref(loud, env, l1k), t0


def _mutual_refine(clips: list[Clip], placed: dict[int, Placed]) -> None:
    """Zapissiz: eng uzun klipdan boshlab "o'sib boruvchi" tekislash.

    Kamera soati faqat ±1 s aniqlik beradi. Shuning uchun eng uzun klip langar
    bo'ladi va har bir keyingi klip faqat ovoz bilan tasdiqlangan (aniq)
    kliplarga tekislanadi - soat xatosi bir klipdan boshqasiga o'tmaydi."""
    usable = [c for c in clips if id(c) in placed and len(c.loud) >= MIN_LEN_S * R]
    if not usable:
        return
    anchor = max(usable, key=lambda c: c.duration)
    exact = {id(anchor)}
    resid: dict[int, list[float]] = {}
    changed = True
    while changed:
        changed = False
        ex = [c for c in usable if id(c) in exact]
        cand = []
        for c in usable:
            if id(c) in exact:
                continue
            p = placed[id(c)]
            ov = sum(max(0.0, min(p.start + c.duration, placed[id(o)].start + o.duration) - max(p.start, placed[id(o)].start))
                     for o in ex if o.camera != c.camera)
            if ov >= MIN_LEN_S:
                cand.append((ov, c))
        for _, c in sorted(cand, key=lambda x: -x[0]):
            p = placed[id(c)]
            a, b = p.start - 3.0, p.start + c.duration + 3.0
            others = [o for o in usable if id(o) in exact and o.camera != c.camera
                      and placed[id(o)].start < b and placed[id(o)].start + o.duration > a]
            if not others:
                continue
            ref, t0 = _assemble(others, {id(o): placed[id(o)].start for o in others})
            z, lag0 = xcorr_z(ref.loud, c.loud, int(MIN_LEN_S * R))
            if not len(z):
                continue
            e = int(round((p.start - t0) * R)) - lag0
            lo, hi = max(0, e - int(1.5 * R)), min(len(z), e + int(1.5 * R) + 1)
            if hi <= lo:
                continue
            k = lo + int(np.argmax(z[lo:hi]))
            if z[k] >= CONFIRM_Z + 1.0:
                st = fine_lag(ref, c, (k + lag0 + _parabola(z, k)) / R) + t0
                resid.setdefault(c.camera, []).append(st - p.start)
                p.start, p.status, p.z = st, SYNCED, max(p.z, 3.0 + min(float(z[k]), 50) / 10)
                p.method = "ovoz + kamera soati"
                exact.add(id(c))
                changed = True
    # tasdiqlanmaganlar: kamerasining umumiy tuzatmasi bilan, "tekshiring"
    for c in clips:
        p = placed.get(id(c))
        if p is None or id(c) in exact:
            continue
        if resid.get(c.camera):
            p.start += float(median(resid[c.camera]))
        if p.status == SYNCED or p.method == "kamera soati (asosiy)":
            p.status, p.z = CHECK, 1.8
            p.method = "kamera soati"
            p.note = "Ovoz aniq tasdiqlamadi, kamera soati bo'yicha joylandi"
    placed[id(anchor)].method = "ovoz (langar)"


def fmt_offset(sec: float) -> str:
    """Soat farqi: +83.2 -> "1 daq 23 s oldinda"."""
    a = abs(sec)
    if a < 0.5:
        return "bir xil"
    m, x = divmod(int(round(a)), 60)
    h, m = divmod(m, 60)
    t = (f"{h} soat " if h else "") + (f"{m} daq " if m else "") + (f"{x} s" if x or not (h or m) else "")
    return t.strip() + (" oldinda" if sec > 0 else " orqada")


def align(clips: list[Clip], zapis_path: Optional[Path] = None, progress: Callable[[str], None] = print,
          min_zapis: float = ZAPIS_MIN_S, clock_mode: bool = False, offsets: Optional[dict] = None,
          report: Optional[dict] = None) -> Optional[Zapis]:
    """Hamma kliplarni sinxronlaydi. Zapis berilsa - zapisga, aks holda asosiy kameraga.
    Zapis qaytaradi (yoki None).

    clock_mode (Kuyov navkar): kameralar har xil joyda bo'lib ovozi mos kelmasa ham kliplar
    kamera soati bo'yicha joylanadi. Kameralar soati orasidagi farq ovozdan topiladi; topilmasa
    offsets {kamera: soniya} bilan beriladi (kamera soati shuncha oldinda; manfiy - orqada).
    report ga har kamera uchun topilgan farq yoziladi: {"cameras": {k: {"offset", "how"}}}."""
    offsets = {int(k): float(v) for k, v in (offsets or {}).items()}
    if not clips:
        return None
    for c in clips:
        clip_features(c)
    cams = sorted({c.camera for c in clips})
    by_cam = {k: [c for c in clips if c.camera == k] for k in cams}

    zapis = None
    if zapis_path is not None:
        try:
            info = probe_audio(zapis_path)
        except Exception as e:
            info = None
            progress(f"  ! Zapisni o'qib bo'lmadi: {zapis_path.name} ({e})")
        if info is not None and info.duration < min_zapis:
            progress(f"  ! {zapis_path.name} juda qisqa ({info.duration / 60:.0f} daq) - zapis emas")
            info = None
        if info is not None:
            progress(f"  Zapis: {zapis_path.name} ({info.duration / 3600:.0f} soat {info.duration % 3600 / 60:.0f} daq)")
            zr = rms_envelope(zapis_path)
            zl = loud_feature(zr)
            if len(zl):
                zref = Ref(zl, envelope_from_rms(zr), loud_feature(zr, rate=FEATURE_RATE, detrend_s=2.0))
            if not len(zl):
                progress("  ! Zapisda ovoz yo'q (jimjitlik)")
            else:
                placed: dict[int, Placed] = {}
                for k in cams:
                    placed.update(place_camera(by_cam[k], zref, progress, f"{k}-kamera"))
                good = sum(1 for p in placed.values() if p.status == SYNCED)
                if good:
                    _apply(clips, placed)
                    _tail_unplaced(clips, placed)
                    zapis = Zapis(info=info, start=0.0, matched=good, total=len(clips))
                    _normalize(clips, zapis)
                    progress(f"  Zapisga bog'landi: {good}/{len(clips)} klip aniq, "
                             f"{sum(1 for p in placed.values() if p.status == CHECK)} kamera soati bo'yicha")
                    return zapis
                progress("  ! Kameralar zapisga mos kelmadi - zapissiz davom etamiz")

    # zapissiz: asosiy kamera (soati bor, eng uzun) ma'lumotnoma bo'ladi
    timed_cams = [k for k in cams if sum(clock(c) is not None for c in by_cam[k]) >= max(1, len(by_cam[k]) // 2)]
    if (len(cams) < 2 and not clock_mode) or not timed_cams:
        synchronize(clips, progress)
        return None
    refcam = max(timed_cams, key=lambda k: sum(c.duration for c in by_cam[k] if len(c.loud)))
    ref = [c for c in by_cam[refcam] if clock(c) is not None]
    sh = _start_offsets(ref)
    starts = {id(c): clock(c) + s - offsets.get(refcam, 0.0) for c, s in zip(ref, sh)}
    rref, t0 = _assemble(ref, starts)
    placed = {id(c): Placed(starts[id(c)] - t0, SYNCED, 3.0, "kamera soati (asosiy)") for c in ref}
    cam_info = {refcam: {"offset": offsets.get(refcam, 0.0), "how": "asosiy"}}
    manual = set()

    def by_clock(k: int, off: float) -> dict:
        """Kamera kliplarining soat bo'yicha joyi (off - kamera soati shuncha oldinda)."""
        shk = dict(zip((id(c) for c in by_cam[k]), _start_offsets(by_cam[k])))
        return {id(c): clock(c) + shk[id(c)] - off - t0 for c in by_cam[k] if clock(c) is not None}

    for k in cams:
        if k == refcam:
            continue
        if clock_mode and k in offsets:
            for cid, st in by_clock(k, offsets[k]).items():
                placed[cid] = Placed(st, SYNCED, 2.5, "kamera soati (qo'lda)")
            manual.add(k)
            cam_info[k] = {"offset": offsets[k], "how": "qo'lda"}
            progress(f"  {k}-kamera: soat farqi qo'lda berilgan - {fmt_offset(offsets[k])}")
            continue
        placed.update(place_camera(by_cam[k], rref, progress, f"{k}-kamera"))
    # asosiy kameraning soatsiz kliplari: boshqalarga nisbatan
    rest = [c for c in by_cam[refcam] if id(c) not in placed]
    if rest:
        others = [c for c in clips if c.camera != refcam and id(c) in placed and placed[id(c)].status == SYNCED]
        if others:
            oref, ot0 = _assemble(others, {id(c): placed[id(c)].start for c in others})
            for c in rest:
                c2 = place_camera([c], oref, lambda *_: None, "")
                if id(c) in c2:
                    p = c2[id(c)]
                    p.start += ot0
                    placed[id(c)] = p
    _mutual_refine(clips, placed)
    if clock_mode:
        for k in cams:
            if k == refcam:
                continue
            clk = by_clock(k, 0.0)
            sure = [clk[id(c)] - placed[id(c)].start for c in by_cam[k]
                    if id(c) in placed and id(c) in clk and placed[id(c)].status == SYNCED]
            if k in manual:
                off = offsets[k] + (float(median(sure)) - offsets[k] if sure else 0.0)
                cam_info[k] = {"offset": round(off, 2), "how": "qo'lda" + (" + ovoz" if sure else "")}
            elif sure:
                off = float(median(sure))
                cam_info[k] = {"offset": round(off, 2), "how": "ovoz"}
                progress(f"  {k}-kamera soati: {fmt_offset(off)} (ovoz bo'yicha topildi)")
            else:
                off = 0.0
                cam_info[k] = {"offset": 0.0, "how": "soat"}
                # kamera sanasi/soati butunlay boshqa (masalan sozlanmagan, boshqa kun): asosiy kamera
                # yozgan vaqtdan 30 daqiqadan uzoq bo'lsa - boshlanishlari tenglashtiriladi
                ref_st = [placed[id(c)].start for c in by_cam[refcam] if id(c) in placed]
                if clk and ref_st:
                    lo, hi = min(clk.values()), max(clk.values())
                    if hi < min(ref_st) - 1800 or lo > max(ref_st) + 1800:
                        off = lo - min(ref_st)
                        cam_info[k] = {"offset": round(off, 2), "how": "soat"}
                progress(f"  ! {k}-kamera ovozi boshqalarga mos kelmadi - soati bo'yicha joylandi "
                         + (f"(soati juda farq qiladi: {fmt_offset(off)} - boshlanishi tenglashtirildi) " if off else "")
                         + "(soatlar farqi bo'lsa panelda kiriting)")
            # ovoz tasdiqlamagan va joyi topilmagan kliplar - kamera soati + topilgan farq bilan
            for c in by_cam[k]:
                if id(c) not in clk:
                    continue
                p = placed.get(id(c))
                if p is not None and p.status == SYNCED:
                    continue
                note = ("Kamera soati bo'yicha (soat farqi ovozdan topilgan)" if cam_info[k]["how"] != "soat"
                        else "Kamera soati bo'yicha - kameralar soati farqini tekshiring")
                placed[id(c)] = Placed(clk[id(c)] - off, CHECK, 1.8, "kamera soati", note)
    if clock_mode and placed:
        # boshqa kuni/vaqtda yozilgan fayllar (asosiy to'dadan 3 soatdan uzoq) timeline'ni cho'zmasin - oxiriga
        mid = float(median(p.start for p in placed.values()))
        far = [cid for cid, p in placed.items() if abs(p.start - mid) > 3 * 3600]
        for cid in far:
            del placed[cid]
        if far:
            progress(f"  ! {len(far)} ta fayl boshqa vaqtda yozilgan (3 soatdan uzoq) - oxiriga qo'yildi")
    if report is not None:
        # foydalanuvchi uchun farqlar eng kichik raqamli kameraga nisbatan (1-kamera = 0)
        base = cam_info.get(min(cams), {}).get("offset", 0.0)
        report["cameras"] = {int(k): {**v, "offset": round(v["offset"] - base, 2)} for k, v in sorted(cam_info.items())}
        report["refcam"] = int(refcam)
    _apply(clips, placed)
    _tail_unplaced(clips, placed)
    _normalize(clips, None)
    good = sum(1 for c in clips if c.status == SYNCED)
    progress(f"  Sinxron: {good}/{len(clips)} klip aniq (asosiy: {refcam}-kamera)"
             + (f", {sum(1 for c in clips if c.status == CHECK)} kamera soati bo'yicha" if clock_mode else ""))
    return None
