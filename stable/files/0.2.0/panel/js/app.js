/* Sama Production — Premiere Pro paneli. */
(function () {
  "use strict";
  var E = window.SamaEngine;
  var U = window.SamaUpdate;
  var VERSION = "0.2.0";

  // ------------------------------------------------------------------ muhit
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
    partArgs: function (part, scan) { ensureDir(scan.outDir); return E.partArgs(part, scan.outDir, N.path, S.settings, S.zapis); },
    trailerArgs: function (scan, music) { ensureDir(scan.outDir); return E.trailerArgs(scan, N.path, S.settings, music); },
    update: function () { return { fs: N.fs, path: N.path, crypto: N.crypto, https: N.https, env: N.proc.env, extDir: extDir() }; },
    importXml: function (xml, name) { return jsx("sama_import", xml, name); },
    seek: function (name, sec) { return jsx("sama_seek", name, sec); },
    host: function () { return jsx("sama_info"); },
    cacheDir: function () {
      var env = N.proc.env;
      return env.SAMA_CACHE || (env.LOCALAPPDATA ? N.path.join(env.LOCALAPPDATA, "SamaProduction", "cache")
                                                 : N.path.join(N.os.homedir(), ".cache", "sama-production"));
    },
    cacheSize: function () {
      var d = real.cacheDir(), total = 0, n = 0;
      try { N.fs.readdirSync(d).forEach(function (f) { total += N.fs.statSync(N.path.join(d, f)).size; n++; }); } catch (e) { /* yo'q */ }
      return { bytes: total, files: n };
    },
    clearCache: function () {
      var d = real.cacheDir();
      try { N.fs.readdirSync(d).forEach(function (f) { if (/\.npz$/.test(f)) N.fs.unlinkSync(N.path.join(d, f)); }); } catch (e) { /* yo'q */ }
    }
  };
  var B = real || window.SamaDemo.backend();

  // ------------------------------------------------------------------ holat
  var DEFAULTS = { sens: 55, remove: false, "static": false, gpu: true, trailerLen: 60, autoImport: true,
                   workers: 3, enginePath: "", python: "", montaj: true };
  var S = {
    tab: "montaj",
    settings: Object.assign({}, DEFAULTS, readLS("sama.settings", {})),
    scan: null,
    jobs: {},          // key -> job
    queue: [],
    current: null,     // {job, handle}
    music: null,
    zapis: null,       // tanlangan zapis fayli (yoki null - zapissiz)
    upd: null,         // {state: "checking"|"available"|"installing"|"latest"|"error"|"installer", ...}
    syncPart: null,
    sel: null,         // tanlangan klip indeksi
    filter: "all",
    zoom: 1,
    playhead: null,
    host: null
  };

  function readLS(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function saveSettings() { localStorage.setItem("sama.settings", JSON.stringify(S.settings)); }

  // ------------------------------------------------------------------ yordamchilar
  function $(sel, el) { return (el || document).querySelector(sel); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function hms(sec) {
    sec = Math.max(0, Math.round(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }
  function tc(sec, fps) {
    fps = Math.round(fps || 25);
    var fr = Math.round(sec * fps);
    return pad(Math.floor(fr / (3600 * fps))) + ":" + pad(Math.floor(fr / (60 * fps)) % 60) + ":" +
           pad(Math.floor(fr / fps) % 60) + ":" + pad(fr % fps);
  }
  function gb(b) { return b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + " GB" : Math.round(b / 1e6) + " MB"; }
  function base(p) { return String(p).split(/[\\/]/).pop(); }
  function camColor(c) { return "var(--cam" + (((c - 1) % 4) + 1) + ")"; }
  function toast(msg, err) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "on" + (err ? " err" : "");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.className = err ? "err" : ""; }, err ? 4200 : 2200);
  }

  var ICON = {
    folder: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    play: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
    check: "✓", x: "!"
  };

  // ------------------------------------------------------------------ ishlar
  function partByName(name) {
    return S.scan && S.scan.parts.filter(function (p) { return p.name === name; })[0];
  }

  function jobKeys() {
    if (!S.scan) return [];
    return S.scan.parts.map(function (p) { return "p:" + p.name; }).concat(["trailer"]);
  }

  function getJob(key) {
    if (!S.jobs[key]) {
      var name = key === "trailer" ? "Treyler" : key.slice(2);
      S.jobs[key] = { key: key, name: name, status: "idle", pct: 0, step: "", log: [], report: null, error: "" };
    }
    return S.jobs[key];
  }

  function openFolder(root) {
    try {
      S.scan = B.scan(root);
    } catch (e) {
      toast("Papkani o'qib bo'lmadi: " + e.message, true);
      return;
    }
    localStorage.setItem("sama.root", root);
    S.jobs = {};
    S.queue = [];
    S.music = S.scan.music[0] || null;
    S.zapis = S.scan.zapis || null;
    jobKeys().forEach(function (k) {
      var j = getJob(k), r = B.loadReport(S.scan, j.name);
      if (r) { j.report = r; j.status = "done"; j.pct = 1; }
    });
    var firstDone = S.scan.parts.filter(function (p) { return getJob("p:" + p.name).report; })[0];
    S.syncPart = firstDone ? firstDone.name : (S.scan.parts[0] && S.scan.parts[0].name);
    S.sel = null;
    render();
  }

  // zapis o'zgarsa - bo'limlarni qayta terish kerak
  function invalidateParts() {
    S.scan.parts.forEach(function (p) {
      var j = getJob("p:" + p.name);
      if (j.status === "done") { j.status = "idle"; j.stale = true; }
    });
  }

  function enqueue(key) {
    var j = getJob(key);
    if (j.status === "running" || j.status === "queued") return;
    if (key === "trailer" && !S.music) { toast("Treyler uchun 'Musiqa' papkasiga qo'shiq qo'ying", true); return; }
    j.status = "queued"; j.error = ""; j.pct = 0; j.step = "";
    S.queue.push(key);
    pump();
    render();
  }

  function runAll() {
    var keys = jobKeys().filter(function (k) { return k !== "trailer" || S.music; });
    keys.forEach(function (k) { var j = getJob(k); if (j.status !== "done") enqueue(k); });
    if (keys.every(function (k) { return getJob(k).status === "done"; })) {
      keys.forEach(enqueue);   // hammasi tayyor bo'lsa - qaytadan
    }
  }

  function pump() {
    if (S.current || !S.queue.length) return;
    var key = S.queue.shift(), j = getJob(key);
    var args = key === "trailer" ? B.trailerArgs(S.scan, S.music) : B.partArgs(partByName(j.name), S.scan);
    j.status = "running"; j.pct = 0; j.step = "Boshlanmoqda..."; j.log = []; j.started = Date.now();
    var handle = B.run(args, {
      onEvent: function (ev) {
        if (ev.pct !== undefined) j.pct = ev.pct;
        if (ev.kind === "step") j.step = ev.text;
        else if (ev.kind === "sub") j.sub = ev.text;
        j.log.push({ t: ev.text, k: ev.kind === "warn" ? "w" : "" });
        if (j.log.length > 400) j.log.shift();
        patchJob(j);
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
            if (j.key !== "trailer") S.syncPart = S.syncPart && getJob("p:" + S.syncPart).report ? S.syncPart : j.name;
            if (S.settings.autoImport) sendToPremiere(j.key, true);
          }
        } else if (code === -2) {
          j.status = "idle"; j.pct = 0; j.step = ""; j.error = "";
          toast(j.name + " to'xtatildi");
        } else {
          j.status = "error";
          j.error = E.explainError(tail || []);
          (tail || []).slice(-12).forEach(function (l) { j.log.push({ t: l, k: "e" }); });
          toast(j.name + ": " + j.error, true);
        }
        render();
        pump();
      }
    });
    S.current = { job: j, handle: handle };
  }

  function cancel(key) {
    var j = getJob(key);
    if (j.status === "queued") {
      S.queue = S.queue.filter(function (k) { return k !== key; });
      j.status = j.report ? "done" : "idle";
      render();
    } else if (S.current && S.current.job === j) {
      S.current.handle.cancel();
    }
  }

  function sendToPremiere(key, auto) {
    var j = getJob(key);
    if (!j.report) return;
    B.importXml(j.report.xml, j.report.name || j.name).then(function (r) {
      if (r.ok) { j.imported = true; toast("Premiere'da ochildi: " + (r.sequence || j.name)); render(); }
      else if (!auto || CEP) toast(r.error || "Import bo'lmadi", true);
    });
  }

  function seek(sec) {
    S.playhead = sec;
    var j = getJob("p:" + S.syncPart);
    B.seek(j.report && j.report.name, sec).then(function (r) {
      if (!r.ok && r.error !== seek.lastErr) toast(r.error, true);   // bir xil xato qayta-qayta chiqmasin
      seek.lastErr = r.ok ? null : r.error;
    });
  }

  // ------------------------------------------------------------------ chizish
  function render() {
    document.querySelectorAll("#tabs button").forEach(function (b) { b.classList.toggle("on", b.dataset.tab === S.tab); });
    var v = $("#view");
    var scroll = v.scrollTop;
    v.innerHTML = S.tab === "montaj" ? viewMontaj() : S.tab === "sync" ? viewSync() : viewSettings();
    v.scrollTop = scroll;
    var lg = $("#log");
    if (lg) lg.scrollTop = lg.scrollHeight;
    renderFoot();
  }

  function renderFoot() {
    var eng = B.engine();
    var run = S.current && S.current.job;
    $("#foot").innerHTML =
      '<span class="dot ' + (run ? "run" : eng ? "ok" : "bad") + '"></span>' +
      "<span>" + (run ? esc(run.name) + " — " + Math.round(run.pct * 100) + "%" : eng ? "Dvigatel tayyor" : "Dvigatel topilmadi") + "</span>" +
      (S.queue.length ? '<span class="dim">navbatda: ' + S.queue.length + "</span>" : "") +
      '<span class="sp">' + (S.host && S.host.ok ? "Premiere " + esc(S.host.version) + " · " : "") + "v" + VERSION + "</span>";
  }

  function patchJob(j) {
    var row = document.querySelector('[data-job="' + j.key + '"]');
    if (!row || S.tab !== "montaj") { renderFoot(); return; }
    var bar = row.querySelector(".bar i");
    if (bar) bar.style.width = Math.round(j.pct * 100) + "%";
    var meta = row.querySelector(".seq-meta");
    if (meta) meta.textContent = j.step;
    var p = $("#jobpct");
    if (p) p.textContent = Math.round(j.pct * 100) + "%";
    var st = $("#jobstep");
    if (st) st.textContent = j.step + (j.sub ? " · " + j.sub : "");
    var jb = $("#jobbar");
    if (jb) jb.style.width = Math.round(j.pct * 100) + "%";
    var lg = $("#log");
    if (lg) {
      var last = j.log[j.log.length - 1];
      if (last) {
        var d = document.createElement("div");
        d.className = last.k; d.textContent = last.t;
        lg.appendChild(d);
        lg.scrollTop = lg.scrollHeight;
      }
    }
    renderFoot();
  }

  // ---------- Montaj
  function viewMontaj() {
    if (!S.scan) return heroCard();
    return '<div class="two"><div>' + folderCard() + seqCard() + runButton() + jobCard() +
           "</div><div>" + settingsCard() + "</div></div>";
  }

  function heroCard() {
    return '<section class="card hero">' +
      '<div class="folder-ic" style="margin:0 auto;width:44px;height:44px">' + ICON.folder + "</div>" +
      "<h2>To'y papkasini tanlang</h2>" +
      "<p>Sama Production kameralarni ovoz bo'yicha sinxronlaydi, yaroqsiz joylarni kesadi, bo'limlarni belgilaydi va treyler yig'adi.</p>" +
      '<button class="btn gold" data-act="pick">Papkani tanlash</button>' +
      '<div class="tree"><b>13.07.2025 Qizlar bazmi/</b>\n├─ kamera 1/   <span class="dim">← Ronin</span>\n├─ kamera 2/\n├─ kamera 3/\n├─ zvuk/      <span class="dim">← zapis (MP3/WAV), o\'zi topiladi</span>\n└─ Musiqa/    <span class="dim">← treyler qo\'shig\'i</span>\n\n<span class="dim">Bir necha bo\'lim bo\'lsa: Nikoh/kamera 1..3, Kuyov navkar/...</span></div>' +
      "</section>";
  }

  function folderCard() {
    var sc = S.scan;
    var chips = sc.parts.map(function (p) {
      return '<span class="chip"><b>' + esc(p.name) + "</b>" + Object.keys(p.cams).length + " kamera · " +
             p.files + " fayl · " + gb(p.bytes) + "</span>";
    });
    chips.push(S.zapis
      ? '<span class="chip">🎙 Zapis: <b>' + esc(base(S.zapis)) + "</b>" + gb(zapisBytes(S.zapis)) + "</span>"
      : '<span class="chip' + (sc.zapisCandidates && sc.zapisCandidates.length ? "" : " dim") + '">🎙 Zapissiz — kamera ovozlari</span>');
    chips.push(sc.music.length
      ? '<span class="chip">♪ <b>' + esc(base(S.music)) + "</b>" + (sc.music.length > 1 ? " +" + (sc.music.length - 1) : "") + "</span>"
      : '<span class="chip warn">♪ Musiqa yo\'q</span>');
    if (!sc.parts.length) chips = ['<span class="chip warn">Kamera papkalari topilmadi (1-kamera, 2-kamera...)</span>'];
    return '<section class="card card-b">' +
      '<div class="folder-row"><div class="folder-ic">' + ICON.folder + "</div>" +
      '<div class="grow"><div class="folder-name">' + esc(base(sc.root)) + '</div><div class="folder-path">' + esc(sc.root) + "</div></div>" +
      '<button class="btn sm ghost" data-act="rescan" title="Qayta o\'qish">↻</button>' +
      '<button class="btn sm" data-act="pick">O\'zgartirish</button></div>' +
      '<div class="chips">' + chips.join("") + "</div></section>";
  }

  function zapisBytes(p) {
    var z = (S.scan.zapisCandidates || []).filter(function (c) { return c.path === p; })[0];
    return z ? z.bytes : 0;
  }

  function partSummary(r) {
    var c = r.clips || [];
    var uns = c.filter(function (x) { return x.status === "unsynced"; }).length;
    var cut = c.reduce(function (a, x) { return a + (x.cut || []).reduce(function (b, g) { return b + g.end - g.start; }, 0); }, 0);
    return hms(r.length || 0) + " · " + c.length + " klip · " + (r.chapters || []).length + " bo'lim" +
      (uns ? ' · <span style="color:var(--red)">' + uns + " sinxron yo'q</span>" : "") +
      (cut > 0 ? " · " + Math.round(cut / 60) + " daq kesildi" : "");
  }

  function seqRow(key, idx) {
    var j = getJob(key), trailer = key === "trailer";
    var part = trailer ? null : partByName(j.name);
    var icCls = { done: "done", running: "running", queued: "running", error: "error" }[j.status] || "";
    var icTxt = j.status === "done" ? ICON.check : j.status === "error" ? ICON.x : trailer ? "T" : String(idx + 1);
    var meta, extra = "", act = "";
    if (j.status === "running") {
      meta = esc(j.step);
      extra = '<div class="bar"><i style="width:' + Math.round(j.pct * 100) + '%"></i></div>';
      act = '<button class="btn sm ghost danger" data-act="cancel" data-key="' + key + '">To\'xtatish</button>';
    } else if (j.status === "queued") {
      meta = "Navbatda";
      act = '<button class="btn sm ghost" data-act="cancel" data-key="' + key + '">Olib tashlash</button>';
    } else if (j.status === "error") {
      meta = '<span class="seq-meta err">' + esc(j.error) + "</span>";
      act = '<button class="btn sm" data-act="run" data-key="' + key + '">Qayta urinish</button>';
    } else if (j.status === "done") {
      if (trailer) {
        var r = j.report;
        meta = Math.round(r.length) + " s · " + r.cuts.length + " kadr · " + Math.round(r.tempo) + " BPM · " + esc(base(r.music));
        extra = '<div class="beats">' + r.cuts.map(function (c) {
          return '<i style="flex:' + (c.rec_out - c.rec_in).toFixed(2) + ";background:" + camColor(c.camera) + '"></i>';
        }).join("") + "</div>";
      } else {
        meta = partSummary(j.report);
      }
      act = '<button class="btn sm ghost" data-act="run" data-key="' + key + '" title="Qayta terish">↻</button>' +
            '<button class="btn sm' + (j.imported ? "" : " gold") + '" data-act="import" data-key="' + key + '">' +
            (j.imported ? "Ochish" : "Premiere'ga") + "</button>";
    } else {
      if (trailer) {
        meta = S.music ? "1 daqiqa · ikkala to'ydan · musiqa ritmida" : "Musiqa yo'q — 'Musiqa' papkasiga qo'shiq qo'ying";
      } else {
        meta = Object.keys(part.cams).length + " kamera · " + part.files + " fayl · " + gb(part.bytes);
      }
      act = '<button class="btn sm" data-act="run" data-key="' + key + '"' + (trailer && !S.music ? " disabled" : "") + ">Ter</button>";
    }
    var tagT = trailer ? '<span class="tag gold">' + S.settings.trailerLen + " s</span>"
                       : '<span class="tag">' + (part && part.template === "navkar" ? "navkar" : "nikoh") + "</span>";
    var clickable = !trailer && j.status === "done";
    return '<div class="seq" data-job="' + key + '">' +
      '<div class="seq-ic ' + icCls + '">' + icTxt + "</div>" +
      '<div style="min-width:0' + (clickable ? ';cursor:pointer" data-act="open-sync" data-key="' + key : "") + '">' +
      '<div class="seq-name">' + esc(j.name) + " " + tagT + "</div>" +
      '<div class="seq-meta">' + meta + "</div>" + extra + "</div>" +
      '<div class="seq-act">' + act + "</div></div>";
  }

  function seqCard() {
    var keys = jobKeys();
    return '<section class="card"><div class="card-h">Sequence\'lar<span class="muted">V1 · V2 · V3 = 1 · 2 · 3-kamera</span></div>' +
      keys.map(seqRow).join("") + "</section>";
  }

  function runButton() {
    var busy = !!S.current || S.queue.length;
    var allDone = jobKeys().every(function (k) { return getJob(k).status === "done"; });
    return '<button class="btn gold big" data-act="all"' + (busy || !S.scan.parts.length ? " disabled" : "") + ">" +
      ICON.play + (busy ? "Ishlanmoqda..." : allDone ? "Hammasini qayta terish" : "Hammasini avtomontaj qilish") + "</button>";
  }

  function jobCard() {
    var j = S.current && S.current.job;
    if (!j) {
      var last = jobKeys().map(getJob).filter(function (x) { return x.log.length; })
        .sort(function (a, b) { return (b.ended || 0) - (a.ended || 0); })[0];
      if (!last) return "";
      return '<section class="card card-b"><details class="adv"' + (last.status === "error" ? " open" : "") +
        "><summary>Jurnal: " + esc(last.name) + "</summary>" + logBox(last) + "</details></section>";
    }
    return '<section class="card card-b">' +
      '<div class="job-h"><span class="dot run"></span><span class="job-step" id="jobstep">' + esc(j.step) + "</span>" +
      '<span class="pct" id="jobpct">' + Math.round(j.pct * 100) + "%</span></div>" +
      '<div class="bar" style="height:6px"><i id="jobbar" style="width:' + Math.round(j.pct * 100) + '%"></i></div>' +
      (S.queue.length ? '<div class="queue"><span class="dim">Keyin:</span>' + S.queue.map(function (k) {
        return '<span class="chip">' + esc(getJob(k).name) + "</span>";
      }).join("") + "</div>" : "") +
      '<details class="adv" style="margin-top:8px"><summary>Batafsil</summary>' + logBox(j) + "</details></section>";
  }

  function logBox(j) {
    return '<div class="log" id="log">' + j.log.map(function (l) {
      return '<div class="' + l.k + '">' + esc(l.t) + "</div>";
    }).join("") + "</div>";
  }

  function sw(key, label, hint) {
    return '<div class="field"><label for="f-' + key + '">' + label + "</label>" +
      '<span class="sw"><input type="checkbox" id="f-' + key + '" data-set="' + key + '"' + (S.settings[key] ? " checked" : "") + "><i></i></span>" +
      (hint ? '<div class="hint">' + hint + "</div>" : "") + "</div>";
  }

  function settingsCard() {
    var s = S.settings;
    var music = S.scan.music.length > 1
      ? '<div class="field"><label>Treyler qo\'shig\'i</label><select data-act="music">' + S.scan.music.map(function (m) {
          return '<option value="' + esc(m) + '"' + (m === S.music ? " selected" : "") + ">" + esc(base(m)) + "</option>";
        }).join("") + "</select></div>"
      : "";
    var zc = S.scan.zapisCandidates || [];
    var zapis = zc.length
      ? '<div class="field"><label>Zapis (toza ovoz)</label><select data-act="zapis"><option value="">Zapissiz</option>' +
        zc.map(function (z) {
          return '<option value="' + esc(z.path) + '"' + (z.path === S.zapis ? " selected" : "") + ">" + esc(base(z.path)) + " · " + gb(z.bytes) + "</option>";
        }).join("") + '</select><div class="hint">Kameralar shu ovozga sinxronlanadi, kamera ovozlari o\'chiriladi</div></div>'
      : "";
    return '<section class="card"><div class="card-h">Avtomontaj sozlamalari</div><div class="card-b" style="padding-top:2px">' +
      sw("montaj", "Kameralarni avtomatik tanlash", "Har lahzada eng yaxshi kadr yoqiladi, qolganlari o'chirilgan holda qoladi — Premiere'da bir bosishda almashtiriladi") +
      zapis +
      '<div class="field"><label>Kesish sezgirligi</label><span class="val" id="sensval">' + s.sens + "</span>" +
      '<div class="range"><span>Yumshoq</span><input type="range" min="0" max="100" step="5" value="' + s.sens +
      '" data-set="sens"><span>Qattiq</span></div>' +
      '<div class="hint">Qorong\'i, xira, silkingan, yerga qaragan va bexosdan yozilgan joylar</div></div>' +
      sw("remove", "Yaroqsiz joylarni butunlay olib tashlash", "O'chiq bo'lsa: timeline'da o'chirilgan (disabled) holda qoladi — qaytarish oson") +
      sw("static", "Uzoq harakatsiz joylarni ham kesish") +
      sw("gpu", "Videokarta bilan tezlashtirish") +
      '<div class="field"><label>Treyler uzunligi</label><span class="seg">' + [30, 60, 90].map(function (n) {
        return '<button data-act="tlen" data-n="' + n + '"' + (s.trailerLen === n ? ' class="on"' : "") + ">" + n + " s</button>";
      }).join("") + "</span></div>" + music +
      sw("autoImport", "Tayyor bo'lgach Premiere'ga yuklash") +
      "</div></section>";
  }

  // ---------- Sinxronlash
  function viewSync() {
    if (!S.scan) return '<div class="card empty"><b>Papka tanlanmagan</b>Montaj bo\'limida to\'y papkasini tanlang.</div>';
    var parts = S.scan.parts;
    var j = getJob("p:" + S.syncPart);
    var head = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="seg">' + parts.map(function (p) {
      var pj = getJob("p:" + p.name);
      return '<button data-act="syncpart" data-name="' + esc(p.name) + '"' + (p.name === S.syncPart ? ' class="on"' : "") + ">" +
        esc(p.name) + (pj.report ? "" : " ·") + "</button>";
    }).join("") + "</span>" +
      (j.report ? '<span class="muted mono" style="margin-left:auto">' + hms(j.report.length) + " · " + j.report.fps + " fps</span>" : "") + "</div>";
    if (!j.report) {
      return head + '<div class="card empty"><b>' + esc(S.syncPart) + " hali terilmagan</b>" +
        (j.status === "running" ? "Ishlanmoqda: " + Math.round(j.pct * 100) + "%" :
         'Montaj bo\'limida "Ter" tugmasini bosing.<div style="margin-top:12px"><button class="btn gold" data-act="run" data-key="p:' +
         esc(S.syncPart) + '">Hozir terish</button></div>') + "</div>";
    }
    var r = j.report, clips = r.clips;
    var cnt = { synced: 0, check: 0, unsynced: 0 };
    clips.forEach(function (c) { cnt[c.status] = (cnt[c.status] || 0) + 1; });
    var cutMin = clips.reduce(function (a, c) { return a + (c.cut || []).reduce(function (b, g) { return b + g.end - g.start; }, 0); }, 0) / 60;
    function stat(cls, f, n, l) {
      return '<div class="stat ' + cls + (S.filter === f ? " on" : "") + '" data-act="filter" data-f="' + f + '"><div class="n">' + n +
        '</div><div class="l">' + l + "</div></div>";
    }
    var stats = '<div class="stats">' + stat("ok", "synced", cnt.synced, "Aniq sinxron") +
      stat("chk", "check", cnt.check, "Tekshiring") + stat("bad", "unsynced", cnt.unsynced, "Sinxron yo'q") +
      stat("", "cut", cutMin < 10 ? cutMin.toFixed(1) : Math.round(cutMin), "daq kesildi") + "</div>";
    return head + stats + '<div class="two"><div>' + timelineCard(r) + listCard(r) + "</div><div>" + detailCard(r) + "</div></div>";
  }

  function lanesFor(clips) {
    var cams = {};
    clips.forEach(function (c, i) {
      var rows = cams[c.camera] || (cams[c.camera] = []);
      var placed = false;
      for (var k = 0; k < rows.length && !placed; k++) {
        if (rows[k].end <= c.start + 0.01) { rows[k].items.push(i); rows[k].end = c.start + c.duration; placed = true; }
      }
      if (!placed) rows.push({ end: c.start + c.duration, items: [i] });
    });
    return cams;
  }

  function tickStep(len) {
    var steps = [5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600];
    var target = len / (8 * S.zoom);
    for (var i = 0; i < steps.length; i++) if (steps[i] >= target) return steps[i];
    return 7200;
  }

  function timelineCard(r) {
    var len = Math.max(1, r.length), clips = r.clips;
    var order = clips.map(function (c, i) { return i; }).sort(function (a, b) { return clips[a].start - clips[b].start; });
    var sorted = order.map(function (i) { return clips[i]; });
    var cams = lanesFor(sorted);
    function pct(t) { return (t / len * 100).toFixed(3) + "%"; }
    var step = tickStep(len), ticks = "";
    for (var t = 0; t <= len; t += step) ticks += '<span style="left:' + pct(t) + '">' + hms(t) + "</span>";
    var chap = '<div class="chap-row"><div class="lane-h" style="color:var(--gold2)">Bo\'lim</div><div class="lane-body">' +
      (r.chapters || []).map(function (ch) {
        return '<div class="chap" data-act="seek" data-t="' + ch.start + '" title="' + esc(ch.name) + " · " + hms(ch.start) +
          '" style="left:' + pct(ch.start) + ";width:calc(" + pct(ch.end - ch.start) + ' - 2px)">' + esc(ch.name) + "</div>";
      }).join("") + "</div></div>";
    var lanes = Object.keys(cams).sort(function (a, b) { return a - b; }).map(function (cam) {
      return cams[cam].map(function (row, k) {
        return '<div class="lane"><div class="lane-h"><span class="dot" style="background:' + camColor(+cam) + '"></span>' +
          (k ? "" : cam + "-kam") + '</div><div class="lane-body" data-act="lane">' + row.items.map(function (si) {
            var c = sorted[si], ci = order[si];
            var bad = (c.cut || []).map(function (g) {
              return '<i class="bad" style="left:' + (g.start / c.duration * 100).toFixed(2) + "%;width:" +
                ((g.end - g.start) / c.duration * 100).toFixed(2) + '%"></i>';
            }).join("");
            return '<div class="cl ' + c.status + (S.sel === ci ? " sel" : "") + '" data-act="clip" data-i="' + ci +
              '" title="' + esc(base(c.file)) + " · " + hms(c.start) + '" style="--c:' + camColor(c.camera) + ";left:" + pct(c.start) +
              ";width:" + pct(c.duration) + '">' + bad + "</div>";
          }).join("") + "</div></div>";
      }).join("");
    }).join("");
    var ph = S.playhead != null ? '<div class="playhead" style="left:calc(54px + (100% - 54px) * ' + (S.playhead / len).toFixed(5) + ')"></div>' : "";
    return '<section class="card"><div class="card-h">Timeline' +
      '<span class="legend" style="margin-left:12px;font-weight:400"><span><i style="background:var(--red)"></i>sinxron yo\'q</span>' +
      '<span><i style="background:repeating-linear-gradient(135deg,#555 0 2px,#222 2px 4px)"></i>kesilgan</span></span>' +
      '<span class="muted" style="display:flex;gap:4px"><button class="btn sm ghost" data-act="zoom" data-z="-1">−</button>' +
      '<button class="btn sm ghost" data-act="zoom" data-z="1">+</button></span></div>' +
      '<div class="card-b" style="padding:8px 10px 6px"><div class="tl" id="tl"><div class="tl-in" style="width:' + (S.zoom * 100) + '%">' +
      '<div class="ruler">' + ticks + "</div>" + chap + lanes + ph + "</div></div></div></section>";
  }

  function statusOf(c) {
    return c.status === "synced" ? ["ok", c.confidence + "%"] : c.status === "check" ? ["chk", c.confidence + "%"] : ["bad", "—"];
  }

  function listCard(r) {
    var rows = r.clips.map(function (c, i) { return { c: c, i: i }; }).filter(function (x) {
      var f = S.filter;
      return f === "all" || (f === "cut" ? (x.c.cut || []).length : x.c.status === f);
    }).sort(function (a, b) { return a.c.camera - b.c.camera || a.c.start - b.c.start; });
    var names = { all: "Hammasi", synced: "Aniq", check: "Tekshiring", unsynced: "Sinxron yo'q", cut: "Kesilgan" };
    return '<section class="card"><div class="card-h">Kliplar <span class="dim" style="font-weight:400">' + rows.length + "</span>" +
      '<span class="filters">' + (S.filter !== "all" ? '<span class="chip">' + names[S.filter] +
        ' <a data-act="filter" data-f="all" style="cursor:pointer;color:var(--text)">×</a></span>' : "") + "</span></div>" +
      '<div class="list">' + (rows.length ? rows.map(function (x) {
        var c = x.c, s = statusOf(c);
        return '<div class="row' + (S.sel === x.i ? " sel" : "") + '" data-act="clip" data-i="' + x.i + '">' +
          '<span class="dot ' + (s[0] === "ok" ? "ok" : s[0] === "bad" ? "bad" : "") + '"' + (s[0] === "chk" ? ' style="background:var(--amber)"' : "") + "></span>" +
          '<span class="cam" style="--c:' + camColor(c.camera) + '">' + c.camera + "-K</span>" +
          '<div style="min-width:0"><div class="fname">' + esc(base(c.file)) + '</div><div class="fsub">' + esc(c.method) +
          ((c.cut || []).length ? " · " + c.cut.length + " ta kesish" : "") + (c.note ? " · " + esc(c.note) : "") + "</div></div>" +
          '<span class="mono dim">' + tc(c.start, r.fps) + "</span>" +
          '<span class="conf ' + s[0] + '">' + s[1] + "</span></div>";
      }).join("") : '<div class="empty">Bu turda klip yo\'q</div>') + "</div></section>";
  }

  function detailCard(r) {
    if (S.sel == null || !r.clips[S.sel]) {
      return '<section class="card empty"><b>Klipni tanlang</b>Timeline yoki ro\'yxatdan klipni bosing — Premiere\'da ham o\'sha joyga o\'tadi.</section>';
    }
    var c = r.clips[S.sel], s = statusOf(c);
    var stTxt = { synced: "Aniq sinxron", check: "Tekshiring", unsynced: "Sinxron yo'q" }[c.status];
    var note = c.status === "unsynced"
      ? '<div class="note red">Ovoz bo\'yicha joyi topilmadi. Premiere\'da <b>qizil</b> label va "SINXRON YO\'Q" markeri bilan ' +
        (c.method === "fayl vaqti" ? "kamera soati bo'yicha taxminiy joyda" : "oxirida") + " turibdi — qo'lda suring.</div>"
      : c.status === "check" ? '<div class="note amber">Ishonch past (' + c.confidence + "%). Premiere'da \"TEKSHIRING\" markeri bor — ko'z bilan tekshiring.</div>" : "";
    var cuts = (c.cut || []).length ? '<div class="eyebrow" style="margin-top:12px">Kesilgan joylar</div><div class="cuts">' +
      c.cut.map(function (g) {
        return '<div class="cut"><span class="mono">' + tc(g.start, r.fps) + " – " + tc(g.end, r.fps) + "</span><span>" + esc(g.reason) +
          '</span><span class="dim" style="margin-left:auto">' + (g.end - g.start).toFixed(1) + " s</span></div>";
      }).join("") + "</div>" : "";
    return '<section class="card"><div class="card-h"><span class="cam" style="--c:' + camColor(c.camera) + ';padding:1px 6px">' + c.camera +
      '-kamera</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(base(c.file)) + "</span></div>" +
      '<div class="card-b"><dl class="detail">' +
      "<dt>Holat</dt><dd class=\"conf " + s[0] + '" style="text-align:left">' + stTxt + (c.status !== "unsynced" ? " · " + c.confidence + "%" : "") + "</dd>" +
      "<dt>Timeline</dt><dd class=\"mono\">" + tc(c.start, r.fps) + " → " + tc(c.start + c.duration, r.fps) + "</dd>" +
      "<dt>Uzunligi</dt><dd>" + hms(c.duration) + "</dd>" +
      "<dt>Usul</dt><dd>" + esc(c.method) + "</dd>" +
      '<dt>Fayl</dt><dd class="dim" title="' + esc(c.file) + '">' + esc(c.file) + "</dd></dl>" + note + cuts +
      '<div style="display:flex;gap:6px;margin-top:12px"><button class="btn sm gold" data-act="seek" data-t="' + c.start + '">' + ICON.play +
      " Premiere'da ko'rsatish</button></div></div></section>";
  }

  // ---------- Sozlamalar
  function viewSettings() {
    var eng = B.engine(), cache = B.cacheSize(), s = S.settings;
    return '<div class="two"><div>' +
      '<section class="card"><div class="card-h"><span class="dot ' + (eng ? "ok" : "bad") + '"></span>Dvigatel</div><div class="card-b">' +
      '<div class="muted" style="margin-bottom:10px">' + (eng ? esc(eng.label) : "Topilmadi. O'rnatuvchi bilan o'rnating yoki yo'lini kiriting.") + "</div>" +
      '<div class="field" style="display:block"><label>Dvigatel yo\'li</label><input type="text" data-text="enginePath" placeholder="avtomatik" value="' + esc(s.enginePath) + '">' +
      '<div class="hint">sama-engine.exe yoki engine papkasi. Bo\'sh qoldirsangiz o\'zi topadi.</div></div>' +
      '<div class="field" style="display:block"><label>Python buyrug\'i</label><input type="text" data-text="python" placeholder="python" value="' + esc(s.python) + '"></div>' +
      '<div class="field"><label>Bir vaqtda ishlar</label><span class="seg">' + [2, 3, 4, 6].map(function (n) {
        return '<button data-act="workers" data-n="' + n + '"' + (s.workers === n ? ' class="on"' : "") + ">" + n + "</button>";
      }).join("") + '</span><div class="hint">Kuchli kompyuterda ko\'proq — tezroq. Kompyuter qotsa kamaytiring.</div></div>' +
      '<button class="btn sm" data-act="testengine">Tekshirish</button> <span class="muted" id="engtest"></span>' +
      "</div></section></div><div>" +
      '<section class="card"><div class="card-h">Tahlil keshi</div><div class="card-b">' +
      '<div class="muted">Bir marta tahlil qilingan fayllar qayta tahlil qilinmaydi — qayta terish va treyler soniyalarda tayyor.</div>' +
      '<div class="chips"><span class="chip"><b>' + gb(cache.bytes) + "</b>" + cache.files + " fayl</span></div>" +
      '<div class="dim mono" style="margin:8px 0 10px;word-break:break-all">' + esc(B.cacheDir()) + "</div>" +
      '<button class="btn sm" data-act="clearcache">Keshni tozalash</button></div></section>' +
      updateCard() +
      '<section class="card"><div class="card-h">Dastur haqida</div><div class="card-b"><dl class="detail">' +
      "<dt>Versiya</dt><dd>Sama Production " + VERSION + "</dd>" +
      "<dt>Premiere</dt><dd>" + (S.host && S.host.ok ? esc(S.host.version) : "—") + "</dd>" +
      '<dt>Loyiha</dt><dd class="dim">' + esc(S.host && S.host.project || "—") + "</dd></dl></div></section>" +
      "</div></div>";
  }

  // ---------- Yangilanish
  function updOpts() { return B.update ? B.update() : null; }

  function checkUpdate(manual) {
    var o = updOpts();
    if (!o || !U) { if (manual) toast("Yangilanish faqat Premiere ichida ishlaydi", true); return; }
    S.upd = { state: "checking" };
    renderBanner(); if (S.tab === "settings") render();
    U.check(o, function (err, r) {
      if (err) {
        S.upd = { state: "error", error: err.message };
        if (manual) toast("Tekshirib bo'lmadi: " + err.message, true);
      } else if (r.available && r.needInstaller) {
        S.upd = { state: "installer", manifest: r.manifest };
      } else if (r.available) {
        S.upd = { state: "available", manifest: r.manifest };
      } else {
        S.upd = { state: "latest" };
        if (manual) toast("Sizda eng oxirgi versiya: " + VERSION);
      }
      renderBanner(); if (S.tab === "settings") render();
    });
  }

  function installUpdate() {
    if (!S.upd || S.upd.state !== "available") return;
    if (S.current) { toast("Avval joriy ish tugashini kuting", true); return; }
    var m = S.upd.manifest;
    S.upd = { state: "installing", manifest: m, text: "Boshlanmoqda...", pct: 0 };
    renderBanner();
    var o = updOpts();
    o.onProgress = function (text, f) { S.upd.text = text; S.upd.pct = f; renderBanner(); };
    U.apply(o, m, function (err) {
      if (err) { S.upd = { state: "available", manifest: m }; renderBanner(); toast("Yangilab bo'lmadi: " + err.message, true); return; }
      localStorage.setItem("sama.justUpdated", m.version);
      location.reload();
    });
  }

  function rollbackUpdate() {
    var o = updOpts();
    if (!o) return;
    if (!confirm("Oldingi versiyaga qaytasizmi?")) return;
    U.rollback(o, function (err, r) {
      if (err) { toast(err.message, true); return; }
      localStorage.setItem("sama.justUpdated", "qaytarildi: " + r.version);
      location.reload();
    });
  }

  function renderBanner() {
    var b = $("#banner");
    if (!b || B.demo) return;
    var u = S.upd;
    if (u && u.state === "available") {
      b.innerHTML = '<div class="upd"><span>Yangi versiya <b>' + esc(u.manifest.version) + "</b> tayyor" +
        (u.manifest.notes ? ' — <span class="dim">' + esc(u.manifest.notes) + "</span>" : "") +
        '</span><button class="btn sm gold" data-act="upd-install">Yangilash</button></div>';
    } else if (u && u.state === "installing") {
      b.innerHTML = '<div class="upd"><span>' + esc(u.text) + '</span><span class="dim">' + Math.round((u.pct || 0) * 100) + "%</span></div>";
    } else if (u && u.state === "installer") {
      b.innerHTML = '<div class="upd"><span>Yangi versiya <b>' + esc(u.manifest.version) +
        "</b> uchun o'rnatuvchini qayta o'rnatish kerak" + '</span>' +
        (u.manifest.installer_url ? '<button class="btn sm gold" data-act="upd-installer">Yuklab olish</button>' : "") + "</div>";
    } else {
      b.innerHTML = "";
    }
  }

  function updateCard() {
    var o = updOpts(), inst = o && U ? U.installed(o) : null, u = S.upd || {};
    var status = { checking: "tekshirilmoqda...", latest: "✓ eng oxirgi versiya", error: "✗ " + (u.error || ""),
                   available: "Yangi versiya: " + (u.manifest && u.manifest.version), installing: "o'rnatilmoqda...",
                   installer: "Yangi o'rnatuvchi kerak" }[u.state] || "";
    return '<section class="card"><div class="card-h">Yangilanish</div><div class="card-b">' +
      '<div class="muted" style="margin-bottom:10px">Dastur o\'zi yangilanadi: xatolar tuzatilganda Premiere\'dan chiqmasdan bir bosishda yangilaysiz.</div>' +
      '<dl class="detail"><dt>Versiya</dt><dd>' + esc(VERSION) + "</dd>" +
      (inst ? "<dt>O'rnatuvchi</dt><dd>" + esc(inst.base) + "</dd>" : "") +
      (status ? "<dt>Holat</dt><dd>" + esc(status) + "</dd>" : "") + "</dl>" +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
      (u.state === "available" ? '<button class="btn sm gold" data-act="upd-install">Yangilash</button>'
                               : '<button class="btn sm" data-act="upd-check">Tekshirish</button>') +
      (inst && inst.previous ? '<button class="btn sm ghost" data-act="upd-rollback">Oldingi versiyaga qaytish (' + esc(inst.previous) + ")</button>" : "") +
      "</div></div></section>";
  }

  // ------------------------------------------------------------------ hodisalar
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-act]");
    if (!t) {
      var tab = e.target.closest("#tabs button");
      if (tab) { S.tab = tab.dataset.tab; render(); }
      return;
    }
    var a = t.dataset.act, key = t.dataset.key;
    if (a === "pick") B.pickFolder(S.scan && S.scan.root).then(function (p) { if (p) openFolder(p); });
    else if (a === "rescan") openFolder(S.scan.root);
    else if (a === "run") enqueue(key);
    else if (a === "all") runAll();
    else if (a === "cancel") cancel(key);
    else if (a === "import") sendToPremiere(key);
    else if (a === "open-sync") { S.syncPart = getJob(key).name; S.sel = null; S.filter = "all"; S.tab = "sync"; render(); }
    else if (a === "tlen") { S.settings.trailerLen = +t.dataset.n; saveSettings(); render(); }
    else if (a === "workers") { S.settings.workers = +t.dataset.n; saveSettings(); render(); }
    else if (a === "syncpart") { S.syncPart = t.dataset.name; S.sel = null; S.playhead = null; render(); }
    else if (a === "filter") { S.filter = S.filter === t.dataset.f ? "all" : t.dataset.f; render(); }
    else if (a === "clip") {
      S.sel = +t.dataset.i;
      var c = getJob("p:" + S.syncPart).report.clips[S.sel];
      seek(c.start);
      render();
    } else if (a === "seek") { seek(+t.dataset.t); render(); }
    else if (a === "lane") {
      var rect = t.getBoundingClientRect(), r = getJob("p:" + S.syncPart).report;
      seek((e.clientX - rect.left) / rect.width * r.length);
      render();
    } else if (a === "zoom") {
      S.zoom = Math.max(1, Math.min(32, S.zoom * (t.dataset.z > 0 ? 2 : 0.5)));
      var tl = $("#tl"), frac = tl ? (tl.scrollLeft + tl.clientWidth / 2) / tl.scrollWidth : 0;
      render();
      tl = $("#tl");
      if (tl) tl.scrollLeft = frac * tl.scrollWidth - tl.clientWidth / 2;
    } else if (a === "upd-check") checkUpdate(true);
    else if (a === "upd-install") installUpdate();
    else if (a === "upd-rollback") rollbackUpdate();
    else if (a === "upd-installer") { if (window.cep && S.upd.manifest.installer_url) window.cep.util.openURLInDefaultBrowser(S.upd.manifest.installer_url); }
    else if (a === "clearcache") { B.clearCache(); toast("Kesh tozalandi"); render(); }
    else if (a === "testengine") {
      var out = $("#engtest");
      out.textContent = "tekshirilmoqda...";
      var lines = [];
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
    if (t.dataset.set === "sens") {
      S.settings.sens = +t.value;
      var v = $("#sensval");
      if (v) v.textContent = t.value;
      saveSettings();
    }
  });

  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t.dataset.set && t.type === "checkbox") { S.settings[t.dataset.set] = t.checked; saveSettings(); }
    else if (t.dataset.text) { S.settings[t.dataset.text] = t.value.trim(); saveSettings(); render(); }
    else if (t.dataset.act === "music") { S.music = t.value; render(); }
    else if (t.dataset.act === "zapis") { S.zapis = t.value || null; invalidateParts(); render(); }
  });

  document.addEventListener("keydown", function (e) {
    if (S.tab !== "sync" || /INPUT|SELECT/.test(e.target.tagName)) return;
    var r = getJob("p:" + S.syncPart).report;
    if (!r) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      var order = r.clips.map(function (c, i) { return i; })
        .sort(function (a, b) { return r.clips[a].camera - r.clips[b].camera || r.clips[a].start - r.clips[b].start; });
      var pos = order.indexOf(S.sel);
      pos = Math.max(0, Math.min(order.length - 1, pos + (e.key === "ArrowDown" ? 1 : -1)));
      S.sel = order[pos];
      seek(r.clips[S.sel].start);
      render();
      e.preventDefault();
    }
  });

  // ------------------------------------------------------------------ boshlash
  if (N && extDir()) {
    try { VERSION = JSON.parse(N.fs.readFileSync(N.path.join(extDir(), "version.json"), "utf8")).version || VERSION; } catch (e) { /* eski */ }
    // panel yangilanganda Premiere ichidagi buyruqlar (host.jsx) ham yangisi bo'lsin
    var hostFile = N.path.join(extDir(), "jsx", "host.jsx").split("\\").join("/");
    evalJsx("$.evalFile(" + JSON.stringify(hostFile) + "); sama_info()");
  }
  if (B.demo) $("#banner").textContent = "Ko'rish rejimi: Premiere'dan tashqarida namuna ma'lumotlar bilan ochilgan.";
  var just = localStorage.getItem("sama.justUpdated");
  if (just) { localStorage.removeItem("sama.justUpdated"); setTimeout(function () { toast(/^qaytarildi/.test(just) ? "Oldingi versiyaga qaytarildi" : "Yangilandi: " + just); }, 300); }
  if (!B.demo) setTimeout(function () { checkUpdate(false); }, 2500);
  B.host().then(function (h) { S.host = h; renderFoot(); });
  var saved = localStorage.getItem("sama.root");
  var start = B.demo ? B.defaultRoot : saved;
  if (start) {
    try { openFolder(start); } catch (e) { render(); }
  } else {
    render();
  }
  if (B.demo && B.onBoot) B.onBoot({ enqueue: enqueue, setTab: function (t) { S.tab = t; render(); }, S: S, render: render });
})();
