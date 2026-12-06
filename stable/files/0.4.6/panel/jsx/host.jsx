/* Sama Production - Premiere Pro ichida bajariladigan buyruqlar (ExtendScript).
 * Hamma funksiyalar JSON matn qaytaradi. */

function sama_q(s) {
    return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ") + '"';
}

function sama_err(msg) {
    return '{"ok":false,"error":' + sama_q(msg) + '}';
}

function sama_info() {
    try {
        var proj = app.project ? app.project.path : "";
        return '{"ok":true,"version":' + sama_q(app.version) + ',"project":' + sama_q(proj || "") + '}';
    } catch (e) {
        return sama_err(e.toString());
    }
}

function sama_findSequence(name, from) {
    var seqs = app.project.sequences;
    for (var i = seqs.numSequences - 1; i >= (from || 0); i--) {
        if (seqs[i].name === name) return seqs[i];
    }
    return null;
}

/* XML faylni loyihaga import qilib, ichidagi sequence'ni ochish.
 * Yangi sequence import oldidagi ro'yxatda yo'qligidan topiladi (Premiere uni
 * ro'yxat oxiriga qo'ymasligi mumkin), nomi mos kelgani afzal. */
function sama_seqIds() {
    var ids = {}, seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) ids[seqs[i].sequenceID] = 1;
    return ids;
}

function sama_findById(id) {
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) if (String(seqs[i].sequenceID) === String(id)) return seqs[i];
    return null;
}

function sama_import(xmlPath, seqName) {
    try {
        if (!app.project || !app.project.path) return sama_err("Avval Premiere'da loyiha oching yoki yarating");
        var f = new File(xmlPath);
        if (!f.exists) return sama_err("XML topilmadi: " + xmlPath);
        var before = sama_seqIds();
        var ok = app.project.importFiles([f.fsName], true, app.project.getInsertionBin(), false);
        if (!ok) return sama_err("Premiere faylni import qilmadi");
        var seqs = app.project.sequences, seq = null, fresh = null;
        for (var i = seqs.numSequences - 1; i >= 0; i--) {
            if (before[seqs[i].sequenceID]) continue;
            if (!fresh) fresh = seqs[i];
            if (seqs[i].name === seqName) { seq = seqs[i]; break; }
        }
        seq = seq || fresh;
        if (!seq) return sama_err("Import bo'ldi, lekin yangi sequence topilmadi");
        app.project.openSequence(seq.sequenceID);
        return '{"ok":true,"sequence":' + sama_q(seq.name) + ',"id":' + sama_q(seq.sequenceID) + '}';
    } catch (e) {
        return sama_err(e.toString());
    }
}

/* Sequence'ni ochib, ko'rsatkichni (playhead) kerakli soniyaga qo'yish. */
function sama_seek(seqName, seconds) {
    try {
        if (!app.project) return sama_err("Loyiha ochilmagan");
        var seq = seqName ? sama_findSequence(seqName, 0) : app.project.activeSequence;
        if (seqName && !seq) return sama_err("'" + seqName + "' sequence'i loyihada yo'q - avval Premiere'ga yuboring");
        if (seq && seqName) app.project.openSequence(seq.sequenceID);
        seq = app.project.activeSequence;
        if (!seq) return sama_err("Sequence topilmadi - avval Premiere'ga yuboring");
        var t = new Time();
        t.seconds = Number(seconds);
        seq.setPlayerPosition(t.ticks);
        return '{"ok":true}';
    } catch (e) {
        return sama_err(e.toString());
    }
}

function sama_selectFolder(title) {
    var f = Folder.selectDialog(title || "To'y papkasini tanlang");
    return f ? '{"ok":true,"path":' + sama_q(f.fsName) + '}' : '{"ok":false}';
}

