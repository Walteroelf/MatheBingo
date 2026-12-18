'use strict';

// Gemeinsame Grundlage für den Würfel (index.html) und die Ausdrucke (druck.html)

const STORE = 'mathebingo-v2';
const ALL_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CORE_ROWS = [1, 2, 5, 10];

const DEFAULTS = {
  mode: 'plusminus',
  max: 20, crossing: true,
  small: false,          // kleines 1+1: beide Zahlen höchstens 10 (wie das Scratch-1+1-Bingo)
  rows: CORE_ROWS, squares: true,
  excluded: [],          // aus dem Topf genommene Ergebnisse
  unique: 'result',      // was pro Runde nur einmal kommt: 'result' (Bingo) oder 'task' (Ergebnisse dürfen mehrfach kommen)
  color: 'blau',          // Farbe dieses iPads: gewürfelte Aufgaben erscheinen darin, auch auf der Tafel
  speech: true, volume: 1,
  dotsShow: 'tap', resultShow: 'tap',   // Punktebild und Ergebnis für das ganze Spiel: off, tap (Knopf und Fenster), always
  sound: 'trommel', fxConfetti: true,
  trigger: 'tap',          // Würfeln mit: tap (Antippen), switch (Taster), both
  switchKey: 'Space',      // Taster sendet: Space, Enter, mouse oder angelernter Tastencode
  canRoll: true,           // Würfeln erlaubt: aus = dieses Gerät zeigt nur an (z. B. die Tafel)
  keepAwake: true,         // Bildschirm anlassen (kein Ruhezustand), damit auch der Ton nicht einschläft
  weiter: true,            // „Weiter“-Knopf nach jeder Aufgabe
  lockSec: 5,              // Sperrzeit ohne „Weiter“
  settingsTab: 'spiel',   // zuletzt geöffneter Reiter in den Einstellungen
};

// Farben der iPads aus der Olympia-72-Palette (siehe design.css und DESIGN.md).
// Auf allen sechs steht die Aufgabe in Dunkelblau (mindestens 4,7 : 1).
// Die Schlüssel bleiben die alten, damit iPads mit älterem Stand sich weiter verstehen
// und gespeicherte Einstellungen gültig bleiben: lila ist jetzt Gelb, tuerkis Hellgrün, pink Silber.
const COLORS = {
  blau:    { hex: '#4DB2E6', name: 'Hellblau' },
  gruen:   { hex: '#46A84A', name: 'Grün' },
  orange:  { hex: '#F39200', name: 'Orange' },
  lila:    { hex: '#FFD100', name: 'Gelb' },
  tuerkis: { hex: '#A6D27A', name: 'Hellgrün' },
  pink:    { hex: '#B9C1C8', name: 'Silber' },
};
const colorOf = (t) => (COLORS[t && t.c] || COLORS.blau).hex;

const PRESETS = [
  { name: 'Plus bis 10', ex: '3 + 4', s: { mode: 'plus', max: 10, crossing: true, small: false } },
  { name: 'Minus bis 10', ex: '9 − 6', s: { mode: 'minus', max: 10, crossing: true, small: false } },
  { name: 'Plus & Minus bis 10', ex: '7 − 2', s: { mode: 'plusminus', max: 10, crossing: true, small: false } },
  { name: 'Kleines 1+1', ex: '8 + 7', s: { mode: 'plus', max: 20, crossing: true, small: true } },
  { name: 'Kleines 1+1 mit Minus', ex: '15 − 7', s: { mode: 'plusminus', max: 20, crossing: true, small: true } },
  { name: 'Plus & Minus bis 20 ohne Zehnerübergang', ex: '13 + 4', s: { mode: 'plusminus', max: 20, crossing: false, small: false } },
  { name: 'Plus & Minus bis 20', ex: '17 − 9', s: { mode: 'plusminus', max: 20, crossing: true, small: false } },
  { name: 'Plus & Minus bis 30', ex: '26 + 8', s: { mode: 'plusminus', max: 30, crossing: true, small: false } },
  { name: '1×1 Kernaufgaben', ex: '5 · 4', s: { mode: 'mal', rows: CORE_ROWS, squares: true } },
  { name: 'Ganzes 1×1', ex: '7 · 8', s: { mode: 'mal', rows: ALL_ROWS, squares: false } },
  { name: 'Geteilt Kernaufgaben', ex: '20 : 4', s: { mode: 'geteilt', rows: CORE_ROWS, squares: true } },
];

