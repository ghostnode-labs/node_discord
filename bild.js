'use strict';
/*
 * Bilder aus dem Dashboard (Raumbild, Gruppenfoto, Emotes) prüfen und säubern – nur PNG, WebP und GIF, ohne Pakete.
 * Metadaten werden entfernt (Text, EXIF, XMP, Farbprofile, Kommentare, Anhang hinter dem Bildende); Bilddaten bleiben unverändert.
 * Alles linear und begrenzt: kaputte oder bösartige Dateien werden schnell abgelehnt. Kein JPEG, kein SVG.
 * Geschrieben nach den Formatbeschreibungen (PNG: W3C; WebP: RIFF-Container von Google; GIF89a), eigener Code.
 */
const MAX_PARTS = 5000, MAX_SIDE = 4096;
const bad = m => { throw new Error(m || 'Das Bild ist beschädigt.'); };
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// nur was zum Darstellen nötig ist (mit Animation); alles andere fliegt raus
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
const size = (w, h) => { if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) bad('Das Bild darf höchstens ' + MAX_SIDE + ' Pixel breit und hoch sein.'); };

function png(b) {
    const out = [PNG_SIG];
    let p = 8, n = 0, data = false;
    for (;;) {
        if (++n > MAX_PARTS || p + 12 > b.length) bad();
        const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8), end = p + 12 + len;
        if (len > b.length || end > b.length) bad();
        if (n === 1) { if (type !== 'IHDR' || len !== 13) bad(); size(b.readUInt32BE(p + 8), b.readUInt32BE(p + 12)); }
        if (type === 'IDAT') data = true;
        if (PNG_KEEP.has(type)) out.push(b.subarray(p, end));
        p = end;
        if (type === 'IEND') break;
    }
    if (!data) bad();
    return Buffer.concat(out);
}

/** RIFF-Blöcke zwischen from und to → [Kennung, Anfang, Ende inkl. Füllbyte] */
function riff(b, from, to, count) {
    const out = [];
    let p = from;
    while (p < to) {
        if (++count.n > MAX_PARTS || p + 8 > to) bad();
        const len = b.readUInt32LE(p + 4), end = p + 8 + len;
        if (len > b.length || end > to) bad();
        out.push([b.toString('latin1', p, p + 4), p, end]);
        p = end + (len & 1);
    }
    return out;
}
/** Maße aus den Bilddaten eines VP8-/VP8L-Blocks prüfen */
function dims(type, data) {
    if (type === 'VP8 ' && data.length >= 10) size(data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff);
    if (type === 'VP8L' && data.length >= 5) { const v = data.readUInt32LE(1); size((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1); }
}
const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.write(type, 0, 'latin1'); head.writeUInt32LE(data.length, 4);
    return Buffer.concat(data.length & 1 ? [head, data, Buffer.alloc(1)] : [head, data]);
};
function webp(b) {
    const total = b.readUInt32LE(4) + 8;
    if (total > b.length || total < 20) bad();
    const count = { n: 0 }, out = [];
    let picture = false;
    for (const [type, p, end] of riff(b, 12, total, count)) {
        const data = b.subarray(p + 8, end);
        if (type === 'VP8 ' || type === 'VP8L') { picture = true; dims(type, data); out.push(chunk(type, data)); }
        else if (type === 'VP8X') {
            if (data.length < 10) bad();
            const d = Buffer.from(data.subarray(0, 10)); d[0] &= 0x12;   // nur Transparenz und Animation; ICC, EXIF, XMP abgemeldet
            size(d.readUIntLE(4, 3) + 1, d.readUIntLE(7, 3) + 1); out.push(chunk(type, d));
        } else if (type === 'ALPH' || type === 'ANIM') out.push(chunk(type, data));
        else if (type === 'ANMF') {   // Einzelbild: 16 Byte Kopf, dann Unterblöcke – auch dort nur Bilddaten behalten
            if (data.length < 16) bad();
            size(data.readUIntLE(6, 3) + 1, data.readUIntLE(9, 3) + 1);
            const inner = riff(data, 16, data.length, count).filter(([t]) => t === 'ALPH' || t === 'VP8 ' || t === 'VP8L').map(([t, q, e]) => { const d = data.subarray(q + 8, e); dims(t, d); return chunk(t, d); });
            if (!inner.length) bad();
            picture = true; out.push(chunk(type, Buffer.concat([data.subarray(0, 16), ...inner])));
        }
    }
    if (!picture) bad();
    const body = Buffer.concat(out), head = Buffer.from('RIFF....WEBP', 'latin1');
    head.writeUInt32LE(body.length + 4, 4);
    return Buffer.concat([head, body]);
}

