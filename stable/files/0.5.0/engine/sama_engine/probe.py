"""Video fayllar haqida ma'lumot olish (ffprobe orqali)."""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
from typing import Optional
from .tools import FFPROBE

VIDEO_EXTS = {".mp4", ".mov", ".mxf", ".mts", ".m2ts", ".avi", ".mkv", ".m4v"}


@dataclass
class MediaInfo:
    path: Path
    duration: float                 # soniyalarda
    fps: Fraction                   # masalan 25/1 yoki 30000/1001
    width: int
    height: int
    has_audio: bool
    audio_channels: int = 0
    audio_rate: int = 0
    creation_time: Optional[datetime] = None   # kamera soati bo'yicha yozilgan vaqt
    timecode: Optional[str] = None             # kamerada bo'lsa: "01:23:45:12"
    extra: dict = field(default_factory=dict)

    @property
    def frames(self) -> int:
        return int(round(self.duration * float(self.fps)))


def _parse_time(value: str | None) -> Optional[datetime]:
    if not value:
        return None
    v = value.strip().replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M:%S"):
        try:
            dt = datetime.fromisoformat(v) if fmt is None else datetime.strptime(v, fmt)
        except ValueError:
            continue
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    return None


def _fraction(rate: str | None) -> Optional[Fraction]:
    if not rate or rate in ("0/0", "0"):
        return None
    try:
        f = Fraction(rate)
    except (ValueError, ZeroDivisionError):
        return None
    return f if f > 0 else None


def probe(path: Path) -> MediaInfo:
    cmd = [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    data = json.loads(out)
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if v is None:
        raise ValueError(f"Video oqimi topilmadi: {path}")

    fps = _fraction(v.get("avg_frame_rate")) or _fraction(v.get("r_frame_rate")) or Fraction(25)
    # 29.97 kabi qiymatlarni standart ko'rinishga keltiramiz
    for std in (Fraction(24000, 1001), Fraction(30000, 1001), Fraction(60000, 1001)):
        if abs(float(fps) - float(std)) < 0.01:
            fps = std
    duration = float(fmt.get("duration") or v.get("duration") or 0.0)

    tags = {k.lower(): val for k, val in (fmt.get("tags") or {}).items()}
    vtags = {k.lower(): val for k, val in (v.get("tags") or {}).items()}
    created = _parse_time(tags.get("creation_time") or vtags.get("creation_time")
                          or tags.get("com.apple.quicktime.creationdate"))
    timecode = vtags.get("timecode") or tags.get("timecode")
    if timecode is None:
        tc_stream = next((s for s in streams if (s.get("tags") or {}).get("timecode")), None)
        if tc_stream:
            timecode = tc_stream["tags"]["timecode"]

    return MediaInfo(
        path=path,
        duration=duration,
        fps=fps,
        width=int(v.get("width") or 0),
        height=int(v.get("height") or 0),
        has_audio=a is not None,
        audio_channels=int(a.get("channels") or 0) if a else 0,
        audio_rate=int(a.get("sample_rate") or 0) if a else 0,
        creation_time=created,
        timecode=timecode,
    )


@dataclass
class AudioInfo:
    path: Path
    duration: float
    channels: int
    rate: int


def probe_audio(path: Path) -> AudioInfo:
    """Faqat ovozli fayl (zapis: MP3/WAV) haqida ma'lumot."""
    cmd = [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]
    data = json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True).stdout)
    a = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    if a is None:
        raise ValueError(f"Ovoz oqimi topilmadi: {path}")
    duration = float((data.get("format") or {}).get("duration") or a.get("duration") or 0.0)
    return AudioInfo(path=path, duration=duration, channels=int(a.get("channels") or 2),
                     rate=int(a.get("sample_rate") or 48000))


def list_videos(folder: Path) -> list[Path]:
    return sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in VIDEO_EXTS
                  and not p.name.startswith("."))