/* ===================================================================== treyler effektlari
 * Treyler XML import qilingandan keyin: tezlik (slow-mo), zoom kalit kadrlari,
 * rang (Lumetri), letterbox, plyonka shovqini, glitch va o'rnatilgan plagin
 * o'tishlari (AEJuice, HitFilm, ...). Har bir amal tekshiriladi; bajarilmasa
 * o'tkazib yuboriladi - montaj buzilmaydi. Hisobot <xml>.fxlog.txt ga yoziladi. */

function sama_readText(path) {
    var f = new File(path);
    if (!f.exists) return null;
    f.encoding = "UTF-8";
    if (!f.open("r")) return null;
    var t = f.read();
    f.close();
    return t;
}

function sama_writeText(path, text) {
    try {
        var f = new File(path);
        f.encoding = "UTF-8";
        if (f.open("w")) { f.write(text); f.close(); }
    } catch (e) { }
}

function sama_toList(x) {
    var out = [], i;
    if (!x) return out;
    if (typeof x === "string") {
        var parts = x.split(/[\n;,]/);
        for (i = 0; i < parts.length; i++) if (parts[i].replace(/\s+/g, "")) out.push(parts[i].replace(/^\s+|\s+$/g, ""));
        return out;
    }
    if (x.length !== undefined) {
        for (i = 0; i < x.length; i++) out.push(String(x[i]));
        return out;
    }
    for (var k in x) out.push(String(x[k]));
    return out;
}

function sama_qeList(kind) {
    var r = null;
    try { r = kind === "t" ? qe.project.getVideoTransitionList() : qe.project.getVideoEffectList(); } catch (e) { }
    if (!r) { try { r = kind === "t" ? qe.project.getVideoTransitionList(0) : qe.project.getVideoEffectList(0); } catch (e2) { } }
    return sama_toList(r);
}

function sama_pickTransition(list, group, groups, used, log) {
    var g = groups[group];
    if (!g) return null;
    for (var k = 0; k < g.keys.length; k++) {
        var key = g.keys[k].toLowerCase(), found = [];
        for (var i = 0; i < list.length; i++) if (list[i].toLowerCase().indexOf(key) >= 0) found.push(list[i]);
        if (found.length) {
            var n = used[group] || 0;
            used[group] = n + 1;
            return found[n % found.length];          // har safar boshqasi - bir xil bo'lib qolmasin
        }
    }
    if (!used["!" + group]) { log.push("! '" + group + "' guruhidagi plagin o'tishi topilmadi, o'rniga: " + g.fallback); used["!" + group] = 1; }
    return g.fallback;
}

function sama_tc(frames, fps, sep) {
    var fr = Math.max(1, Math.round(frames)), r = Math.max(1, Math.round(fps));
    var s = Math.floor(fr / r), f = fr % r;
    function p2(n) { return n < 10 ? "0" + n : String(n); }
    return "00" + sep + "00" + sep + p2(s) + sep + p2(f);
}

function sama_qeClips(qtrack) {
    var arr = [];
    for (var i = 0; i < qtrack.numItems; i++) {
        var it = qtrack.getItemAt(i);
        if (it && it.type !== "Empty") arr.push(it);
    }
    return arr;
}

function sama_speedOf(ti) {
    try { return Number(ti.getSpeed()); } catch (e) { return NaN; }
}

function sama_setSpeed(qi, ti, sp, log, idx) {
    var origEnd = ti.end.ticks, origStart = ti.start.ticks;
    var tries = [
        function () { qi.setSpeed(sp * 100, "", false, false, false); },
        function () { qi.setSpeed(sp, "", false, false, false); },
        function () { qi.setSpeed(sp * 100); },
        function () { qi.setSpeed(sp); }
    ];
    var undo = [
        function () { qi.setSpeed(100, "", false, false, false); },
        function () { qi.setSpeed(1, "", false, false, false); },
        function () { qi.setSpeed(100); },
        function () { qi.setSpeed(1); }
    ];
    var ok = false;
    for (var k = 0; k < tries.length && !ok; k++) {
        try { tries[k](); } catch (e) { continue; }
        var got = sama_speedOf(ti);
        if (isNaN(got)) { log.push("  " + idx + ": tezlik tekshirib bo'lmadi (getSpeed yo'q)"); ok = true; break; }
        if (Math.abs(got - sp) < 0.03 || Math.abs(got - sp * 100) < 3) { ok = true; break; }
        try { undo[k](); } catch (e3) { }
    }
    if (!ok) { log.push("  " + idx + ": tezlik qo'yilmadi"); return false; }
    // kadr joyi (bit) o'zgarmasin: boshi va oxiri avvalgidek
    try {
        if (ti.end.ticks !== origEnd) { var t = new Time(); t.ticks = origEnd; ti.end = t; }
        if (ti.start.ticks !== origStart) { var t2 = new Time(); t2.ticks = origStart; ti.start = t2; }
    } catch (e4) { log.push("  " + idx + ": kadr uzunligini tiklab bo'lmadi"); }
    return true;
}

