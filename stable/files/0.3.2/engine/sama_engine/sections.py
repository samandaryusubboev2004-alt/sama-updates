"""Bo'limlarni avtomatik aniqlash (kirib kelish, raqs, tabriklar, navkar yo'lda...).

1. Har bir klip ovozi soniyama-soniya YAMNet modeli (Google, Apache 2.0)
   bilan tahlil qilinadi: nutq, musiqa, olqish, mehmonlar shovqini, mashina.
2. Sinxronlangan timeline bo'yicha barcha kameralar natijasi o'rtachalanadi.
3. Ovoz turi o'zgargan joylardan bo'laklar yasaladi va to'y shabloni
   (Nikoh yoki Kuyov navkar) bo'yicha ularga nom beriladi.

Natija taklif sifatida beriladi: Premiere'da bo'lim markerlari bo'lib chiqadi,
nomini yoki chegarasini qo'lda to'g'rilash mumkin. Tort kesish kabi faqat
ko'z bilan ko'rinadigan voqealarni ovozdan aniqlab bo'lmaydi.
"""
from __future__ import annotations

import subprocess
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np

from .sync import UNSYNCED, Clip
from .tools import FFMPEG

def _model_path() -> Path:
    """Model fayli: kod yonida, bo'lmasa o'rnatilgan dastur ichida (yangilangan kod
    alohida papkadan yuklanganda model o'rnatilgan dasturda qoladi)."""
    own = Path(__file__).with_name("models") / "yamnet.tflite"
    if own.exists():
        return own
    import sys
    base = getattr(sys, "_MEIPASS", None)
    if base and (Path(base) / "sama_engine" / "models" / "yamnet.tflite").exists():
        return Path(base) / "sama_engine" / "models" / "yamnet.tflite"
    return own


MODEL = _model_path()
SR = 16000
WIN = 15600                 # YAMNet oynasi: 0.975 s

SPEECH, MUSIC, CHEER, CROWD, CAR, QUIET = "nutq", "musiqa", "olqish", "mehmonlar", "mashina", "fon"
GROUPS = {
    SPEECH: ["Speech", "Male speech, man speaking", "Female speech, woman speaking",
             "Narration, monologue", "Conversation"],
    MUSIC: ["Music", "Singing", "Musical instrument"],
    CHEER: ["Applause", "Clapping", "Cheering", "Children shouting"],
    CROWD: ["Hubbub, speech noise, speech babble", "Chatter", "Crowd", "Laughter"],
    CAR: ["Vehicle", "Motor vehicle (road)", "Car", "Vehicle horn, car horn, honking",
          "Car passing by", "Traffic noise, roadway noise", "Air horn, truck horn"],
}
ORDER = [SPEECH, MUSIC, CHEER, CROWD, CAR]


def _interpreter():
    try:
        from ai_edge_litert.interpreter import Interpreter
    except ImportError:      # eski muhitlar uchun
        from tflite_runtime.interpreter import Interpreter   # type: ignore
    it = Interpreter(model_path=str(MODEL))
    it.allocate_tensors()
    return it


def _group_index() -> dict[str, list[int]]:
    labels = zipfile.ZipFile(MODEL).read("yamnet_label_list.txt").decode().splitlines()
    pos = {name: i for i, name in enumerate(labels)}
    return {g: [pos[n] for n in names if n in pos] for g, names in GROUPS.items()}


def available() -> bool:
    if not MODEL.exists():
        return False
    try:
        _interpreter()
        return True
    except Exception:
        return False


def _clip_scores(path: Path) -> np.ndarray:
    """(soniyalar soni, len(ORDER)) - har soniyadagi har bir guruh ehtimolligi."""
    it = _interpreter()
    i_in, i_out = it.get_input_details()[0]["index"], it.get_output_details()[0]["index"]
    idx = _group_index()
    cmd = [FFMPEG, "-v", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR),
           "-f", "s16le", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    rows = []
    try:
        while True:
            buf = proc.stdout.read(SR * 2)            # 1 soniya
            if len(buf) < WIN * 2:
                break
            x = np.frombuffer(buf[: WIN * 2], "<i2").astype(np.float32) / 32768.0
            it.set_tensor(i_in, x)
            it.invoke()
            s = it.get_tensor(i_out)[0]
            rows.append([float(s[idx[g]].max()) if idx[g] else 0.0 for g in ORDER])
    finally:
        proc.stdout.close()
        proc.wait()
    return np.array(rows, dtype=np.float32).reshape(-1, len(ORDER))


def clip_scores(path: Path) -> np.ndarray:
    from .cache import cached
    return cached(path, "yamnet1", lambda: {"s": _clip_scores(path)})["s"].reshape(-1, len(ORDER))


@dataclass
class Chapter:
    start: float
    end: float
    name: str
    kind: str


def timeline_scores(clips: list[Clip], scores: dict[int, np.ndarray]) -> np.ndarray:
    """Sinxronlangan timeline bo'yicha har soniyadagi o'rtacha guruh ehtimolliklari."""
    total = int(np.ceil(max(c.start + c.duration for c in clips)))
    acc = np.zeros((total, len(ORDER)), np.float32)
    cnt = np.zeros(total, np.float32)
    for c in clips:
        sc = scores.get(id(c))
        if sc is None or not len(sc) or c.status == UNSYNCED:
            continue
        a = int(round(c.start))
        n = min(len(sc), total - a)
        acc[a:a + n] += sc[:n]
        cnt[a:a + n] += 1
    acc[cnt > 0] /= cnt[cnt > 0, None]
    return acc


