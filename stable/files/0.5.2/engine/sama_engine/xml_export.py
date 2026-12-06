"""Premiere Pro import qila oladigan FCP7 XML (xmeml v4) yaratish.

Premiere: File > Import > shu .xml fayl. Natija: har bir kamera alohida
video trekda (1-kamera = V1, 2-kamera = V2, 3-kamera = V3), ovozlari esa
A1, A2, A3 ... treklarda. Sinxron bo'lmagan kliplar qizil label va
"SINXRON YO'Q" markeri bilan belgilanadi.
"""
from __future__ import annotations

import os
from fractions import Fraction
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import escape

from .smart_cut import Segment
from .sync import CHECK, UNSYNCED, Clip

BAD_LABEL = "Violet"          # kesilgan (o'chirilgan) bo'laklar
LABEL_BY_CAMERA = {1: "Iris", 2: "Mango", 3: "Lavender", 4: "Caribbean", 5: "Forest"}


def _rate(fps: Fraction) -> tuple[int, bool]:
    timebase = round(float(fps))
    ntsc = fps.denominator == 1001
    return timebase, ntsc


def path_url(p: Path) -> str:
    s = str(p.resolve()).replace("\\", "/")
    if len(s) > 1 and s[1] == ":":           # Windows: D:/...
        s = "/" + s
    return "file://localhost" + quote(s, safe="/:")


def _file_rate(info) -> str:
    """Faylning o'z kadr tezligi (timeline'nikidan farq qilishi mumkin: 25 va 29.97)."""
    tb, ntsc = _rate(info.fps)
    return f"<rate><timebase>{tb}</timebase><ntsc>{'TRUE' if ntsc else 'FALSE'}</ntsc></rate>"


def seq_frames(c, f: float) -> int:
    """Klip uzunligi TIMELINE kadrlarida. Fayl boshqa tezlikda bo'lsa ham
    (masalan 29.97 kamera 25 kadrli timeline'da) uzunlik soniya bo'yicha hisoblanadi."""
    return int(round(c.duration * f))


def sequence_fps(clips) -> Fraction:
    """Timeline tezligi: eng ko'p yozilgan tezlik (davomiylik bo'yicha)."""
    tot: dict = {}
    for c in clips:
        tot[c.info.fps] = tot.get(c.info.fps, 0.0) + c.duration
    return max(tot, key=tot.get)


def _allocate_tracks(clips: list[Clip], fps: Fraction) -> list[tuple[int, list[Clip]]]:
    """Har bir kamera uchun trek(lar). Bitta kameraning kliplari ustma-ust
    tushsa (masalan, sinxron yo'q klip), ular qo'shimcha trekka o'tkaziladi."""
    tracks: list[tuple[int, list[Clip]]] = []
    for cam in sorted({c.camera for c in clips}):
        lanes: list[list[Clip]] = []
        for c in sorted((c for c in clips if c.camera == cam), key=lambda c: c.start):
            s = round(c.start * float(fps))
            for lane in lanes:
                last = lane[-1]
                if round(last.start * float(fps)) + seq_frames(last, float(fps)) <= s:
                    lane.append(c)
                    break
            else:
                lanes.append([c])
        tracks.extend((cam, lane) for lane in lanes)
    return tracks


def _video_pieces(c: Clip, f: float, remove_bad: bool,
                  shots: list | None = None) -> list[tuple[int, int, Segment | None, bool]]:
    """Klipni (in_kadr, out_kadr, yaroqsiz_sabab, tanlangan) bo'laklariga ajratadi.

    shots berilsa (kamera tanlash): klip tanlov chegaralarida ham bo'linadi va
    shu kamera tanlangan bo'lakkina "tanlangan" bo'ladi."""
    total = seq_frames(c, f)
    cuts = {0, total}
    for seg in c.bad:
        cuts.add(min(total, max(0, round(seg.start * f))))
        cuts.add(min(total, max(0, round(seg.end * f))))
    if shots is not None:
        for sh in shots:
            for t in (sh.start, sh.end):
                fr = round((t - c.start) * f)
                if 0 < fr < total:
                    cuts.add(fr)
    pts = sorted(cuts)
    pieces: list[tuple[int, int, Segment | None, bool]] = []
    si = 0
    for a, b in zip(pts, pts[1:]):
        if b <= a:
            continue
        mid = (a + b) / 2 / f
        bad = next((seg for seg in c.bad if seg.start <= mid < seg.end), None)
        if shots is None:
            chosen = True
        else:
            tl = c.start + mid
            while si < len(shots) and shots[si].end <= tl:
                si += 1
            chosen = si < len(shots) and shots[si].start <= tl and shots[si].camera == c.camera
        if bad is not None and remove_bad:
            continue
        if pieces and pieces[-1][1] == a and pieces[-1][2] is bad and pieces[-1][3] == chosen:
            pieces[-1] = (pieces[-1][0], b, bad, chosen)
        else:
            pieces.append((a, b, bad, chosen))
    return pieces