function sama_findComp(ti, names) {
    for (var i = 0; i < ti.components.numItems; i++) {
        var c = ti.components[i];
        for (var k = 0; k < names.length; k++) if (c.displayName === names[k] || c.matchName === names[k]) return c;
    }
    return null;
}

function sama_findProp(comp, names) {
    for (var i = 0; i < comp.properties.numItems; i++) {
        var p = comp.properties[i];
        for (var k = 0; k < names.length; k++) if (p.displayName === names[k]) return p;
    }
    return null;
}

function sama_keyCount(p) {
    try { var k = p.getKeys(); return k ? k.length : 0; } catch (e) { return 0; }
}

function sama_timeVariants(sec) {
    var t = new Time();
    t.seconds = sec;
    return [t, sec, t.ticks];
}

function sama_keyTimes(p) {
    var out = [], k;
    try { k = p.getKeys(); } catch (e) { return out; }
    if (!k) return out;
    for (var i = 0; i < k.length; i++) {
        var x = k[i];
        out.push(typeof x === "number" ? x : (x && x.seconds !== undefined ? Number(x.seconds) : Number(x)));
    }
    return out;
}

function sama_valAt(p, sec) {
    var vs = sama_timeVariants(sec);
    for (var i = 0; i < vs.length; i++) {
        try { var v = Number(p.getValueAtKey(vs[i])); if (!isNaN(v)) return v; } catch (e) { }
    }
    return NaN;
}

/* Zoom: Motion > Scale kalit kadrlari. XML dan kelgan kalitlar to'g'ri joyda bo'lsa - tegilmaydi.
 * Har bir kalit qo'yilgandan keyin qiymati o'qib tekshiriladi. */
