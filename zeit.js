'use strict';
/*
 * Gesicherte Uhrzeit für alles, was nach einer Frist löscht: Discord nennt in jeder Antwort die Zeit (Kopfzeile „Date“, über TLS).
 * Gemerkt wird sie zusammen mit der monotonen Uhr des Prozesses – ein Sprung oder eine falsche Einstellung der Systemuhr ändert nichts.
 * now() → Millisekunden oder null, solange es noch keine Antwort gab (dann wird nichts gelöscht).
 */
function createClock(mono = () => performance.now()) {
    let base = null;
    return {
        note(header) { const t = Date.parse(String(header || '')); if (Number.isFinite(t) && t > 1.7e12) base = t - mono(); },
        now: () => (base === null ? null : Math.round(base + mono())),
    };
}
module.exports = { createClock };