const OPS = {
  '+': { sym: '+', word: 'plus' },
  '-': { sym: '−', word: 'minus' },
  '*': { sym: '·', word: 'mal' },
  '/': { sym: ':', word: 'geteilt durch' },
};
const MODES = {
  plus: ['+'], minus: ['-'], plusminus: ['+', '-'],
  mal: ['*'], geteilt: ['/'], malgeteilt: ['*', '/'],
};
const MODE_NAMES = {
  plus: 'Plus', minus: 'Minus', plusminus: 'Plus und Minus',
  mal: 'Mal', geteilt: 'Geteilt', malgeteilt: 'Mal und Geteilt',
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (t) => `${t.a} ${OPS[t.op].sym} ${t.b}`;
const taskKey = (t) => `${t.a}${t.op}${t.b}`;
const hasAddSub = (s) => MODES[s.mode].some((op) => op === '+' || op === '-');
const hasMulDiv = (s) => MODES[s.mode].some((op) => op === '*' || op === '/');

// ---------- Speicher ----------

// Ältere Geräte: „Aus“ war früher oft nur der Standard. Einmalig „Auf Knopf“, damit die Knöpfe da sind.
function migrateShow(old = {}) {
  return {
    dotsShow: old.dotsShow === 'always' ? 'always' : 'tap',
    resultShow: old.resultShow === 'always' ? 'always' : 'tap',
  };
}

function loadStore() {
  let data = {};
  try { data = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { /* leer */ }
  const settings = { ...DEFAULTS, ...(data.settings || {}) };
  // frühere Einstellung „Trommelwirbel aus“ übernehmen
  if (data.settings && data.settings.fxDrum === false && !data.settings.sound) settings.sound = 'aus';
  delete settings.fxDrum;
  // frühere Schalter „Punktebild“ und „Ergebnis-Knopf“ übernehmen
  const old = data.settings || {};
  if (!old.dotsShow && typeof old.dots === 'boolean') settings.dotsShow = old.dots ? 'always' : 'off';
  if (!old.resultShow && typeof old.resultBtn === 'boolean') settings.resultShow = old.resultBtn ? 'tap' : 'off';
  // Tafel-Fernbedienung ist jetzt standardmäßig an: einmalig auch bei Geräten, die sie noch aus haben
  if (!old.tafelMig) settings.tafelRemote = true;
  settings.tafelMig = true;
  // Punktebild/Ergebnis gelten jetzt für das ganze Spiel: früheres „Aus“ wird einmalig „Auf Knopf“.
  // Ein Gerät, das bisher die „Tafel-Ansicht“ zeigte, zeigt jetzt nur an („Würfeln erlaubt“ aus).
  if (!old.viewV2) {
    Object.assign(settings, migrateShow(old));
    if (data.net && data.net.boardMode) settings.canRoll = false;
  }
  settings.viewV2 = true;
  delete settings.tafelRemote;
  delete settings.tafelMig;
  delete settings.dots;
  delete settings.resultBtn;
  if (!COLORS[settings.color]) settings.color = DEFAULTS.color;
  if (settings.unique !== 'task') settings.unique = 'result';
  // Ältere Spielstände haben noch keine Zeitstempel: Reihenfolge beibehalten
  const history = (data.history || []).map((t, i) => ({ ts: i + 1, by: '', ...t }));
  return {
    settings,
    history,
    net: { code: '', lastCode: '', server: 0, gen: '', genTs: 0, gameTs: 0, ...(data.net || {}) },
  };
}

// Einstellungen, die bei mehreren verbundenen iPads für alle gelten
const GAME_KEYS = ['mode', 'max', 'crossing', 'small', 'rows', 'squares', 'excluded', 'unique', 'dotsShow', 'resultShow'];
const gameOf = (s) => Object.fromEntries(GAME_KEYS.map((k) => [k, s[k]]));

function randomId(n) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => abc[b % abc.length]).join('');
}