def _labels(tl: np.ndarray, smooth: int = 7) -> list[str]:
    k = np.ones(smooth) / smooth
    sm = np.stack([np.convolve(tl[:, j], k, mode="same") for j in range(tl.shape[1])], axis=1)
    out = []
    for row in sm:
        j = int(np.argmax(row))
        # musiqa fonida gapirilsa ham, nutq aniq ustun bo'lsa - nutq (tabrik)
        if ORDER[j] == MUSIC and row[ORDER.index(SPEECH)] > 0.55 and row[j] < 0.75:
            j = ORDER.index(SPEECH)
        out.append(ORDER[j] if row[j] >= 0.2 else QUIET)
    return out


def _segments(labels: list[str], min_len: int) -> list[list]:
    segs: list[list] = []
    for i, lab in enumerate(labels):
        if segs and segs[-1][2] == lab:
            segs[-1][1] = i + 1
        else:
            segs.append([i, i + 1, lab])
    # qisqa bo'laklarni qo'shnisiga qo'shib yuborish (eng qisqasidan boshlab)
    while len(segs) > 1:
        k = min(range(len(segs)), key=lambda i: segs[i][1] - segs[i][0])
        if segs[k][1] - segs[k][0] >= min_len:
            break
        left = segs[k - 1] if k > 0 else None
        right = segs[k + 1] if k + 1 < len(segs) else None
        tgt = left if right is None or (left is not None and left[1] - left[0] >= right[1] - right[0]) else right
        tgt[0], tgt[1] = min(tgt[0], segs[k][0]), max(tgt[1], segs[k][1])
        segs.pop(k)
        # bir xil turdagi qo'shni bo'laklarni birlashtirish
        merged = [segs[0]]
        for s in segs[1:]:
            if s[2] == merged[-1][2]:
                merged[-1][1] = s[1]
            else:
                merged.append(s)
        segs = merged
    return segs


def name_chapters(segs: list[list], template: str) -> list[Chapter]:
    ch = [Chapter(float(a), float(b), "", k) for a, b, k in segs]
    if not ch:
        return ch
    plain = {SPEECH: "Tabrik", MUSIC: "Raqs / konsert", CHEER: "Olqish", CROWD: "Mehmonlar",
             CAR: "Ko'chada", QUIET: "Tinch joy"}
    if template == "navkar":
        cars = [i for i, c in enumerate(ch) if c.kind == CAR]
        for i, c in enumerate(ch):
            if cars and i < cars[0]:
                c.name = "Tayyorgarlik"
            elif c.kind == CAR:
                c.name = "Navkar yo'lda"
            elif c.kind == SPEECH and c.end - c.start >= 40:
                c.name = "Duo / fotiha"
            elif c.kind == MUSIC:
                c.name = "Karnay-surnay / raqs"
            elif cars and i > cars[-1]:
                c.name = "Kelinnikida"
            else:
                c.name = plain[c.kind]
    else:   # nikoh (kechki to'y)
        entry = next((i for i, c in enumerate(ch) if c.kind == CHEER and c.start > 30), None)
        if entry is None:   # olqish topilmasa: birinchi uzun musiqa, oldidan kamida 60 s boshqa narsa
            entry = next((i for i, c in enumerate(ch) if c.kind == MUSIC and c.start >= 60
                          and c.end - c.start >= 45), None)
        n_tabrik = 0
        first_dance_done = False
        for i, c in enumerate(ch):
            if entry is not None and i < entry:
                c.name = "Fotosessiya / tayyorgarlik"
            elif i == entry:
                c.name = "Kirib kelish" if c.kind == CHEER else "Kirib kelish / birinchi raqs"
                first_dance_done = c.kind == MUSIC
            elif c.kind == MUSIC and not first_dance_done and entry is not None:
                c.name = "Birinchi raqs"
                first_dance_done = True
            elif c.kind == SPEECH:
                n_tabrik += 1
                c.name = f"Tabrik {n_tabrik}"
            else:
                c.name = plain[c.kind]
        last = ch[-1]
        if last.kind in (CAR, CROWD, QUIET) and len(ch) > 2:
            last.name = "Yakun"
    # bir xil nomli qo'shni bo'limlarni birlashtirish
    out = [ch[0]]
    for c in ch[1:]:
        if c.name == out[-1].name:
            out[-1].end = c.end
        else:
            out.append(c)
    return out


def detect_chapters(clips: list[Clip], template: str = "nikoh", min_len: int = 20,
                    workers: int = 3, progress: Callable[[str], None] = print) -> list[Chapter]:
    return analyze_sections(clips, template, min_len, workers, progress)[0]


def analyze_sections(clips: list[Clip], template: str = "nikoh", min_len: int = 20, workers: int = 3,
                     progress: Callable[[str], None] = print) -> tuple[list[Chapter], np.ndarray]:
    """(bo'limlar, timeline bo'yicha har soniyadagi ovoz turlari ehtimolligi)."""
    targets = [c for c in clips if c.info.has_audio and c.status != UNSYNCED]
    scores: dict[int, np.ndarray] = {}

    def run(c: Clip):
        return id(c), clip_scores(c.info.path)

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for k, (cid, sc) in enumerate(ex.map(run, targets), 1):
            scores[cid] = sc
            if k % 5 == 0 or k == len(targets):
                progress(f"  Ovoz turlari: {k}/{len(targets)}")
    if not scores:
        return [], np.zeros((0, len(ORDER)), np.float32)
    tl = timeline_scores(clips, scores)
    return name_chapters(_segments(_labels(tl), min_len), template), tl


def guess_template(folder_name: str) -> str:
    n = folder_name.lower()
    return "navkar" if ("navkar" in n or "kuyov" in n) else "nikoh"
