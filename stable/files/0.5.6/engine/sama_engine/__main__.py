"""Buyruq qatori:

    python -m sama_engine sync "D:/To'ylar/Aziz-Madina/Nikoh" --name Nikoh

Papka ichida kamera papkalari bo'lishi kerak: "1-kamera", "2-kamera", "3-kamera"
(nomida raqam bo'lsa yetarli: "Kamera 1", "cam2" ham bo'ladi).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from . import multicam, sections
from .align import align
from .cleanup import apply_cleanup
from .smart_cut import CutSettings
from .probe import probe_audio
from .sync import _CAM_RE, CHECK, SYNCED, UNSYNCED, ZAPIS_MIN_S, load_clips, sync_to_zapis, synchronize
from . import trailer_styles
from .picks import find_picks_dir, is_picks_dir, load_picks
from .xml_export import sequence_fps, trailer_fx, write_trailer_xml, write_xml

AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}


def _tc(sec: float, fps: float) -> str:
    fr = round(sec * fps)
    f = round(fps)
    return f"{fr // (3600 * f):02d}:{fr // (60 * f) % 60:02d}:{fr // f % 60:02d}:{fr % f:02d}"


def _parse_offsets(items: list[str]) -> dict[int, float]:
    """"2=+83", "3=-1:20", "2=+1:02:05" -> {2: 83.0, 3: -80.0, ...} (kamera soati shuncha oldinda)."""
    out = {}
    for it in items:
        try:
            k, v = it.split("=", 1)
            v = v.strip().replace(",", ".")
            sign = -1.0 if v.startswith("-") else 1.0
            sec = 0.0
            for part in v.lstrip("+-").split(":"):
                sec = sec * 60 + float(part or 0)
            out[int(k)] = sign * sec
        except ValueError:
            print(f"  ! Soat farqi tushunarsiz: {it}")
    return out


def cmd_sync(args: argparse.Namespace) -> int:
    folder = Path(args.folder)
    if not folder.is_dir():
        print(f"Papka topilmadi: {folder}")
        return 2
    name = args.name or folder.name
    t0 = time.time()
    cut = getattr(args, "cut", False)
    montaj = cut and getattr(args, "montaj", False)
    zapis_path = Path(args.zapis) if getattr(args, "zapis", None) else None
    steps = 3 + (2 if cut else 0) + (1 if montaj else 0)
    k = 0

    def step(text: str) -> None:
        nonlocal k
        k += 1
        print(f"[{k}/{steps}] {text}")

    step(f"Fayllar o'qilmoqda: {folder}")
    clips = load_clips(folder, workers=args.workers)
    if not clips:
        print("Video topilmadi.")
        return 1
    step(f"Sinxronlanmoqda: {len(clips)} klip, kameralar: {sorted({c.camera for c in clips})}"
         + (" + zapis" if zapis_path else ""))
    if zapis_path and not zapis_path.is_file():
        print(f"  ! Zapis topilmadi: {zapis_path}")
        zapis_path = None
    clock_mode = bool(getattr(args, "clock", False))
    offsets = _parse_offsets(getattr(args, "offset", None) or [])
    ainfo: dict = {}
    zapis = align(clips, None if clock_mode else zapis_path, min_zapis=getattr(args, "zapis_min", None) or ZAPIS_MIN_S,
                  clock_mode=clock_mode, offsets=offsets, report=ainfo)
    if cut:
        step(f"Aqlli kesish (sezgirlik {args.sensitivity}){' + GPU' if args.gpu else ''}")
        cfg = CutSettings(sensitivity=args.sensitivity, remove_static=args.static)
        apply_cleanup(clips, cfg, hwaccel="auto" if args.gpu else None, workers=args.workers)
    chapters = []
    if cut:
        if args.no_sections:
            step("Bo'limlar o'tkazib yuborildi")
        else:
            template = args.template or sections.guess_template(name)
            step(f"Bo'limlar aniqlanmoqda (shablon: {template})")
            if sections.available():
                chapters = sections.detect_chapters(clips, template=template, workers=args.workers)
            else:
                print("  ! Ovoz modeli topilmadi, bo'limlar o'tkazib yuborildi")
    shots = None
    length = max((c.start + c.duration for c in clips), default=0.0)
    if montaj:
        bb = multicam.backbone_camera(clips)
        step(f"Kameralar tanlanmoqda (zaxira kamera: {bb})")
        shots = multicam.choose(clips, length, chapters, backbone=bb)
        sm = multicam.summary(shots)
        if sm:
            print("  " + ", ".join(f"{c}-kamera {v}%" for c, v in sm["share"].items())
                  + f" | {sm['shots']} kadr, o'rtacha {sm['median_len']:.0f} s")
    out = Path(args.out) if args.out else folder / f"{name}_sama.xml"
    step(f"Premiere XML yozilmoqda: {out}")
    write_xml(clips, name, out, remove_bad=getattr(args, "remove", False), chapters=chapters,
              zapis=zapis, shots=shots)

    fps = float(sequence_fps(clips))
    counts = {s: sum(c.status == s for c in clips) for s in (SYNCED, CHECK, UNSYNCED)}
    print(f"\nTayyor ({time.time() - t0:.0f} s): {len(clips)} klip | "
          f"{counts[SYNCED]} aniq | {counts[CHECK]} tekshiring | {counts[UNSYNCED]} sinxron yo'q (qizil)")
    if zapis:
        print(f"Zapis: {zapis.path.name} - {zapis.matched}/{zapis.total} klip bog'landi, kamera ovozlari o'chirildi")
    for c in sorted(clips, key=lambda c: (c.camera, c.start)):
        mark = {SYNCED: "OK ", CHECK: "?? ", UNSYNCED: "XX "}[c.status]
        print(f"  {mark}{c.camera}-kamera  {c.name:<28} {_tc(c.start, fps)}  {c.confidence:>3}%  {c.method}"
              + (f"  ({c.note})" if c.note else ""))
        for seg in c.bad:
            print(f"        kesildi {_tc(seg.start, fps)} - {_tc(seg.end, fps)}  {seg.reason}")
    if cut:
        total = sum(seg.duration for c in clips for seg in c.bad)
        print(f"\nAqlli kesish: {sum(len(c.bad) for c in clips)} joy, jami {total / 60:.1f} daqiqa olib tashlandi")
    if chapters:
        print("\nBo'limlar:")
        for ch in chapters:
            print(f"  {_tc(ch.start, fps)} - {_tc(ch.end, fps)}  {ch.name}")
    if args.report:
        rep = [{"file": str(c.info.path), "camera": c.camera, "start": round(c.start, 3),
                "duration": c.duration, "status": c.status, "confidence": c.confidence,
                "method": c.method, "note": c.note,
                "cut": [{"start": g.start, "end": g.end, "reason": g.reason} for g in c.bad]} for c in clips]
        rep = {"name": name, "xml": str(out), "fps": fps, "length": length,
               "clips": rep, "chapters": [{"start": ch.start, "end": ch.end, "name": ch.name, "kind": ch.kind}
                                          for ch in chapters]}
        if ainfo.get("cameras"):
            rep["cameras"] = {str(k): v for k, v in ainfo["cameras"].items()}
            rep["clock_mode"] = clock_mode
        if zapis:
            rep["zapis"] = {"file": str(zapis.path), "start": round(zapis.start, 3),
                            "duration": zapis.info.duration, "matched": zapis.matched, "total": zapis.total}
        if shots is not None:
            rep["montaj"] = [{"start": s.start, "end": s.end, "camera": s.camera} for s in shots]
            rep["montaj_summary"] = multicam.summary(shots)
        from . import __version__ as _ver
        rep["engine_version"] = _ver
        Path(args.report).write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


def _part_folders(root: Path) -> list[Path]:
    """To'y bo'limlari: ichida kamera papkalari bor papkalar. Kuyov navkar avval, Nikoh keyin.
    Kamera papkalari to'g'ridan-to'g'ri to'y papkasida bo'lsa - to'y papkasining o'zi bitta bo'lim."""
    if any(d.is_dir() and _CAM_RE.search(d.name) for d in root.iterdir()):
        return [root]
    out = []
    for d in sorted(p for p in root.iterdir() if p.is_dir()):
        if "musiqa" in d.name.lower() or "music" in d.name.lower() or is_picks_dir(d.name):
            continue
        if any(sub.is_dir() and any(ch.isdigit() for ch in sub.name) for sub in d.iterdir()):
            out.append(d)
    return sorted(out, key=lambda d: 0 if sections.guess_template(d.name) == "navkar" else 1)


