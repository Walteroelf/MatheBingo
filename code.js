'use strict';

// Spielcode aus 4 Buchstaben und die Entscheidungen beim Verbinden.
// Nur reine Funktionen, ohne Bildschirm und ohne Netz. Getestet in tests/test.html.

// Ohne I, O, L, Q, Z: Die sehen anderen Zeichen zu ähnlich oder werden verwechselt.
const CODE_LETTERS = 'ABCDEFGHJKMNPRSTUVWXY';
const CODE_STALE_MS = 12 * 3600 * 1000;   // älter: ein vergessenes Spiel, der Code gilt als frei
const PRESENCE_MS = 70000;                // so lange zählt ein Gerät nach seiner letzten Meldung mit
const LEGACY_CODE_RE = /^[a-z0-9]{6,20}$/; // alte Codes (10 Zeichen) von Geräten vor dieser Version

function randomLetters(n) {
  const out = [];
  const limit = 256 - (256 % CODE_LETTERS.length);   // ohne Schieflage in der Verteilung
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < limit && out.length < n) out.push(CODE_LETTERS[b % CODE_LETTERS.length]);
    }
  }
  return out.join('');
}

// Neuer Code, der nicht in der Liste `exclude` (Array oder Set) steht
function newCode(exclude = []) {
  const bad = new Set(exclude);
  let c;
  do { c = randomLetters(4); } while (bad.has(c));
  return c;
}

// Eingabe aufräumen: Großbuchstaben, nur erlaubte Buchstaben, höchstens 4
function normalizeCode(text) {
  return String(text ?? '').toUpperCase().split('').filter((ch) => CODE_LETTERS.includes(ch)).join('').slice(0, 4);
}

const isGameCode = (c) => typeof c === 'string' && c.length === 4 && [...c].every((ch) => CODE_LETTERS.includes(ch));

// Aus abgetipptem Text oder einem Link den Code lesen → { code, server, legacy? } oder null
function codeFromText(text, base = 'https://beispiel.invalid/') {
  const t = String(text ?? '').trim();
  if (t.includes('spiel=')) {
    let p;
    try { p = new URL(t, base).searchParams; } catch { return null; }
    const raw = p.get('spiel') || '';
    const server = /^[0-9]$/.test(p.get('server') || '') ? Number(p.get('server')) : 0;
    const up = raw.toUpperCase();
    if (isGameCode(up)) return { code: up, server };
    if (LEGACY_CODE_RE.test(raw)) return { code: raw, server, legacy: true };
    return null;
  }
  const compact = t.replace(/[\s-]+/g, '').toUpperCase();
  return isGameCode(compact) ? { code: compact, server: 0 } : null;
}

// ---------- Alte Stände ----------

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

// Wann war in diesem gemerkten Stand zuletzt etwas los?
function lastActivity(msg) {
  if (!msg || typeof msg !== 'object') return 0;
  const times = [msg.at, msg.genTs, msg.gameTs, ...(Array.isArray(msg.drawn) ? msg.drawn.map((t) => t && t.ts) : [])];
  return Math.max(0, ...times.filter(isNum));
}

const isStale = (msg, now) => lastActivity(msg) < now - CODE_STALE_MS;

// ---------- Entscheidung nach dem Warten auf den gemerkten Stand ----------
// mode 'create': Wir haben einen Code ausgesucht. Liegt dort schon ein frischer Stand, ist er vergeben.
// mode 'join': Jemand hat einen Code eingegeben. Liegt dort kein frischer Stand, gibt es das Spiel nicht
//   (oder es liegt auf dem anderen Server).
function probeOutcome(mode, found, canTryOtherServer) {
  if (mode === 'create') return found ? 'neuer-code' : 'frei';
  if (found) return 'gefunden';
  return canTryOtherServer ? 'anderer-server' : 'unbekannt';
}

// ---------- Geräte zählen ----------
// seen: Gerät → Zeitpunkt der letzten Meldung. Zählt die frisch gemeldeten anderen Geräte plus dieses.
function countDevices(seen, now, me = '') {
  return 1 + Object.entries(seen).filter(([id, t]) => id !== me && isNum(t) && now - t < PRESENCE_MS).length;
}

// ---------- Datenschutz ----------
// Nur diese Felder gehen über die Verbindung: keine Namen, kein Freitext, keine Gerätedaten.
const KNOWN_FIELDS = ['gen', 'genTs', 'game', 'gameTs', 'drawn', 'pending', 'show', 'showList', 'by', 'at'];
function knownFields(msg) {
  return Object.fromEntries(Object.entries(msg).filter(([k]) => KNOWN_FIELDS.includes(k)));
}
