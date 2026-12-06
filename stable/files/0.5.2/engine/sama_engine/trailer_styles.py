"""Treyler stillari.

Har bir stil uch qismdan iborat:
1. Ritm: musiqaning sokin / o'rtacha / avj joylarida kadr necha bit turadi.
2. Kadr ichidagi harakat: sekinlashtirish (slow-mo), zoom (asta yaqinlashish
   yoki keskin "punch"), letterbox, rang (Lumetri), shovqin (plyonka).
3. Kadrlar orasidagi o'tish: oddiy kesish, Cross Dissolve, oq chaqnash
   (Dip to White), qora (Dip to Black) yoki o'rnatilgan plaginlardan
   (AEJuice, HitFilm, ...) kalit so'z bo'yicha tanlangan o'tish.

Oddiy o'tishlar XML ichida yoziladi (har qanday Premiere ochadi). Tezlik,
zoom, rang va plagin o'tishlari Premiere'ga import qilingandan keyin panel
tomonidan qo'llanadi (host.jsx: sama_trailerFx) - plagin topilmasa o'rniga
oddiy o'tish qo'yiladi, montaj buzilmaydi.
"""
from __future__ import annotations

from dataclasses import dataclass, field

# o'tish turlari
CUT, XD, WHITE, BLACK = "cut", "xd", "white", "black"
FX = "fx:"                       # FX + guruh, masalan "fx:zoom"

# plagin o'tishlari guruhlari: o'rnatilgan o'tishlar nomidan kalit so'z bilan
# qidiriladi (tartib - ustunlik), topilmasa "fallback" ishlatiladi.
TRANSITION_GROUPS = {
    "zoom":  {"keys": ["zoom"], "fallback": "Cross Zoom"},
    "glitch": {"keys": ["glitch", "rgb", "digital", "distort", "pixel"], "fallback": "Dip to White"},
    "light": {"keys": ["light leak", "leak", "flash", "light", "flare", "bokeh", "VR Light Leaks"],
              "fallback": "Dip to White"},
    "film":  {"keys": ["film burn", "burn", "film", "Film Dissolve"], "fallback": "Film Dissolve"},
    "spin":  {"keys": ["spin", "whip", "swipe", "rotat", "roll", "push"], "fallback": "Cross Zoom"},
    "blur":  {"keys": ["zoom blur", "motion blur", "blur", "VR Spherical Blur"], "fallback": "Cross Zoom"},
}


@dataclass(frozen=True)
class Style:
    key: str
    name: str
    desc: str
    beats: tuple = (8, 4, 2, 1)       # kirish, sokin, o'rtacha, avj - kadr necha bit
    min_shot: float = 0.45            # eng qisqa kadr (s)
    length: float | None = None       # treyler uzunligini majburlash (Reels: 30)
    build: bool = False               # boshida sokin, oxiriga qarab tezlashadi
    slow: float = 1.0                 # sokin kadrlar tezligi (0.5 = 2 barobar sekin)
    slow_mid: float = 1.0             # o'rtacha kadrlar tezligi
    zoom: str = "none"                # none | push | punch | mix
    zoom_amt: float = 8.0             # push uchun foiz (100 -> 108)
    punch_amt: float = 15.0           # punch uchun foiz
    trans: tuple = (XD, CUT, CUT)     # sokin / o'rtacha / avj joylardagi o'tish
    hit: str = CUT                    # avjdagi takt boshi (kuchli zarb) o'tishi
    hit_every: int = 1                # har nechanchi takt boshida "hit"
    letterbox: bool = False
    grain: float = 0.0                # plyonka shovqini (Noise, %)
    glitch_fx: bool = False           # avjdagi qisqa kadrlarga glitch effekti
    look: dict = field(default_factory=dict)   # Lumetri Color: xususiyat nomi -> qiymat
    effects: tuple = ()              # (kalit so'zlar, qayerga) - Effects panelidan qo'shimcha effektlar
    special: str = ""                 # maxsus tuzilma: "klip" - namuna videodagi kabi 3 qism
    music: str = "rise"               # qo'shiqdan qaysi joy: rise (avjga ko'tariluvchi) | peak (avjning o'zi)


