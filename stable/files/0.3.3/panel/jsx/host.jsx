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

/* XML faylni loyihaga import qilib, ichidagi sequence'ni ochish. */
function sama_import(xmlPath, seqName) {
    try {
        if (!app.project || !app.project.path) return sama_err("Avval Premiere'da loyiha oching yoki yarating");
        var f = new File(xmlPath);
        if (!f.exists) return sama_err("XML topilmadi: " + xmlPath);
        var before = app.project.sequences.numSequences;
        var ok = app.project.importFiles([f.fsName], true, app.project.getInsertionBin(), false);
        if (!ok) return sama_err("Premiere faylni import qilmadi");
        var seq = sama_findSequence(seqName, before);
        if (!seq && app.project.sequences.numSequences > before) {
            seq = app.project.sequences[app.project.sequences.numSequences - 1];
        }
        if (seq) app.project.openSequence(seq.sequenceID);
        return '{"ok":true,"sequence":' + sama_q(seq ? seq.name : seqName) + '}';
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
