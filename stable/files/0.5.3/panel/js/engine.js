/* Sama Production — dvigatel bilan ishlash (papkani o'qish, buyruqni ishga tushirish,
 * jarayonni kuzatish). Premiere panelida ham, Node'da (testlarda) ham ishlaydi. */
(function (root, factory) {
  // Premiere'da (CEP + Node) "module" ham, "window" ham bor: ikkalasiga beramiz
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.SamaEngine = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var VIDEO_EXTS = [".mp4", ".mov", ".mxf", ".mts", ".m2ts", ".avi", ".mkv", ".m4v"];
  var AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"];
  var OUT_DIR = "_Sama";

  function ext(name) {
    var i = name.lastIndexOf(".");
    return i < 0 ? "" : name.slice(i).toLowerCase();
  }

  function guessTemplate(name) {
    var n = name.toLowerCase();
    return n.indexOf("navkar") >= 0 || n.indexOf("kuyov") >= 0 ? "navkar" : "nikoh";
  }

  var CAM_RE = /(?:kamera|camera|kam|cam|камера)\s*[-_ #]?\s*(\d+)|(\d+)\s*[-_ ]?\s*(?:kamera|camera|kam|cam|камера)/i;
  var ZAPIS_MIN_BYTES = 20e6;      // bundan kichik audio - qo'shiq; zapis 3-4 soat (yuzlab MB)

  function cameraNumber(name) {
    var m = CAM_RE.exec(name);
    if (m) return parseInt(m[1] || m[2], 10);
    m = /\d+/.exec(name);
    return m ? parseInt(m[0], 10) : null;
  }

  function isMusicDir(name) {
    var low = name.toLowerCase();
    return low.indexOf("musiqa") >= 0 || low.indexOf("music") >= 0 || low.indexOf("музыка") >= 0;
  }

  // qo'lda tanlangan treyler kadrlari papkasi ("Treyler kadrlar")
  function isPicksDir(name) {
    var low = name.toLowerCase();
    return low.indexOf("treyler") >= 0 || low.indexOf("trailer") >= 0 || low.indexOf("трейлер") >= 0;
  }

  function walkVideos(fs, path, dir, out) {
    var names;
    try { names = fs.readdirSync(dir); } catch (e) { return out; }
    names.forEach(function (n) {
      if (n.charAt(0) === ".") return;
      var p = path.join(dir, n), st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (st.isDirectory()) walkVideos(fs, path, p, out);
      else if (VIDEO_EXTS.indexOf(ext(n)) >= 0) out.push({ path: p, bytes: st.size });
    });
    return out;
  }

  function walkAudio(fs, path, dir, depth, inMusic, out) {
    var names;
    try { names = fs.readdirSync(dir); } catch (e) { return out; }
    names.forEach(function (n) {
      if (n.charAt(0) === "." || n.toLowerCase() === OUT_DIR.toLowerCase()) return;
      var p = path.join(dir, n), st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (st.isDirectory()) { if (depth < 4) walkAudio(fs, path, p, depth + 1, inMusic || isMusicDir(n), out); }
      else if (AUDIO_EXTS.indexOf(ext(n)) >= 0) out.push({ path: p, bytes: st.size, music: inMusic, top: depth === 0 });
    });
    return out;
  }

  /** Papka ichidagi kamera papkalari: {raqam: {files, bytes, folder}} */
  /** Faylning qisqa izi: nomi (kichik harf) + hajmi -> 8 belgili hex (FNV-1a). Videoning o'zi o'qilmaydi. */
  function fileId(name, bytes) {
    var str = String(name).toLowerCase() + "|" + bytes, h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8);
  }

  function cameraDirs(fs, path, dir, strict) {
    var cams = {}, files = 0, bytes = 0, ids = [];
    var subs;
    try { subs = fs.readdirSync(dir); } catch (e) { subs = []; }
    subs.forEach(function (sub) {
      if (sub.charAt(0) === ".") return;
      var sp = path.join(dir, sub);
      try { if (!fs.statSync(sp).isDirectory()) return; } catch (e) { return; }
      if (strict ? !CAM_RE.test(sub) : cameraNumber(sub) === null) return;
      var cam = cameraNumber(sub);
      var vids = walkVideos(fs, path, sp, []);
      if (!vids.length) return;
      var c = cams[cam] || (cams[cam] = { files: 0, bytes: 0, folder: sub });
      vids.forEach(function (v) { c.files++; c.bytes += v.bytes; files++; bytes += v.bytes; ids.push(fileId(path.basename(v.path), v.bytes)); });
    });
    return { cams: cams, files: files, bytes: bytes, ids: ids };
  }

  /** To'y papkasini o'qish: bo'limlar (kamera papkalari bilan), zapis va musiqa.
   *  1) Kamera papkalari ("kamera 1", "2-kamera", "cam3") to'g'ridan-to'g'ri tanlangan
   *     papkada bo'lsa - shu papkaning o'zi bitta bo'lim.
   *  2) Aks holda ichidagi papkalar bo'limlar (Kuyov navkar, Nikoh ...).
   *  Zapis - eng katta audio fayl (Musiqa papkasidan tashqari), qo'shiqlar - qolganlari. */
  function scanFolder(fs, path, rootDir) {
    var parts = [], ids = [];
    var names = fs.readdirSync(rootDir).filter(function (n) { return n.charAt(0) !== "."; }).sort();
    function selfPart(r) {
      var nm = path.basename(rootDir) || rootDir;
      return { name: nm, path: rootDir, template: guessTemplate(nm), cams: r.cams, files: r.files, bytes: r.bytes };
    }
    var self = cameraDirs(fs, path, rootDir, true);
    if (self.files) {
      parts.push(selfPart(self)); ids = ids.concat(self.ids);
    } else {
      names.forEach(function (n) {
        var p = path.join(rootDir, n), st;
        try { st = fs.statSync(p); } catch (e) { return; }
        if (!st.isDirectory() || n.toLowerCase() === OUT_DIR.toLowerCase() || isMusicDir(n) || isPicksDir(n)) return;
        var r = cameraDirs(fs, path, p, false);
        if (r.files) { parts.push({ name: n, path: p, template: guessTemplate(n), cams: r.cams, files: r.files, bytes: r.bytes }); ids = ids.concat(r.ids); }
      });
      if (!parts.length) {           // "1", "2", "3" kabi faqat raqamli kamera papkalari
        var loose = cameraDirs(fs, path, rootDir, false);
        if (loose.files) { parts.push(selfPart(loose)); ids = ids.concat(loose.ids); }
      }
    }
    parts.sort(function (a, b) {
      return (a.template === "navkar" ? 0 : 1) - (b.template === "navkar" ? 0 : 1);
    });
    var picksDir = null, picks = [];
    names.forEach(function (n) {
      if (picksDir || !isPicksDir(n) || n.toLowerCase() === OUT_DIR.toLowerCase()) return;
      var p = path.join(rootDir, n);
      try { if (!fs.statSync(p).isDirectory()) return; } catch (e) { return; }
      picksDir = p;
      picks = walkVideos(fs, path, p, []);
    });
    var audio = walkAudio(fs, path, rootDir, 0, false, []);
    // PluralEyes kabi dasturlar yasagan nusxalar (drift_corrected) boshqa kameraga moslab
    // cho'zilgan bo'lishi mumkin: asl zapis bo'lsa - o'shani olamiz
    var derived = function (a) { return /pluraleyes|drift.?correct|_dc\.\w+$/i.test(a.path) ? 1 : 0; };
    var zapisList = audio.filter(function (a) { return !a.music && a.bytes >= ZAPIS_MIN_BYTES; })
      .sort(function (a, b) { return (derived(a) - derived(b)) || (b.bytes - a.bytes); });
    var zapis = zapisList[0] || null;
    var music = audio.filter(function (a) { return a.music || (a.top && a !== zapis && a.bytes < ZAPIS_MIN_BYTES); })
      .sort(function (a, b) { return (b.music - a.music) || (a.path < b.path ? -1 : 1); })
      .map(function (a) { return a.path; });
    if (!ids.length) picks.forEach(function (v) { ids.push(fileId(path.basename(v.path), v.bytes)); });   // faqat treyler kadrlari
    var seen = {};
    var fingerprint = ids.filter(function (x) { return seen[x] ? false : (seen[x] = 1); }).sort();
    return { root: rootDir, parts: parts, music: music, picksDir: picksDir, fingerprint: fingerprint,
             picks: picks.map(function (v) { return v.path; }), picksBytes: picks.reduce(function (a, v) { return a + v.bytes; }, 0),
             zapis: zapis ? zapis.path : null, zapisBytes: zapis ? zapis.bytes : 0,
             zapisCandidates: zapisList.map(function (a) { return { path: a.path, bytes: a.bytes }; }),
             outDir: path.join(rootDir, OUT_DIR) };
  }

  /** Dvigatelni topish. Qaytaradi: {cmd, pre: [...], cwd, label} yoki null. */
  function resolveEngine(o) {
    var fs = o.fs, path = o.path, s = o.settings || {}, env = o.env || {};
    var win = o.platform === "win32";
    var python = s.python || (win ? "python" : "python3");
    function asPython(dir) {
      return { cmd: python, pre: ["-m", "sama_engine"], cwd: dir, label: "Python: " + dir };
    }
    function isEngineDir(dir) {
      try { return fs.statSync(path.join(dir, "sama_engine", "__main__.py")).isFile(); } catch (e) { return false; }
    }
    if (s.enginePath) {
      if (/\.exe$/i.test(s.enginePath)) return { cmd: s.enginePath, pre: [], cwd: undefined, label: s.enginePath };
      if (isEngineDir(s.enginePath)) return asPython(s.enginePath);
    }
    if (env.LOCALAPPDATA) {
      var exe = path.join(env.LOCALAPPDATA, "SamaProduction", "engine", "sama-engine.exe");
      if (fs.existsSync(exe)) return { cmd: exe, pre: [], cwd: undefined, label: exe };
    }
    if (o.extDir) {
      try {
        var dev = fs.readFileSync(path.join(o.extDir, "dev-engine.txt"), "utf8").trim();
        if (dev && isEngineDir(dev)) return asPython(dev);
      } catch (e) { /* yo'q */ }
      var sib = path.join(o.extDir, "..", "engine");
      if (isEngineDir(sib)) return asPython(path.resolve(sib));
    }
    return null;
  }

  function partArgs(part, outDir, path, s, zapis, offsets) {
    if (part.template === "navkar") {
      // Kuyov navkar: kamera soati bo'yicha sinxron (kesishsiz); soat farqi qo'lda berilishi mumkin
      var n = ["sync", part.path, "--name", part.name,
        "--out", path.join(outDir, part.name + "_sama.xml"),
        "--report", path.join(outDir, part.name + ".json"), "--workers", String(s.workers || 3), "--soat"];
      Object.keys(offsets || {}).sort().forEach(function (cam) {
        var v = String(offsets[cam] || "").trim();
        if (v && OFFSET_RE.test(v)) n.push("--soat-farq", cam + "=" + (/^[+-]/.test(v) ? v : "+" + v));
      });
      return n;
    }
    var a = ["ter", part.path, "--name", part.name,
      "--out", path.join(outDir, part.name + "_sama.xml"),
      "--report", path.join(outDir, part.name + ".json"),
      "--sezgirlik", String(s.sens), "--shablon", part.template, "--workers", String(s.workers || 3)];
    if (s.remove) a.push("--olib-tashlash");
    if (s["static"]) a.push("--harakatsiz");
    if (s.gpu) a.push("--gpu");
    if (s.montaj !== false) a.push("--montaj");
    if (zapis) a.push("--zapis", zapis);
    return a;
  }

  var OFFSET_RE = /^[+-]?\d+(:\d{1,2}){0,2}([.,]\d+)?$/;
  /** 83.2 -> "1 daq 23 s oldinda" (dvigateldagi fmt_offset bilan bir xil). */
  function fmtOffset(sec) {
    var a = Math.abs(sec);
    if (a < 0.5) return "bir xil";
    var t = Math.round(a), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), x = t % 60;
    var out = (h ? h + " soat " : "") + (m ? m + " daq " : "") + (x || !(h || m) ? x + " s" : "");
    return out.trim() + (sec > 0 ? " oldinda" : " orqada");
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // dvigateldagi trailer_styles.py bilan bir xil (test tekshiradi)
  var TRAILER_STYLES = [
    { key: "klassik", name: "Klassik nafis", tag: "dissolve · asta zoom · iliq", desc: "Sokin joylarda yumshoq dissolve, asta yaqinlashish, iliq rang. Har qanday to'yga mos." },
    { key: "energiya", name: "Energiya", tag: "har bitda · chaqnash · punch zoom", desc: "Har bitda kesish, zarbada oq chaqnash va keskin zoom. Raqs va karnay-surnay uchun." },
    { key: "hissiy", name: "Hissiy (nikoh)", tag: "slow-mo · uzun kadr · dissolve", desc: "Uzun kadrlar, sekinlashtirilgan, dissolve va asta yaqinlashish. Nikoh, ota-ona duosi." },
    { key: "kotariluvchi", name: "Ko'tariluvchi", tag: "sekin → tez · avjda portlash", desc: "Boshida sekin va sokin, oxiriga qarab tezlashib, avjda chaqnash bilan portlaydi." },
    { key: "aejuice", name: "AEJuice dinamik", tag: "AEJuice zoom/spin o'tishlar", desc: "O'rnatilgan AEJuice o'tishlari (zoom, spin) takt boshlarida, orasida keskin zoom." },
    { key: "kino", name: "Kinematografik", tag: "letterbox · slow-mo · kino rang", desc: "Kino formati (qora chiziqlar), sekin harakat, sovuq-iliq rang, uzun dissolve." },
    { key: "retro", name: "Retro / plyonka", tag: "don · so'nik rang · film burn", desc: "Plyonka donadorligi, so'nik rang, film burn o'tishlari. Nostalgik kayfiyat." },
    { key: "glitch", name: "Glitch zamonaviy", tag: "glitch · punch zoom · kontrast", desc: "Glitch o'tishlar va effektlar, keskin zoom, sovuq kontrast. Yoshlar uchun." },
    { key: "reels", name: "Reels 30 s", tag: "30 s · qo'shiq avjidan", desc: "30 soniya, qo'shiqning eng avj joyidan - tez va yorqin. Instagram/Telegram uchun." },
    { key: "klip", name: "Klip (namunadek)", tag: "har bitda · chiziqlar · oq-qora → rangli", desc: "Har bitda kesish. Boshida qora fonda tor chiziqli kadrlar, keyin oq-qora yorqin qism, chaqnash bilan rangliga o'tadi; doimiy yaqinlashish va blur o'tishlar." },
    { key: "yoruglik", name: "Yorug'lik", tag: "light leak · yorqin · iliq", desc: "Light leak va chaqnash o'tishlari, yorqin iliq rang, yumshoq yaqinlashish." }
  ];

  function trailerStyle(key) {
    for (var i = 0; i < TRAILER_STYLES.length; i++) if (TRAILER_STYLES[i].key === key) return TRAILER_STYLES[i];
    return TRAILER_STYLES[0];
  }

  function trailerArgs(scan, path, s, music) {
    // har bir variant o'z nomi va fayli bilan: Premiere'da eskisi bilan aralashmaydi,
    // nomida qo'shiq ko'rinadi (qaysi musiqaga terilgani darhol bilinadi)
    var song = music ? path.basename(music).replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 40) : "";
    var d = new Date(), stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + "_" + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    var st = trailerStyle(s.trailerStyle);
    var a = ["treyler", scan.root, "--name", "Treyler - " + st.name + (song ? " - " + song : ""),
      "--out", path.join(scan.outDir, "Treyler_" + stamp + ".xml"),
      "--report", path.join(scan.outDir, "Treyler.json"),
      "--uzunlik", String(s.trailerLen || 60), "--stil", st.key, "--sezgirlik", String(s.sens), "--workers", String(s.workers || 3)];
    scan.parts.forEach(function (p) { a.push("--qism", p.path); });
    if (music) a.push("--musiqa", music);
    if (s.trailerFromStart) a.push("--boshidan");
    if (scan.picksDir && scan.picks && scan.picks.length) a.push("--tanlangan", scan.picksDir);
    if (s.gpu) a.push("--gpu");
    return a;
  }

  /** Dvigatel chiqishidagi bitta qatorni tushunish; st - ish holati (o'zgaradi). */
  function parseLine(line, st) {
    var m = /^\[(\d+)\/(\d+)\]\s*(.*)$/.exec(line);
    if (m) {
      st.i = +m[1]; st.n = +m[2]; st.sub = 0; st.step = m[3];
      st.pct = Math.max(st.pct || 0, (st.i - 1) / st.n);
      return { kind: "step", text: m[3], pct: st.pct };
    }
    if (/^\s*!/.test(line)) return { kind: "warn", text: line.replace(/^\s*!\s*/, "") };
    if (/^Tayyor\b/.test(line)) { st.pct = 1; return { kind: "done", text: line, pct: 1 }; }
    m = /(\d+)\/(\d+)\s*$/.exec(line);
    if (m && st.n && /^\s/.test(line)) {
      var f = Math.min(1, +m[1] / Math.max(1, +m[2]));
      st.sub = f;
      st.pct = Math.max(st.pct || 0, (st.i - 1 + f) / st.n);
      return { kind: "sub", text: line.trim(), pct: st.pct };
    }
    if (/^INFO: /.test(line)) return null;          // TensorFlow Lite xabarlari
    return { kind: "log", text: line };
  }

  /** Ishga tushirish. h: {onEvent(ev), onExit(code, lastLines)}. Qaytaradi: {cancel()} */
  function run(cp, eng, args, h, o) {
    o = o || {};
    var env = Object.assign({}, o.env || {}, { PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" });
    var child = cp.spawn(eng.cmd, eng.pre.concat(args), { cwd: eng.cwd, env: env, windowsHide: true });
    var st = { pct: 0 }, tail = [], cancelled = false;
    function feed(stream, isErr) {
      var buf = "";
      stream.setEncoding("utf8");
      stream.on("data", function (d) {
        buf += d;
        var lines = buf.split(/\r?\n/);
        buf = lines.pop();
        lines.forEach(function (l) {
          if (!l.trim()) return;
          tail.push(l);
          if (tail.length > 40) tail.shift();
          var ev = parseLine(l, st);
          if (ev) { ev.err = isErr; h.onEvent && h.onEvent(ev); }
        });
      });
    }
    feed(child.stdout, false);
    feed(child.stderr, true);
    child.on("error", function (e) {
      h.onExit && h.onExit(-1, ["Dvigatel ishga tushmadi: " + e.message]);
      h = {};
    });
    child.on("close", function (code) {
      h.onExit && h.onExit(cancelled ? -2 : code, tail);
    });
    return {
      cancel: function () {
        cancelled = true;
        if (o.platform === "win32") cp.spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else child.kill("SIGTERM");
      }
    };
  }

  /** Python xatosidan foydalanuvchiga tushunarli qisqa sabab. */
  function explainError(tail) {
    var text = tail.join("\n");
    var rules = [
      [/No module named ['"]?(numpy|scipy|ai_edge_litert)/, "Python kutubxonalari o'rnatilmagan (pip install -r requirements.txt)"],
      [/No module named ['"]?sama_engine/, "Dvigatel papkasi topilmadi — Sozlamalarda yo'lini ko'rsating"],
      [/ffmpeg|ffprobe/i, "ffmpeg topilmadi yoki faylni o'qiy olmadi"],
      [/Musiqa topilmadi/, "Musiqa topilmadi: 'Musiqa' papkasiga qo'shiq qo'ying"],
      [/ritm topilmadi/, "Qo'shiqda ritm topilmadi — boshqa qo'shiq tanlang"],
      [/kadrlar yetmadi|yaroqli kadr topilmadi/, "Treyler uchun yaroqli kadrlar yetmadi"],
      [/Video topilmadi/, "Video topilmadi: kamera papkalarini tekshiring"],
      [/Zapis topilmadi|Zapisni o'qib bo'lmadi/, "Zapis faylini o'qib bo'lmadi"],
      [/No space left/i, "Diskda joy qolmadi"]
    ];
    for (var i = 0; i < rules.length; i++) if (rules[i][0].test(text)) return rules[i][1];
    var last = tail.filter(function (l) { return l.trim() && !/^INFO: /.test(l); }).pop();
    return last ? last.trim() : "Noma'lum xato";
  }

  return {
    VIDEO_EXTS: VIDEO_EXTS, AUDIO_EXTS: AUDIO_EXTS, OUT_DIR: OUT_DIR, cameraNumber: cameraNumber,
    guessTemplate: guessTemplate, scanFolder: scanFolder, fileId: fileId, resolveEngine: resolveEngine,
    partArgs: partArgs, OFFSET_RE: OFFSET_RE, fmtOffset: fmtOffset, trailerArgs: trailerArgs, isPicksDir: isPicksDir, TRAILER_STYLES: TRAILER_STYLES, trailerStyle: trailerStyle, parseLine: parseLine, run: run, explainError: explainError
  };
});