function saveStore(data) {
  try { localStorage.setItem(STORE, JSON.stringify(data)); } catch (e) { /* privates Fenster o. Ä. */ }
}

// ---------- Aufgaben und Topf ----------

// Zehnerübergang: der Zehner ändert sich, ohne genau auf einem Zehner zu landen bzw. zu starten
function crosses(a, b, op) {
  const r = op === '+' ? a + b : a - b;
  if (Math.floor(a / 10) === Math.floor(r / 10)) return false;
  return op === '+' ? r % 10 !== 0 : a % 10 !== 0;
}

// Alle Aufgaben zur Einstellung. Plus und Minus beginnen bei 0, das Einmaleins bei 1.
// Kleines 1+1: beide Zahlen höchstens 10 (7 + 8), Minus als Umkehrung davon (15 − 7: abgezogene Zahl
// und Ergebnis höchstens 10).
// results: alle möglichen Ergebnisse; topf: die davon, die gerade im Topf liegen.
// Ist die 0 aus dem Topf genommen, fallen auch Aufgaben wie 3 + 0 weg.
function buildPool(s) {
  const all = new Map();
  const add = (a, op, b, r) => all.set(`${a}${op}${b}`, { a, op, b, r, key: `${a}${op}${b}` });
  const ops = MODES[s.mode];

  const lim = s.small ? 10 : Infinity;
  if (ops.includes('+')) {
    for (let a = 0; a <= Math.min(s.max, lim); a++)
      for (let b = 0; a + b <= s.max && b <= lim; b++)
        if (s.crossing || !crosses(a, b, '+')) add(a, '+', b, a + b);
  }
  if (ops.includes('-')) {
    for (let a = 0; a <= s.max; a++)
      for (let b = 0; b <= a && b <= lim; b++)
        if (a - b <= lim && (s.crossing || !crosses(a, b, '-'))) add(a, '-', b, a - b);
  }

  const pairs = [];
  for (const r of s.rows) for (let k = 1; k <= 10; k++) pairs.push([r, k], [k, r]);
  if (s.squares) for (let n = 1; n <= 10; n++) pairs.push([n, n]);
  if (ops.includes('*')) for (const [x, y] of pairs) add(x, '*', y, x * y);
  if (ops.includes('/')) for (const [x, y] of pairs) add(x * y, '/', x, y);

  const list = [...all.values()];
  const results = [...new Set(list.map((t) => t.r))].sort((a, b) => a - b);

  const ex = new Set(s.excluded);
  const noZero = ex.has(0);
  const byResult = new Map();
  for (const t of list) {
    if (ex.has(t.r) || (noZero && (t.a === 0 || t.b === 0))) continue;
    if (!byResult.has(t.r)) byResult.set(t.r, []);
    byResult.get(t.r).push(t);
  }
  const topf = results.filter((r) => byResult.has(r));
  return { results, topf, byResult, tasks: [...byResult.values()].flat() };
}

function describe(s) {
  const parts = [MODE_NAMES[s.mode]];
  if (hasAddSub(s)) {
    parts[0] += s.small && s.max >= 20 ? ' im kleinen 1+1' : ` bis ${s.max}`;
    if (s.small && s.max < 20) parts.push('Zahlen bis 10');
    if (!s.crossing) parts.push('ohne Zehnerübergang');
  }
  if (hasMulDiv(s)) {
    const rows = s.rows.length === 10 ? 'alle Reihen'
      : s.rows.length ? `Reihen ${s.rows.join(', ')}` : 'keine Reihe';
    parts.push(rows + (s.squares ? ' + Quadrataufgaben' : ''));
  }
  return parts.join(' · ');
}