def _find_music(root: Path, given: str | None) -> Path | None:
    if given:
        return Path(given)
    for d in [root / n for n in ("Musiqa", "musiqa", "Music")] + [root]:
        if d.is_dir():
            for f in sorted(f for f in d.iterdir() if f.suffix.lower() in AUDIO_EXTS):
                try:
                    if probe_audio(f).duration >= ZAPIS_MIN_S:      # bu zapis, qo'shiq emas
                        continue
                except Exception:
                    continue
                return f
    return None


def cmd_trailer(args: argparse.Namespace) -> int:
    from .music import analyze_music
    from .trailer import Part, candidates, music_window, plan

    root = Path(args.folder)
    parts_dirs = [Path(p) for p in args.part] if args.part else _part_folders(root)
    picks_dir = Path(args.picks) if args.picks else find_picks_dir(root)
    if picks_dir is not None and not picks_dir.is_dir():
        picks_dir = None
    if not parts_dirs and picks_dir is None:
        print("Bo'lim papkalari topilmadi (masalan: 'Kuyov navkar', 'Nikoh' ichida 1-kamera, 2-kamera...)")
        return 2
    music_path = _find_music(root, args.music)
    if music_path is None or not music_path.exists():
        print("Musiqa topilmadi: 'Musiqa' papkasiga qo'shiq qo'ying yoki --musiqa bilan ko'rsating")
        return 2
    t0 = time.time()
    N = len(parts_dirs) + 3
    print(f"[1/{N}] Musiqa tahlili: {music_path.name}")
    m = analyze_music(music_path)
    print(f"  Temp: {m.tempo:.1f} BPM, {len(m.beats)} bit, {m.duration:.0f} s")
    parts = []
    cfg = CutSettings(sensitivity=args.sensitivity)
    for k, d in enumerate(parts_dirs, 1):
        print(f"[{k + 1}/{N}] {d.name}: sinxron + kesish + bo'limlar (keshdan tez)")
        clips = load_clips(d, workers=args.workers)
        if not clips:
            print("  ! video yo'q, o'tkazib yuborildi")
            continue
        align(clips)
        apply_cleanup(clips, cfg, hwaccel="auto" if args.gpu else None, workers=args.workers)
        chapters, tl = ([], None)
        if sections.available():
            chapters, tl = sections.analyze_sections(clips, sections.guess_template(d.name),
                                                     workers=args.workers)
        import numpy as np
        parts.append(Part(clips, chapters, tl if tl is not None else np.zeros((0, len(sections.ORDER)))))
    n_picks = 0
    if picks_dir is not None:
        print(f"  Treyler kadrlar papkasi: {picks_dir.name}")
        fresh = load_picks(picks_dir, parts)
        n_picks = len(fresh) + sum(1 for p in parts for c in p.clips if getattr(c, "pick", False))
        if fresh:
            apply_cleanup(fresh, cfg, hwaccel="auto" if args.gpu else None, workers=args.workers)
            import numpy as np
            parts.append(Part(fresh, [], np.zeros((0, len(sections.ORDER)))))
    if not parts:
        print("Video topilmadi.")
        return 1
    print(f"[{N - 1}/{N}] Eng yaxshi lahzalar tanlanmoqda va musiqaga terilmoqda")
    cands = candidates(parts)
    all_clips = [c for p in parts for c in p.clips]
    seq_fps = sequence_fps(all_clips)
    style = trailer_styles.get(args.style)
    print(f"  Stil: {style.name}")
    moff, song_len = 0.0, m.duration
    target = style.length or args.length
    if not args.from_start:                        # qo'shiqning eng yaxshi joyidan
        m, moff = music_window(m, target, style.music)
        if moff:
            print(f"  Qo'shiqning {int(moff // 60)}:{int(moff % 60):02d} joyidan "
                  f"({'avj' if style.music == 'peak' else 'avjga ko`tariluvchi'} bo'lak)")
    cuts, end = plan(m, cands, target=args.length, style=style, fps=float(seq_fps))
    ref = max(all_clips, key=lambda c: c.info.width * c.info.height).info
    name = args.name or "Treyler"
    out = Path(args.out) if args.out else root / f"{name}_sama.xml"
    print(f"[{N}/{N}] Premiere XML yozilmoqda: {out}")
    write_trailer_xml(out, cuts=cuts, music_path=music_path, music_duration=song_len, end=end,
                      name=name, fps=seq_fps, width=ref.width, height=ref.height, music_offset=moff)
    fx_path = out.with_name(out.stem + ".fx.json")
    fx_path.write_text(json.dumps(trailer_fx(cuts, style, name, seq_fps), ensure_ascii=False), encoding="utf-8")
    fps = float(ref.fps)
    print(f"\nTayyor ({time.time() - t0:.0f} s): treyler {end:.1f} s, {len(cuts)} kadr, "
          f"temp {m.tempo:.0f} BPM")
    for i, c in enumerate(cuts, 1):
        print(f"  {i:>2}. {_tc(c.rec_in, fps)}  {c.clip.camera}-kamera  {c.clip.name:<28} "
              f"{_tc(c.src_in, fps)} ({c.rec_out - c.rec_in:.2f} s)")
    if args.report:
        used_picks = len({id(c.clip) for c in cuts if getattr(c.clip, "pick", False)})
        rep = {"name": name, "xml": str(out), "fx": str(fx_path), "picks": n_picks, "picks_used": used_picks,
               "picks_cuts": sum(1 for c in cuts if getattr(c.clip, "pick", False)), "style": style.key, "styleName": style.name,
               "fps": fps, "music": str(music_path), "tempo": m.tempo, "length": end, "music_offset": moff,
               "cuts": [{"file": str(c.clip.info.path), "camera": c.clip.camera, "src_in": c.src_in,
                         "src_out": c.src_out, "rec_in": c.rec_in, "rec_out": c.rec_out, "speed": c.speed,
                         "trans": c.trans_in[0] if c.trans_in else "", "zoom": bool(c.zoom)} for c in cuts]}
        from . import __version__ as _ver
        rep["engine_version"] = _ver
        Path(args.report).write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):          # Windows konsolida o'zbekcha harflar buzilmasin
        try:
            stream.reconfigure(encoding="utf-8", line_buffering=True)
        except Exception:
            pass
    ap = argparse.ArgumentParser(prog="sama_engine", description="Sama Production dvigateli")
    from . import __version__
    import os
    base = os.environ.get("SAMA_BASE_VERSION")
    ap.add_argument("--version", action="version",
                    version=f"sama_engine {__version__}" + (f" (asos {base})" if base and base != __version__ else ""))
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sync", help="Kameralarni sinxronlab Premiere XML yaratish")
    s.add_argument("folder", help="To'y bo'limi papkasi (ichida 1-kamera, 2-kamera, 3-kamera)")
    s.add_argument("--name", help="Sequence nomi (masalan: Nikoh)")
    s.add_argument("--out", help="XML fayl yo'li")
    s.add_argument("--report", help="JSON hisobot yo'li")
    s.add_argument("--workers", type=int, default=4)
    s.add_argument("--soat", dest="clock", action="store_true",
                   help="Kamera soati bo'yicha (Kuyov navkar): ovoz mos kelmasa ham soat bo'yicha joylanadi")
    s.add_argument("--soat-farq", dest="offset", action="append",
                   help="Kamera soati farqi: 2=+83 (2-kamera 83 s oldinda), 3=-1:20 (1 daq 20 s orqada)")
    t = sub.add_parser("ter", help="Sinxronlash + aqlli kesish + Premiere XML")
    t.add_argument("folder", help="To'y bo'limi papkasi (ichida 1-kamera, 2-kamera, 3-kamera)")
    t.add_argument("--name", help="Sequence nomi (masalan: Nikoh)")
    t.add_argument("--out", help="XML fayl yo'li")
    t.add_argument("--report", help="JSON hisobot yo'li")
    t.add_argument("--workers", type=int, default=3)
    t.add_argument("--sensitivity", "--sezgirlik", type=int, default=55, help="0..100 (standart 55)")
    t.add_argument("--remove", "--olib-tashlash", action="store_true",
                   help="Yaroqsiz bo'laklarni umuman qo'ymaslik (standart: o'chirilgan holda qoladi)")
    t.add_argument("--static", "--harakatsiz", action="store_true", help="Uzoq harakatsiz joylarni ham kesish")
    t.add_argument("--gpu", action="store_true", help="Videokarta orqali tez o'qish (Windows: tavsiya)")
    t.add_argument("--template", "--shablon", choices=["nikoh", "navkar"],
                   help="Bo'lim nomlari shabloni (standart: papka nomidan aniqlanadi)")
    t.add_argument("--no-sections", "--bolimsiz", action="store_true", help="Bo'limlarni aniqlamaslik")
    t.add_argument("--zapis", help="To'ydagi ovoz qurilmasidan yozilgan toza ovoz (MP3/WAV)")
    t.add_argument("--zapis-min", dest="zapis_min", type=float, help=argparse.SUPPRESS)
    t.add_argument("--montaj", "--kamera-tanlash", dest="montaj", action="store_true",
                   help="Kameralarni avtomatik tanlash (har lahzada bitta kamera yoqiq)")
    t.set_defaults(cut=True)
    r = sub.add_parser("treyler", help="Ikkala to'ydan 1 daqiqalik treyler (musiqa ritmiga)")
    r.add_argument("folder", help="To'y papkasi (ichida 'Kuyov navkar', 'Nikoh', 'Musiqa')")
    r.add_argument("--qism", "--part", dest="part", action="append",
                   help="Bo'lim papkasi (bir necha marta berish mumkin; standart: avtomatik)")
    r.add_argument("--musiqa", "--music", dest="music", help="Qo'shiq fayli")
    r.add_argument("--uzunlik", "--length", dest="length", type=float, default=60.0, help="soniya (standart 60)")
    r.add_argument("--stil", "--style", dest="style", default=trailer_styles.DEFAULT,
                   choices=[s.key for s in trailer_styles.STYLES], help="treyler stili")
    r.add_argument("--tanlangan", "--picks", dest="picks",
                   help="qo'lda tanlangan kadrlar papkasi (standart: to'y papkasidagi 'Treyler kadrlar')")
    r.add_argument("--boshidan", dest="from_start", action="store_true",
                   help="qo'shiqni boshidan olish (standart: eng yaxshi joyi avtomatik)")
    r.add_argument("--name", help="Sequence nomi (standart: Treyler)")
    r.add_argument("--out", help="XML fayl yo'li")
    r.add_argument("--report", help="JSON hisobot yo'li")
    r.add_argument("--workers", type=int, default=3)
    r.add_argument("--sensitivity", "--sezgirlik", type=int, default=55)
    r.add_argument("--gpu", action="store_true")
    args = ap.parse_args(argv)
    if args.cmd == "sync":
        args.no_sections = True
    if args.cmd in ("sync", "ter"):
        return cmd_sync(args)
    if args.cmd == "treyler":
        return cmd_trailer(args)
    return 1


if __name__ == "__main__":
    sys.exit(main())