def build_xml(clips: list[Clip], name: str, fps: Fraction | None = None, remove_bad: bool = False,
              chapters: list | None = None, zapis=None, shots: list | None = None) -> str:
    """remove_bad=False: yaroqsiz bo'laklar timeline'da o'chirilgan (disabled)
    holatda qoladi, sababi marker'da yoziladi - kerak bo'lsa qaytarib yoqiladi.
    remove_bad=True: ular umuman qo'yilmaydi.
    zapis (sync.Zapis): toza ovoz A1-A2 ga qo'yiladi, u qoplagan kameralar ovozi o'chiriladi.
    shots (multicam.Shot): kamera tanlovi - tanlanmagan bo'laklar o'chirilgan holda qoladi."""
    if not clips:
        raise ValueError("Kliplar yo'q")
    fps = fps or sequence_fps(clips)
    tb, ntsc = _rate(fps)
    rate = f"<rate><timebase>{tb}</timebase><ntsc>{'TRUE' if ntsc else 'FALSE'}</ntsc></rate>"
    ref = clips[0].info
    width, height = ref.width or 1920, ref.height or 1080
    f = float(fps)

    tracks = _allocate_tracks(clips, fps)
    seq_len = max(round(c.start * f) + seq_frames(c, f) for c in clips)
    file_ids = {id(c): f"file-{i + 1}" for i, c in enumerate(clips)}
    written_files: set[int] = set()

    def file_el(c: Clip) -> str:
        fid = file_ids[id(c)]
        if id(c) in written_files:
            return f'<file id="{fid}"/>'
        written_files.add(id(c))
        info = c.info
        audio = ""
        if info.has_audio:
            audio = (f"<audio><samplecharacteristics><depth>16</depth><samplerate>{info.audio_rate or 48000}"
                     f"</samplerate></samplecharacteristics><channelcount>{max(1, info.audio_channels)}"
                     f"</channelcount></audio>")
        return (f'<file id="{fid}"><name>{escape(info.path.name)}</name>'
                f"<pathurl>{escape(path_url(info.path))}</pathurl>{_file_rate(info)}"
                f"<duration>{info.frames}</duration>"
                f"<media><video><samplecharacteristics>{_file_rate(info)}<width>{info.width}</width>"
                f"<height>{info.height}</height></samplecharacteristics></video>{audio}</media></file>")

    def label(c: Clip, bad: Segment | None) -> str:
        if c.status == UNSYNCED:
            # Premiere qizil labelni "Rose" deb o'qiydi; eski versiyalar uchun "Red" ham
            return "<labels><label2>Rose</label2><label>Red</label></labels>"
        if bad is not None:
            return f"<labels><label2>{BAD_LABEL}</label2></labels>"
        return f"<labels><label2>{LABEL_BY_CAMERA.get(c.camera, 'Iris')}</label2></labels>"

    def markers(c: Clip, bad: Segment | None, first: bool) -> str:
        out = ""
        if first and c.status == UNSYNCED:
            out += (f"<marker><name>SINXRON YO'Q</name><comment>{escape(c.note)}</comment>"
                    f"<in>0</in><out>-1</out></marker>")
        elif first and c.status == CHECK:
            out += (f"<marker><name>TEKSHIRING ({c.confidence}%)</name>"
                    f"<comment>Ovoz shovqinli, sinxronni ko'z bilan tasdiqlang</comment>"
                    f"<in>0</in><out>-1</out></marker>")
        if bad is not None:
            out += (f"<marker><name>KESILDI: {escape(bad.reason)}</name>"
                    f"<comment>Qaytarish uchun klipni yoqing (Enable)</comment><in>0</in><out>-1</out></marker>")
        return out

    # bo'laklar va ularning trek ichidagi tartib raqamlari (link uchun kerak)
    v_items: list[list[tuple[Clip, int, int, Segment | None, str]]] = []
    a_items: list[list[tuple[Clip, str]]] = []
    v_pos: dict[str, tuple[int, int]] = {}
    a_pos: dict[int, tuple[int, int, str]] = {}
    n = 0
    for ti, (_, lane) in enumerate(tracks, 1):
        vt, at = [], []
        for c in lane:
            for (a, b, bad, chosen) in _video_pieces(c, f, remove_bad, shots):
                n += 1
                cid = f"clipitem-{n}"
                vt.append((c, a, b, bad, cid, chosen))
                v_pos[cid] = (ti, len(vt))
            if c.info.has_audio:
                n += 1
                cid = f"clipitem-{n}"
                at.append((c, cid))
                a_pos[id(c)] = (ti, len(at), cid)
        v_items.append(vt)
        a_items.append(at)

    zoff = 0
    if zapis is not None:
        _za = round(zapis.start * f)
        if min(seq_len, _za + round(zapis.info.duration * f)) > max(0, _za):
            zoff = 2 if zapis.info.channels >= 2 else 1

    def link_xml(vid: str, aud: str) -> str:
        vt, vi = v_pos[vid]
        at, ai, _ = next(v for v in a_pos.values() if v[2] == aud)
        at += zoff
        return (f"<link><linkclipref>{vid}</linkclipref><mediatype>video</mediatype>"
                f"<trackindex>{vt}</trackindex><clipindex>{vi}</clipindex></link>"
                f"<link><linkclipref>{aud}</linkclipref><mediatype>audio</mediatype>"
                f"<trackindex>{at}</trackindex><clipindex>{ai}</clipindex><groupindex>1</groupindex></link>")

    def item(c: Clip, cid: str, a: int, b: int, kind: str, enabled: bool, extra: str) -> str:
        start = round(c.start * f) + a
        src = ("<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>"
               if kind == "audio" else "")
        return (f'<clipitem id="{cid}"><name>{escape(c.name)}</name>'
                f"<enabled>{'TRUE' if enabled else 'FALSE'}</enabled>"
                f"<duration>{seq_frames(c, f)}</duration>{rate}<start>{start}</start><end>{start + b - a}</end>"
                f"<in>{a}</in><out>{b}</out>{file_el(c)}{src}{extra}</clipitem>")

    video_tracks = ""
    for vt in v_items:
        body, seen = "", set()
        for (c, a, b, bad, cid, chosen) in vt:
            whole = a == 0 and b == seq_frames(c, f)
            lk = link_xml(cid, a_pos[id(c)][2]) if whole and id(c) in a_pos else ""
            on = bad is None and chosen and (shots is None or c.status != UNSYNCED)
            body += item(c, cid, a, b, "video", on,
                         lk + label(c, bad) + markers(c, bad, id(c) not in seen))
            seen.add(id(c))
        video_tracks += f"<track>{body}</track>"

    whole_vid = {id(c): cid for vt in v_items for (c, a, b, bad, cid, _) in vt if a == 0 and b == seq_frames(c, f)}

    # zapis: kamera ovozi faqat zapis qoplamagan joylarda yoqiq qoladi
    z_a = z_b = 0
    if zapis is not None:
        z_a = round(zapis.start * f)
        z_b = z_a + round(zapis.info.duration * f)

    def covered(c: Clip) -> bool:
        s0 = round(c.start * f)
        return zapis is not None and z_a <= s0 + 2 and s0 + seq_frames(c, f) <= z_b + 2

    audio_tracks = ""
    if zapis is not None:
        st, en = max(0, z_a), min(seq_len, z_b)
        if en > st:
            zf = round(zapis.info.duration * f)
            zel = _audio_file_el("file-zapis", zapis.path, zf, rate)
            zref = '<file id="file-zapis"/>'
            for ch in (1, 2) if zapis.info.channels >= 2 else (1,):
                n += 1
                audio_tracks += (
                    f'<track><clipitem id="clipitem-{n}"><name>{escape(zapis.path.name)}</name>'
                    f"<enabled>TRUE</enabled><duration>{zf}</duration>{rate}<start>{st}</start><end>{en}</end>"
                    f"<in>{st - z_a}</in><out>{en - z_a}</out>{zel if ch == 1 else zref}"
                    f"<sourcetrack><mediatype>audio</mediatype><trackindex>{ch}</trackindex></sourcetrack>"
                    f"<labels><label2>Forest</label2></labels></clipitem>"
                    f"<outputchannelindex>{ch}</outputchannelindex></track>")
    for at in a_items:
        body = ""
        for (c, cid) in at:
            lk = link_xml(whole_vid[id(c)], cid) if id(c) in whole_vid else ""
            body += item(c, cid, 0, seq_frames(c, f), "audio", not covered(c), lk + label(c, None))
        audio_tracks += f"<track>{body}<outputchannelindex>1</outputchannelindex></track>"

    # bo'lim markerlari: Premiere'da timeline ustida oraliq (range) marker bo'lib ko'rinadi
    chapter_markers = "".join(
        f"<marker><name>{escape(ch.name)}</name><comment>Avtomatik bo'lim (ovoz turi: {escape(ch.kind)})</comment>"
        f"<in>{round(ch.start * f)}</in><out>{round(ch.end * f)}</out></marker>"
        for ch in (chapters or []))
    seq_markers = chapter_markers + "".join(
        f"<marker><name>SINXRON YO'Q: {escape(c.name)}</name><comment>{escape(c.note)}</comment>"
        f"<in>{round(c.start * f)}</in><out>-1</out></marker>"
        for c in sorted(clips, key=lambda c: c.start) if c.status == UNSYNCED)

    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">'
        f'<sequence id="sequence-1"><name>{escape(name)}</name><duration>{seq_len}</duration>{rate}'
        f"<timecode>{rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>"
        f"<media><video><format><samplecharacteristics>{rate}<width>{width}</width><height>{height}</height>"
        f"<pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>{video_tracks}</video>"
        f"<audio><numOutputChannels>2</numOutputChannels>{audio_tracks}</audio></media>"
        f"{seq_markers}</sequence></xmeml>\n"
    )


