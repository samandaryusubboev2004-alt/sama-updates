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

function sama_zoom(ti, keys, speed) {
    var motion = sama_findComp(ti, ["Motion", "AE.ADBE Motion"]);
    if (!motion) return "no";
    var scale = sama_findProp(motion, ["Scale"]);
    if (!scale) scale = motion.properties[1];
    if (!scale) return "no";
    var base = ti.inPoint.seconds, i;
    try { scale.setTimeVarying(true); } catch (e) { }
    for (i = 0; i < keys.length; i++) {
        var sec = base + keys[i][0] * speed, v = keys[i][1];
        var before = sama_keyCount(scale);
        try { scale.addKey(sec); } catch (e1) { }
        if (sama_keyCount(scale) === before) {
            try { var t = new Time(); t.seconds = sec; scale.addKey(t); } catch (e2) { }
        }
        try { scale.setValueAtKey(sec, v, true); } catch (e3) {
            try { var t3 = new Time(); t3.seconds = sec; scale.setValueAtKey(t3, v, true); } catch (e4) { }
        }
        try { scale.setInterpolationTypeAtKey(sec, 5, true); } catch (e5) { }
    }
    if (sama_keyCount(scale) >= 2) return "key";
    // kalit kadr qo'yilmasa - hech bo'lmasa o'rtacha yaqinlik (statik)
    try { scale.setTimeVarying(false); } catch (e6) { }
    var mx = 100;
    for (i = 0; i < keys.length; i++) mx = Math.max(mx, keys[i][1]);
    try { scale.setValue(100 + (mx - 100) * 0.5, true); return "static"; } catch (e7) { return "no"; }
}

function sama_addEffect(qi, ti, name, props, log, missing) {
    var eff = null;
    try { eff = qe.project.getVideoEffectByName(name); } catch (e) { }
    if (!eff) { if (!missing[name]) { log.push("! effekt topilmadi: " + name); missing[name] = 1; } return false; }
    var n0 = ti.components.numItems;
    try { qi.addVideoEffect(eff); } catch (e2) { return false; }
    if (ti.components.numItems <= n0) return false;
    if (!props) return true;
    var comp = ti.components[ti.components.numItems - 1], set = {};
    for (var i = 0; i < comp.properties.numItems; i++) {
        var p = comp.properties[i], dn = p.displayName;
        if (props.hasOwnProperty(dn) && !set[dn]) {
            try { p.setValue(props[dn], true); set[dn] = 1; } catch (e3) { }
        }
    }
    return true;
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
        for (i = 0; i < n; i++) {
            c = fx.clips[i];
            if (c.zoom && c.zoom.length >= 2) {
                var z = sama_zoom(track.clips[i], c.zoom, c.speed || 1);
                if (z === "no") failed++; else done.zoom++;
                if (z === "static" && !used["!zoomstatic"]) { log.push("! zoom kalit kadrlari qo'yilmadi - statik yaqinlik qo'yildi"); used["!zoomstatic"] = 1; }
            }
        }
        // 3) rang, letterbox, plyonka, glitch
        var hasLook = false;
        for (var k in fx.look) if (fx.look.hasOwnProperty(k)) hasLook = true;
        for (i = 0; i < n; i++) {
            c = fx.clips[i];
            if (hasLook && sama_addEffect(qitems[i], track.clips[i], "Lumetri Color", fx.look, log, missing)) done.look++;
            if (fx.letterbox && sama_addEffect(qitems[i], track.clips[i], "Crop", { "Top": 12.8, "Bottom": 12.8 }, log, missing)) done.extra++;
            if (fx.grain > 0 && sama_addEffect(qitems[i], track.clips[i], "Noise", { "Amount of Noise": fx.grain }, log, missing)) done.extra++;
            if (c.glitch && sama_addEffect(qitems[i], track.clips[i], "VR Digital Glitch", null, log, missing)) done.extra++;
        }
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
