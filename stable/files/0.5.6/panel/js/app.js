/* Sama Production — Premiere Pro paneli (2-dizayn). */
(function () {
  "use strict";
  var E = window.SamaEngine;
  var U = window.SamaUpdate;
  var VERSION = "0.5.6";

  // ================================================================== muhit
  var nodeRequire = window.cep_node ? window.cep_node.require : (typeof window.require === "function" ? window.require : null);
  var CEP = window.__adobe_cep__ || null;
  var N = null;
  if (nodeRequire) {
    try {
      N = { fs: nodeRequire("fs"), path: nodeRequire("path"), cp: nodeRequire("child_process"), os: nodeRequire("os"),
            https: nodeRequire("https"), crypto: nodeRequire("crypto"),
            proc: window.cep_node ? window.cep_node.process : window.process };
    } catch (e) { N = null; }
  }

  function extDir() {
    if (!CEP) return null;
    var p = decodeURI(CEP.getSystemPath("extension"));
    return /^file:\/\/\/[A-Za-z]:/.test(p) ? p.replace("file:///", "") : p.replace("file://", "");
  }

  function cleanPath(p) {
    p = String(p || "");
    if (/^file:/i.test(p)) { p = p.replace(/^file:\/\/(localhost)?/i, ""); try { p = decodeURIComponent(p); } catch (e) { /* bor holicha */ } }
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p.replace(/[\\/]+$/, "") || p;
  }

  function ensureDir(d) {
    try { N.fs.mkdirSync(d); } catch (e) { if (!N.fs.existsSync(d)) throw e; }
  }

  function evalJsx(code) {
    return new Promise(function (res) {
      if (!CEP) return res({ ok: false, error: "Premiere topilmadi" });
      CEP.evalScript(code, function (r) {
        try { res(JSON.parse(r)); } catch (e) { res({ ok: false, error: String(r || "ExtendScript xatosi") }); }
      });
    });
  }

  function jsx(fn) {
    var args = Array.prototype.slice.call(arguments, 1).map(function (a) { return JSON.stringify(a); });
    return evalJsx(fn + "(" + args.join(",") + ")");
  }

  // Haqiqiy backend: Node + Premiere
  var real = N && {
    demo: false,
    pickFolder: function (start) {
      if (window.cep && window.cep.fs && window.cep.fs.showOpenDialogEx) {
        var r = window.cep.fs.showOpenDialogEx(false, true, "To'y papkasini tanlang", start || "");
        return Promise.resolve(r && r.data && r.data.length ? cleanPath(r.data[0]) : null);
      }
      return jsx("sama_selectFolder", "To'y papkasini tanlang").then(function (r) { return r.ok ? r.path : null; });
    },
    scan: function (root) { return E.scanFolder(N.fs, N.path, root); },
    loadReport: function (scan, name) {
      try { return JSON.parse(N.fs.readFileSync(N.path.join(scan.outDir, name + ".json"), "utf8")); } catch (e) { return null; }
    },
    engine: function () {
      return E.resolveEngine({ fs: N.fs, path: N.path, settings: S.settings, env: N.proc.env, extDir: extDir(),
                               platform: N.proc.platform });
    },
    run: function (args, h) {
      var eng = real.engine();
      if (!eng) { setTimeout(function () { h.onExit(-1, ["Dvigatel topilmadi — Sozlamalarni tekshiring"]); }); return { cancel: function () {} }; }
      return E.run(N.cp, eng, args, h, { env: N.proc.env, platform: N.proc.platform });
    },
    partArgs: function (part, scan) { ensureDir(scan.outDir); return E.partArgs(part, scan.outDir, N.path, S.settings, S.zapis, getOffsets(part.name)); },
    trailerArgs: function (scan, music) { ensureDir(scan.outDir); return E.trailerArgs(scan, N.path, S.settings, music); },
    update: function () { return { fs: N.fs, path: N.path, crypto: N.crypto, https: N.https, env: N.proc.env, extDir: extDir() }; },
    importXml: function (xml, name) { return jsx("sama_import", xml, name); },
    trailerFx: function (fx, name, id) { return jsx("sama_trailerFx", fx, name, id || ""); },
    seek: function (name, sec) { return jsx("sama_seek", name, sec); },
    host: function () { return jsx("sama_info"); },
    cacheDir: function () {
      var env = N.proc.env;
      return N.path.join(env.LOCALAPPDATA || N.path.join(N.os.homedir(), ".cache"), "SamaProduction", "cache");
    },
    cacheSize: function () {
      var d = real.cacheDir(), total = 0, n = 0;
      try { N.fs.readdirSync(d).forEach(function (f) { total += N.fs.statSync(N.path.join(d, f)).size; n++; }); } catch (e) { /* yo'q */ }
      return { bytes: total, files: n };
    },
    clearCache: function () {
      var d = real.cacheDir();
      try { N.fs.readdirSync(d).forEach(function (f) { if (/\.npz$/.test(f)) N.fs.unlinkSync(N.path.join(d, f)); }); } catch (e) { /* yo'q */ }
    },
    openUrl: function (url) { if (window.cep && window.cep.util) window.cep.util.openURLInDefaultBrowser(url); }
  };
  var B = real || window.SamaDemo.backend();

  // ================================================================== holat
  function readLS(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } }
  function saveLS(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

  var DEFAULTS = { sens: 55, remove: false, "static": false, gpu: true, trailerLen: 60, autoImport: true,
                   workers: 3, enginePath: "", python: "", montaj: true, trailerOn: true, trailerStyle: "klassik",
                   soundOn: true, soundLoop: true };
  var S = {
    route: "home",
    settings: Object.assign({}, DEFAULTS, readLS("sama.settings", {})),
    profile: readLS("sama.profile", null),     // {name}
    history: readLS("sama.history", []),       // [{root, name, at, saved, parts, status}]
    scan: null,
    jobs: {},
    queue: [],
    current: null,
    music: null,
    zapis: null,
    off: {},           // o'chirilgan bo'limlar: {nomi: true}
    amEdit: false,     // tayyor bo'lsa ham sozlamalar sahifasini ko'rsatish
    part: null,        // sinxronlash/kesish/bo'limlar sahifasidagi bo'lim
    sel: null,
    zoom: 1,
    playhead: null,
    upd: null,
    host: null,
    overlay: null      // "menu" | {soon: kalit}
  };
  function saveSettings() { saveLS("sama.settings", S.settings); }

  // ================================================================== tugaganda ovoz
  // AudioContext "Boshlash" bosilganda ochiladi (brauzer ovozni faqat foydalanuvchi bosgandan keyin ruxsat beradi).
  var alarm = {
    ctx: null, timer: null, stopAt: 0, t0: 0,
    unlock: function () {
      try {
        if (!alarm.ctx) alarm.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (alarm.ctx.state === "suspended") alarm.ctx.resume();
      } catch (e) { alarm.ctx = null; }
    },
    chime: function (vol) {
      var c = alarm.ctx;
      if (!c) return;
      [[880, 0], [1108.7, 0.18], [1318.5, 0.36], [1760, 0.54]].forEach(function (n) {
        var o = c.createOscillator(), g = c.createGain(), t = c.currentTime + n[1];
        o.type = "triangle"; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.6);
      });
    },
    play: function (loop) {
      alarm.stop();
      alarm.unlock();
      if (!alarm.ctx) return;
      alarm.t0 = Date.now();
      alarm.stopAt = Date.now() + (loop ? 20 * 60 * 1000 : 0);
      var tick = function () {
        // uyg'otish uchun ovoz asta balandlashadi (1 daqiqada eng balandga)
        var k = Math.min(1, (Date.now() - alarm.t0) / 60000);
        alarm.chime(0.35 + 0.6 * k);
        if (Date.now() < alarm.stopAt) alarm.timer = setTimeout(tick, 2500);
        else { alarm.timer = null; if (S.overlay && S.overlay.done) renderSoon(); }
      };
      tick();
    },
    stop: function () { if (alarm.timer) clearTimeout(alarm.timer); alarm.timer = null; alarm.stopAt = 0; },
    on: function () { return !!alarm.timer; }
  };

  // ================================================================== akkaunt
  var A = !window.SamaAccount ? { on: false, loggedIn: function () { return true; }, isPaid: function () { return true; },
    summary: function () { return { trial: true }; }, refresh: function () { return Promise.resolve(null); } } : window.SamaAccount.create({
    store: { get: function (k) { return readLS(k, null); }, set: saveLS, del: function (k) { localStorage.removeItem(k); } },
    https: N && !B.demo ? N.https : null,
    openUrl: function (u) { B.openUrl ? B.openUrl(u) : window.open(u); }
  });
  if (B.demo) A.on = false;
  function syncProfile() {
    if (!A.on) return;
    if (A.token && A.user) { S.profile = { name: A.user.first_name || A.user.name || "?" }; saveLS("sama.profile", S.profile); }
    else if (!A.token) S.profile = null;
  }
  A.onChange = function () {
    var was = !!S.profile;
    syncProfile();
    if (!was && S.profile) { S.route = "home"; toast("Xush kelibsiz, " + S.profile.name + "!"); }
    renderSoon();
  };
  syncProfile();
  function money(n) { return String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " "); }

  // to'y uchun tanga: birinchi ish boshlanganda bir marta yechiladi, qayta terish va treyler bepul
  var gateWait = null;
  function gate(key) {
    if (!S.scan || A.isPaid(S.scan.root, S.scan.fingerprint)) return true;
    if (gateWait) { if (gateWait.keys.indexOf(key) < 0) gateWait.keys.push(key); return false; }
    var root = S.scan.root;
    gateWait = { keys: [key] };
    toast("Tanga tekshirilmoqda...");
    A.spend(root, S.scan.fingerprint).then(function (r) {
      var keys = gateWait.keys;
      gateWait = null;
      if (!S.scan || S.scan.root !== root) return;
      if (r.ok) {
        if (r.charged) toast("1 tanga yechildi — shu to'y uchun qayta terish va treyler bepul");
        else if (r.how === "sub") toast("Obuna — tanga yechilmadi");
        else if (r.how === "vip") toast("VIP — tanga yechilmadi");
        keys.forEach(enqueue);
      } else if (r.need) { S.overlay = { need: true }; render(); }
      else if (r.login) { toast("Qaytadan kiring", true); render(); }
      else toast(r.error || "Server xatosi", true);
    });
    return false;
  }

  // ================================================================== yordamchilar
  function $(sel, el) { return (el || document).querySelector(sel); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function hms(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }
  function tc(sec, fps) {
    fps = Math.round(fps || 25);
    var f = Math.round((sec || 0) * fps), h = Math.floor(f / (3600 * fps)), m = Math.floor(f / (60 * fps)) % 60, s = Math.floor(f / fps) % 60;
    return pad(h) + ":" + pad(m) + ":" + pad(s) + ":" + pad(f % fps);
  }
  function dur(sec) {
    sec = Math.round(sec || 0);
    var h = Math.floor(sec / 3600), m = Math.round(sec % 3600 / 60);
    return h ? h + " soat " + pad(m) + " daq" : m + " daq";
  }
  /** Qancha vaqtda bitdi: "1 soat 05 daq", "23 daq 14 s", "48 s". */
  function took(sec) {
    sec = Math.round(sec || 0);
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60;
    return h ? h + " soat " + pad(m) + " daq" : m ? m + " daq " + pad(x) + " s" : x + " s";
  }
  function gb(b) { return b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + " GB" : Math.max(1, Math.round(b / 1e6)) + " MB"; }
  function base(p) { return String(p || "").split(/[\\/]/).pop(); }
  var CAM = ["#8f8cf2", "#f2a33a", "#c58ce8", "#4cc3c7", "#7fc96b"];
  function camColor(c) { return CAM[((c || 1) - 1) % CAM.length]; }
  function initials(name) {
    var w = String(name || "").replace(/^[\d.\s-]+/, "").split(/[\s&,_-]+/).filter(Boolean);
    return ((w[0] || "?").charAt(0) + (w[1] ? w[1].charAt(0) : "")).toUpperCase();
  }
  function toast(msg, err) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "on" + (err ? " err" : "");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.className = err ? "err" : ""; }, err ? 4500 : 2400);
  }

  var I = {
    sync: '<path d="M4 7h11M4 7l3-3M4 7l3 3M20 17H9m11 0-3-3m3 3-3 3"/>',
    cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.1 8.1 20 20M8.1 15.9 20 4"/>',
    chapters: '<path d="M4 6h16M4 12h10M4 18h13"/>',
    trailer: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
    color: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z"/>',
    audio: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>',
    vertical: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    export: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    bug: '<path d="M8 8h8v8a4 4 0 0 1-8 0z"/><path d="M9 4l1.5 2M15 4l-1.5 2M4 12h4m8 0h4M5 18l3-2m11 2-3-2"/>',
    tg: '<path d="m21 4-18 7 6 2 2 6 3-4 5 4z"/><path d="m9 13 8-6"/>',
    coin: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M9.5 10h3.5a1.5 1.5 0 0 1 0 3H11a1.5 1.5 0 0 0 0 3h3.5"/>',
    menu: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    gift: '<rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8S10 3 7.5 4.5 9 8 12 8zm0 0s2-5 4.5-3.5S15 8 12 8z"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    out: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
    play: '<path d="m7 4 13 8-13 8z"/>'
  };
  function ic(n, s) {
    return '<svg width="' + (s || 18) + '" height="' + (s || 18) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + I[n] + "</svg>";
  }
  var BACK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg>';

  // ================================================================== ishlar (dvigatel)
  function partByName(name) { return S.scan && S.scan.parts.filter(function (p) { return p.name === name; })[0]; }
  function isSoonPart(p) { return false; }
  function isNavkar(p) { return !!p && p.template === "navkar"; }
  // Kuyov navkar: kameralar soati farqi (qo'lda), to'y papkasi bo'yicha saqlanadi
  function getOffsets(part) {
    var all = readLS("sama.offsets", {}), r = S.scan ? all[S.scan.root] || {} : {};
    return r[part] || {};
  }
  function setOffset(part, cam, v) {
    if (!S.scan) return;
    var all = readLS("sama.offsets", {}), r = all[S.scan.root] = all[S.scan.root] || {}, o = r[part] = r[part] || {};
    if (v) o[cam] = v; else delete o[cam];
    saveLS("sama.offsets", all);
  }

  function getJob(key) {
    if (!S.jobs[key]) {
      var name = key === "trailer" ? "Treyler" : key.slice(2);
      S.jobs[key] = { key: key, name: name, status: "idle", pct: 0, step: "", log: [], report: null, error: "" };
    }
    return S.jobs[key];
  }

  /** Tanlangan ishlar: yoqilgan bo'limlar + treyler (musiqa bo'lsa). */
  function selectedKeys() {
    if (!S.scan) return [];
    var keys = S.scan.parts.filter(function (p) { return !isSoonPart(p) && !S.off[p.name]; })
      .map(function (p) { return "p:" + p.name; });
    if (S.settings.trailerOn && S.music && keys.length) keys.push("trailer");
    return keys;
  }

  function openFolder(root, go) {
    var sc;
    try { sc = B.scan(root); } catch (e) { toast("Papkani o'qib bo'lmadi: " + e.message, true); return false; }
    if (S.current) { toast("Avval joriy ish tugashini kuting", true); return false; }
    S.scan = sc;
    localStorage.setItem("sama.root", root);
    S.jobs = {}; S.queue = []; S.off = {}; S.amEdit = false; S.sel = null; S.playhead = null;
    S.lastRun = readLS("sama.lastRun", {})[root] || null;
    S.music = sc.music[0] || null;
    S.zapis = sc.zapis || null;
    sc.parts.concat([{ name: "Treyler", trailer: true }]).forEach(function (p) {
      var j = getJob(p.trailer ? "trailer" : "p:" + p.name), r = B.loadReport(sc, j.name);
      if (r) { j.report = r; j.status = "done"; j.pct = 1; }
    });
    var usable = sc.parts.filter(function (p) { return !isSoonPart(p); });
    var first = usable.filter(function (p) { return getJob("p:" + p.name).report; })[0] || usable[0];
    S.part = first ? first.name : null;
    if (go) S.route = "am";
    render();
    return true;
  }

  function scanSig(sc) {
    return JSON.stringify([sc.parts.map(function (p) { return [p.name, p.files, p.bytes]; }), sc.music, sc.picks || [], sc.picksBytes || 0,
                           (sc.zapisCandidates || []).map(function (z) { return z.path; })]);
  }

  /** Papkani qayta o'qish: qilingan ishlar va natijalar saqlanadi, hech narsa qayta terilmaydi. */
  function refreshFolder(auto) {
    if (!S.scan) return;
    var sc;
    try { sc = B.scan(S.scan.root); } catch (e) { if (!auto) toast("Papkani o'qib bo'lmadi: " + e.message, true); return; }
    var old = S.scan, news = [];
    if (scanSig(sc) === scanSig(old)) { if (!auto) toast("Yangi narsa yo'q"); return; }
    sc.music.forEach(function (m) { if (old.music.indexOf(m) < 0) news.push("musiqa: " + base(m)); });
    var newPicks = (sc.picks || []).filter(function (v) { return (old.picks || []).indexOf(v) < 0; }).length;
    if (newPicks) news.push("treyler kadrlari: +" + newPicks);
    (sc.zapisCandidates || []).forEach(function (z) {
      if (!(old.zapisCandidates || []).some(function (o) { return o.path === z.path; })) news.push("zapis: " + base(z.path));
    });
    sc.parts.forEach(function (p) {
      var o = old.parts.filter(function (x) { return x.name === p.name; })[0];
      if (!o) news.push("bo'lim: " + p.name);
      else if (p.files > o.files) news.push(p.name + ": +" + (p.files - o.files) + " fayl");
    });
    S.scan = sc;
    if (!S.music || sc.music.indexOf(S.music) < 0) S.music = sc.music[0] || null;
    if (!S.zapis || !(sc.zapisCandidates || []).some(function (z) { return z.path === S.zapis; })) S.zapis = sc.zapis || null;
    sc.parts.forEach(function (p) {
      var j = getJob("p:" + p.name);
      if (!j.report && j.status === "idle") {
        var r = B.loadReport(sc, j.name);
        if (r) { j.report = r; j.status = "done"; j.pct = 1; }
      }
    });
    if (!S.part) S.part = (sc.parts.filter(function (p) { return !isSoonPart(p); })[0] || {}).name || null;
    toast(news.length ? "Yangi topildi — " + news.join(", ") : "Papka yangilandi");
    render();
  }

  // papkani kuzatish: yangi musiqa yoki fayl tashlansa o'zi sezadi
  function watchFolder() {
    if (B.demo || !S.scan || document.hidden) return;
    refreshFolder(true);
  }

  function enqueue(key) {
    var j = getJob(key);
    if (j.status === "running" || j.status === "queued") return;
    if (key === "trailer" && !S.music) { toast("Treyler uchun 'Musiqa' papkasiga qo'shiq qo'ying", true); return; }
    if (!gate(key)) return;
    j.status = "queued"; j.error = ""; j.pct = 0; j.step = "";
    S.queue.push(key);
    pump();
    render();
  }

  function startAll() {
    var keys = selectedKeys();
    if (!keys.length) { toast("Hech bo'lim tanlanmagan", true); return; }
    S.amEdit = false;
    S.started = Date.now();
    // tayyor bo'lganlar qayta terilmaydi - faqat qolganlari
    var todo = keys.filter(function (k) { return getJob(k).status !== "done" || isStale(getJob(k)); });
    if (!todo.length) { toast("Hammasi tayyor. Qayta terish kerak bo'lsa — ishning yonidagi ↻ ni bosing"); render(); return; }
    todo.forEach(function (k) { var j = getJob(k); if (j.status !== "running") j.status = "idle"; enqueue(k); });
  }

  function pump() {
    if (S.current || !S.queue.length) return;
    var key = S.queue.shift(), j = getJob(key), args;
    try {
      args = key === "trailer" ? B.trailerArgs(S.scan, S.music) : B.partArgs(partByName(j.name), S.scan);
    } catch (e) {
      j.status = "error"; j.error = e.message; render(); pump(); return;
    }
    j.status = "running"; j.pct = 0; j.step = "Boshlanmoqda..."; j.log = []; j.started = Date.now();
    var handle = B.run(args, {
      onEvent: function (ev) {
        if (ev.pct !== undefined) j.pct = ev.pct;
        if (ev.kind === "step") j.step = ev.text;
        else if (ev.kind === "sub") j.sub = ev.text;
        j.log.push({ t: ev.text, k: ev.kind === "warn" ? "w" : "" });
        if (j.log.length > 400) j.log.shift();
        renderSoon();
      },
      onExit: function (code, tail) {
        S.current = null;
        j.ended = Date.now();
        if (code === 0) {
          j.report = B.loadReport(S.scan, j.name);
          j.status = j.report ? "done" : "error";
          j.error = j.report ? "" : "Hisobot topilmadi";
          j.pct = 1;
          if (j.report) {
            toast(j.name + " tayyor (" + hms((j.ended - j.started) / 1000) + ")");
            if (j.key !== "trailer" && !(S.part && getJob("p:" + S.part).report)) S.part = j.name;
            if (S.settings.autoImport) sendToPremiere(j.key, true);
          }
        } else if (code === -2) {
          j.status = j.report ? "done" : "idle"; j.pct = j.report ? 1 : 0; j.step = ""; j.error = "";
          toast(j.name + " to'xtatildi");
        } else {
          j.status = "error";
          j.error = E.explainError(tail || []);
          (tail || []).slice(-12).forEach(function (l) { j.log.push({ t: l, k: "e" }); });
          toast(j.name + ": " + j.error, true);
        }
        if (!S.current && !S.queue.length) {
          recordHistory();
          if (S.started && code !== -2) finished();
        }
        render();
        pump();
      }
    });
    S.current = { job: j, handle: handle };
  }

  /** Hamma ish tugadi: qancha vaqtda bitganini ko'rsatish va ovoz. */
  function finished() {
    var keys = selectedKeys(), errs = keys.filter(function (k) { return getJob(k).status === "error"; }).length;
    S.lastRun = { sec: (Date.now() - S.started) / 1000, errs: errs, at: Date.now() };
    var runs = readLS("sama.lastRun", {}); runs[S.scan.root] = S.lastRun; saveLS("sama.lastRun", runs);
    S.started = null;
    if (S.settings.soundOn) {
      alarm.play(!!S.settings.soundLoop);
      S.overlay = { done: true };
    }
  }

  function cancelAll() {
    S.queue.forEach(function (k) { var j = getJob(k); j.status = j.report ? "done" : "idle"; });
    S.queue = [];
    if (S.current) S.current.handle.cancel();
    render();
  }

  function sendToPremiere(key, auto) {
    var j = getJob(key);
    if (!j.report) return;
    B.importXml(j.report.xml, j.report.name || j.name).then(function (r) {
      if (!r.ok) { if (!auto || CEP) toast(r.error || "Import bo'lmadi", true); return; }
      j.imported = true;
      if (key !== "trailer" || !j.report.fx || !B.trailerFx) { toast("Premiere'da ochildi: " + (r.sequence || j.name)); render(); return; }
      toast("Premiere'da ochildi — effektlar qo'yilmoqda (tezlik, zoom, rang, o'tishlar)...");
      B.trailerFx(j.report.fx, r.sequence || j.report.name, r.id).then(function (f) {
        j.fxResult = f;
        if (f.ok) toast("Treyler tayyor: zoom " + f.zoom + ", slow-mo " + f.speed + ", o'tish " + f.trans + ", rang " + f.look +
                        (f.failed ? " · " + f.failed + " ta bajarilmadi (hisobot: _Sama papkasida)" : ""), !!f.failed && !f.zoom && !f.trans);
        else toast(f.error || "Effektlar qo'yilmadi", true);
        go("trailer");
        render();
      });
    });
  }

  function seek(sec, partName) {
    S.playhead = sec;
    var j = getJob("p:" + (partName || S.part));
    B.seek(j.report && j.report.name, sec).then(function (r) {
      if (!r.ok && r.error !== seek.lastErr) toast(r.error, true);
      seek.lastErr = r.ok ? null : r.error;
    });
  }

  // tejalgan vaqt: qo'lda sinxron + kesish + kamera tanlash taxminan material uzunligicha vaqt oladi
  function savedSec() {
    if (!S.scan) return 0;
    return S.scan.parts.reduce(function (a, p) {
      if (isSoonPart(p) || S.off[p.name]) return a;
      var r = getJob("p:" + p.name).report;
      return a + (r ? r.length || 0 : 0);
    }, 0);
  }

  function recordHistory() {
    if (!S.scan) return;
    var done = selectedKeys().filter(function (k) { return getJob(k).status === "done"; });
    if (!done.length) return;
    var root = S.scan.root;
    var item = { root: root, name: base(root), at: Date.now(), saved: savedSec(),
                 parts: done.map(function (k) { return getJob(k).name; }),
                 status: done.length === selectedKeys().length ? "ok" : "part" };
    S.history = [item].concat(S.history.filter(function (h) { return h.root !== root; })).slice(0, 30);
    saveLS("sama.history", S.history);
  }

  // ================================================================== yangilanish
  function updOpts() { return B.update ? B.update() : null; }

  function updError(msg) {
    if (/404/.test(msg)) return "Yangilanish serveri hali ochilmagan";
    if (/ENOTFOUND|EAI_AGAIN|ECONN|vaqt tugadi/i.test(msg)) return "Internet yo'q yoki sekin";
    return msg;
  }

  function checkUpdate(manual) {
    var o = updOpts();
    if (!o || !U) { if (manual) toast("Yangilanish faqat Premiere ichida ishlaydi", true); return; }
    S.upd = { state: "checking" };
    render();
    U.check(o, function (err, r) {
      if (err) {
        S.upd = { state: "error", error: updError(err.message) };
        if (manual) toast("Tekshirib bo'lmadi: " + S.upd.error, true);
      } else if (r.available && r.needInstaller) {
        S.upd = { state: "installer", manifest: r.manifest };
      } else if (r.available) {
        S.upd = { state: "available", manifest: r.manifest };
      } else {
        S.upd = { state: "latest" };
        if (manual) toast("Sizda eng oxirgi versiya: " + VERSION);
      }
      render();
    });
  }

  function installUpdate() {
    if (!S.upd || S.upd.state !== "available") return;
    if (S.current) { toast("Avval joriy ish tugashini kuting", true); return; }
    var m = S.upd.manifest;
    S.upd = { state: "installing", manifest: m, text: "Boshlanmoqda...", pct: 0 };
    render();
    var o = updOpts();
    o.onProgress = function (text, f) { S.upd.text = text; S.upd.pct = f; renderSoon(); };
    U.apply(o, m, function (err) {
      if (err) { S.upd = { state: "available", manifest: m }; render(); toast("Yangilab bo'lmadi: " + err.message, true); return; }
      localStorage.setItem("sama.justUpdated", m.version);
      location.reload();
    });
  }

  function rollbackUpdate() {
    var o = updOpts();
    if (!o || !confirm("Oldingi versiyaga qaytasizmi?")) return;
    U.rollback(o, function (err, r) {
      if (err) { toast(err.message, true); return; }
      localStorage.setItem("sama.justUpdated", "qaytarildi: " + r.version);
      location.reload();
    });
  }

  function updBanner() {
    var u = S.upd;
    if (B.demo) return '<div class="demo-b">Ko\'rish rejimi: Premiere\'dan tashqarida namuna ma\'lumotlar bilan ochilgan.</div>';
    if (!u) return "";
    if (u.state === "available") {
      return '<div class="upd"><span>Yangi versiya <b>' + esc(u.manifest.version) + "</b> tayyor" +
        (u.manifest.notes ? ' — <span class="dim">' + esc(u.manifest.notes) + "</span>" : "") +
        '</span><button class="btn sm gold" data-act="upd-install">Yangilash</button></div>';
    }
    if (u.state === "installing") {
      return '<div class="upd"><span>' + esc(u.text) + '</span><span class="dim">' + Math.round((u.pct || 0) * 100) + "%</span></div>";
    }
    if (u.state === "installer") {
      return '<div class="upd"><span>Yangi versiya <b>' + esc(u.manifest.version) + "</b> uchun o'rnatuvchini qayta o'rnatish kerak</span>" +
        (u.manifest.installer_url ? '<button class="btn sm gold" data-act="upd-installer">Yuklab olish</button>' : "") + "</div>";
    }
    return "";
  }

  // ================================================================== ekranlar: umumiy
  function bar() {
    var name = S.profile ? S.profile.name : "?";
    return '<div class="bar"><div class="logo" data-go="home">S</div><div class="name" data-go="home">Sama <span>Production</span></div>' +
      balancePills() +
      '<div class="avatar" data-act="menu" title="' + esc(name) + '">' + esc(name.charAt(0).toUpperCase()) + "</div></div>";
  }

  function balancePills() {
    var m = A.summary();
    if (m.trial) return '<span class="pill gold" data-go="plan">' + ic("coin", 15) + "Sinov</span>" +
      '<span class="pill" data-go="plan">Bepul <small>· cheksiz</small></span>';
    if (m.vip) return '<span class="pill gold" data-go="plan">' + ic("coin", 15) + "VIP</span>" +
      '<span class="pill" data-go="plan">Cheksiz</span>';
    if (m.sub) return '<span class="pill gold" data-go="plan">' + ic("coin", 15) + "Obuna</span>" +
      '<span class="pill" data-go="plan">' + m.days + " kun <small>· cheksiz</small></span>";
    return '<span class="pill gold" data-go="plan">' + ic("coin", 15) + m.coins + " tanga</span>" +
      '<span class="pill" data-go="plan">' + (m.coins ? "<small>1 tanga = 1 to'y</small>" : "Sotib olish") + "</span>";
  }

  function sub(title, back, right) {
    return '<div class="sub"><button class="back" data-go="' + (back || "home") + '">' + BACK + "</button><h2>" + title + "</h2>" + (right || "") + "</div>";
  }
  function wrap(x) { return '<div class="wrap">' + x + "</div>"; }
  function sw(key, title, hint, disabled) {
    var on = !!S.settings[key];
    return '<div class="opt"' + (disabled ? ' style="opacity:.5"' : "") + '><div class="t"><b>' + title + "</b>" + (hint ? "<span>" + hint + "</span>" : "") +
      '</div><span class="sw' + (on ? " on" : "") + '"' + (disabled ? "" : ' data-act="toggle" data-key="' + key + '"') + "></span></div>";
  }
  function seg(act, values, cur, fmt) {
    return '<span class="seg">' + values.map(function (v) {
      return '<span data-act="' + act + '" data-v="' + v + '"' + (String(v) === String(cur) ? ' class="on"' : "") + ">" + (fmt ? fmt(v) : v) + "</span>";
    }).join("") + "</span>";
  }
  function soonBadge() { return '<span class="soon-b">Tez kunda</span>'; }
  function partSeg(back) {
    var parts = S.scan ? S.scan.parts.filter(function (p) { return !isSoonPart(p) && getJob("p:" + p.name).report; }) : [];
    if (parts.length < 2) return "";
    return seg("part", parts.map(function (p) { return p.name; }), S.part, function (n) { return esc(n.length > 14 ? n.slice(0, 13) + "…" : n); });
  }

  // ================================================================== kirish
  function screenLogin() {
    if (A.on) return screenTgLogin();
    return '<div class="login"><div class="logo">S</div><h1>Sama Production</h1>' +
      "<p class=\"sub\">To'y montaji — bir necha soatda. Kameralar sinxron, eng yaxshi kadrlar tanlangan, treyler tayyor.</p>" +
      '<div class="box">' +
        '<button class="btn tg wide" data-act="tg-login">' + ic("tg", 18) + " Telegram orqali kirish" + soonBadge() + "</button>" +
        '<div class="dim" style="font-size:12px">Hozircha sinov davri — ismingizni yozib kiring</div>' +
        '<input type="text" id="lname" placeholder="Ismingiz" maxlength="30" value="">' +
        '<button class="btn gold wide" data-act="login">Kirish</button>' +
        '<div class="trial">' + ic("gift", 16) + " Sinov davrida hammasi bepul</div>" +
      "</div></div>";
  }

  function screenTgLogin() {
    var L = A.login, body;
    if (L && (L.state === "waiting" || L.state === "starting")) {
      body = '<div class="alert gold">' + ic("tg", 16) + "<div><b>Telegram ochildi.</b> Botda <b>Start</b> ni bosing, keyin " +
          "<b>“Raqamni yuborish”</b> tugmasi bilan telefon raqamingizni yuboring. Shu yerda o'zi kiradi.</div></div>" +
        '<div class="dim" style="font-size:12px">' + (L.state === "starting" ? "Ulanmoqda..." : "Kutilmoqda...") + "</div>" +
        (L.link ? '<button class="btn tg wide" data-act="tg-open">' + ic("tg", 18) + " Telegram'ni qayta ochish</button>" : "") +
        '<button class="btn wide" data-act="tg-cancel">Bekor qilish</button>';
    } else {
      body = '<button class="btn tg wide" data-act="tg-login">' + ic("tg", 18) + " Telegram orqali kirish</button>" +
        (L && L.state === "error" ? '<div class="alert red">' + esc(L.error) + "</div>" : "") +
        (L && L.state === "expired" ? '<div class="alert red">Vaqt tugadi — qaytadan bosing</div>' : "") +
        '<div class="dim" style="font-size:12px">Birinchi marta kirsangiz — akkaunt ochiladi. Parol shart emas.</div>' +
        (A.config && A.config.free_coins ? '<div class="trial">' + ic("gift", 16) + " Ro'yxatdan o'tganga " + A.config.free_coins + " tanga sovg'a</div>" : "");
    }
    return '<div class="login"><div class="logo">S</div><h1>Sama Production</h1>' +
      "<p class=\"sub\">To'y montaji — bir necha soatda. Kameralar sinxron, eng yaxshi kadrlar tanlangan, treyler tayyor.</p>" +
      '<div class="box">' + body + "</div></div>";
  }

  // ================================================================== bosh sahifa
  function tile(icon, name, opt) {
    opt = opt || {};
    var go = opt.soon ? ' data-act="soon" data-k="' + opt.soon + '"' : ' data-go="' + opt.go + '"';
    return '<div class="tile' + (opt.soon ? " off" : "") + '"' + go + ">" +
      (opt.use ? '<span class="use">' + opt.use + "</span>" : "") +
      (opt.badge ? '<span class="badge ' + opt.badge[0] + '">' + opt.badge[1] + "</span>" : "") +
      '<div class="ic">' + ic(icon, 19) + "</div><b>" + name + "</b></div>";
  }

  function monthStats() {
    var d = new Date(), m0 = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    var items = S.history.filter(function (h) { return h.at >= m0; });
    return { saved: items.reduce(function (a, h) { return a + (h.saved || 0); }, 0), count: items.length };
  }

  function screenHome() {
    var ms = monthStats(), name = S.profile ? S.profile.name : "";
    var wave = [10, 22, 14, 30, 18, 26, 12, 20, 28, 16].map(function (h) { return '<i style="height:' + h + 'px"></i>'; }).join("");
    var eng = B.engine();
    var used = S.history.length;
    return bar() + wrap(
      '<div class="hello"><h1>Salom, ' + esc(name) + ' 👋</h1><p>' + ic("clock", 13) +
        (ms.count ? " Bu oy <b>" + dur(ms.saved) + "</b> tejaldi · " + ms.count + " ta to'y" : " Birinchi to'yingizni boshlang") + "</p></div>" +
      (eng ? "" : '<div class="alert red">' + ic("gear", 16) + '<div><b>Dvigatel topilmadi.</b> O\'rnatuvchini qayta o\'rnating yoki <a data-go="settings" style="text-decoration:underline">Sozlamalar</a>da yo\'lini ko\'rsating.</div></div>') +
      '<div class="hero">' +
        '<div class="hcard main"><span class="badge gold">Asosiy</span>' +
          '<div class="art"><i style="height:44px;background:#8f8cf2"></i><i style="height:62px;background:#f2a33a"></i><i style="height:36px;background:#c58ce8"></i></div>' +
          "<h3>Avtomontaj</h3><p>Butun to'y bitta tugmada: kameralar zapisga sinxron, eng yaxshi kadrlar tanlangan, yomon joylar kesilgan</p>" +
          '<button class="btn gold cta" data-act="' + (S.scan ? "open-am" : "pick") + '">' + (S.scan ? "Davom etish" : "To'y papkasini tanlash") + "</button></div>" +
        '<div class="hcard" data-go="trailer"><div class="wave">' + wave + "</div><h3>Treyler</h3><p>1 daqiqa, musiqa ritmida</p></div>" +
        '<div class="hcard" data-act="soon" data-k="sde"><span class="badge soon">Tez kunda</span><h3>Same Day Edit</h3><p>To\'y kechasining o\'zida klip</p></div>' +
      "</div>" +
      '<div class="sec"><h2>Asboblar</h2><span>11 ta</span></div>' +
      '<div class="tiles">' +
        tile("sync", "Sinxronlash", { go: "sync", use: used ? used + " to'y" : "" }) +
        tile("cut", "Aqlli kesish", { go: "cut" }) +
        tile("chapters", "Bo'limlar", { go: "chapters", badge: ["beta", "Beta"] }) +
        tile("trailer", "Treyler", { go: "trailer" }) +
        tile("mic", "Zapis", { go: "am", badge: ["new", "Yangi"] }) +
        tile("vertical", "Kuyov navkar", { go: "am", badge: ["new", "Yangi"] }) +
        tile("color", "Rang moslash", { soon: "color", badge: ["soon", "Tez kunda"] }) +
        tile("audio", "Ovoz tozalash", { soon: "audio", badge: ["soon", "Tez kunda"] }) +
        tile("vertical", "9:16 Reels", { soon: "reels", badge: ["soon", "Tez kunda"] }) +
        tile("link", "Mijoz havolasi", { soon: "link", badge: ["soon", "Tez kunda"] }) +
        tile("export", "Bir tugmada eksport", { soon: "export", badge: ["soon", "Tez kunda"] }) +
      "</div>" +
      recentList() +
      '<div class="foot"><button class="btn" data-go="bug">' + ic("bug", 16) + ' Xato haqida xabar</button><button class="btn" data-act="soon" data-k="tgchan">' + ic("tg", 16) + " Telegram kanal</button></div>" +
      '<div class="ver">Sama Production ' + esc(VERSION) + " · avtomatik yangilanadi</div>");
  }

  function recentList() {
    var rows = [];
    if (S.scan && (S.current || S.queue.length)) {
      var p = overallPct();
      rows.push('<div class="item" data-act="open-am"><div class="thumb">' + esc(initials(base(S.scan.root))) + '</div><div><div class="t">' + esc(base(S.scan.root)) +
        '</div><div class="s">' + esc(S.current ? S.current.job.name + " · " + (S.current.job.step || "") : "navbatda") + '</div><div class="prog"><i style="width:' +
        Math.round(p * 100) + '%"></i></div></div><span class="st run">' + Math.round(p * 100) + "%</span></div>");
    }
    S.history.slice(0, 5).forEach(function (h) {
      if (S.scan && h.root === S.scan.root && (S.current || S.queue.length)) return;
      rows.push('<div class="item" data-act="open-hist" data-root="' + esc(h.root) + '"><div class="thumb">' + esc(initials(h.name)) + '</div><div><div class="t">' + esc(h.name) +
        '</div><div class="s">' + esc(h.parts.join(", ")) + (h.saved ? " · " + dur(h.saved) + " tejaldi" : "") + '</div></div><span class="st ok">' +
        (h.status === "ok" ? "Tayyor" : "Qisman") + "</span></div>");
    });
    if (!rows.length) return "";
    return '<div class="sec"><h2>Oxirgi to\'ylar</h2><span>' + S.history.length + " ta</span></div>" + '<div class="list">' + rows.join("") + "</div>";
  }

  // ================================================================== avtomontaj
  function overallPct() {
    var keys = selectedKeys().filter(function (k) { var s = getJob(k).status; return s === "running" || s === "queued" || s === "done"; });
    if (!keys.length) return 0;
    return keys.reduce(function (a, k) { var j = getJob(k); return a + (j.status === "done" ? 1 : j.pct || 0); }, 0) / keys.length;
  }

  function amStep() {
    if (!S.scan) return 0;
    if (S.current || S.queue.length) return 2;
    if (S.amEdit) return 1;
    var keys = selectedKeys();
    if (keys.length && keys.some(function (k) { var s = getJob(k).status; return s === "done" || s === "error"; })) return 3;
    return 1;
  }

  function steps(n) {
    return '<div class="step-h">' + [1, 2, 3].map(function (i) { return '<i class="' + (i <= n ? "on" : "") + '"></i>'; }).join("") + "</div>";
  }
  function camChips(cams) {
    return '<span class="camchips">' + Object.keys(cams).map(function (c) {
      return '<span class="cc" style="background:' + camColor(+c) + '">' + c + "-kamera</span>";
    }).join("") + "</span>";
  }

  function screenAm() {
    var st = amStep();
    var title = S.scan ? esc(base(S.scan.root)) : "Avtomontaj";
    if (st === 0) return sub("Avtomontaj", "home") + wrap(steps(1) + pickCard());
    if (st === 2) return sub(title, "home") + wrap(amProgress());
    if (st === 3) return sub(title, "home", '<span class="st ok">Tayyor</span>') + wrap(amDone());
    return sub(title, "home", '<span class="pill gold" data-go="plan">' + ic("coin", 14) + esc(A.summary().label) + "</span>") + wrap(amSetup());
  }

  function pickCard() {
    return '<div class="drop" data-act="pick"><div class="ic2">' + ic("folder", 20) + '</div><div style="flex:1"><b>To\'y papkasini tanlang</b>' +
      "<span>Kamera papkalari, zapis va musiqa o'zi topiladi</span></div><button class=\"btn sm gold\">Tanlash</button></div>" +
      '<div class="tree"><b>13.07.2025 Qizlar bazmi/</b>\n├─ kamera 1/   <span class="dim">← Ronin</span>\n├─ kamera 2/\n├─ kamera 3/\n├─ zvuk/      <span class="dim">← zapis (MP3/WAV)</span>\n└─ Musiqa/    <span class="dim">← treyler qo\'shig\'i</span>\n\n<span class="dim">Bir necha bo\'lim bo\'lsa: Nikoh/kamera 1..3 ...</span></div>';
  }

  function amSetup() {
    var sc = S.scan, s = S.settings;
    var total = sc.parts.reduce(function (a, p) { return a + p.bytes; }, 0);
    var files = sc.parts.reduce(function (a, p) { return a + p.files; }, 0);
    var rows = sc.parts.map(function (p) {
      var soon = isSoonPart(p);
      return '<div class="f' + (soon ? " off" : "") + '"><span class="ok-ic">' + ic("check", 13) + "</span><div><b>" + esc(p.name) + "</b>" + (soon ? soonBadge() : "") +
        '<div class="dimline">' + p.files + " fayl · " + gb(p.bytes) + "</div></div>" + camChips(p.cams) + "</div>";
    });
    rows.push(S.zapis
      ? '<div class="f"><span class="ok-ic">' + ic("check", 13) + '</span><div><b>Zapis</b><div class="dimline">' + esc(base(S.zapis)) + " · " + gb(zapisBytes(S.zapis)) +
        '</div></div><span class="tag">toza ovoz</span></div>'
      : '<div class="f"><span class="warn-ic">!</span><div><b>Zapis topilmadi</b><div class="dimline">Kameralarning o\'z ovozi ishlatiladi</div></div><span></span></div>');
    rows.push(S.music
      ? '<div class="f"><span class="ok-ic">' + ic("check", 13) + '</span><div><b>Musiqa</b><div class="dimline">' + esc(base(S.music)) + '</div></div><span class="tag">treyler</span></div>'
      : '<div class="f"><span class="warn-ic">!</span><div><b>Musiqa yo\'q</b><div class="dimline">Treyler uchun "Musiqa" papkasiga qo\'shiq qo\'ying</div></div><span></span></div>');
    if (!sc.parts.length) {
      rows = ['<div class="f"><span class="warn-ic">!</span><div><b>Kamera papkalari topilmadi</b><div class="dimline">Papka nomida "kamera 1", "2-kamera" yoki "cam3" bo\'lsin</div></div><span></span></div>'];
    }
    var partOpts = sc.parts.map(function (p) {
      var soon = isSoonPart(p), on = !soon && !S.off[p.name];
      return '<div class="opt"' + (soon ? ' style="opacity:.55"' : "") + '><div class="t"><b>' + esc(p.name) + (soon ? soonBadge() : "") + "</b><span>" +
        (soon ? "" : isNavkar(p) ? "Kamera soati bo'yicha sinxron (kesishsiz) — kameralar ustma-ust" : "Sinxron + kamera tanlash + kesish + bo'limlar") +
        '</span></div><span class="sw' + (on ? " on" : "") + '"' + (soon ? "" : ' data-act="part-toggle" data-name="' + esc(p.name) + '"') + "></span></div>";
    }).join("");
    var zc = sc.zapisCandidates || [];
    var zsel = zc.length > 1 || (zc.length && !S.zapis)
      ? '<div class="field"><label>Zapis fayli</label><select data-act="zapis"><option value="">Zapissiz</option>' + zc.map(function (z) {
          return '<option value="' + esc(z.path) + '"' + (z.path === S.zapis ? " selected" : "") + ">" + esc(base(z.path)) + " · " + gb(z.bytes) + "</option>";
        }).join("") + "</select></div>" : "";
    var msel = sc.music.length > 1
      ? '<div class="field"><label>Treyler qo\'shig\'i</label><select data-act="music">' + sc.music.map(function (m) {
          return '<option value="' + esc(m) + '"' + (m === S.music ? " selected" : "") + ">" + esc(base(m)) + "</option>";
        }).join("") + "</select></div>" : "";
    var any = selectedKeys().length > 0;
    return steps(1) + '<div class="lbl2">1-qadam · Papka</div>' +
      '<div class="drop"><div class="ic2">' + ic("folder", 20) + '</div><div style="flex:1;min-width:0"><b>' + esc(base(sc.root)) + "</b>" +
        '<span style="word-break:break-all">' + esc(sc.root) + '</span></div><button class="btn sm" data-act="rescan" title="Qayta o\'qish">↻</button><button class="btn sm" data-act="pick">O\'zgartirish</button></div>' +
      '<div class="card"><h3>Dastur topdi<span class="r">' + gb(total) + " · " + files + " fayl</span></h3><div class=\"found\">" + rows.join("") + "</div></div>" +
      '<div class="lbl2">2-qadam · Nima qilinsin</div>' +
      '<div class="card" style="padding:4px 14px">' + partOpts +
        '<div class="opt"' + (S.music ? "" : ' style="opacity:.5"') + '><div class="t"><b>Treyler</b><span>' + (S.music ? s.trailerLen + " soniya, musiqa ritmida" : "Musiqa yo'q") + '</span></div><span class="sw' +
          (s.trailerOn && S.music ? " on" : "") + '"' + (S.music ? ' data-act="toggle" data-key="trailerOn"' : "") + "></span></div>" +
      "</div>" +
      '<div class="card" style="padding:4px 14px">' +
        sw("montaj", "Kameralarni avtomatik tanlash", "Har lahzada eng yaxshi kadr yoqiladi. Ronin (1-kamera) zaxira bo'lib kam ko'rinadi") +
        zsel + msel +
        '<div class="field"><label>Kesish darajasi <span class="v" id="sensval">' + s.sens + '</span></label><div class="slider">Yumshoq<input type="range" min="0" max="100" step="5" value="' + s.sens +
          '" data-set="sens">Qattiq</div><div class="hint">Qorong\'i, xira, silkingan, yerga qaragan joylar. Kesilganlar o\'chirilmaydi — Premiere\'da o\'chiq holda turadi.</div></div>' +
        '<div class="opt"><div class="t"><b>Treyler uzunligi</b></div>' + seg("tlen", [30, 60, 90], s.trailerLen, function (v) { return v + " s"; }) + "</div>" +
      "</div>" +
      '<button class="btn gold wide" data-act="start"' + (any ? "" : " disabled") + ">" + ic("play", 16) + " Boshlash</button>" +
      '<div class="cost">' + ic("coin", 14) + " Sinov davri — tanga sarflanmaydi</div>";
  }

  function zapisBytes(p) {
    var z = (S.scan.zapisCandidates || []).filter(function (c) { return c.path === p; })[0];
    return z ? z.bytes : 0;
  }

  /** Natija eski versiyada qilingan (0.5.6 dan oldin hisobotda versiya yozilmagan). */
  function isStale(j) { return !!(j && j.report && !j.report.engine_version); }

  function jobRow(k, i, done) {
    var j = getJob(k), cls = j.status === "done" ? "done" : j.status === "running" ? "run" : "";
    var num = k === "trailer" ? "T" : String(i + 1);
    var s, right;
    if (j.status === "running") {
      s = esc(j.step || "") + (j.sub ? " · " + esc(j.sub) : "") + '<div class="prog"><i style="width:' + Math.round(j.pct * 100) + '%"></i></div>';
      right = '<span class="st run">' + Math.round(j.pct * 100) + "%</span>";
    } else if (j.status === "queued") {
      s = "Navbatda"; right = '<span class="tag">kutmoqda</span>';
    } else if (j.status === "error") {
      s = '<span style="color:var(--red)">' + esc(j.error) + "</span>";
      right = '<button class="btn sm" data-act="run" data-key="' + k + '">Qayta</button>';
    } else if (j.status === "done") {
      s = esc(reportLine(j)) + (isStale(j) ? ' · <span style="color:var(--gold2)">eski versiyada qilingan</span>' : "");
      right = done ? '<span style="display:flex;gap:6px"><button class="btn sm ghost" data-act="redo" data-key="' + k + '" title="Qayta terish">↻</button>' +
        '<button class="btn sm' + (j.imported ? "" : " gold") + '" data-act="import" data-key="' + k + '">' + (j.imported ? "Yana ochish" : "Ochish") + "</button></span>"
        : '<span class="st ok">✓</span>';
    } else {
      s = "Boshlanmagan"; right = '<button class="btn sm" data-act="run" data-key="' + k + '">Ter</button>';
    }
    return '<div class="j"><div class="jic ' + cls + '">' + (j.status === "done" ? ic("check", 16) : num) + '</div><div style="min-width:0"><div class="t">' + esc(j.name) +
      '</div><div class="s">' + s + "</div></div>" + right + "</div>";
  }

  function reportLine(j) {
    var r = j.report;
    if (!r) return "";
    if (j.key === "trailer") return hms(r.length) + " · " + (r.cuts || []).length + " kadr · " + Math.round(r.tempo || 0) + " BPM";
    var c = r.clips || [], uns = c.filter(function (x) { return x.status === "unsynced"; }).length;
    var parts = [hms(r.length), c.length + " klip"];
    if (r.montaj_summary && r.montaj_summary.shots) parts.push(r.montaj_summary.shots + " kadr tanlandi");
    if ((r.chapters || []).length) parts.push(r.chapters.length + " bo'lim");
    if (r.zapis) parts.push("zapis ✓");
    if (uns) parts.push(uns + " sinxron yo'q");
    return parts.join(" · ");
  }

  function amProgress() {
    var p = overallPct(), cur = S.current && S.current.job;
    var keys = selectedKeys();
    var log = cur ? cur.log.slice(-6).map(function (l) { return '<div class="' + (l.k === "e" ? "e" : "") + '">' + esc(l.t) + "</div>"; }).join("") : "";
    return steps(2) + '<div class="card" style="text-align:center;padding:20px"><div class="bigpct">' + Math.round(p * 100) + "%</div>" +
      '<div class="muted" style="margin-top:8px">' + (cur ? esc(cur.name) + " · " + esc(cur.step || "") : "Navbatda...") + "</div>" +
      '<div class="prog" style="height:6px;margin-top:14px"><i style="width:' + Math.round(p * 100) + '%"></i></div>' +
      (S.started ? '<div class="dim" style="font-size:12px;margin-top:8px">' + hms((Date.now() - S.started) / 1000) + " o'tdi</div>" : "") + "</div>" +
      '<div class="card jobs" style="padding:4px 14px">' + keys.map(function (k, i) { return jobRow(k, i, false); }).join("") + "</div>" +
      (log ? '<div class="log" id="log">' + log + "</div>" : "") +
      '<div class="alert gold">' + ic("clock", 18) + "<div>Kompyuterdan uzoqlashsangiz ham bo'ladi — tugagach Premiere'da o'zi ochiladi. Telegram'ga xabar" + soonBadge() + "</div></div>" +
      '<button class="btn wide danger" data-act="cancel">To\'xtatish</button>';
  }

  function amDone() {
    var keys = selectedKeys();
    var errs = keys.filter(function (k) { return getJob(k).status === "error"; }).length;
    var saved = savedSec();
    var r = S.part && getJob("p:" + S.part).report;
    var uns = 0, cuts = 0, chs = 0;
    S.scan.parts.forEach(function (p) {
      if (isSoonPart(p) || S.off[p.name]) return;
      var rr = getJob("p:" + p.name).report;
      if (!rr) return;
      (rr.clips || []).forEach(function (c) { if (c.status === "unsynced") uns++; (c.cut || []).forEach(function (g) { cuts += g.end - g.start; }); });
      chs += (rr.chapters || []).length;
    });
    return steps(3) +
      '<div class="card" style="text-align:center">' + (errs
        ? '<div style="font-size:26px">⚠️</div><b style="font-size:16px">' + errs + " ta ishda xato</b>" +
          '<div class="muted" style="margin-top:4px">Pastda sababi yozilgan. Tushunarsiz bo\'lsa — <a data-go="bug" style="text-decoration:underline">xato haqida xabar</a> yuboring.</div>'
        : '<div style="font-size:30px">🎉</div><b style="font-size:16px">Montaj tayyor</b>' +
          (S.lastRun ? '<div style="margin-top:6px;font-size:13px">⏱ <b style="color:var(--gold2)">' + took(S.lastRun.sec) + "</b> da bitdi</div>" : "") +
          (saved ? '<div class="muted" style="margin-top:4px">Sizga taxminan <b style="color:var(--gold2)">' + dur(saved) + "</b> tejaldi</div>" : "")) + "</div>" +
      '<div class="card jobs" style="padding:4px 14px">' + keys.map(function (k, i) { return jobRow(k, i, true); }).join("") + "</div>" +
      (keys.some(function (k) { return isStale(getJob(k)); })
        ? '<div class="alert gold">' + ic("sync", 16) + "<div>Bu to'y dasturning <b>eski versiyasida</b> terilgan. Yangi imkoniyatlar bilan qayta terish uchun pastdagi tugmani bosing.</div></div>" : "") +
      '<button class="btn wide" data-act="redo-all">↻ Hammasini qayta terish</button>' +
      (r ? '<div class="alert gold">' + ic("sync", 16) + "<div>Premiere'da har bir kamera o'z yo'lagida. Boshqa kameraga o'tish uchun bo'lakni tanlab <b>Shift+E</b> bosing (yoqish/o'chirish).</div></div>" : "") +
      '<div class="lbl2">Tekshirib chiqing</div>' +
      '<div class="tiles">' +
        '<div class="tile" data-go="sync">' + (uns ? '<span class="badge" style="background:rgba(239,93,85,.15);color:var(--red);left:auto;right:8px">' + uns + "</span>" : "") +
          '<div class="ic">' + ic("sync", 19) + "</div><b>Sinxronlash</b></div>" +
        '<div class="tile" data-go="cut"><span class="use">' + Math.round(cuts / 60) + ' daq</span><div class="ic">' + ic("cut", 19) + "</div><b>Kesilgan joylar</b></div>" +
        '<div class="tile" data-go="chapters"><span class="use">' + chs + ' ta</span><div class="ic">' + ic("chapters", 19) + "</div><b>Bo'limlar</b></div>" +
      "</div>" +
      '<div style="display:flex;gap:10px"><button class="btn wide" style="flex:1" data-act="am-edit">Sozlamalar</button><button class="btn wide" style="flex:1" data-act="pick">Yangi to\'y</button></div>';
  }

  // ================================================================== sinxronlash
  function needReport(title) {
    if (!S.scan) {
      return sub(title, "home") + wrap('<div class="card empty"><b>Papka tanlanmagan</b>Avval to\'y papkasini tanlang.<div style="margin-top:12px"><button class="btn gold" data-act="pick">Papkani tanlash</button></div></div>');
    }
    var r = S.part && getJob("p:" + S.part).report;
    if (!r) {
      return sub(title, "home") + wrap('<div class="card empty"><b>Hali terilmagan</b>Avtomontajni boshlang — natija shu yerda ko\'rinadi.<div style="margin-top:12px"><button class="btn gold" data-act="open-am">Avtomontaj</button></div></div>');
    }
    return null;
  }

  function screenSync() {
    var nr = needReport("Sinxronlash");
    if (nr) return nr;
    var r = getJob("p:" + S.part).report, clips = r.clips || [];
    var cnt = { synced: 0, check: 0, unsynced: 0 }, cutSec = 0;
    clips.forEach(function (c) { cnt[c.status] = (cnt[c.status] || 0) + 1; (c.cut || []).forEach(function (g) { cutSec += g.end - g.start; }); });
    var L = Math.max(1, r.length);
    function pct(t) { return (t / L * 100).toFixed(3) + "%"; }
    var cams = {};
    clips.forEach(function (c, i) { (cams[c.camera] = cams[c.camera] || []).push(i); });
    var lanes = Object.keys(cams).sort(function (a, b) { return a - b; }).map(function (cam) {
      return '<div class="lane"><span class="lh">' + cam + "-kam</span>" + cams[cam].map(function (i) {
        var c = clips[i];
        return '<i class="c ' + (c.status === "unsynced" ? "unsynced" : c.status === "check" ? "chk" : "") + (S.sel === i ? " sel" : "") + '" data-act="clip" data-i="' + i +
          '" title="' + esc(base(c.file)) + '" style="left:' + pct(c.start) + ";width:" + pct(Math.max(c.duration, L / 400)) + ";background:" + camColor(+cam) + '"></i>';
      }).join("") + "</div>";
    }).join("");
    var mont = (r.montaj || []).length ? '<div class="lane"><span class="lh" style="color:var(--gold2)">Montaj</span>' + r.montaj.map(function (s) {
      return '<i class="c" data-act="seek" data-t="' + s.start + '" title="' + s.camera + "-kamera · " + hms(s.start) + '" style="left:' + pct(s.start) + ";width:" + pct(s.end - s.start) + ";background:" + camColor(s.camera) + '"></i>';
    }).join("") + "</div>" : "";
    var zap = r.zapis ? '<div class="lane" style="height:16px"><span class="lh" style="top:1px">Zapis</span><i class="c" style="left:' + pct(Math.max(0, r.zapis.start)) + ";width:" +
      pct(Math.min(L, r.zapis.start + r.zapis.duration) - Math.max(0, r.zapis.start)) + ';background:#4cc38a"></i></div>' : "";
    var chs = (r.chapters || []).length ? '<div class="lane ch"><span class="lh" style="color:var(--gold2)">Bo\'lim</span>' + r.chapters.map(function (ch) {
      return '<i class="c" data-act="seek" data-t="' + ch.start + '" title="' + esc(ch.name) + '" style="left:' + pct(ch.start) + ";width:" + pct(ch.end - ch.start) + '">' + esc(ch.name) + "</i>";
    }).join("") + "</div>" : "";
    var ruler = [0, 0.25, 0.5, 0.75, 1].map(function (f) { return "<span>" + hms(L * f) + "</span>"; }).join("");
    var ph = S.playhead !== null ? '<div class="ph" style="left:calc(44px + (100% - 44px) * ' + (S.playhead / L).toFixed(4) + ')"></div>' : "";
    var detail = "";
    if (S.sel !== null && clips[S.sel]) {
      var c = clips[S.sel];
      var al = c.status === "unsynced"
        ? '<div class="alert red">' + ic("sync", 16) + "<div><b>Sinxron yo'q.</b> " + esc(c.note || "Ovozi boshqalarga mos kelmadi") + ". Premiere'da <b>qizil</b> — qo'lda surib qo'ying.</div></div>"
        : c.status === "check" ? '<div class="alert gold">' + ic("sync", 16) + "<div><b>Tekshiring (" + c.confidence + "%).</b> " + esc(c.note || "Ovoz shovqinli — sinxronni ko'z bilan tasdiqlang") + ".</div></div>" : "";
      detail = '<div class="card"><h3><span class="cc" style="background:' + camColor(c.camera) + '">' + c.camera + "-kamera</span> " + esc(base(c.file)) + "</h3>" + al +
        '<div class="rows" style="margin-top:6px"><div class="rw"><span class="dim">Joyi</span><span class="mono">' + tc(c.start, r.fps) + "</span><span></span></div>" +
        '<div class="rw"><span class="dim">Uzunligi</span><span>' + hms(c.duration) + "</span><span></span></div>" +
        '<div class="rw"><span class="dim">Usul</span><span>' + esc(c.method || "") + " · " + c.confidence + "%</span><span></span></div></div>" +
        '<div style="display:flex;gap:8px;margin-top:8px"><button class="btn sm gold" data-act="seek" data-t="' + c.start + '">▶ Premiere\'da ko\'rsatish</button>' +
        '<button class="btn sm" data-act="next-clip">Keyingisi ↓</button></div></div>';
    }
    var share = r.montaj_summary && r.montaj_summary.share ? '<div class="dim" style="font-size:12px;margin-top:8px">Ekranda: ' + Object.keys(r.montaj_summary.share).map(function (k) {
      return k + "-kamera " + r.montaj_summary.share[k] + "%";
    }).join(" · ") + "</div>" : "";
    var clockCard = "";
    if (r.clock_mode && r.cameras) {
      var offs = getOffsets(S.part);
      clockCard = '<div class="card"><h3>Kameralar soati<span class="r dim" style="font-size:11px">1-kameraga nisbatan</span></h3>' +
        '<div class="rows">' + Object.keys(r.cameras).sort(function (a, b) { return a - b; }).map(function (cam) {
          var ci = r.cameras[cam], how = { asosiy: "asos", ovoz: "ovozdan topildi", soat: "topilmadi — tekshiring", "qo'lda": "qo'lda", "qo'lda + ovoz": "qo'lda + ovoz" }[ci.how] || ci.how;
          var first = cam === Object.keys(r.cameras).sort(function (a, b) { return a - b; })[0];
          return '<div class="rw"><span><span class="cc" style="background:' + camColor(+cam) + '">' + cam + "</span></span><span>" +
            (first ? "asos" : esc(E.fmtOffset(ci.offset)) + ' <span class="dim">· ' + esc(how) + "</span>") + "</span>" +
            (first ? "<span></span>" : '<input type="text" class="offin" data-act="offs" data-cam="' + cam + '" placeholder="+1:23" value="' + esc(offs[cam] || "") + '" style="width:76px">') + "</div>";
        }).join("") + "</div>" +
        '<div class="hint" style="margin-top:6px">Kamera soati 1-kameradan qancha <b>oldinda</b> (+) yoki <b>orqada</b> (−): masalan <b>+1:23</b> yoki <b>-40</b>. ' +
          "Bo'sh qoldirsangiz — ovozdan o'zi topadi.</div>" +
        '<button class="btn sm gold" style="margin-top:8px" data-act="redo" data-key="p:' + esc(S.part) + '">↻ Qayta sinxronlash</button></div>';
    }
    return sub("Sinxronlash", "am", partSeg()) + wrap(clockCard +
      '<div class="stats4"><div class="st4 g"><b>' + (cnt.synced || 0) + '</b><span>Aniq</span></div><div class="st4 a"><b>' + (cnt.check || 0) + "</b><span>Tekshiring</span></div>" +
      '<div class="st4 r"><b>' + (cnt.unsynced || 0) + '</b><span>Sinxron yo\'q</span></div><div class="st4"><b>' + Math.round(cutSec / 60) + "</b><span>daq kesildi</span></div></div>" +
      '<div class="card"><h3>Timeline<span class="r">' + hms(L) + ' <button class="btn sm ghost" data-act="zoom" data-z="-1">−</button><button class="btn sm ghost" data-act="zoom" data-z="1">+</button></span></h3>' +
        '<div class="tl-wrap" id="tl"><div class="tl-in" style="width:' + (S.zoom * 100) + '%"><div class="tl">' +
        '<div class="ru">' + ruler + "</div>" + chs + mont + lanes + zap + ph + "</div></div></div>" + share +
        '<div class="dim" style="font-size:12px;margin-top:6px">Klipni bosing — Premiere o\'sha joyga o\'tadi. Qizil — sinxron yo\'q, sariq chiziq — tekshiring.</div></div>' +
      detail);
  }

  // ================================================================== kesilgan joylar
  function screenCut() {
    var nr = needReport("Kesilgan joylar");
    if (nr) return nr;
    var r = getJob("p:" + S.part).report, list = [];
    (r.clips || []).forEach(function (c) {
      (c.cut || []).forEach(function (g) { list.push({ t: c.start + g.start, len: g.end - g.start, why: g.reason, cam: c.camera }); });
    });
    list.sort(function (a, b) { return a.t - b.t; });
    var total = list.reduce(function (a, x) { return a + x.len; }, 0);
    var L = Math.max(1, r.length), barH = "";
    var marks = list.map(function (x) {
      return '<i style="position:absolute;top:0;bottom:0;left:' + (x.t / L * 100).toFixed(3) + "%;width:" + Math.max(0.25, x.len / L * 100).toFixed(3) + '%;background:var(--red)"></i>';
    }).join("");
    barH = '<div style="position:relative;height:26px;border-radius:6px;background:#2c2e35;overflow:hidden">' + marks + "</div>";
    var rows = list.slice(0, 300).map(function (x) {
      return '<div class="rw click" data-act="seek" data-t="' + x.t + '"><span class="mono">' + tc(x.t, r.fps).slice(0, 8) + '</span><span><span class="cc" style="background:' + camColor(x.cam) + '">' +
        x.cam + '</span> <span class="tag">' + esc(x.why) + '</span></span><span class="dim">' + x.len.toFixed(1) + " s</span></div>";
    }).join("");
    return sub("Kesilgan joylar", "am", partSeg()) + wrap(
      '<div class="card"><h3>Jami ' + list.length + " joy · " + Math.round(total / 60) + " daqiqa</h3>" + barH +
        '<div class="dim" style="font-size:12px;margin-top:6px">Qizil — kesilgan joylar. Bosing — Premiere o\'sha joyga o\'tadi.</div></div>' +
      (list.length ? '<div class="card"><h3>Ro\'yxat<span class="r">vaqt bo\'yicha</span></h3><div class="rows">' + rows + "</div></div>"
                   : '<div class="card empty"><b>Hech narsa kesilmadi</b>Kesish darajasini oshirib qayta tering.</div>') +
      '<div class="alert gold">' + ic("cut", 16) + "<div>Noto'g'ri kesilganmi? Premiere'da o'sha bo'lakni tanlab <b>Shift+E</b> (Enable) bosing — qaytadi. Yoki darajani pasaytirib qayta tering.</div></div>");
  }

  // ================================================================== bo'limlar
  function screenChapters() {
    var nr = needReport("Bo'limlar");
    if (nr) return nr;
    var r = getJob("p:" + S.part).report, ch = r.chapters || [];
    var rows = ch.map(function (c) {
      return '<div class="rw click" data-act="seek" data-t="' + c.start + '"><span class="mono">' + tc(c.start, r.fps).slice(0, 8) + "</span><span><b>" + esc(c.name) +
        '</b></span><span class="dim">' + hms(c.end - c.start) + "</span></div>";
    }).join("");
    return sub("Bo'limlar", "am", partSeg()) + wrap(
      (ch.length ? '<div class="card"><h3>' + ch.length + " bo'lim · avtomatik<span class=\"r\">Premiere'da marker</span></h3><div class=\"rows\">" + rows + "</div></div>"
                 : '<div class="card empty"><b>Bo\'limlar topilmadi</b>Ovoz modeli bo\'limlarni aniqlay olmadi.</div>') +
      '<div class="alert gold">' + ic("chapters", 16) + "<div>Nomi yoki joyi noto'g'ri bo'lsa — Premiere'da markerni surib, qayta nomlang. \"Tort\"ni ovozdan bilib bo'lmaydi — uni o'zingiz qo'shasiz.</div></div>");
  }

  // ================================================================== treyler
  function screenTrailer() {
    if (!S.scan) return needReport("Treyler");
    var j = getJob("trailer"), r = j.report, s = S.settings;
    var music = S.scan.music.length
      ? '<div class="rows">' + S.scan.music.map(function (m) {
          var on = m === S.music;
          return '<div class="rw click" data-act="pick-music" data-v="' + esc(m) + '"><span style="color:' + (on ? "var(--gold2)" : "var(--dim)") + '">' + ic(on ? "check" : "music", 16) +
            "</span><span" + (on ? ' style="font-weight:600"' : "") + ">" + esc(base(m)) + '</span><span class="dim">' + (on ? "tanlangan" : "") + "</span></div>";
        }).join("") + '</div><div class="dim" style="font-size:12px;margin-top:6px">Qo\'shiqni bosib tanlang, keyin "Yig\'ish". Yangi qo\'shiqni "Musiqa" papkasiga tashlasangiz — o\'zi chiqadi.</div>'
      : '<div class="alert red">' + ic("music", 16) + '<div><b>Musiqa yo\'q.</b> To\'y papkasida "Musiqa" papkasini ochib, qo\'shiq qo\'ying.</div></div>';
    var curSt = E.trailerStyle(s.trailerStyle), pk = S.scan.picks || [];
    var styles = '<div class="rows">' + E.TRAILER_STYLES.map(function (x) {
      var on = x.key === curSt.key;
      return '<div class="rw click" data-act="tstyle" data-v="' + x.key + '" title="' + esc(x.desc) + '"><span style="color:' + (on ? "var(--gold2)" : "var(--dim)") + '">' +
        ic(on ? "check" : "trailer", 16) + '</span><span' + (on ? ' style="font-weight:600"' : "") + ">" + esc(x.name) +
        '<div class="dimline">' + esc(x.tag) + "</div></span><span class=\"dim\">" + (r && r.style === x.key ? "oxirgi" : "") + "</span></div>";
    }).join("") + '</div><div class="dim" style="font-size:12px;margin-top:6px">' + esc(curSt.desc) +
      " Plaginlar (AEJuice va b.) topilmasa — o'rniga oddiy o'tish qo'yiladi.</div>";
    var stale = r && S.music && r.music && base(r.music) !== base(S.music);
    var staleStyle = r && r.style && r.style !== curSt.key;
    var result = "";
    if (j.status === "running" || j.status === "queued") {
      result = '<div class="card"><h3>Yig\'ilmoqda<span class="r">' + Math.round(j.pct * 100) + '%</span></h3><div class="prog" style="height:6px"><i style="width:' + Math.round(j.pct * 100) + '%"></i></div>' +
        '<div class="dim" style="font-size:12px;margin-top:6px">' + esc(j.step || "Navbatda") + "</div></div>";
    } else if (r) {
      var cuts = r.cuts || [];
      result = '<div class="card"><h3>Natija<span class="r">' + hms(r.length) + " · " + cuts.length + ' kadr</span></h3>' +
        '<div class="dim" style="font-size:12px;margin-bottom:8px">Qo\'shiq: <b>' + esc(base(r.music || "")) + "</b>" + (r.tempo ? " · " + Math.round(r.tempo) + " BPM" : "") +
          (r.music_offset ? " · " + hms(r.music_offset) + " joyidan" : r.music_offset === 0 ? " · boshidan" : "") + "</div>" +
        (r.styleName ? '<div class="dim" style="font-size:12px;margin-bottom:8px">Stil: <b>' + esc(r.styleName) + "</b>" +
          (j.fxResult && j.fxResult.ok ? " · Premiere'da: zoom " + j.fxResult.zoom + ", slow-mo " + j.fxResult.speed + ", o'tish " + j.fxResult.trans : "") + "</div>" : "") +
        (stale || staleStyle ? '<div class="alert gold" style="margin-bottom:8px">' + ic("music", 16) + "<div>Boshqa " + (stale ? "qo'shiq" : "stil") + " tanlandi — yangi treyler uchun <b>Yig'ish</b> ni bosing.</div></div>" : "") + '<div class="beats">' + cuts.map(function (c) {
        return '<i style="flex:' + Math.max(0.2, (c.rec_out - c.rec_in) || (c.end - c.start) || 1).toFixed(2) + ";background:" + camColor(c.camera || 1) + '"></i>';
      }).join("") + '</div><div class="dim" style="font-size:12px;margin-top:6px">Har bir rang — kamera. Musiqa tezlashganda kadrlar qisqaradi.</div>' +
        (j.fxResult ? '<div style="margin-top:10px;font-size:12px;line-height:1.5"><b>Premiere\'da qo\'yilgan effektlar:</b>' +
          String(j.fxResult.ok ? j.fxResult.log || "" : j.fxResult.error || "").split(" | ").map(function (l) {
            return '<div style="color:' + (/^\s*!|XATO/.test(l) ? "var(--red, #e66)" : "var(--dim)") + '">' + esc(l) + "</div>";
          }).join("") + "</div>" : "") + "</div>";
    } else if (j.status === "error") {
      result = '<div class="alert red">' + ic("trailer", 16) + "<div><b>Xato:</b> " + esc(j.error) + "</div></div>";
    }
    var busy = j.status === "running" || j.status === "queued";
    return sub("Treyler", "home", '<button class="btn sm" data-act="rescan" title="Papkani qayta o\'qish (yangi musiqa)">↻</button>') + wrap(
      '<div class="card"><h3>Qo\'shiq</h3>' + music + "</div>" +
      '<div class="card"><h3>Tanlangan kadrlar<span class="r">' + (pk.length ? pk.length + " ta video" : "yo'q") + "</span></h3>" +
        (pk.length
          ? '<div class="dim" style="font-size:12px">"' + esc(base(S.scan.picksDir)) + '" papkasidagi videolar treylerga birinchi navbatda olinadi, ' +
            "suratga olingan vaqti tartibida. Yetmasa — qolgani to'y videolaridan to'ldiriladi." +
            (r && r.picks ? "<br>Oxirgi treylerda: <b>" + (r.picks_cuts || 0) + " / " + (r.cuts || []).length + "</b> kadr shu papkadan (" + (r.picks_used || 0) + " ta videodan)." : "") + "</div>"
          : '<div class="dim" style="font-size:12px">Yoqqan kadrlaringizni to\'y papkasidagi <b>"Treyler kadrlar"</b> papkasiga tashlang (butun fayl yoki kesilgan bo\'lak) — treyler avval shulardan yig\'iladi. Hozir dastur zo\'r joylarni o\'zi tanlaydi.</div>') + "</div>" +
      '<div class="card"><h3>Stil<span class="r">' + E.TRAILER_STYLES.length + " xil</span></h3>" + styles + "</div>" +
      '<div class="card" style="padding:4px 14px"><div class="opt"><div class="t"><b>Uzunligi</b>' + (curSt.key === "reels" ? "<span>Reels doim 30 s</span>" : "") + "</div>" + seg("tlen", [30, 60, 90], s.trailerLen, function (v) { return v + " s"; }) + "</div>" +
        '<div class="opt"><div class="t"><b>Qo\'shiqning qaysi joyi</b><span>' + (s.trailerFromStart ? "boshidan" : "eng zo'r joyini o'zi topadi") + "</span></div>" +
          seg("tfrom", [0, 1], s.trailerFromStart ? 1 : 0, function (v) { return v ? "Boshidan" : "Avto"; }) + "</div>" +
        '<div class="opt"><div class="t"><b>Qaysi bo\'limlardan</b><span>' + esc(S.scan.parts.map(function (p) { return p.name; }).join(", ")) + "</span></div></div></div>" +
      result +
      '<div style="display:flex;gap:10px"><button class="btn wide" style="flex:1" data-act="run" data-key="trailer"' + (S.music && !busy ? "" : " disabled") + ">" +
        (r && !stale && !staleStyle ? "↻ Boshqacha variant" : "Yig'ish") + "</button>" +
        '<button class="btn gold wide" style="flex:1" data-act="import" data-key="trailer"' + (r && !busy ? "" : " disabled") + ">Premiere'da ochish</button></div>");
  }

  // ================================================================== tarif
  var PKG_INFO = {
    m1: { items: ["Cheksiz to'y", "Hamma asboblar", "Yangilanishlar"], badge: ["gold", "Ommabop"], best: true, per: "/ oy" },
    y1: { items: ["12 oy cheksiz", "2 oy bepul", "Birinchi bo'lib yangiliklar"], badge: ["new", "−2 oy"], per: "/ yil" },
    c1: { items: ["1 to'y montaji", "Treyler ichida"] },
    c5: { items: ["5 to'y montaji", "Muddatsiz"], badge: ["beta", "Tejamkor"] }
  };
  var PKG_DEFAULT = [{ key: "m1", title: "Oylik obuna", price: 390000 }, { key: "y1", title: "Yillik obuna", price: 3900000 },
                     { key: "c1", title: "1 tanga", price: 60000 }, { key: "c5", title: "5 tanga", price: 250000 }];
  function packages() {
    var list = (A.config && A.config.packages) || PKG_DEFAULT, order = ["m1", "y1", "c1", "c5"];
    return list.slice().sort(function (a, b) { return order.indexOf(a.key) - order.indexOf(b.key); });
  }
  function offerCard(p) {
    var i = PKG_INFO[p.key] || { items: [] };
    return '<div class="offer' + (i.best ? " best" : "") + '">' + (i.badge ? '<span class="badge ' + i.badge[0] + '">' + i.badge[1] + "</span>" : "") +
      "<h4>" + esc(p.title) + '</h4><div class="p">' + money(p.price) + (i.per ? " <small>" + i.per + "</small>" : "") + "</div><ul>" +
      i.items.map(function (x) { return "<li>" + x + "</li>"; }).join("") + '</ul><button class="btn' + (i.best ? " gold" : "") +
      '" style="width:100%" data-act="buy" data-k="' + p.key + '">Sotib olish</button></div>';
  }

  function screenPlan() {
    if (!A.on) return screenPlanTrial();
    var m = A.summary(), u = A.user || {};
    var head = m.vip
      ? '<div class="row"><div><div class="lbl">Joriy tarif</div><div class="big">👑 VIP</div></div>' +
          '<div style="text-align:right"><div class="lbl">Cheklov</div><div class="big" style="color:var(--gold2)">yo\'q</div></div></div>' +
          '<div class="lbl">VIP — hamma to\'ylar bepul, tanga yechilmaydi.</div>'
      : m.sub
      ? '<div class="row"><div><div class="lbl">Joriy tarif</div><div class="big">Obuna</div></div>' +
          '<div style="text-align:right"><div class="lbl">Tugaydi</div><div class="big" style="color:var(--gold2)">' + m.days + " kun</div></div></div>" +
          '<div class="meter"><i style="width:' + Math.min(100, Math.round(m.days / 30 * 100)) + '%"></i></div>' +
          '<div class="lbl">Obuna davrida tanga sarflanmaydi. Zaxirada: ' + m.coins + " tanga</div>"
      : '<div class="row"><div><div class="lbl">Balans</div><div class="big">' + m.coins + " tanga</div></div>" +
          '<div style="text-align:right"><div class="lbl">Qilingan to\'ylar</div><div class="big" style="color:var(--gold2)">' + (u.weddings || 0) + "</div></div></div>" +
          '<div class="lbl">1 tanga = 1 to\'y. Shu to\'yni qayta terish va treyler bepul.</div>';
    return sub("Tarif va tangalar", "home", '<button class="btn sm" data-act="acc-refresh">Yangilash</button>') + wrap(
      '<div class="plan">' + head + "</div>" +
      '<div class="sec"><h2>Tariflar</h2><span>so\'mda</span></div>' +
      '<div class="offers">' + packages().map(offerCard).join("") + "</div>" +
      '<div class="note">' + ic("coin", 18) + "<div><b>Qanday to'lanadi?</b> Paketni tanlang → kartaga o'tkazing → chekni botga yuboring. " +
        "Tasdiqlangach tanga shu yerga o'zi tushadi.</div></div>" +
      '<div class="ref">' + ic("gift", 22) + "<div><b>Do'stingizni taklif qiling" + soonBadge() + "</b><span>U sinab ko'rsa — sizga 1 to'y bepul</span></div></div>");
  }

  function screenPlanTrial() {
    function offer(title, price, per, items, badge, best) {
      return '<div class="offer soonx' + (best ? " best" : "") + '">' + (badge ? '<span class="badge ' + badge[0] + '">' + badge[1] + "</span>" : "") +
        "<h4>" + title + '</h4><div class="p">' + price + (per ? " <small>" + per + "</small>" : "") + "</div><ul>" +
        items.map(function (x) { return "<li>" + x + "</li>"; }).join("") + '</ul><button class="btn" style="width:100%" data-act="soon" data-k="pay">Tez kunda</button></div>';
    }
    return sub("Tarif va tangalar", "home") + wrap(
      '<div class="plan"><div class="row"><div><div class="lbl">Joriy tarif</div><div class="big">Sinov davri</div></div>' +
        '<div style="text-align:right"><div class="lbl">Cheklov</div><div class="big" style="color:var(--gold2)">yo\'q</div></div></div>' +
        '<div class="meter"><i style="width:100%"></i></div><div class="lbl">Sinov davrida hamma asboblar bepul. Tariflar va tangalar tez orada yoqiladi.</div></div>' +
      '<div class="sec"><h2>Tariflar</h2><span>so\'mda · tez kunda</span></div>' +
      '<div class="offers">' +
        offer("Oylik obuna", "390 000", "/ oy", ["Cheksiz to'y", "Hamma asboblar", "Yangilanishlar"], ["gold", "Ommabop"], true) +
        offer("Yillik obuna", "3 900 000", "/ yil", ["12 oy cheksiz", "2 oy bepul", "Birinchi bo'lib yangiliklar"], ["new", "−2 oy"]) +
        offer("1 tanga", "60 000", "", ["1 to'y montaji", "Treyler ichida"]) +
        offer("5 tanga", "250 000", "", ["5 to'y montaji", "Muddatsiz"], ["beta", "Tejamkor"]) +
      "</div>" +
      '<div class="note">' + ic("coin", 18) + "<div><b>Tanga nima?</b> 1 tanga = 1 to'y montaji (sinxron, kamera tanlash, kesish, bo'limlar, treyler). Obunada tanga sarflanmaydi.</div></div>" +
      '<div class="ref">' + ic("gift", 22) + "<div><b>Do'stingizni taklif qiling" + soonBadge() + "</b><span>U sinab ko'rsa — sizga 1 to'y bepul</span></div></div>");
  }

  // ================================================================== sozlamalar
  function screenSettings() {
    var eng = B.engine(), cache = B.cacheSize(), s = S.settings;
    var o = updOpts(), inst = o && U ? U.installed(o) : null, u = S.upd || {};
    var ustatus = { checking: "tekshirilmoqda...", latest: "✓ eng oxirgi versiya", error: "✗ " + (u.error || ""),
                    available: "Yangi versiya: " + (u.manifest && u.manifest.version), installing: "o'rnatilmoqda...",
                    installer: "Yangi o'rnatuvchi kerak" }[u.state] || "";
    return sub("Sozlamalar", "home") + wrap(
      '<div class="card" style="padding:4px 14px">' +
        sw("gpu", "Videokarta bilan tezlashtirish", "Tahlil 2–3 barobar tezroq") +
        sw("autoImport", "Tayyor bo'lgach Premiere'ga yuklash") +
        sw("soundOn", "Tugaganda ovoz chiqarish", "Hamma ish bitganda qo'ng'iroq chalinadi") +
        sw("soundLoop", "Uyg'otguncha chalinsin", "O'chirmaguningizcha (20 daqiqagacha) takrorlanadi, asta balandlashadi", !S.settings.soundOn) +
        '<div class="opt"><div class="t"><b>Ovozni sinash</b></div><button class="btn sm" data-act="sound-test">▶ Eshitish</button></div>' +
        sw("remove", "Yomon joylarni butunlay olib tashlash", "O'chiq bo'lsa — o'chiq (disabled) holda turadi, qaytarish oson") +
        sw("static", "Uzoq harakatsiz joylarni ham kesish") +
        '<div class="opt"><div class="t"><b>Telegram\'ga xabar' + soonBadge() + "</b><span>Montaj tugaganda</span></div><span class=\"sw\"></span></div>" +
        '<div class="opt"><div class="t"><b>Bir vaqtda ishlar</b><span>Kuchli kompyuterda ko\'proq — tezroq</span></div>' + seg("workers", [2, 3, 4, 6], s.workers) + "</div>" +
      "</div>" +
      '<div class="card"><h3>Yangilanish</h3><dl class="kv"><dt>Versiya</dt><dd>' + esc(VERSION) + "</dd>" +
        (inst ? "<dt>O'rnatuvchi</dt><dd>" + esc(inst.base) + "</dd>" : "") + (ustatus ? "<dt>Holat</dt><dd>" + esc(ustatus) + "</dd>" : "") + "</dl>" +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
        (u.state === "available" ? '<button class="btn sm gold" data-act="upd-install">Yangilash</button>' : '<button class="btn sm" data-act="upd-check">Tekshirish</button>') +
        (inst && inst.previous ? '<button class="btn sm ghost" data-act="upd-rollback">Oldingi versiyaga qaytish (' + esc(inst.previous) + ")</button>" : "") + "</div></div>" +
      '<div class="card"><h3><span class="statusdot ' + (eng ? "ok" : "bad") + '"></span> Dvigatel</h3>' +
        '<div class="muted" style="font-size:12px;word-break:break-all;margin-bottom:8px">' + (eng ? esc(eng.label) : "Topilmadi. O'rnatuvchini qayta o'rnating yoki yo'lini kiriting.") + "</div>" +
        '<div class="field"><label>Dvigatel yo\'li</label><input type="text" data-text="enginePath" placeholder="avtomatik" value="' + esc(s.enginePath) + '"></div>' +
        '<button class="btn sm" data-act="testengine">Tekshirish</button> <span class="muted" id="engtest"></span></div>' +
      '<div class="card"><h3>Kesh<span class="r">' + gb(cache.bytes) + " · " + cache.files + " fayl</span></h3>" +
        '<div class="dim" style="font-size:12px">Tahlil qilingan fayllar saqlanadi — qayta terish soniyalarda bo\'ladi.</div>' +
        '<button class="btn sm" style="margin-top:10px" data-act="clearcache">Tozalash</button></div>' +
      '<div class="card"><h3>Dastur haqida</h3><dl class="kv"><dt>Versiya</dt><dd>Sama Production ' + esc(VERSION) + "</dd>" +
        "<dt>Premiere</dt><dd>" + (S.host && S.host.ok ? esc(S.host.version) : "—") + "</dd>" +
        "<dt>Loyiha</dt><dd>" + esc(S.host && S.host.project || "—") + "</dd></dl></div>");
  }

  // ================================================================== xato haqida xabar
  function bugText(msg) {
    var lines = ["Sama Production " + VERSION + " — xato haqida xabar", "", msg || "(izoh yo'q)", "",
                 "Premiere: " + (S.host && S.host.ok ? S.host.version : "—"),
                 "Papka: " + (S.scan ? S.scan.root : "—"),
                 "Dvigatel: " + ((B.engine() || {}).label || "topilmadi"), ""];
    Object.keys(S.jobs).forEach(function (k) {
      var j = S.jobs[k];
      if (!j.log.length && !j.error) return;
      lines.push("--- " + j.name + " (" + j.status + ")" + (j.error ? ": " + j.error : ""));
      j.log.slice(-30).forEach(function (l) { lines.push(l.t); });
    });
    return lines.join("\n");
  }

  function copyText(t) {
    var ta = document.createElement("textarea");
    ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function screenBug() {
    return sub("Xato haqida xabar", "home") + wrap(
      '<div class="card"><h3>Nima bo\'ldi?</h3><textarea id="bugmsg" placeholder="Masalan: Nikoh papkasini tanlasam 2-kamerani olmayapti"></textarea>' +
        '<div class="attach" style="margin-top:10px"><span>📎 Jurnal (avtomatik)</span><span>🖥 Versiyalar</span><span>📁 Papka yo\'li</span></div></div>' +
      '<div class="alert gold">' + ic("tg", 16) + "<div>Tugmani bossangiz xabar jurnal bilan birga nusxalanadi — uni Telegram'da ishlab chiquvchiga yuboring. Tuzatilgach dastur <b>o'zi yangilanadi</b>. Videolaringiz yuborilmaydi.<br>Avtomatik yuborish" + soonBadge() + "</div></div>" +
      '<button class="btn gold wide" data-act="bug-copy">' + ic("tg", 16) + " Nusxalash</button>");
  }

  // ================================================================== qo'shimcha oynalar
  var SOON = {
    color: ["Rang moslash", "3 ta kamera rangini bir xil qiladi: biri sarg'ish, biri ko'kish bo'lsa ham — hammasi bir xil ko'rinadi."],
    audio: ["Ovoz tozalash", "Shovqin, shamol va g'uvillashni avtomatik kamaytiradi."],
    reels: ["9:16 Reels", "To'ydan Instagram va TikTok uchun vertikal qisqa klip."],
    link: ["Mijoz havolasi", "Tayyor videoni mijozga havola orqali yuborish — u telefonda ko'radi."],
    export: ["Bir tugmada eksport", "Hamma sequence'larni bitta tugma bilan render qilish."],
    sde: ["Same Day Edit", "To'y kechasining o'zida 3–5 daqiqalik klip."],
    tgchan: ["Telegram kanal", "Yangiliklar va qo'llanmalar kanali tez orada ochiladi."],
    pay: ["To'lov", "Tariflar va tanga sotib olish tez orada yoqiladi. Hozircha sinov davri — hammasi bepul."],
    ref: ["Do'stni taklif qilish", "Do'stingiz sizning havolangiz orqali kirib birinchi to'yini qilsa — sizga 1 tanga sovg'a."],
    tglogin: ["Telegram orqali kirish", "Akkaunt Telegram orqali bo'ladi: bir bosishda kirasiz, tanga va obuna shu akkauntga yoziladi."]
  };

  function overlay() {
    var o = S.overlay;
    if (!o) return "";
    if (o === "menu") {
      var name = S.profile ? S.profile.name : "", ms = A.summary();
      var line = ms.trial ? "Sinov davri · cheksiz" : ms.vip ? "VIP · cheksiz" : ms.sub ? "Obuna · " + ms.days + " kun" : ms.coins + " tanga" +
        (A.user && A.user.phone ? " · " + esc(A.user.phone) : "");
      return '<div class="menu-bg" data-act="close"></div><div class="menu"><div class="mh"><b>' + esc(name) + "</b><span>" + line + "</span></div>" +
        '<a data-go="plan">' + ic("coin", 16) + " Tarif va tangalar</a>" +
        '<a data-act="soon" data-k="ref">' + ic("gift", 16) + " Do'stni taklif qilish</a>" +
        '<a data-go="settings">' + ic("gear", 16) + " Sozlamalar</a>" +
        '<a data-go="bug">' + ic("bug", 16) + " Xato haqida xabar</a>" +
        '<a class="red" data-act="logout">' + ic("out", 16) + " Chiqish</a></div>";
    }
    if (o.done) {
      var lr = S.lastRun || { sec: 0, errs: 0 };
      return sheet('<span style="font-size:24px">' + (lr.errs ? "⚠️" : "🎉") + "</span>", lr.errs ? "Tugadi — " + lr.errs + " ta ishda xato" : "Montaj tayyor!",
        "⏱ <b>" + took(lr.sec) + "</b> da bitdi",
        (alarm.on() ? '<button class="btn gold wide" data-act="alarm-off">🔕 Ovozni o\'chirish</button>' : '<button class="btn gold wide" data-act="alarm-off">Ko\'rish</button>'));
    }
    if (o.need) return sheet(ic("coin", 24), "Tanga yetmaydi",
      "Yangi to'y uchun 1 tanga kerak. Balans: " + A.summary().coins + " tanga. Paketni tanlang:",
      '<div class="offers">' + packages().map(offerCard).join("") + "</div>" + '<button class="btn wide" data-act="close">Keyinroq</button>');
    if (o.pay) {
      var d = o.pay, od = d.order || {};
      return sheet(ic("coin", 24), "To'lov #" + od.id + " — " + esc(od.title || ""),
        "Summa: <b>" + money(od.amount) + " so'm</b>",
        '<div class="plan" style="gap:6px"><div class="lbl">Karta raqami</div>' +
          '<div class="big" style="letter-spacing:1px;user-select:text">' + esc(d.card || "—") + "</div>" +
          (d.card_owner ? '<div class="lbl">' + esc(d.card_owner) + "</div>" : "") +
          '<button class="btn sm" data-act="copy-card" data-v="' + esc(d.card || "") + '">Nusxalash</button></div>' +
        '<div class="alert gold">' + ic("tg", 16) + "<div>1) Shu kartaga <b>" + money(od.amount) + " so'm</b> o'tkazing.<br>" +
          "2) Pastdagi tugmani bosing va botga <b>chek rasmini</b> yuboring.<br>3) Tasdiqlangach tanga o'zi tushadi.</div></div>" +
        '<button class="btn tg wide" data-act="pay-open">' + ic("tg", 18) + " Chekni botga yuborish</button>" +
        '<button class="btn wide" data-act="acc-refresh">To\'lov tushdimi? Tekshirish</button>');
    }
    var it = SOON[o.soon] || ["Tez kunda", ""];
    return '<div class="overlay" data-act="close-bg"><div class="sheet"><div class="grab"></div>' +
      '<div style="width:48px;height:48px;border-radius:13px;display:grid;place-items:center;background:var(--goldbg);color:var(--gold2);border:1px solid var(--goldln)">' + ic("gift", 24) + "</div>" +
      "<h3>" + esc(it[0]) + " — tez kunda</h3><div class=\"muted\">" + esc(it[1]) + "</div>" +
      '<div class="alert gold">' + ic("clock", 16) + "<div>Tayyor bo'lganda dastur o'zi yangilanadi — hech narsa qayta o'rnatish shart emas.</div></div>" +
      '<button class="btn gold wide" data-act="close">Tushunarli</button></div></div>';
  }

  function sheet(icon, title, text, body) {
    return '<div class="overlay" data-act="close-bg"><div class="sheet"><div class="grab"></div>' +
      '<div style="width:48px;height:48px;border-radius:13px;display:grid;place-items:center;background:var(--goldbg);color:var(--gold2);border:1px solid var(--goldln)">' + icon + "</div>" +
      "<h3>" + title + '</h3><div class="muted">' + text + "</div>" + body + "</div></div>";
  }

  // ================================================================== chizish
  var ROUTES = { home: screenHome, am: screenAm, sync: screenSync, cut: screenCut, chapters: screenChapters,
                 trailer: screenTrailer, plan: screenPlan, settings: screenSettings, bug: screenBug };

  function render() {
    renderSoon.t = null;
    var app = $("#app");
    var keepMsg = $("#bugmsg") ? $("#bugmsg").value : null;
    var tl = $("#tl"), tlScroll = tl ? tl.scrollLeft : 0;
    if (!S.profile) {
      app.innerHTML = screenLogin();
      return;
    }
    var fn = ROUTES[S.route] || screenHome;
    app.innerHTML = updBanner() + fn() + overlay();
    if (keepMsg !== null && $("#bugmsg")) $("#bugmsg").value = keepMsg;
    tl = $("#tl");
    if (tl) tl.scrollLeft = tlScroll;
    var lg = $("#log");
    if (lg) lg.scrollTop = lg.scrollHeight;
  }

  // tez-tez keladigan jarayon xabarlari uchun: sekundiga 4 martadan ko'p chizmaslik
  function renderSoon() {
    if (renderSoon.t) return;
    renderSoon.t = setTimeout(render, 250);
  }

  function go(route) {
    S.route = route;
    S.overlay = null;
    if (route !== "sync") S.sel = null;
    render();
    window.scrollTo(0, 0);
  }

  // ================================================================== hodisalar
  document.addEventListener("click", function (e) {
    var g = e.target.closest("[data-go]");
    var t = e.target.closest("[data-act]");
    if (t && g && g.contains(t) && t !== g) g = null;      // ichidagi tugma ustun
    if (g && (!t || t.contains(g))) { go(g.getAttribute("data-go")); return; }
    if (!t) return;
    var a = t.getAttribute("data-act"), key = t.getAttribute("data-key");
    if (alarm.on() && a !== "sound-test") { alarm.stop(); renderSoon(); }      // har qanday bosish ovozni o'chiradi
    if (a === "login") {
      var nm = ($("#lname").value || "").trim();
      if (!nm) { toast("Ismingizni yozing", true); return; }
      S.profile = { name: nm }; saveLS("sama.profile", S.profile); go("home");
    } else if (a === "tg-login") {
      if (A.on) A.startLogin(); else toast("Telegram orqali kirish tez kunda — hozircha ism bilan kiring");
    }
    else if (a === "tg-open") { if (A.login && A.login.link) B.openUrl ? B.openUrl(A.login.link) : window.open(A.login.link); }
    else if (a === "tg-cancel") { A.cancelLogin(); render(); }
    else if (a === "logout") {
      if (confirm("Chiqasizmi?")) { A.logout(); S.profile = null; localStorage.removeItem("sama.profile"); S.overlay = null; render(); }
    }
    else if (a === "buy") {
      var pk = t.getAttribute("data-k");
      t.disabled = true;
      A.order(pk).then(function (r) {
        if (r.ok) S.overlay = { pay: r };
        else toast(r.error || (r.login ? "Qaytadan kiring" : "Xato"), true);
        render();
      });
    }
    else if (a === "pay-open") { if (S.overlay && S.overlay.pay && S.overlay.pay.link) A.openUrl(S.overlay.pay.link); }
    else if (a === "copy-card") { toast(copyText(t.getAttribute("data-v").replace(/\s+/g, "")) ? "Karta raqami nusxalandi" : "Nusxalab bo'lmadi"); }
    else if (a === "acc-refresh") {
      var before = A.summary();
      A.refresh().then(function () {
        var now = A.summary();
        if (now.coins !== before.coins || now.days !== before.days) { toast("Balans yangilandi: " + (now.sub ? "obuna " + now.days + " kun" : now.coins + " tanga")); S.overlay = null; }
        else toast("Hali tasdiqlanmagan — odatda bir necha daqiqa");
        render();
      });
    }
    else if (a === "menu") { S.overlay = S.overlay === "menu" ? null : "menu"; render(); }
    else if (a === "close") { S.overlay = null; render(); }
    else if (a === "close-bg") { if (e.target === t) { S.overlay = null; render(); } }
    else if (a === "soon") { S.overlay = { soon: t.getAttribute("data-k") }; render(); }
    else if (a === "pick") B.pickFolder(S.scan && S.scan.root).then(function (p) { if (p) openFolder(p, true); });
    else if (a === "rescan") refreshFolder(false);
    else if (a === "pick-music") { S.music = t.getAttribute("data-v"); render(); }
    else if (a === "tfrom") { S.settings.trailerFromStart = +t.getAttribute("data-v") === 1; saveSettings(); render(); }
    else if (a === "tstyle") { S.settings.trailerStyle = t.getAttribute("data-v"); saveSettings(); render(); }
    else if (a === "redo") {
      var jj = getJob(key);
      if (confirm(jj.name + " qayta terilsinmi? Avvalgi natija yangisiga almashtiriladi.")) { alarm.unlock(); S.started = Date.now(); enqueue(key); }
    }
    else if (a === "redo-all") {
      if (confirm("Hamma bo'limlar va treyler qayta terilsinmi? Avvalgi natijalar yangisiga almashtiriladi. Tanga qayta yechilmaydi.")) {
        alarm.unlock(); S.started = Date.now();
        selectedKeys().forEach(function (k2) { var j2 = getJob(k2); if (j2.status !== "running") { j2.status = "idle"; enqueue(k2); } });
      }
    }
    else if (a === "open-am") go("am");
    else if (a === "open-hist") {
      var root = t.getAttribute("data-root");
      if (S.scan && S.scan.root === root) go("am"); else if (openFolder(root, true)) window.scrollTo(0, 0);
    } else if (a === "start") { alarm.unlock(); startAll(); }
    else if (a === "run") { alarm.unlock(); enqueue(key); }
    else if (a === "alarm-off") { alarm.stop(); S.overlay = null; render(); }
    else if (a === "sound-test") { alarm.unlock(); alarm.play(false); }
    else if (a === "cancel") cancelAll();
    else if (a === "import") sendToPremiere(key);
    else if (a === "am-edit") { S.amEdit = true; render(); }
    else if (a === "toggle") { var k = t.getAttribute("data-key"); S.settings[k] = !S.settings[k]; saveSettings(); render(); }
    else if (a === "part-toggle") { var n = t.getAttribute("data-name"); S.off[n] = !S.off[n]; render(); }
    else if (a === "tlen") { S.settings.trailerLen = +t.getAttribute("data-v"); saveSettings(); render(); }
    else if (a === "workers") { S.settings.workers = +t.getAttribute("data-v"); saveSettings(); render(); }
    else if (a === "part") { S.part = t.getAttribute("data-v"); S.sel = null; S.playhead = null; render(); }
    else if (a === "clip") {
      S.sel = +t.getAttribute("data-i");
      var c = getJob("p:" + S.part).report.clips[S.sel];
      seek(c.start); render();
    } else if (a === "next-clip") {
      var r = getJob("p:" + S.part).report;
      var order = r.clips.map(function (c, i) { return i; }).sort(function (x, y) { return r.clips[x].start - r.clips[y].start; });
      var pos = order.indexOf(S.sel);
      S.sel = order[Math.min(order.length - 1, pos + 1)];
      seek(r.clips[S.sel].start); render();
    } else if (a === "seek") { seek(+t.getAttribute("data-t")); render(); }
    else if (a === "zoom") { S.zoom = Math.max(1, Math.min(32, S.zoom * (+t.getAttribute("data-z") > 0 ? 2 : 0.5))); render(); }
    else if (a === "clearcache") { B.clearCache(); toast("Kesh tozalandi"); render(); }
    else if (a === "upd-check") checkUpdate(true);
    else if (a === "upd-install") installUpdate();
    else if (a === "upd-rollback") rollbackUpdate();
    else if (a === "upd-installer") { if (B.openUrl && S.upd.manifest.installer_url) B.openUrl(S.upd.manifest.installer_url); }
    else if (a === "bug-copy") {
      var txt = bugText(($("#bugmsg") || {}).value || "");
      toast(copyText(txt) ? "Nusxalandi — Telegram'da yuboring" : "Nusxalab bo'lmadi", !copyText);
    } else if (a === "testengine") {
      var out = $("#engtest"), lines = [];
      out.textContent = "tekshirilmoqda...";
      B.run(["--version"], {
        onEvent: function (ev) { lines.push(ev.text); },
        onExit: function (code, tail) {
          out.textContent = code === 0 ? "✓ " + (lines.join(" ") || "ishlayapti") : "✗ " + E.explainError(tail || []);
          out.style.color = code === 0 ? "var(--green)" : "var(--red)";
        }
      });
    }
  });

  document.addEventListener("input", function (e) {
    var t = e.target;
    if (t.getAttribute("data-set") === "sens") {
      S.settings.sens = +t.value;
      var v = $("#sensval");
      if (v) v.textContent = t.value;
      saveSettings();
    }
  });

  document.addEventListener("change", function (e) {
    var t = e.target, a = t.getAttribute("data-act");
    if (t.getAttribute("data-text")) { S.settings[t.getAttribute("data-text")] = t.value.trim(); saveSettings(); render(); }
    else if (a === "music") { S.music = t.value; render(); }
    else if (a === "zapis") { S.zapis = t.value || null; render(); }
    else if (a === "offs") {
      var v = t.value.trim();
      if (v && !E.OFFSET_RE.test(v)) { toast("Masalan: +1:23 yoki -40", true); return; }
      setOffset(S.part, t.getAttribute("data-cam"), v);
      toast(v ? "Saqlandi — ↻ Qayta sinxronlash ni bosing" : "Olib tashlandi — ovozdan o'zi topadi");
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target.id === "lname") { $('[data-act="login"]').click(); return; }
    if (alarm.on()) { alarm.stop(); renderSoon(); }
    if (e.key === "Escape" && S.overlay) { S.overlay = null; render(); }
  });

  // ================================================================== boshlash
  if (N && extDir()) {
    try { VERSION = JSON.parse(N.fs.readFileSync(N.path.join(extDir(), "version.json"), "utf8")).version || VERSION; } catch (e) { /* eski */ }
    // panel yangilanganda Premiere ichidagi buyruqlar (host.jsx) ham yangisi bo'lsin
    var hostFile = N.path.join(extDir(), "jsx", "host.jsx").split("\\").join("/");
    evalJsx("$.evalFile(" + JSON.stringify(hostFile) + "); sama_info()");
  }
  if (B.demo && !S.profile) { S.profile = { name: "Samandar" }; }
  B.host().then(function (h) { S.host = h; });
  var saved = localStorage.getItem("sama.root");
  var start = B.demo ? B.defaultRoot : saved;
  if (start) { try { openFolder(start, false); } catch (e) { /* papka yo'q */ } }
  render();
  var just = localStorage.getItem("sama.justUpdated");
  if (just) { localStorage.removeItem("sama.justUpdated"); setTimeout(function () { toast(/^qaytarildi/.test(just) ? "Oldingi versiyaga qaytarildi" : "Yangilandi: " + just); }, 300); }
  if (!B.demo) {
    setTimeout(function () { checkUpdate(false); }, 2500);
    // panel yopilmasa ham yangilanish ko'rinsin: har 15 daqiqada va panelga qaytilganda (5 daqiqadan keyin)
    var lastUpd = Date.now();
    var updTick = function (force) {
      var st = S.upd && S.upd.state;
      if (st === "available" || st === "installing" || st === "checking" || st === "installer") return;
      if (!force && Date.now() - lastUpd < 5 * 60 * 1000) return;
      lastUpd = Date.now();
      checkUpdate(false);
    };
    setInterval(function () { updTick(true); }, 15 * 60 * 1000);
    window.addEventListener("focus", function () { updTick(false); });
  }
  setInterval(watchFolder, 5000);
  window.addEventListener("focus", watchFolder);
  if (A.on) {
    A.refresh();
    var lastAcc = Date.now();
    window.addEventListener("focus", function () { if (A.token && Date.now() - lastAcc > 60 * 1000) { lastAcc = Date.now(); A.refresh(); } });
    setInterval(function () { if (A.token) A.refresh(); }, 10 * 60 * 1000);
  }
  if (B.demo && B.onBoot) B.onBoot({ enqueue: enqueue, go: go, S: S, render: render });
  window.SamaApp = { S: S, go: go, render: render };
})();