function sama_zoom(ti, keys, speed, diag) {
    var motion = sama_findComp(ti, ["Motion", "AE.ADBE Motion"]);
    if (!motion) { diag.push("Motion topilmadi"); return "no"; }
    var scale = sama_findProp(motion, ["Scale", "AE.ADBE Scale"]) || motion.properties[1];
    if (!scale) { diag.push("Scale topilmadi"); return "no"; }
    var inS = ti.inPoint.seconds, outS = ti.outPoint.seconds, i;
    // 1) XML import qilgan kalitlar: klip ichida va qiymatlari har xil bo'lsa - tayyor
    var have = sama_keyTimes(scale);
    if (have.length >= 2) {
        var inside = 0, lo = 1e9, hi = -1e9;
        for (i = 0; i < have.length; i++) {
            if (have[i] >= inS - 0.05 && have[i] <= outS + 0.05) inside++;
            var v0 = sama_valAt(scale, have[i]);
            if (!isNaN(v0)) { lo = Math.min(lo, v0); hi = Math.max(hi, v0); }
        }
        if (inside >= 2 && hi - lo > 1) return "xml";
        diag.push("XML kalitlari noto'g'ri joyda (" + inside + "/" + have.length + ") - qayta qo'yildi");
    }
    try { scale.setTimeVarying(false); } catch (e0) { }       // eski/noto'g'ri kalitlarni tozalash
    try { scale.setTimeVarying(true); } catch (e1) { diag.push("setTimeVarying: " + e1); }
    var good = 0;
    for (i = 0; i < keys.length; i++) {
        var sec = Math.min(outS - 0.01, inS + keys[i][0] * speed), v = keys[i][1];
        var vs = sama_timeVariants(sec), placed = false;
        for (var k = 0; k < vs.length && !placed; k++) {
            var n0 = sama_keyTimes(scale).length;
            try { scale.addKey(vs[k]); } catch (e2) { }
            if (sama_keyTimes(scale).length === n0 && n0 > i) { }   // shu joyda allaqachon kalit bor
            try { scale.setValueAtKey(vs[k], v, true); } catch (e3) { }
            var got = sama_valAt(scale, sec);
            if (!isNaN(got) && Math.abs(got - v) < 0.5) placed = true;
        }
        if (placed) {
            good++;
            for (var q = 0; q < vs.length; q++) { try { scale.setInterpolationTypeAtKey(vs[q], 5, true); break; } catch (e4) { } }
        }
    }
    if (good >= 2) return "key";
    diag.push("kalit kadr qo'yilmadi (" + good + "/" + keys.length + ")");
    try { scale.setTimeVarying(false); } catch (e6) { }
    var mx = 100;
    for (i = 0; i < keys.length; i++) mx = Math.max(mx, keys[i][1]);
    var want = 100 + (mx - 100) * 0.5;
    try { scale.setValue(want, true); } catch (e7) { }
    var now = NaN;
    try { now = Number(scale.getValue()); } catch (e8) { }
    return Math.abs(now - want) < 0.5 ? "static" : "no";
}

/* Effekt qo'shish (QE) va xususiyatlarini nomi bo'yicha o'rnatish; har biri tekshiriladi. */
function sama_addEffect(qi, ti, name, props, st) {
    var eff = null;
    try { eff = qe.project.getVideoEffectByName(name); } catch (e) { }
    if (!eff) { st.miss[name] = 1; return false; }
    var n0 = ti.components.numItems;
    try { qi.addVideoEffect(eff); } catch (e2) { st.err[name] = String(e2); return false; }
    if (ti.components.numItems <= n0) { st.err[name] = "qo'shilmadi"; return false; }
    if (!props) return true;
    var comp = ti.components[ti.components.numItems - 1], set = {};
    for (var i = 0; i < comp.properties.numItems; i++) {
        var p = comp.properties[i], dn = p.displayName;
        if (props.hasOwnProperty(dn) && !set[dn]) {
            set[dn] = 1;
            try { p.setValue(props[dn], true); } catch (e3) { }
            var got = NaN;
            try { got = Number(p.getValue()); } catch (e4) { }
            if (isNaN(got) || Math.abs(got - props[dn]) > 0.01 * Math.max(1, Math.abs(props[dn]))) st.badProp[name + "/" + dn] = 1;
        }
    }
    for (var k in props) if (props.hasOwnProperty(k) && !set[k]) st.badProp[name + "/" + k + " (yo'q)"] = 1;
    return true;
}

function sama_pickEffect(list, keys) {
    for (var k = 0; k < keys.length; k++) {
        var key = keys[k].toLowerCase();
        for (var i = 0; i < list.length; i++) if (list[i].toLowerCase().indexOf(key) >= 0) return list[i];
    }
    return null;
}

function sama_where(w, c, i) {
    if (w === "all") return true;
    if (w === "intro") return i === 0;
    if (w === "hit") return !!c.hit;
    if (w === "low") return c.level === "low" || c.level === "intro";
    if (w === "high") return c.level === "high";
    return false;
}

function sama_keys(o) {
    var a = [];
    for (var k in o) if (o.hasOwnProperty(k)) a.push(k);
    return a;
}