STYLES: list[Style] = [
    Style("klassik", "Klassik nafis",
          "Sokin joylarda yumshoq dissolve, asta yaqinlashish, iliq rang. Har qanday to'yga mos.",
          beats=(8, 4, 2, 2), slow=0.75, zoom="push", trans=(XD, XD, CUT), hit=CUT,
          look={"Temperature": 8, "Saturation": 108, "Faded Film": 8}),
    Style("energiya", "Energiya",
          "Har bitda kesish, zarbada oq chaqnash va keskin zoom. Raqs va karnay-surnay uchun.",
          beats=(4, 2, 1, 1), min_shot=0.4, zoom="punch", punch_amt=16, trans=(CUT, CUT, CUT), hit=WHITE,
          music="peak", look={"Contrast": 15, "Saturation": 118}),
    Style("hissiy", "Hissiy (nikoh)",
          "Uzun kadrlar, sekinlashtirilgan, dissolve va asta yaqinlashish. Nikoh, ota-ona duosi.",
          beats=(8, 8, 4, 2), min_shot=1.2, slow=0.5, slow_mid=0.7, zoom="push", zoom_amt=10,
          trans=(XD, XD, XD), hit=XD, look={"Temperature": 10, "Contrast": -8, "Saturation": 95, "Faded Film": 15}),
    Style("kotariluvchi", "Ko'tariluvchi",
          "Boshida sekin va sokin, oxiriga qarab tezlashib, avjda chaqnash bilan portlaydi.",
          beats=(8, 4, 2, 1), build=True, slow=0.6, zoom="mix", trans=(XD, CUT, CUT), hit=WHITE, hit_every=2,
          look={"Contrast": 10, "Saturation": 110}),
    Style("aejuice", "AEJuice dinamik",
          "O'rnatilgan AEJuice o'tishlari (zoom, spin) takt boshlarida, orasida keskin zoom.",
          beats=(4, 4, 2, 1), zoom="punch", trans=(FX + "zoom", CUT, CUT), hit=FX + "spin", hit_every=1,
          music="peak", look={"Contrast": 12, "Saturation": 112}),
    Style("kino", "Kinematografik",
          "Kino formati (qora chiziqlar), sekin harakat, sovuq-iliq rang, uzun dissolve.",
          beats=(8, 4, 4, 2), min_shot=0.9, slow=0.7, slow_mid=0.8, zoom="none", letterbox=True,
          trans=(XD, XD, CUT), hit=BLACK, hit_every=4,
          look={"Temperature": 6, "Tint": -4, "Contrast": 18, "Highlights": -10, "Saturation": 90}),
    Style("retro", "Retro / plyonka",
          "Plyonka donadorligi, so'nik rang, film burn o'tishlari. Nostalgik kayfiyat.",
          beats=(8, 4, 2, 2), slow=0.8, zoom="push", zoom_amt=5, grain=6, trans=(FX + "film", XD, CUT),
          hit=FX + "film", hit_every=4, look={"Temperature": 15, "Saturation": 80, "Faded Film": 35, "Contrast": -5}),
    Style("glitch", "Glitch zamonaviy",
          "Glitch o'tishlar va effektlar, keskin zoom, sovuq kontrast. Yoshlar uchun.",
          beats=(4, 2, 1, 1), min_shot=0.4, zoom="punch", punch_amt=18, trans=(CUT, CUT, CUT), hit=FX + "glitch",
          hit_every=1, glitch_fx=True, music="peak", look={"Temperature": -8, "Contrast": 22, "Saturation": 112}),
    Style("reels", "Reels 30 s",
          "30 soniya, qo'shiqning eng avj joyidan - tez va yorqin. Instagram/Telegram uchun.",
          beats=(4, 4, 2, 2), min_shot=0.5, length=30.0, zoom="mix", zoom_amt=6, trans=(XD, CUT, CUT), hit=WHITE,
          music="peak", look={"Contrast": 15, "Saturation": 120}),
    Style("klip", "Klip (namunadek)",
          "Har bitda kesish. Boshida qora fonda tor chiziqli kadrlar, keyin oq-qora yorqin qism, "
          "chaqnash bilan rangliga o'tadi; doimiy yaqinlashish va blur o'tishlar.",
          beats=(1, 1, 1, 1), min_shot=0.6, special="klip", zoom="push", zoom_amt=10, punch_amt=14,
          trans=(CUT, CUT, CUT), hit=WHITE, hit_every=4, look={"Contrast": 20, "Saturation": 105, "Temperature": 6}),
    Style("yoruglik", "Yorug'lik",
          "Light leak va chaqnash o'tishlari, yorqin iliq rang, yumshoq yaqinlashish.",
          beats=(8, 4, 2, 2), slow=0.75, zoom="push", trans=(FX + "light", XD, CUT), hit=FX + "light", hit_every=2,
          look={"Exposure": 0.25, "Temperature": 12, "Saturation": 110, "Faded Film": 10}),
]

# Effects panelidagi qo'shimcha effektlar (o'rnatilgan plaginlar nomidan kalit so'z bilan topiladi).
# qayerga: intro (birinchi kadr), hit (kuchli zarbdagi kadr), low (sokin), high (avj), all.
SHAKE = (("camera shake", "shake", "wiggle"), "hit")
_EXTRA = {
    "energiya": (SHAKE,),
    "hissiy": ((("soft glow", "glow", "bloom"), "low"),),
    "kotariluvchi": (SHAKE,),
    "aejuice": ((("aejuice shake", "shake", "zoom blur", "rgb split"), "hit"),),
    "kino": ((("anamorphic", "lens flare", "flare"), "intro"),),
    "retro": ((("film grain", "old film", "film damage", "vhs", "grain"), "all"),),
    "glitch": ((("glitch", "rgb split", "chromatic", "digital damage"), "hit"),),
    "reels": (SHAKE,),
    "klip": (SHAKE,),
    "yoruglik": ((("light leak", "light rays", "lens flare", "flare"), "intro"),
                 (("light leak", "lens flare", "flare", "glow"), "hit")),
}
STYLES = [Style(**{**s.__dict__, "effects": _EXTRA.get(s.key, ())}) for s in STYLES]

BY_KEY = {s.key: s for s in STYLES}
DEFAULT = "klassik"


def get(key: str | None) -> Style:
    return BY_KEY.get(key or DEFAULT, BY_KEY[DEFAULT])


def catalog() -> list[dict]:
    return [{"key": s.key, "name": s.name, "desc": s.desc} for s in STYLES]
