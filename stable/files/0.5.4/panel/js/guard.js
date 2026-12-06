/* Sama Production — himoya: panel kodi xato bilan to'xtab qolsa (oq/bo'sh ekran),
 * yangilash yoki oldingi versiyaga qaytish tugmalari chiqadi. Shunday qilib xato
 * versiya hech qachon qayta o'rnatishni talab qilmaydi. */
(function () {
  "use strict";
  var errors = [];
  window.addEventListener("error", function (e) { errors.push((e.message || "xato") + (e.filename ? " (" + String(e.filename).split("/").pop() + ":" + e.lineno + ")" : "")); });

  function opts() {
    var req = window.cep_node ? window.cep_node.require : (typeof window.require === "function" ? window.require : null);
    var cep = window.__adobe_cep__;
    if (!req || !cep) return null;
    var p = decodeURI(cep.getSystemPath("extension"));
    p = /^file:\/\/\/[A-Za-z]:/.test(p) ? p.replace("file:///", "") : p.replace("file://", "");
    var proc = window.cep_node ? window.cep_node.process : window.process;
    return { fs: req("fs"), path: req("path"), crypto: req("crypto"), https: req("https"), env: proc.env, extDir: p };
  }

  function show(msg) {
    var app = document.getElementById("app");
    if (!app) return;
    app.innerHTML = '<div style="padding:28px 22px;display:flex;flex-direction:column;gap:12px;font:13px system-ui,sans-serif;color:#ddd">' +
      '<b style="font-size:16px">Sama Production ochilmadi</b>' +
      '<div style="color:#aaa">Dasturda xato bor. Tuzatilgan versiyani o\'rnating — videolaringizga hech narsa qilinmaydi.</div>' +
      '<div id="g-st" style="color:#e9b949">' + (msg || "") + "</div>" +
      '<button id="g-up" style="padding:11px;border-radius:10px;border:0;background:#e9b949;font-weight:700;cursor:pointer">Yangilash</button>' +
      '<button id="g-rb" style="padding:11px;border-radius:10px;border:1px solid #444;background:#222;color:#ddd;cursor:pointer">Oldingi versiyaga qaytish</button>' +
      '<pre style="white-space:pre-wrap;color:#777;font-size:11px">' + errors.join("\n").replace(/</g, "&lt;") + "</pre></div>";
    var st = document.getElementById("g-st"), U = window.SamaUpdate;
    document.getElementById("g-up").onclick = function () {
      var o = opts();
      if (!o || !U) { st.textContent = "Faqat Premiere ichida ishlaydi"; return; }
      st.textContent = "Tekshirilmoqda...";
      U.check(o, function (err, r) {
        if (err) { st.textContent = "Tekshirib bo'lmadi: " + err.message; return; }
        if (!r.available) { st.textContent = "Yangi versiya hali yo'q — birozdan keyin qayta bosing"; return; }
        o.onProgress = function (t) { st.textContent = t; };
        U.apply(o, r.manifest, function (e2) {
          if (e2) { st.textContent = "Yangilab bo'lmadi: " + e2.message; return; }
          localStorage.setItem("sama.justUpdated", r.manifest.version);
          location.reload();
        });
      });
    };
    document.getElementById("g-rb").onclick = function () {
      var o = opts();
      if (!o || !U) return;
      U.rollback(o, function (err) {
        if (err) { st.textContent = err.message; return; }
        localStorage.setItem("sama.justUpdated", "qaytarildi");
        location.reload();
      });
    };
  }

  window.addEventListener("load", function () {
    setTimeout(function () {
      var app = document.getElementById("app");
      if (!window.SamaApp || (app && !app.innerHTML.trim())) show(errors.length ? "" : "Panel ishga tushmadi");
    }, 1500);
  });
})();
