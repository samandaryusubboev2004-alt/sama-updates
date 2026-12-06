/* Sama Production — akkaunt: Telegram orqali kirish, tangalar, to'lov.
 *
 * Server manzili bo'sh bo'lsa (API_URL = "") panel avvalgidek sinov rejimida
 * ishlaydi. Server ishga tushgach yangilanish bilan manzil qo'yiladi.
 * So'rovlar Node https orqali yuboriladi (CEP ichida CORS muammosi bo'lmaydi).
 */
(function (root) {
  "use strict";

  var API_URL = "https://sama-server.sama-server.workers.dev";            // masalan "https://sama-server.<akkaunt>.workers.dev"
  var POLL_MS = 2000, LOGIN_TTL = 15 * 60 * 1000;

  /** To'y kaliti: papka yo'li, kichik harf, "/" bilan - bir to'y bir marta to'lanadi. */
  function weddingKey(dir) {
    return String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }
  /** Mahalliy kesh kaliti: papka + videolar izi (videolar almashsa - server qayta so'raladi). */
  function cacheKey(dir, files) {
    var h = 0x811c9dc5, str = (files || []).join(",");
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return weddingKey(dir) + "#" + (files && files.length ? files.length + "-" + h.toString(16) : "");
  }
  function weddingName(dir) {
    var p = String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "").split("/");
    return p[p.length - 1] || "";
  }

  /** Node https bilan JSON so'rov. */
  function nodeRequest(https, base) {
    return function (method, path, body, token) {
      return new Promise(function (resolve, reject) {
        var u = new URL(base.replace(/\/+$/, "") + path);
        var data = body ? JSON.stringify(body) : null;
        var headers = { "content-type": "application/json", "accept": "application/json" };
        if (data) headers["content-length"] = unescape(encodeURIComponent(data)).length;
        if (token) headers.authorization = "Bearer " + token;
        var req = https.request({ method: method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
                                  headers: headers, timeout: 15000 }, function (res) {
          var txt = "";
          res.setEncoding("utf8");
          res.on("data", function (c) { txt += c; });
          res.on("end", function () {
            var js = null;
            try { js = JSON.parse(txt); } catch (e) { js = { ok: false, error: "Server javobi tushunarsiz" }; }
            resolve({ status: res.statusCode, data: js });
          });
        });
        req.on("timeout", function () { req.destroy(new Error("Server javob bermadi")); });
        req.on("error", reject);
        if (data) req.write(data);
        req.end();
      });
    };
  }

  /**
   * Akkaunt holati. opts: { url, request(method, path, body, token) -> Promise<{status, data}>, store, openUrl, now }
   * store: { get(k), set(k, v), del(k) } - localStorage o'rami.
   */
  function Account(opts) {
    var self = this;
    this.url = opts.url || "";
    this.on = !!this.url;
    this.req = opts.request;
    this.store = opts.store;
    this.openUrl = opts.openUrl || function () {};
    this.now = opts.now || function () { return Date.now(); };
    this.token = this.store.get("sama.token") || null;
    this.user = this.store.get("sama.user") || null;      // oxirgi ma'lum holat (oflayn uchun)
    this.config = this.store.get("sama.config") || null;
    this.paid = this.store.get("sama.paid") || {};       // to'langan to'ylar: kalit -> 1
    this.pending = this.store.get("sama.pendingSpend") || [];   // oflaynda boshlangan to'ylar
    this.login = null;
    this.onChange = function () {};
    this._save = function () {
      self.store.set("sama.user", self.user);
      self.store.set("sama.paid", self.paid);
      self.store.set("sama.pendingSpend", self.pending);
    };
  }

  Account.prototype.call = function (method, path, body) {
    return this.req(method, path, body, this.token);
  };

  Account.prototype.loggedIn = function () { return !this.on || !!this.token; };

  Account.prototype._setUser = function (u) {
    if (u) { this.user = u; this._save(); this.onChange(); }
  };

  Account.prototype._lost = function () {
    this.token = null; this.user = null; this.paid = {}; this.pending = [];
    this.store.del("sama.token"); this._save(); this.onChange();
  };

  /** Ishga tushganda: sozlamalar va foydalanuvchi holatini yangilash. */
  Account.prototype.refresh = function () {
    var self = this;
    if (!this.on) return Promise.resolve(null);
    var cfg = this.call("GET", "/api/config").then(function (r) {
      if (r.data && r.data.ok) { self.config = r.data; self.store.set("sama.config", r.data); self.onChange(); }
    }).catch(function () {});
    if (!this.token) return cfg.then(function () { return null; });
    return cfg.then(function () { return self.call("POST", "/api/me", {}); }).then(function (r) {
      if (r.status === 401) { self._lost(); return null; }
      if (r.data && r.data.ok) self._setUser(r.data.user);
      return self.flush().then(function () { return self.user; });
    }).catch(function () { return self.user; });
  };

  /** Telegram orqali kirish: havola ochiladi, bot telefon raqamini so'raydi, panel kutib turadi. */
  Account.prototype.startLogin = function () {
    var self = this;
    this.cancelLogin();
    var L = this.login = { state: "starting", started: this.now() };
    this.onChange();
    return this.call("POST", "/api/auth/start", { device: "panel" }).then(function (r) {
      if (self.login !== L) return;
      if (!r.data || !r.data.ok) throw new Error((r.data && r.data.error) || "Server xatosi");
      L.code = r.data.code; L.link = r.data.link; L.state = "waiting";
      self.openUrl(L.link);
      self.onChange();
      self._poll(L);
    }).catch(function (e) {
      if (self.login !== L) return;
      L.state = "error"; L.error = "Serverga ulanib bo'lmadi: " + e.message;
      self.onChange();
    });
  };

  Account.prototype._poll = function (L) {
    var self = this;
    L.timer = setTimeout(function () {
      if (self.login !== L) return;
      if (self.now() - L.started > LOGIN_TTL) { L.state = "expired"; self.onChange(); return; }
      self.call("POST", "/api/auth/poll", { code: L.code }).then(function (r) {
        if (self.login !== L) return;
        var d = r.data || {};
        if (d.status === "ok" && d.token) {
          self.token = d.token; self.store.set("sama.token", d.token);
          self.login = null;
          self._setUser(d.user);
          return;
        }
        if (d.status === "expired") { L.state = "expired"; self.onChange(); return; }
        self._poll(L);
      }).catch(function () { if (self.login === L) self._poll(L); });   // tarmoq uzilsa - kutishda davom
    }, POLL_MS);
  };

  Account.prototype.cancelLogin = function () {
    if (this.login && this.login.timer) clearTimeout(this.login.timer);
    this.login = null;
  };

  Account.prototype.logout = function () {
    var self = this, t = this.token;
    this.cancelLogin();
    if (this.on && t) this.call("POST", "/api/logout", {}).catch(function () {});
    self._lost();
  };

  /** Balans matni (yuqori panel uchun). */
  Account.prototype.summary = function () {
    if (!this.on) return { trial: true, label: "Sinov", sub: "Bepul · cheksiz" };
    var u = this.user || {};
    if (u.vip) return { vip: true, label: "VIP", coins: u.coins || 0 };
    if (u.sub_active) {
      var d = new Date(u.sub_until), left = Math.max(0, Math.ceil((u.sub_until - this.now()) / 86400000));
      return { sub: true, label: "Obuna", until: d, days: left, coins: u.coins || 0 };
    }
    return { coins: u.coins || 0, label: (u.coins || 0) + " tanga" };
  };

  Account.prototype.isPaid = function (dir, files) {
    return !this.on || !!(this.user && this.user.vip) || !!this.paid[cacheKey(dir, files)];
  };

  /**
   * To'y uchun ruxsat: 1 tanga yechiladi (bir marta). Natija:
   *   { ok: true }                     - ishlash mumkin
   *   { ok: false, need: true }        - tanga yetmaydi
   *   { ok: false, login: true }       - qayta kirish kerak
   * Server bilan aloqa bo'lmasa ishga ruxsat beriladi, yechish keyin yuboriladi.
   */
  Account.prototype.spend = function (dir, files) {
    var self = this, key = cacheKey(dir, files), body = { wedding: weddingKey(dir), name: weddingName(dir), files: files || [] };
    if (!this.on || this.paid[key]) return Promise.resolve({ ok: true });
    if (!this.token) return Promise.resolve({ ok: false, login: true });
    return this.call("POST", "/api/spend", body).then(function (r) {
      var d = r.data || {};
      if (r.status === 401) { self._lost(); return { ok: false, login: true }; }
      if (d.user) self._setUser(d.user);
      if (r.status === 402 || d.need_coins) return { ok: false, need: true };
      if (!d.ok) return { ok: false, error: d.error || "Server xatosi" };
      self.paid[key] = 1; self._save(); self.onChange();
      return { ok: true, charged: !!d.charged, how: d.how };
    }, function () {
      // oflayn: ishni to'xtatmaymiz, internet kelganda yechiladi
      if (!self.pending.some(function (p) { return p.key === key; })) self.pending.push({ key: key, wedding: body.wedding, name: body.name, files: body.files });
      self.paid[key] = 1; self._save();
      return { ok: true, offline: true };
    });
  };

  /** Oflaynda boshlangan to'ylarni serverga yuborish. */
  Account.prototype.flush = function () {
    var self = this;
    if (!this.on || !this.token || !this.pending.length) return Promise.resolve();
    var items = this.pending.slice();
    return items.reduce(function (pr, it) {
      return pr.then(function () {
        return self.call("POST", "/api/spend", { wedding: it.wedding, name: it.name, files: it.files || [] }).then(function (r) {
          if (r.status === 401) return;
          if (r.data && r.data.user) self._setUser(r.data.user);
          self.pending = self.pending.filter(function (p) { return p !== it && p.key !== it.key; });
          if (r.status === 402) delete self.paid[it.key || it.wedding];       // to'lanmagan - keyingi safar so'raladi
          self._save();
        });
      });
    }, Promise.resolve()).catch(function () {});
  };

  /** To'lov: buyurtma ochiladi, karta raqami va botga chek yuborish havolasi qaytadi. */
  Account.prototype.order = function (pkg) {
    var self = this;
    if (!this.token) return Promise.resolve({ ok: false, login: true });
    return this.call("POST", "/api/order", { package: pkg }).then(function (r) {
      if (r.status === 401) { self._lost(); return { ok: false, login: true }; }
      return r.data || { ok: false, error: "Server xatosi" };
    }, function (e) { return { ok: false, error: "Serverga ulanib bo'lmadi: " + e.message }; });
  };

  function create(env) {
    var url = (env.store.get("sama.api") || API_URL || "").trim();
    return new Account({
      url: url,
      request: env.request || (url && env.https ? nodeRequest(env.https, url) : function () { return Promise.reject(new Error("tarmoq yo'q")); }),
      store: env.store, openUrl: env.openUrl, now: env.now
    });
  }

  var api = { create: create, Account: Account, weddingKey: weddingKey, cacheKey: cacheKey, weddingName: weddingName, nodeRequest: nodeRequest,
              API_URL: API_URL };
  // Premiere'da (CEP + Node) "module" ham, "window" ham bor: ikkalasiga beramiz
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.SamaAccount = api;
})(typeof window !== "undefined" ? window : this);
