/* Sama Production — avto-yangilanish.
 *
 * Internetdagi latest.json da oxirgi versiya va fayllar ro'yxati (sha256 bilan) bor.
 * Panel faqat o'zgargan fayllarni yuklaydi, hammasini tekshiradi va shundan keyingina
 * almashtiradi:
 *   panel/...  -> Premiere panel papkasi (eski fayllar zaxiraga olinadi)
 *   engine/... -> %LOCALAPPDATA%\SamaProduction\code\<versiya>\  (dvigatel shu koddan ishlaydi)
 * Og'ir qism (Python, ffmpeg, AI model) qayta yuklanmaydi. Xato bo'lsa - hech narsa
 * o'zgarmaydi; yangi versiya yoqmasa - "Oldingi versiyaga qaytish".
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.SamaUpdate = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MANIFEST_URL = "https://raw.githubusercontent.com/samandaryusubboev2004-alt/sama-updates/main/stable/latest.json";

  function ver(v) {
    return String(v || "0").split(".").slice(0, 3).map(function (x) { return parseInt(x, 10) || 0; });
  }

  /** a > b: 1, a < b: -1, teng: 0 */
  function cmp(a, b) {
    var x = ver(a), y = ver(b);
    for (var i = 0; i < 3; i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
    }
    return 0;
  }

  function dirs(path, env) {
    var base = path.join(env.LOCALAPPDATA || env.HOME || ".", "SamaProduction");
    return { base: base, code: path.join(base, "code"), stage: path.join(base, "staging"),
             backup: path.join(base, "backup"), engine: path.join(base, "engine"), state: path.join(base, "state.json") };
  }

  function readJson(fs, p, d) {
    try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return d; }
  }

  // Eski Premiere'dagi Node 8 da fs.rmSync va mkdirSync({recursive}) yo'q
  function mkdirp(fs, path, dir) {
    if (!dir || fs.existsSync(dir)) return;
    mkdirp(fs, path, path.dirname(dir));
    try { fs.mkdirSync(dir); } catch (e) { if (!fs.existsSync(dir)) throw e; }
  }

  function rmrf(fs, path, p) {
    var st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) {
      fs.readdirSync(p).forEach(function (n) { rmrf(fs, path, path.join(p, n)); });
      fs.rmdirSync(p);
    } else {
      fs.unlinkSync(p);
    }
  }

  function writeFileAtomic(fs, path, p, data) {
    mkdirp(fs, path, path.dirname(p));
    var tmp = p + ".tmp";
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, p);
  }

  function sha256(crypto, buf) {
    return crypto.createHash("sha256").update(buf).digest("hex");
  }

  /** Hozir o'rnatilgan holat: panel versiyasi, asosiy (o'rnatuvchi) versiya, dvigatel kodi. */
  function installed(o) {
    var fs = o.fs, path = o.path, d = dirs(path, o.env);
    var panel = readJson(fs, path.join(o.extDir, "version.json"), {}).version || "0.0.0";
    var baseV = "";
    try { baseV = fs.readFileSync(path.join(d.engine, "base_version.txt"), "utf8").trim(); } catch (e) { /* yo'q */ }
    var code = "", prev = "";
    try { code = fs.readFileSync(path.join(d.code, "current.txt"), "utf8").trim(); } catch (e) { /* yo'q */ }
    try { prev = fs.readFileSync(path.join(d.code, "previous.txt"), "utf8").trim(); } catch (e) { /* yo'q */ }
    var st = readJson(fs, d.state, {});
    return { version: panel, base: baseV || panel, code: code, previous: st.previous || prev || "", dirs: d };
  }

  /** Yuklab olish (https, yo'naltirishlar bilan). cb(err, Buffer) */
  function download(https, url, cb, hops) {
    hops = hops || 0;
    var done = false;
    var req = https.get(url, { headers: { "User-Agent": "SamaProduction", "Cache-Control": "no-cache" } }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
        res.resume();
        done = true;
        return download(https, res.headers.location, cb, hops + 1);
      }
      if (res.statusCode !== 200) {
        res.resume();
        done = true;
        return cb(new Error("Server javobi: " + res.statusCode));
      }
      var chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () { if (!done) { done = true; cb(null, Buffer.concat(chunks)); } });
      res.on("error", function (e) { if (!done) { done = true; cb(e); } });
    });
    req.setTimeout(30000, function () { req.destroy(new Error("Internet sekin yoki yo'q (vaqt tugadi)")); });
    req.on("error", function (e) { if (!done) { done = true; cb(e); } });
  }

  /** Yangi versiya bormi? cb(err, {available, manifest, needInstaller, installed}) */
  function check(o, cb) {
    var inst = installed(o);
    download(o.https, (o.url || MANIFEST_URL) + "?t=" + Date.now(), function (err, buf) {
      if (err) return cb(err);
      var m;
      try { m = JSON.parse(buf.toString("utf8")); } catch (e) { return cb(new Error("Yangilanish ma'lumoti buzuq")); }
      if (!m.version || !m.files) return cb(new Error("Yangilanish ma'lumoti to'liq emas"));
      cb(null, {
        available: cmp(m.version, inst.version) > 0,
        needInstaller: !!m.min_base && cmp(m.min_base, inst.base) > 0,
        manifest: m, installed: inst
      });
    });
  }

  function fileUrl(m, rel) {
    return m.base_url.replace(/\/?$/, "/") + rel.split("/").map(encodeURIComponent).join("/");
  }

  /** Yangilanishni o'rnatish. o.onProgress(text, fraction). cb(err, {version, reload}) */
  function apply(o, m, cb) {
    var fs = o.fs, path = o.path, crypto = o.crypto, inst = installed(o), d = inst.dirs;
    var stage = path.join(d.stage, m.version);
    var files = m.files.slice();
    var i = 0, fetched = 0;
    var progress = o.onProgress || function () {};

    function localCopy(rel) {
      // o'zgarmagan fayl: yuklamasdan joyidan olamiz
      var p = null;
      if (rel.indexOf("panel/") === 0) p = path.join(o.extDir, rel.slice(6));
      else if (rel.indexOf("engine/") === 0 && inst.code) p = path.join(d.code, inst.code, rel.slice(7));
      if (!p) return null;
      try { return fs.readFileSync(p); } catch (e) { return null; }
    }

    function next() {
      if (i >= files.length) return install();
      var f = files[i++], target = path.join(stage, f.path);
      var have = localCopy(f.path);
      if (have && sha256(crypto, have) === f.sha256) {
        writeFileAtomic(fs, path, target, have);
        return next();
      }
      progress("Yuklanmoqda: " + f.path.split("/").pop(), i / files.length);
      download(o.https, fileUrl(m, f.path), function (err, buf) {
        if (err) return cb(new Error(f.path + ": " + err.message));
        if (sha256(crypto, buf) !== f.sha256) return cb(new Error(f.path + ": fayl buzilib keldi, qayta urining"));
        writeFileAtomic(fs, path, target, buf);
        fetched++;
        next();
      });
    }

    function install() {
      try {
        progress("O'rnatilmoqda...", 1);
        var eng = files.filter(function (f) { return f.path.indexOf("engine/") === 0; });
        var pan = files.filter(function (f) { return f.path.indexOf("panel/") === 0; });
        if (eng.length) {
          var cdir = path.join(d.code, m.version);
          rmrf(fs, path, cdir);
          eng.forEach(function (f) {
            writeFileAtomic(fs, path, path.join(cdir, f.path.slice(7)), fs.readFileSync(path.join(stage, f.path)));
          });
          writeFileAtomic(fs, path, path.join(cdir, "update.json"),
                          JSON.stringify({ version: m.version, min_base: m.min_base || "" }));
          if (inst.code) writeFileAtomic(fs, path, path.join(d.code, "previous.txt"), inst.code);
          writeFileAtomic(fs, path, path.join(d.code, "current.txt"), m.version);
        }
        if (pan.length) {
          var bdir = path.join(d.backup, "panel-" + inst.version);
          rmrf(fs, path, bdir);
          pan.forEach(function (f) {
            var dst = path.join(o.extDir, f.path.slice(6));
            try { writeFileAtomic(fs, path, path.join(bdir, f.path.slice(6)), fs.readFileSync(dst)); } catch (e) { /* yangi fayl */ }
          });
          pan.forEach(function (f) {
            writeFileAtomic(fs, path, path.join(o.extDir, f.path.slice(6)), fs.readFileSync(path.join(stage, f.path)));
          });
        }
        writeFileAtomic(fs, path, d.state, JSON.stringify({ version: m.version, previous: inst.version,
                                                            updated: new Date().toISOString() }));
        rmrf(fs, path, stage);
        cleanup(o, [m.version, inst.code]);
      } catch (e) {
        return cb(new Error("O'rnatib bo'lmadi: " + e.message));
      }
      cb(null, { version: m.version, fetched: fetched, reload: true });
    }

    next();
  }

  /** Eski kod versiyalarini tozalash (oxirgi 3 tasi qoladi). */
  function cleanup(o, keep) {
    var fs = o.fs, path = o.path, d = dirs(path, o.env);
    try {
      var vs = fs.readdirSync(d.code).filter(function (n) { return /^\d+\.\d+\.\d+$/.test(n); })
        .sort(cmp).reverse();
      vs.slice(3).forEach(function (n) {
        if (keep.indexOf(n) < 0) rmrf(fs, path, path.join(d.code, n));
      });
    } catch (e) { /* yo'q */ }
  }

  /** Oldingi versiyaga qaytish. cb(err, {version}) */
  function rollback(o, cb) {
    var fs = o.fs, path = o.path, inst = installed(o), d = inst.dirs;
    var prev = inst.previous;
    if (!prev) return cb(new Error("Oldingi versiya saqlanmagan"));
    try {
      var bdir = path.join(d.backup, "panel-" + prev);
      if (fs.existsSync(bdir)) copyTree(fs, path, bdir, o.extDir);
      var prevCode = "";
      try { prevCode = fs.readFileSync(path.join(d.code, "previous.txt"), "utf8").trim(); } catch (e) { /* yo'q */ }
      if (prevCode && fs.existsSync(path.join(d.code, prevCode))) {
        writeFileAtomic(fs, path, path.join(d.code, "current.txt"), prevCode);
      } else {
        rmrf(fs, path, path.join(d.code, "current.txt"));   // o'rnatuvchidagi asl kod
      }
      rmrf(fs, path, path.join(d.code, "previous.txt"));
      writeFileAtomic(fs, path, d.state, JSON.stringify({ version: prev, previous: "", rolledBack: inst.version,
                                                          updated: new Date().toISOString() }));
    } catch (e) {
      return cb(new Error("Qaytarib bo'lmadi: " + e.message));
    }
    cb(null, { version: prev });
  }

  function copyTree(fs, path, src, dst) {
    fs.readdirSync(src).forEach(function (n) {
      var s = path.join(src, n), t = path.join(dst, n);
      if (fs.statSync(s).isDirectory()) copyTree(fs, path, s, t);
      else writeFileAtomic(fs, path, t, fs.readFileSync(s));
    });
  }

  return { MANIFEST_URL: MANIFEST_URL, cmp: cmp, installed: installed, check: check, apply: apply,
           rollback: rollback, download: download };
});