def write_xml(clips: list[Clip], name: str, out: Path, remove_bad: bool = False,
              chapters: list | None = None, zapis=None, shots: list | None = None) -> Path:
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".tmp")
    tmp.write_text(build_xml(clips, name, remove_bad=remove_bad, chapters=chapters, zapis=zapis, shots=shots),
                   encoding="utf-8")
    os.replace(tmp, out)
    return out


def _audio_file_el(fid: str, path: Path, frames: int, rate: str) -> str:
    return (f'<file id="{fid}"><name>{escape(path.name)}</name>'
            f"<pathurl>{escape(path_url(path))}</pathurl>{rate}<duration>{frames}</duration>"
            f"<media><audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate>"
            f"</samplecharacteristics><channelcount>2</channelcount></audio></media></file>")


XML_TRANSITIONS = {"xd": "Cross Dissolve", "white": "Dip to White", "black": "Dip to Black"}


def build_trailer_xml(cuts: list, music_path: Path, music_duration: float, end: float, name: str,
                      fps: Fraction, width: int = 1920, height: int = 1080, fade_s: float = 2.0,
                      music_offset: float = 0.0) -> str:
    """Treyler sequence'i: V1 - kadrlar (bitlarga terilgan), A1 - musiqa (oxirida so'nadi)."""
    tb, ntsc = _rate(fps)
    rate = f"<rate><timebase>{tb}</timebase><ntsc>{'TRUE' if ntsc else 'FALSE'}</ntsc></rate>"
    f = float(fps)
    seq_len = round(end * f)
    files: dict[int, str] = {}
    body = ""

    def dissolve(a: int, b: int, align: str, kind: str = "Cross Dissolve") -> str:
        return (f"<transitionitem><start>{a}</start><end>{b}</end><alignment>{align}</alignment>{rate}"
                f"<effect><name>{kind}</name><effectid>{kind}</effectid>"
                "<effectcategory>Dissolve</effectcategory><effecttype>transition</effecttype>"
                "<mediatype>video</mediatype></effect></transitionitem>")

    fade = round(0.5 * f)
    body += dissolve(0, fade, "start")                 # qora ekrandan ochilish
    for i, c in enumerate(cuts, 1):
        clip = c.clip
        a, b = round(c.rec_in * f), round(c.rec_out * f)
        sin = round(c.src_in * f)
        sout = sin + (b - a)
        tr = getattr(c, "trans_in", None)
        if tr and tr[0] in XML_TRANSITIONS and i > 1:
            h = max(1, round(tr[1] * f / 2))
            body += dissolve(a - h, a + h, "center", XML_TRANSITIONS[tr[0]])
        key = id(clip)
        if key in files:
            fel = f'<file id="{files[key]}"/>'
        else:
            files[key] = f"file-{len(files) + 1}"
            info = clip.info
            fel = (f'<file id="{files[key]}"><name>{escape(info.path.name)}</name>'
                   f"<pathurl>{escape(path_url(info.path))}</pathurl>{_file_rate(info)}<duration>{info.frames}</duration>"
                   f"<media><video><samplecharacteristics>{_file_rate(info)}<width>{info.width}</width>"
                   f"<height>{info.height}</height></samplecharacteristics></video></media></file>")
        zoom = getattr(c, "zoom", None) or []
        motion = ""
        if len(zoom) >= 2:
            keys = "".join(f"<keyframe><when>{sin + min(b - a, round(t * f))}</when><value>{v:g}</value></keyframe>"
                           for t, v in zoom)
            motion = ("<filter><effect><name>Basic Motion</name><effectid>basic</effectid>"
                      "<effectcategory>motion</effectcategory><effecttype>motion</effecttype>"
                      "<mediatype>video</mediatype><parameter><parameterid>scale</parameterid><name>Scale</name>"
                      f"<valuemin>0</valuemin><valuemax>1000</valuemax><value>{zoom[0][1]:g}</value>{keys}"
                      "</parameter></effect></filter>")
        body += (f'<clipitem id="clipitem-{i}"><name>{escape(clip.name)}</name><enabled>TRUE</enabled>'
                 f"<duration>{seq_frames(clip, f)}</duration>{rate}<start>{a}</start><end>{b}</end>"
                 f"<in>{sin}</in><out>{sout}</out>{fel}{motion}"
                 f"<labels><label2>{LABEL_BY_CAMERA.get(clip.camera, 'Iris')}</label2></labels></clipitem>")
    body += dissolve(seq_len - round(1.0 * f), seq_len, "end")   # qora ekranga yopilish

    mframes = round(music_duration * f)
    moff = round(music_offset * f)            # qo'shiqning qaysi joyidan (Reels: avj joyi)
    fade_from = max(0, seq_len - round(fade_s * f))
    levels = ("<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid>"
              "<effectcategory>audiolevels</effectcategory><effecttype>audiolevels</effecttype>"
              "<mediatype>audio</mediatype><parameter><parameterid>level</parameterid><name>Level</name>"
              "<valuemin>0</valuemin><valuemax>3.98109</valuemax><value>1</value>"
              + (f"<keyframe><when>{moff}</when><value>0</value></keyframe>"
                 f"<keyframe><when>{moff + round(0.3 * f)}</when><value>1</value></keyframe>" if moff else "")
              + f"<keyframe><when>{moff + fade_from}</when><value>1</value></keyframe>"
              f"<keyframe><when>{moff + seq_len}</when><value>0</value></keyframe>"
              "</parameter></effect></filter>")
    music = (f'<clipitem id="clipitem-music"><name>{escape(music_path.name)}</name><enabled>TRUE</enabled>'
             f"<duration>{mframes}</duration>{rate}<start>0</start><end>{seq_len}</end>"
             f"<in>{moff}</in><out>{moff + seq_len}</out>{_audio_file_el('file-music', music_path, mframes, rate)}"
             f"<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>{levels}"
             f"</clipitem>")

    beats_note = ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">'
        f'<sequence id="sequence-trailer"><name>{escape(name)}</name><duration>{seq_len}</duration>{rate}'
        f"<timecode>{rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>"
        f"<media><video><format><samplecharacteristics>{rate}<width>{width}</width><height>{height}</height>"
        f"<pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format><track>{body}</track></video>"
        f"<audio><numOutputChannels>2</numOutputChannels><track>{music}"
        f"<outputchannelindex>1</outputchannelindex></track></audio></media>{beats_note}</sequence></xmeml>\n"
    )


