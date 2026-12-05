/* Ko'rish rejimi: panel Premiere'dan tashqarida (brauzerda) ochilganda
 * namuna to'y ma'lumotlari va soxta dvigatel bilan ishlaydi.
 * Manzil oxiriga #running qo'shilsa - Nikoh terilayotgan holatda ochiladi. */
(function () {
  "use strict";

  function rng(seed) {
    return function () {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
  }

  var ROOT = "D:\\To'ylar\\2026-06-14 Aziz-Madina";
  var REASONS = ["xira", "silkingan", "ko'tarib ketilgan", "qorong'i", "bexosdan", "silkingan"];

  function makePart(name, length, chapters, seed) {
    var r = rng(seed), clips = [];
    for (var cam = 1; cam <= 3; cam++) {
      var t = r() * 40, k = 0;
      while (t < length - 60) {
        var dur = Math.min(length - t, 120 + r() * 720);
        var cuts = [];
        var nc = Math.floor(r() * 3.2);
        for (var i = 0; i < nc; i++) {
          var s = r() * (dur - 20);
          cuts.push({ start: s, end: s + 2 + r() * 14, reason: REASONS[Math.floor(r() * REASONS.length)] });
        }
        cuts.sort(function (a, b) { return a.start - b.start; });
        clips.push({ file: ROOT + "\\" + name + "\\" + cam + "-kamera\\C" + cam + pad3(k) + ".MP4", camera: cam,
                     start: t, duration: dur, status: "synced", confidence: 84 + Math.floor(r() * 16), method: "ovoz",
                     note: "", cut: cuts });
        t += dur + 5 + r() * 90;
        k++;
      }
    }
    clips[0].method = "reference"; clips[0].confidence = 100;
    var pick = function () { return clips[1 + Math.floor(r() * (clips.length - 1))]; };
    [pick(), pick()].forEach(function (c) { c.status = "check"; c.confidence = 52 + Math.floor(r() * 18); });
    var u = pick();
    u.status = "unsynced"; u.confidence = 0; u.method = "fayl vaqti"; u.note = "Ovoz mos kelmadi, kamera soati bo'yicha joylandi";
    u.cut = [];
    clips.push({ file: ROOT + "\\" + name + "\\2-kamera\\C2" + pad3(90) + ".MP4", camera: 2, start: length + 10, duration: 48,
                 status: "unsynced", confidence: 0, method: "oxiriga qo'yildi", note: "Ovoz yozilmagan", cut: [] });
    return { name: name, xml: ROOT + "\\_Sama\\" + name + "_sama.xml", fps: 25, length: length + 58, clips: clips,
             chapters: chapters.map(function (c, i) {
               return { start: c[0], end: i + 1 < chapters.length ? chapters[i + 1][0] : length, name: c[1], kind: "" };
             }) };
  }

  function pad3(n) { return ("00" + n).slice(-3); }

  function makeTrailer() {
    var r = rng(9), cuts = [], t = 0, beat = 60 / 124;
    var pattern = [8, 4, 4, 2, 2, 4, 2, 2, 2, 2, 1, 1, 2, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 2, 1, 1, 1, 1, 1, 1, 2, 2, 2, 4, 4, 8];
    var cam = 1;
    for (var i = 0; t < 60 - 0.05; i++) {
      var d = Math.min(pattern[i % pattern.length] * beat, 60.5 - t);
      cam = 1 + ((cam + (r() < 0.7 ? 0 : 1)) % 3);
      cuts.push({ file: "", camera: cam, src_in: 0, src_out: d, rec_in: t, rec_out: t + d });
      t += d;
    }
    return { name: "Treyler", xml: ROOT + "\\_Sama\\Treyler_sama.xml", fps: 25, music: ROOT + "\\Musiqa\\treyler_qoshiq.mp3",
             tempo: 124, length: t, cuts: cuts };
  }

  var REPORTS = {
    "Kuyov navkar": makePart("Kuyov navkar", 5340, [[0, "Tayyorgarlik"], [1260, "Navkar yo'lda"], [2280, "Duo / fotiha"],
      [3020, "Karnay-surnay / raqs"], [4380, "Kelinnikida"]], 11),
    "Nikoh": makePart("Nikoh", 10920, [[0, "Fotosessiya / tayyorgarlik"], [2400, "Kirib kelish"], [2700, "Birinchi raqs"],
      [3060, "Tabrik 1"], [3540, "Raqs / konsert"], [5100, "Tabrik 2"], [5460, "Raqs / konsert"], [7800, "Tabrik 3"],
      [8160, "Raqs / konsert"], [9900, "Yakun"]], 23),
    "Treyler": makeTrailer()
  };
  var running = /running/.test(location.hash);
  var available = { "Kuyov navkar": true, "Nikoh": !running, "Treyler": !running };

  var STEPS = ["Fayllar o'qilmoqda", "Sinxronlanmoqda: 88 klip, kameralar: [1, 2, 3]", "Aqlli kesish (sezgirlik 55) + GPU",
               "Bo'limlar aniqlanmoqda (shablon: nikoh)", "Premiere XML yozilmoqda"];
  var SUBS = ["Ovoz tahlili", "Juftlar solishtirildi", "Video tahlili", "Ovoz turlari", ""];

  function backend() {
    return {
      demo: true,
      defaultRoot: ROOT,
      pickFolder: function () { return Promise.resolve(ROOT); },
      scan: function (root) {
        return {
          root: root, outDir: root + "\\_Sama", music: [root + "\\Musiqa\\treyler_qoshiq.mp3"],
          parts: [
            { name: "Kuyov navkar", path: root + "\\Kuyov navkar", template: "navkar", files: 41, bytes: 96.4e9,
              cams: { 1: { files: 14 }, 2: { files: 15 }, 3: { files: 12 } } },
            { name: "Nikoh", path: root + "\\Nikoh", template: "nikoh", files: 88, bytes: 214.2e9,
              cams: { 1: { files: 31 }, 2: { files: 29 }, 3: { files: 28 } } }
          ]
        };
      },
      loadReport: function (scan, name) { return available[name] ? REPORTS[name] : null; },
      engine: function () { return { label: "Namuna dvigatel (ko'rish rejimi)" }; },
      partArgs: function (part) { return ["ter", part.name]; },
      trailerArgs: function () { return ["treyler", "Treyler"]; },
      run: function (args, h) {
        var name = args[1], n = name === "Treyler" ? 4 : 5, i = 0, k = 0, total = 12, timer, stopped = false;
        if (args[0] === "--version") { setTimeout(function () { h.onEvent({ kind: "log", text: "sama_engine 0.1.0 (namuna)" }); h.onExit(0, []); }, 300); return { cancel: function () {} }; }
        function tick() {
          if (stopped) return;
          if (k === 0) h.onEvent({ kind: "step", text: STEPS[i] || "Ishlanmoqda", pct: i / n });
          k++;
          var f = k / total;
          h.onEvent({ kind: "sub", text: (SUBS[i] || "Ishlanmoqda") + ": " + Math.round(f * 88) + "/88", pct: (i + f) / n });
          if (k >= total) { i++; k = 0; }
          if (i >= n) { available[name] = true; h.onEvent({ kind: "done", text: "Tayyor", pct: 1 }); h.onExit(0, []); return; }
          timer = setTimeout(tick, 110);
        }
        timer = setTimeout(tick, 200);
        return { cancel: function () { stopped = true; clearTimeout(timer); h.onExit(-2, []); } };
      },
      importXml: function (xml, name) { return Promise.resolve({ ok: true, sequence: name }); },
      seek: function () { return Promise.resolve({ ok: true }); },
      host: function () { return Promise.resolve({ ok: false }); },
      cacheDir: function () { return "C:\\Users\\Montaj\\AppData\\Local\\SamaProduction\\cache"; },
      cacheSize: function () { return { bytes: 1.84e9, files: 386 }; },
      clearCache: function () {},
      onBoot: function (app) {
        if (running) {
          app.enqueue("p:Nikoh");
          app.enqueue("trailer");
        }
        var m = /tab=(\w+)/.exec(location.hash);
        if (m) app.setTab(m[1]);
      }
    };
  }

  window.SamaDemo = { backend: backend };
})();