function gif(b) {
    if (b.length < 14) bad();
    size(b.readUInt16LE(6), b.readUInt16LE(8));
    let p = 13 + (b[10] & 0x80 ? 3 * (2 << (b[10] & 7)) : 0), n = 0, images = 0;
    const out = [b.subarray(0, p)];
    if (p > b.length) bad();
    /** Unterblöcke ab q → Stelle hinter dem Abschlussbyte */
    const skip = q => { for (;;) { if (q >= b.length) bad(); const len = b[q]; q += len + 1; if (!len) return q; } };
    for (;;) {
        if (++n > MAX_PARTS * 4 || p >= b.length) bad();
        const tag = b[p];
        if (tag === 0x3b) break;
        if (tag === 0x2c) {
            if (p + 10 > b.length) bad();
            size(b.readUInt16LE(p + 5), b.readUInt16LE(p + 7));
            let q = p + 10 + (b[p + 9] & 0x80 ? 3 * (2 << (b[p + 9] & 7)) : 0) + 1;   // + LZW-Startgröße
            q = skip(q); images++; out.push(b.subarray(p, q)); p = q;
        } else if (tag === 0x21) {
            const label = b[p + 1], q = skip(p + 2);
            // Zeitsteuerung und Wiederholung bleiben; Kommentare, XMP und andere Anwendungsdaten nicht
            if (label === 0xf9 && b[p + 2] === 4) out.push(b.subarray(p, q));
            else if (label === 0xff && b[p + 2] === 11 && b.toString('latin1', p + 3, p + 14) === 'NETSCAPE2.0' && b[p + 14] === 3 && b[p + 18] === 0) out.push(b.subarray(p, q));
            p = q;
        } else bad();
    }
    if (!images) bad();
    out.push(Buffer.from([0x3b]));
    return Buffer.concat(out);
}

/** → { data, type, ext } oder Fehler */
function clean(buf, max) {
    if (!Buffer.isBuffer(buf) || !buf.length) bad('Kein Bild.');
    if (buf.length > max) bad('Das Bild ist zu groß (höchstens ' + Math.round(max / 1024) + ' KB).');
    if (buf.length > 24 && buf.subarray(0, 8).equals(PNG_SIG)) return { data: png(buf), type: 'image/png', ext: 'png' };
    const head = buf.toString('latin1', 0, 12);
    if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return { data: webp(buf), type: 'image/webp', ext: 'webp' };
    if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return { data: gif(buf), type: 'image/gif', ext: 'gif' };
    return bad('Nur PNG, WebP oder GIF (kein JPEG, kein SVG).');
}
/** aus dem Dashboard: Base64 (ohne „data:“-Vorsatz oder mit) */
function fromBase64(text, max) {
    const s = String(text || '').replace(/^data:[a-z/+.-]{1,40};base64,/i, '');
    if (!s || s.length > Math.ceil(max / 3) * 4 + 4) bad(s ? 'Das Bild ist zu groß (höchstens ' + Math.round(max / 1024) + ' KB).' : 'Kein Bild.');
    return clean(Buffer.from(s, 'base64'), max);
}

module.exports = { clean, fromBase64 };