def write_trailer_xml(out: Path, **kw) -> None:
    out = Path(out)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(build_trailer_xml(**kw), encoding="utf-8")
    os.replace(tmp, out)


def trailer_fx(cuts: list, style, name: str, fps: Fraction) -> dict:
    """Premiere'ga import qilingandan keyin panel qo'llaydigan ishlar (host.jsx: sama_trailerFx).
    Klip tartibi = V1 dagi tartib."""
    from .trailer_styles import FX, TRANSITION_GROUPS
    clips = []
    for i, c in enumerate(cuts):
        tr = getattr(c, "trans_in", None)
        clips.append({
            "i": i, "speed": getattr(c, "speed", 1.0), "zoom": [[round(t, 3), round(v, 2)] for t, v in getattr(c, "zoom", [])],
            "glitch": bool(getattr(c, "glitch", False)), "hit": bool(getattr(c, "hit", False)),
            "level": getattr(c, "level", "mid"),
            "look": getattr(c, "look", None), "strip": getattr(c, "strip", None),
            "trans": ({"group": tr[0][len(FX):], "frames": max(2, round(tr[1] * float(fps)))}
                      if tr and tr[0].startswith(FX) else None),
            "rec_in": round(c.rec_in, 3), "rec_out": round(c.rec_out, 3),
        })
    return {"version": 1, "sequence": name, "style": style.key, "styleName": style.name, "fps": float(fps),
            "look": style.look, "letterbox": style.letterbox, "grain": style.grain,
            "groups": TRANSITION_GROUPS, "effects": [{"keys": list(k), "where": w} for k, w in style.effects],
            "clips": clips}