function sama_addTransition(qtrack, qi, name, frames, fps) {
    var tr = null;
    try { tr = qe.project.getVideoTransitionByName(name); } catch (e) { }
    if (!tr) return false;
    var n0 = qtrack.numTransitions, seps = [":", ";"];
    for (var s = 0; s < seps.length; s++) {
        var dur = sama_tc(frames, fps, seps[s]), zero = sama_tc(0, fps, seps[s]).replace(/01$/, "00");
        try { qi.addTransition(tr, true, dur, zero, 0.5, false, true); } catch (e1) { }
        if (qtrack.numTransitions > n0) return true;
    }
    try { qi.addTransition(tr, true); } catch (e2) { }
    return qtrack.numTransitions > n0;
}

function sama_trailerFx(fxPath, seqName, seqId) {
    var log = [], done = { speed: 0, zoom: 0, look: 0, trans: 0, extra: 0 }, failed = 0;
    try {
        var text = sama_readText(fxPath);
        if (!text) return sama_err("Effektlar fayli topilmadi: " + fxPath);
        var fx = eval("(" + text + ")");
        var seq = (seqId ? sama_findById(seqId) : null) || (seqName ? sama_findSequence(seqName, 0) : app.project.activeSequence);
        if (!seq || seq.videoTracks[0].clips.numItems !== fx.clips.length) {
            // nomi bir xil, kadrlari soni mos keladigan eng yangi sequence
            var all = app.project.sequences;
            for (var q = all.numSequences - 1; q >= 0; q--) {
                if ((all[q].name === fx.sequence || all[q].name === seqName) &&
                    all[q].videoTracks[0].clips.numItems === fx.clips.length) { seq = all[q]; break; }
            }
        }
        if (!seq) return sama_err("Treyler sequence'i topilmadi");
        app.project.openSequence(seq.sequenceID);
        app.enableQE();
        var qseq = qe.project.getActiveSequence();
        if (!qseq) return sama_err("QE: faol sequence yo'q");
        var qtrack = qseq.getVideoTrackAt(0), track = seq.videoTracks[0];
        var qitems = sama_qeClips(qtrack), n = track.clips.numItems;
        log.push("Stil: " + fx.styleName + ", kadrlar: " + n + " (QE: " + qitems.length + ", reja: " + fx.clips.length + ")");
        if (qitems.length !== n || n !== fx.clips.length) {
            log.push("! kadrlar soni mos emas - effektlar qo'llanmadi");
            sama_writeText(fxPath.replace(/\.fx\.json$/, ".fxlog.txt"), log.join("\n"));
            return sama_err("Treyler kadrlari soni mos emas (" + n + " / " + fx.clips.length + ")");
        }
        var missing = {}, used = {}, i, c;
        var tlist = sama_qeList("t");
        log.push("O'rnatilgan o'tishlar: " + tlist.length);

        // 1) tezlik
        for (i = 0; i < n; i++) {
            c = fx.clips[i];
            if (c.speed && c.speed < 0.999) {
                if (sama_setSpeed(qitems[i], track.clips[i], c.speed, log, i + 1)) done.speed++; else failed++;
            }
        }
        qitems = sama_qeClips(qtrack);          // tezlikdan keyin QE ro'yxatini yangilash
        // 2) zoom
        var zdiag = [], zk = { key: 0, xml: 0, "static": 0, no: 0 };
        for (i = 0; i < n; i++) {
            c = fx.clips[i];
            if (c.zoom && c.zoom.length >= 2) {
                var z = sama_zoom(track.clips[i], c.zoom, c.speed || 1, zdiag);
                zk[z]++;
                if (z === "no") failed++; else done.zoom++;
            }
        }
        log.push("Zoom: kalit kadr " + zk.key + ", XML dan " + zk.xml + ", statik " + zk["static"] + ", bo'lmadi " + zk.no +
                 (zdiag.length ? " - " + zdiag.slice(0, 3).join("; ") : ""));
        // 3) rang, letterbox, plyonka, glitch va Effects panelidan qo'shimcha effektlar
        var est = { miss: {}, err: {}, badProp: {} };
        var elist = sama_qeList("e");
        log.push("O'rnatilgan effektlar: " + elist.length);
        var hasLook = sama_keys(fx.look).length > 0;
        for (i = 0; i < n; i++) if (fx.clips[i].look) hasLook = true;
        var extra = [];
        for (var x = 0; x < (fx.effects || []).length; x++) {
            var en = sama_pickEffect(elist, fx.effects[x].keys);
            if (en) { extra.push({ name: en, where: fx.effects[x].where }); log.push("  effekt: " + en + " (" + fx.effects[x].where + ")"); }
            else log.push("! effekt topilmadi: " + fx.effects[x].keys.join(" / "));
        }
        var grainFx = fx.grain > 0 ? (sama_pickEffect(elist, ["Noise"]) || "Noise") : null;
        for (i = 0; i < n; i++) {
            c = fx.clips[i];
            var qi = qitems[i], ti = track.clips[i];
            var lk = c.look || fx.look;
            if (hasLook && sama_keys(lk).length) { if (sama_addEffect(qi, ti, "Lumetri Color", lk, est)) done.look++; else failed++; }
            if (c.strip !== null && c.strip !== undefined) {      // qora fonda tor vertikal chiziq
                var w = 12, l = Math.max(0, c.strip * 100 - w), r = Math.max(0, 100 - (c.strip * 100 + w));
                if (sama_addEffect(qi, ti, "Crop", { "Left": l, "Right": r }, est)) done.extra++; else failed++;
            }
            if (fx.letterbox) { if (sama_addEffect(qi, ti, "Crop", { "Top": 12.8, "Bottom": 12.8 }, est)) done.extra++; else failed++; }
            if (grainFx) { if (sama_addEffect(qi, ti, grainFx, { "Amount of Noise": fx.grain }, est)) done.extra++; else failed++; }
            if (c.glitch) { if (sama_addEffect(qi, ti, "VR Digital Glitch", null, est)) done.extra++; }
            for (x = 0; x < extra.length; x++) {
                if (sama_where(extra[x].where, c, i)) { if (sama_addEffect(qi, ti, extra[x].name, null, est)) done.extra++; else failed++; }
            }
        }
        if (sama_keys(est.miss).length) log.push("! topilmagan effektlar: " + sama_keys(est.miss).join(", "));
        if (sama_keys(est.err).length) log.push("! qo'shilmagan effektlar: " + sama_keys(est.err).join(", "));
        if (sama_keys(est.badProp).length) log.push("! sozlanmagan xususiyatlar: " + sama_keys(est.badProp).slice(0, 8).join(", "));
        // 4) plagin o'tishlari (kadr boshida)
        for (i = 1; i < n; i++) {
            c = fx.clips[i];
            if (!c.trans) continue;
            var name = sama_pickTransition(tlist, c.trans.group, fx.groups, used, log);
            if (name && sama_addTransition(qtrack, qitems[i], name, c.trans.frames, fx.fps)) {
                done.trans++;
                if (!used["@" + name]) { log.push("  o'tish: " + name); used["@" + name] = 1; }
            } else {
                failed++;
                if (!used["!tr"]) { log.push("! o'tish qo'yilmadi: " + name); used["!tr"] = 1; }
            }
        }
        log.push("Bajarildi: tezlik " + done.speed + ", zoom " + done.zoom + ", rang " + done.look +
                 ", o'tish " + done.trans + ", boshqa " + done.extra + "; bajarilmadi: " + failed);
        sama_writeText(fxPath.replace(/\.fx\.json$/, ".fxlog.txt"), log.join("\n"));
        return '{"ok":true,"speed":' + done.speed + ',"zoom":' + done.zoom + ',"look":' + done.look +
               ',"trans":' + done.trans + ',"extra":' + done.extra + ',"failed":' + failed +
               ',"log":' + sama_q(log.join(" | ")) + '}';
    } catch (e) {
        log.push("XATO: " + e.toString() + (e.line ? " (qator " + e.line + ")" : ""));
        sama_writeText(fxPath.replace(/\.fx\.json$/, ".fxlog.txt"), log.join("\n"));
        return sama_err("Effektlar: " + e.toString());
    }
}
