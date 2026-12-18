'use strict';

// Würfel im Stil des ABC-Bingos; Grundlagen (Topf, Aufgaben, Speicher) stehen in core.js

// Abstände der Würfel-Bilder in ms: erst schnell, dann langsamer
const ROLL_MS = [28, 54, 82, 112, 144, 178, 214, 252, 292, 334, 378, 424];
// Konfetti in den Farben der Olympia-72-Palette (siehe design.css)
const CONFETTI_COLORS = ['#4DB2E6', '#46A84A', '#A6D27A', '#FFD100', '#F39200', '#B9C1C8', '#FFFFFF'];

// Allererster Start auf diesem Gerät: noch nichts gespeichert (vor jedem save() feststellen)
let firstRun = false;
try { firstRun = localStorage.getItem(STORE) === null; } catch (e) { /* privates Fenster: nicht zeigen */ }

const stored = loadStore();
let S = stored.settings;
const state = {
  history: stored.history,   // gewürfelte Aufgaben dieser Runde { a, op, b, r, ts, by }
  current: null,
  rolling: false,
  drawnSort: 'order',
};
const net = stored.net;      // mehrere iPads: Spielcode, Server, Runde (sync.js)
if (!net.gen) { net.gen = randomId(10); net.genTs = Date.now(); }
let pool = buildPool(S);

function save() {
  saveStore({ settings: S, history: state.history, net });
}

// ---------- Auslosen ----------
// „Ergebnisse nur einmal“ (Bingo): jedes Ergebnis im Topf einmal pro Runde.
// „Aufgaben nur einmal“: jede Aufgabe einmal, Ergebnisse dürfen mehrfach kommen.
// In beiden Fällen wird zuerst ein Ergebnis gelost, dann eine Aufgabe dazu. So kommen
// Ergebnisse mit vielen Aufgaben (z. B. 10) nicht viel öfter als solche mit wenigen.

function openTasks(r, used) {
  const tasks = pool.byResult.get(r);
  return S.unique === 'task' ? tasks.filter((t) => !used.has(taskKey(t))) : tasks;
}

function leftInTopf() {
  const used = usedKeys();
  return S.unique === 'task'
    ? pool.topf.filter((r) => openTasks(r, used).length)
    : pool.topf.filter((r) => !used.has(String(r)));
}

// Zähler „x von y“: Ergebnisse bzw. Aufgaben
function doneCount() {
  const seen = new Set(visibleHistory().map(entryKey));
  return S.unique === 'task'
    ? pool.tasks.filter((t) => seen.has(taskKey(t))).length
    : pool.topf.filter((r) => seen.has(String(r))).length;
}
const totalCount = () => (S.unique === 'task' ? pool.tasks.length : pool.topf.length);
const countText = () => `Bereits gewürfelt: ${doneCount()} von ${totalCount()}`;

function draw() {
  if (!pool.topf.length) return null;
  const left = leftInTopf();
  if (!left.length) return { done: true };
  return { t: pick(openTasks(pick(left), usedKeys())) };
}

// ---------- Ton: Stimme, Ersatzstimme, Trommel ----------

// Stimme: Aufnahmen von Jeuwre (Wikimedia Commons, CC BY-SA 4.0), wie beim ABC-Bingo.
// Jede Aufgabe aus drei Wörtern: „sieben“ – „plus“ – „drei“ (audio/7.m4a, plus.m4a, 3.m4a).
const OP_FILE = { '+': 'plus', '-': 'minus', '*': 'mal', '/': 'durch' };
// Pausen nach der ersten Zahl und nach dem Rechenwort; die zweite ist etwas länger, wie ein Komma
const JOIN_GAPS_S = [0.12, 0.2];
const SILENCE = 0.002;   // niedrig, damit leise Anfangslaute (f, s) erhalten bleiben
const clipCache = new Map();

// Hörbaren Teil bestimmen. Schneidet auch die Stille ab, die das m4a-Format am Anfang
// einfügt – sonst entsteht an der Nahtstelle ein kleines Stocken.
function audible(buf) {
  const d = buf.getChannelData(0);
  let a = 0;
  let b = d.length - 1;
  while (a < b && Math.abs(d[a]) < SILENCE) a++;
  while (b > a && Math.abs(d[b]) < SILENCE) b--;
  const start = Math.max(0, a / buf.sampleRate - 0.03);
  const end = Math.min(buf.duration, b / buf.sampleRate + 0.03);
  return { buf, start, dur: Math.max(0.01, end - start) };
}
let voiceSources = [];
let speechRun = 0;
let voiceEndsAt = 0;   // performance.now(), wann die laufende Ansage endet (für die Sperrzeit)

function loadClip(name) {
  if (!clipCache.has(name)) {
    const p = fetch(`audio/${name}.m4a`)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((data) => new Promise((res, rej) => audioCtx.decodeAudioData(data, res, rej)))
      .then(audible);
    p.catch(() => clipCache.delete(name));
    clipCache.set(name, p);
  }
  return clipCache.get(name);
}

const clipsFor = (t) => [`${t.a}`, OP_FILE[t.op], `${t.b}`];

// Schon beim Würfeln laden, damit die Ansage nach dem Rollen sofort kommt
function preloadVoice(t) {
  if (audioCtx) for (const n of clipsFor(t)) loadClip(n).catch(() => {});
}

async function playVoice(t, run, delay = 0) {
  if (!audioCtx) return false;
  audioUsedAt = performance.now();
  let clips;
  try { clips = await Promise.all(clipsFor(t).map(loadClip)); } catch (e) { return false; }
  if (run !== speechRun) return true; // inzwischen abgebrochen
  const gain = audioCtx.createGain();
  gain.gain.value = S.volume;
  gain.connect(audioCtx.destination);
  let at = audioCtx.currentTime + 0.05 + delay;
  voiceSources = clips.map((c, i) => {
    const src = audioCtx.createBufferSource();
    src.buffer = c.buf;
    src.connect(gain);
    src.start(at, c.start, c.dur);
    at += c.dur + (JOIN_GAPS_S[i] || 0);
    return src;
  });
  voiceEndsAt = performance.now() + (at - audioCtx.currentTime) * 1000;
  return true;
}

// Ersatz, falls die Tondateien nicht laden: Stimme des Browsers
const hasSpeech = 'speechSynthesis' in window;

function speakFallback(text) {
  if (!hasSpeech) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'de-DE';
  u.rate = 0.9;
  u.volume = S.volume;
  speechSynthesis.speak(u);
}

function stopSpeech() {
  speechRun++;
  for (const src of voiceSources) { try { src.stop(); } catch (e) { /* schon zu Ende */ } }
  voiceSources = [];
  voiceEndsAt = 0;
  if (hasSpeech) speechSynthesis.cancel();
}

// delay: Sekunden Wartezeit, damit der Abschluss-Klang nicht überdeckt wird
async function announce(t, delay = 0) {
  if (!S.speech) return;
  stopSpeech();
  const run = speechRun;
  if (await playVoice(t, run, delay)) return;
  if (delay) await sleep(delay * 1000);
  if (run !== speechRun) return;
  voiceEndsAt = performance.now() + 2500;   // geschätzt
  speakFallback(`${t.a} ${OPS[t.op].word} ${t.b}`);
}

let audioCtx = null;
let resumeTries = 0;   // Weckversuche, ohne dass der Ton wieder lief
let resumeAt = 0;      // performance.now() des letzten Weckversuchs
let audioUsedAt = 0;   // performance.now(), wann zuletzt Ton gespielt wurde
let audioStale = false; // Seite war im Hintergrund / Bildschirm aus: Kontext gilt als verdächtig
const AUDIO_IDLE_MS = 90000;

function newAudioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* egal */ }
  const old = audioCtx;
  audioCtx = new AC();
  resumeTries = 0;
  audioStale = false;
  audioUsedAt = performance.now();
  clipCache.clear();   // Ansagen für den neuen Kontext frisch decodieren
  audioCtx.addEventListener('statechange', () => { if (audioCtx && audioCtx.state === 'running') resumeTries = 0; });
  if (old) { try { old.close(); } catch (e) { /* egal */ } }
}

// Muss in einem Tipp-Ereignis aufgerufen werden, sonst bleibt der Ton auf iPads stumm.
// iOS legt den Ton still („interrupted“ nach Sperrbildschirm, Anruf, Siri) und weckt ihn manchmal
// nicht mehr auf, oder meldet „running“, obwohl nichts mehr zu hören ist. Darum gilt ein Kontext nach
// Hintergrund/Bildschirm-aus und nach längerem Leerlauf als verbraucht: dann kommt beim nächsten Tippen
// oder Tastendruck ein neuer.
function initAudio() {
  if (!(window.AudioContext || window.webkitAudioContext)) return;
  const idle = performance.now() - audioUsedAt > AUDIO_IDLE_MS;
  if (!audioCtx || audioCtx.state === 'closed' || audioCtx.state === 'interrupted' || audioStale || idle) {
    newAudioContext();
  } else if (audioCtx.state !== 'running' && resumeTries >= 1 && performance.now() - resumeAt > 1500) {
    newAudioContext();   // Wecken hat nicht gereicht
  }
  if (audioCtx.state !== 'running') {
    resumeTries++;
    resumeAt = performance.now();
    audioCtx.resume().catch(() => {});
  }
}

// Kurz warten, bis der Ton läuft, sonst bliebe der erste Wurf nach dem Aufwachen stumm
async function audioReady() {
  initAudio();
  if (audioCtx && audioCtx.state !== 'running') {
    await Promise.race([audioCtx.resume().catch(() => {}), sleep(350)]);
  }
  return !!audioCtx && audioCtx.state === 'running';
}

// Würfel-Klang (Klänge in sounds.js): eigene Lautstärke-Stufe und ein Begrenzer gegen Übersteuern
function soundOut() {
  if (!audioCtx || audioCtx.state !== 'running') return null;
  audioUsedAt = performance.now();
  const g = audioCtx.createGain();
  g.gain.value = 0.9 * S.volume;
  const limit = audioCtx.createDynamicsCompressor();
  limit.threshold.value = -8; limit.knee.value = 6; limit.ratio.value = 12;
  limit.attack.value = 0.002; limit.release.value = 0.15;
  g.connect(limit);
  limit.connect(audioCtx.destination);
  return g;
}

const currentSound = () => SOUNDS[S.sound] || SOUNDS.trommel;
const rollTicks = () => ROLL_MS.map((ms) => ms / 1000);

// Klang einmal vorspielen: Rollen und Abschluss, wie beim Würfeln
function previewSound(key) {
  initAudio();
  const out = soundOut();
  const snd = SOUNDS[key];
  if (!out || !snd) return;
  const t0 = audioCtx.currentTime + 0.05;
  const ticks = rollTicks();
  snd.roll(audioCtx, out, t0, ticks);
  snd.finale(audioCtx, out, t0 + ticks[ticks.length - 1] + 0.12);
}

// ---------- Konfetti ----------

let confettiRun = 0;

function stopConfetti() {
  confettiRun++;
  $('#confetti').hidden = true;
}

function confetti() {
  if (!S.fxConfetti) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = $('#confetti');
  const w = cv.width = innerWidth;
  const h = cv.height = innerHeight;
  const g = cv.getContext('2d');
  const parts = Array.from({ length: 90 }, () => ({
    x: w / 2 + (Math.random() - 0.5) * w * 0.3, y: h * 0.45,
    vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
    s: 6 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    c: pick([COLORS[S.color].hex, ...CONFETTI_COLORS]),
  }));
  const id = ++confettiRun;
  const t0 = performance.now();
  cv.hidden = false;
  (function step(now) {
    if (id !== confettiRun) return;
    g.clearRect(0, 0, w, h);
    for (const p of parts) {
      p.vy += 0.45; p.vx *= 0.99;
      p.x += p.vx; p.y += p.vy; p.r += p.vr;
      g.save(); g.translate(p.x, p.y); g.rotate(p.r);
      g.fillStyle = p.c; g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      g.restore();
    }
    if (now - t0 < 2200) requestAnimationFrame(step);
    else stopConfetti();
  })(t0);
}

// ---------- Punktebilder ----------

// Zehnerfelder (2 × 5); "gone" markiert weggenommene Punkte bei Minus
function framesHtml(n, cls = '', gone = 0) {
  const frames = Math.max(1, Math.ceil(n / 10));
  let html = `<div class="frames ${cls}">`;
  for (let f = 0; f < frames; f++) {
    html += '<div class="frame">';
    for (let i = 0; i < 10; i++) {
      const idx = f * 10 + i;
      const kind = idx >= n ? '' : idx >= n - gone ? 'gone' : 'on';
      html += `<span class="dot ${kind}"></span>`;
    }
    html += '</div>';
  }
  return html + '</div>';
}

function arrayHtml(rows, cols) {
  let html = `<div class="array" style="grid-template-columns: repeat(${cols}, auto)">`;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cls = [(c === 4 && cols > 5) ? 'col5' : '', (r === 4 && rows > 5) ? 'row5' : ''].join(' ');
      html += `<span class="dot on ${cls}"></span>`;
    }
  }
  return html + '</div>';
}

// Je mehr Zehnerfelder, desto kleiner die Punkte, damit auch 95 + 5 aufs Bild passt
const dotScale = (frames) => (frames <= 3 ? 1 : frames <= 6 ? 0.8 : frames <= 10 ? 0.62 : frames <= 14 ? 0.5 : 0.42);
const frameCount = (n) => Math.max(1, Math.ceil(n / 10));
const scaled = (frames, html) => `<div class="ds" style="--k:${dotScale(frames)}">${html}</div>`;

// Geteilt: a Punkte in Gruppen zu je b (das Ergebnis ist die Zahl der Gruppen)
function groupsHtml(a, b) {
  if (!b) return '';
  const n = Math.round(a / b);
  let html = '<div class="frames">';
  for (let g = 0; g < n; g++) html += '<div class="frame">' + '<span class="dot on"></span>'.repeat(b) + '</div>';
  return scaled(Math.max(1, Math.ceil(n / 2)), html + '</div>');
}

function dotsHtml(t) {
  if (t.op === '+') {
    return scaled(frameCount(t.a) + frameCount(t.b),
      framesHtml(t.a) + '<span class="sign">+</span>' + framesHtml(t.b, 'b'));
  }
  if (t.op === '-') return scaled(frameCount(t.a), framesHtml(t.a, '', t.b));
  if (t.op === '*') return arrayHtml(t.a, t.b);
  return groupsHtml(t.a, t.b);
}

// ---------- Bildschirme und Ablauf ----------

function taskHtml(t) {
  const opCls = t.op === '*' ? 'op mul' : 'op';
  return `<span class="n">${t.a}</span><span class="${opCls}">${OPS[t.op].sym}</span><span class="n">${t.b}</span>`;
}

// Eine Spielfläche für alle Geräte (renderBoard). Es gibt keine getrennten Bildschirme mehr.
const colorSpan = (html, hex) => `<span style="background:${hex}">${html}</span>`;

// Rollt mindestens ROLL_MS lang, mit mehreren iPads weiter, bis der Server die Aufgabe bestätigt
function rollAnimation(el) {
  return new Promise((resolve) => {
    let idx = 0;
    let nextAt = ROLL_MS[0];
    const t0 = performance.now();
    (function frame(now) {
      const elapsed = now - t0;
      if (elapsed >= nextAt) {
        el.innerHTML = colorSpan(taskHtml(pick(pool.tasks)), COLORS[S.color].hex);
        idx++;
        nextAt = idx < ROLL_MS.length ? ROLL_MS[idx] : elapsed + 120;
      }
      if (idx < ROLL_MS.length || !claimSettled(now)) requestAnimationFrame(frame);
      else setTimeout(resolve, 120);
    })(t0);
  });
}

// Alles für canRollNow (code.js) an einer Stelle
const rollCtx = () => ({
  allowed: S.canRoll, rolling: state.rolling, hasCurrent: !!state.current,
  weiter: S.weiter, lockUntil, now: Date.now(),
});

async function roll() {
  if (state.rolling || !S.canRoll) return;
  initAudio();   // im Tipp-Ereignis, danach kurz auf den Ton warten (audioReady)
  if (!pool.topf.length || !leftInTopf().length) { renderBoard(); return; }   // Hinweis steht auf der Spielfläche

  stopLock();
  state.rolling = true;
  makeClaim();   // Ergebnis gleich reservieren (sync.js), aufgedeckt wird nach dem Rollen
  stopSpeech();
  stopConfetti();
  renderBoard();
  const el = $('#boardLast');
  await audioReady();
  const out = soundOut();
  if (out) currentSound().roll(audioCtx, out, audioCtx.currentTime + 0.02, rollTicks());
  await rollAnimation(el);
  const t = releaseClaim();
  if (!t) {
    // Andere Geräte haben inzwischen die letzten Ergebnisse gewürfelt
    state.rolling = false;
    renderBoard();
    return;
  }
  if (out) currentSound().finale(audioCtx, out, audioCtx.currentTime + 0.01);
  state.current = t;
  save();
  state.rolling = false;
  renderBoard();
  confetti();
  if (S.weiter) {
    announce(t, currentSound().speechDelay);
  } else {
    lockUntil = Infinity;   // bis klar ist, wann die Ansage endet
    announce(t, currentSound().speechDelay).then(() => { if (state.current === t) startLock(); });
  }
}

function repeatCurrent() {
  if (state.rolling || !state.current) return;
  announce(state.current);
  const h = $('#repeatHint');
  h.classList.add('show');
  clearTimeout(repeatCurrent.tm);
  repeatCurrent.tm = setTimeout(() => h.classList.remove('show'), 800);
}

function weiter() {
  if (state.rolling) return;
  stopSpeech();
  stopConfetti();
  stopLock();
  // Alle gewürfelt: allein startet „Weiter“ neu. Mit mehreren Geräten setzt nur die Lehrkraft
  // über das Zahnrad zurück, damit kein Kind das Spiel aller beendet.
  if (pool.topf.length && !leftInTopf().length && !net.code) newRound();
  state.current = null;
  renderBoard();
}

// Zurück in den Ausgangszustand: eigene Aufgabe vergessen, Spielfläche neu zeichnen
function backToTouch() {
  stopSpeech();
  stopConfetti();
  stopLock();
  state.current = null;
  renderBoard();
}

// Neue Runde: neue Rundenkennung, damit alle verbundenen iPads den Stand übernehmen
function newRound(history = []) {
  state.history = history;
  state.current = null;
  net.gen = randomId(10);
  net.genTs = Date.now();
  save();
  publish();
}

// Letzte Aufgabe zurücknehmen. Wie beim ABC-Bingo beginnt dafür eine neue Runde ohne diese
// Aufgabe, sonst käme sie beim Abgleich von den anderen iPads wieder zurück.
function undoLast() {
  const last = visibleHistory().pop();
  if (!last || state.rolling) return;
  newRound(state.history.filter((t) => t !== last));
  backToTouch();
  renderDrawer();
}

// Stand von einem anderen iPad übernommen (sync.js)
function onRemote(roundChanged) {
  save();
  if (roundChanged && !state.rolling) backToTouch();
  renderBoard();
  if (!$('#drawer').hidden) renderDrawer();
}

// ---------- Spielfläche: für alle Geräte gleich ----------
// Zeigt die neueste Aufgabe groß, darunter Punktebild und Ergebnis (Aus, Auf Knopf, Immer – gilt für das ganze Spiel)
// und „Alle Ergebnisse“. Aufdecken gilt für alle Geräte gleich (sync.js: shown, shownList).

const entryId = (t) => `${t.r}|${t.ts}|${t.by}`;

// Aufgabe, die alle Geräte gerade groß zeigen: die neueste sichtbare
const boardTask = () => { const l = visibleHistory(); return l[l.length - 1] || null; };

function revealToggle(what) {
  const t = boardTask();
  if (!t) return;
  shown = toggleReveal(shown, entryId(t), what, nextTs(shown.ts));
  renderBoard();
  publish();
}

function showResultNow() {
  const t = boardTask();
  if (!t) return;
  shown = revealToResult(shown, entryId(t), nextTs(shown.ts));
  renderBoard();
  publish();
}

function listToggle(on) {
  shownList = { on, ts: nextTs(shownList.ts) };
  renderBoard();
  publish();
}

function startTexts() {
  if (!S.canRoll) return ['Warten auf die erste Aufgabe', 'Dieses Gerät zeigt nur an.'];
  return S.trigger === 'switch' ? ['Bitte Taster drücken', 'Drücke den Taster, um eine Aufgabe zu würfeln']
    : S.trigger === 'both' ? ['Bitte berühren', 'Tippe oder drücke den Taster, um eine Aufgabe zu würfeln']
      : ['Bitte berühren', 'Tippe, um eine Aufgabe zu würfeln'];
}

let boardShownLast = null;

function renderBoard() {
  const list = visibleHistory();
  const last = list[list.length - 1] || null;
  const emptyPot = !pool.topf.length;
  const allDone = !emptyPot && !leftInTopf().length && list.length > 0;
  const view = playView({ hasTask: !!last, rolling: state.rolling, allDone, emptyPot });
  const task = view.center === 'aufgabe' ? last : null;

  // Zähler
  const count = $('#boardCount');
  count.textContent = countText();
  count.hidden = state.rolling || doneCount() === 0;

  // Mitte: Start-Text, rollende oder gewürfelte Aufgabe
  const lastEl = $('#boardLast');
  lastEl.classList.toggle('rolling', view.center === 'wuerfeln');
  lastEl.classList.toggle('leer', view.center === 'leer');
  if (view.center === 'leer') {
    const [title, hint] = startTexts();
    lastEl.innerHTML = `<span class="start">${title}<small>${hint}</small></span>`;
  } else if (view.center === 'aufgabe') {
    lastEl.innerHTML = colorSpan(taskHtml(last), colorOf(last));
    if (last !== boardShownLast) {
      lastEl.classList.remove('pop');
      void lastEl.offsetWidth;   // Animation neu starten
      lastEl.classList.add('pop');
    }
  }
  boardShownLast = view.center === 'aufgabe' ? last : null;

  // Punktebild und Ergebnis
  const dm = extrasMode(S.dotsShow), rm = extrasMode(S.resultShow);
  const dots = task ? dotsHtml(task) : '';
  const reveal = revealState(shown, shownList, task ? entryId(task) : '');
  const pops = popupsOpen(reveal);
  $('#dots').innerHTML = dm.inline ? dots : '';
  $('#result').textContent = task ? `= ${task.r}` : '';
  $('#result').hidden = !(task && rm.inline);
  $('#btnBoardDots').hidden = !(task && dots && dm.button);
  $('#btnBoardResult').hidden = !(task && rm.button);
  $('#screenBoard').classList.toggle('noextras',
    !(task && ((dots && (dm.button || dm.inline)) || rm.button || rm.inline)));
  const dpop = $('#dotsPop');
  dpop.hidden = !(task && dots && dm.button && pops.dots);
  dpop.innerHTML = task && dots ? `<div class="pop-box" style="background:${colorOf(task)}"><div class="pop-task">${taskHtml(task)}</div>
    <div class="dots">${dots}</div>${rm.button ? '<button id="btnPopResult" class="result-btn">Ergebnis zeigen</button>' : ''}</div>` : '';
  const pop = $('#resultPop');
  pop.hidden = !(task && rm.button && pops.result);
  pop.innerHTML = task ? `<div class="pop-box" style="background:${colorOf(task)}"><div class="pop-task">${taskHtml(task)}</div>
    <div class="pop-res">= ${task.r}</div></div>` : '';

  // Hinweis unter der Aufgabe
  const note = $('#boardNote');
  note.hidden = !view.note;
  note.textContent = view.note === 'fertig'
    ? (net.code ? 'Alle Aufgaben wurden gewürfelt! Neues Spiel: Zahnrad → Spiel → Neues Spiel.' : 'Alle Aufgaben wurden gewürfelt! Drücke „Weiter“, um neu zu starten.')
    : view.note === 'leerer-topf' ? 'Keine Zahlen im Topf. Über das Zahnrad Zahlen in den Topf legen.' : '';

  // „Weiter“: nach der eigenen Aufgabe (wenn eingeschaltet) und am Ende des Spiels allein
  $('#btnWeiter').hidden = state.rolling || !((state.current && S.weiter) || (view.note === 'fertig' && !net.code));

  // Alle bisherigen Ergebnisse, nach Größe sortiert (zum Prüfen beim Bingo)
  const byResult = new Map();
  for (const t of list) byResult.set(t.r, t);
  const results = [...byResult.keys()].sort((x, y) => x - y);
  const listOpen = reveal.list && results.length > 0;
  $('#btnBoardList').hidden = !results.length;
  $('#btnBoardList').textContent = listOpen ? 'Ergebnisse ausblenden' : 'Alle Ergebnisse';
  const listEl = $('#boardList');
  listEl.hidden = !listOpen;
  listEl.classList.toggle('many', results.length > 30);
  listEl.innerHTML = results.map((r) => {
    const t = byResult.get(r);
    return `<div class="${t === last ? 'last' : ''}" style="background:${colorOf(t)}">${r}</div>`;
  }).join('');
}

// ---------- Sperrzeit ohne „Weiter“ ----------

let lockUntil = 0;   // Date.now(), ab wann wieder gewürfelt werden darf

// Beginnt erst nach der Ansage, damit die Kinder die ganze Aufgabe hören
function startLock() {
  const wait = Math.max(0, voiceEndsAt - performance.now());
  lockUntil = Date.now() + wait + S.lockSec * 1000;
  const bar = $('#lockBar');
  bar.classList.remove('run');
  if (!S.lockSec) return;
  void bar.offsetWidth;   // Animation neu starten
  bar.style.animationDuration = `${S.lockSec}s`;
  bar.style.animationDelay = `${Math.round(wait)}ms`;
  bar.classList.add('run');
}

function stopLock() {
  lockUntil = 0;
  $('#lockBar').classList.remove('run');
}

// ---------- Taster ----------
// Ein Taster am iPad meldet sich als Tastatur (Leertaste, Enter, …) oder als Maus.
// Er würfelt nur, wenn gerade gewürfelt werden darf: auf „Bitte berühren“ oder, ohne „Weiter“,
// nach Ablauf der Sperrzeit. Ergebnis und Punktebild deckt er nie auf.

let learning = false;   // „Anlernen“: nächster Tastendruck wird gemerkt
let keyHeld = false;    // gedrückt gehalten → nur einmal würfeln
let lastPointer = '';
let swallowClick = false;

const tapOK = () => S.trigger !== 'switch';
const switchOK = () => S.trigger !== 'tap';

// Klick, der vom Maus-Taster kommt (nicht vom Finger)
const switchClick = () => S.switchKey === 'mouse' && switchOK() && lastPointer === 'mouse';

function switchPress() {
  if (!$('#drawer').hidden || !$('#guide').hidden || !$('#levels').hidden || !$('#connect').hidden || $('#confirmDlg').open) return;
  if (!canRollNow(rollCtx())) return;   // Würfeln erlaubt? Eigene Aufgabe: mit „Weiter“ erst nach Weiter, sonst nach der Sperrzeit
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  roll();
}

function keyName(e) {
  if (e.code === 'Space' || e.key === ' ') return 'Space';
  if (e.key === 'Enter') return 'Enter';
  return e.code || e.key || '';
}

function keyLabel(k) {
  if (k === 'Space') return 'Leertaste';
  if (k === 'Enter') return 'Enter';
  if (k === 'mouse') return 'Mausklick';
  return k.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow/, 'Pfeil ');
}

function learnDone(k) {
  learning = false;
  S.switchKey = k;
  save();
  renderDrawer();
}

// Tippen auf die Spielfläche (nicht auf Knöpfe): würfeln, wenn erlaubt, sonst die Ansage wiederholen
function screenTap(e) {
  if (e.target.closest('button, #boardList')) return;
  if (switchClick() || state.rolling) return;
  if (tapOK() && canRollNow(rollCtx())) { roll(); return; }
  repeatCurrent();
}

function renderSwitch() {
  for (const b of $$('#trigSeg [data-trig]')) b.classList.toggle('on', b.dataset.trig === S.trigger);
  const fixed = ['Space', 'Enter', 'mouse'];
  for (const b of $$('#keySeg [data-key]')) b.classList.toggle('on', !learning && b.dataset.key === S.switchKey);
  const learnBtn = $('#btnLearn');
  learnBtn.classList.toggle('learning', learning);
  learnBtn.classList.toggle('on', !learning && !fixed.includes(S.switchKey));
  learnBtn.textContent = learning ? 'Drücken …' : 'Anlernen';
  $('#keyInfo').textContent = learning ? 'Jetzt den Taster einmal drücken.'
    : S.switchKey === 'mouse' ? 'Ein Klick irgendwo auf dem Bildschirm würfelt. „Weiter“ und das Zahnrad reagieren nicht auf den Taster.'
      : fixed.includes(S.switchKey) ? '' : `Angelernt: ${keyLabel(S.switchKey)}`;
  $('#keyRow').hidden = S.trigger === 'tap';
  $('#optWeiter').checked = S.weiter;
  $('#lockRow').hidden = S.weiter;
  for (const b of $$('#lockSeg [data-lock]')) b.classList.toggle('on', +b.dataset.lock === S.lockSec);
  renderBoard();   // der Start-Text hängt am Taster
}

function bindSwitch() {
  document.addEventListener('keydown', (e) => {
    if (learning) {
      e.preventDefault();
      keyHeld = true;
      learnDone(keyName(e));
      return;
    }
    if (e.target.closest && e.target.closest('input, textarea')) return;
    if (!switchOK() || S.switchKey === 'mouse' || keyName(e) !== S.switchKey) return;
    e.preventDefault();   // keine Knöpfe auslösen, nicht scrollen
    if (e.repeat || keyHeld) return;
    keyHeld = true;
    initAudio();
    switchPress();
  });
  // Jedes Tippen oder jeder Tastendruck weckt einen eingeschlafenen Ton wieder auf
  for (const ev of ['pointerdown', 'touchend', 'keydown']) {
    document.addEventListener(ev, () => { initAudio(); keepAwake(); }, true);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') audioStale = true;
    else {
      if (audioCtx && audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
      keepAwake();
    }
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) audioStale = true; keepAwake(); });
  document.addEventListener('keyup', (e) => {
    keyHeld = false;
    if (switchOK() && keyName(e) === S.switchKey && !(e.target.closest && e.target.closest('input, textarea'))) {
      e.preventDefault();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType !== 'mouse') return;
    if (learning) {
      if (e.target.closest('#btnLearn')) return;
      swallowClick = true;
      learnDone('mouse');
      return;
    }
    if (!switchOK() || S.switchKey !== 'mouse') return;
    if (e.target.closest('#drawer, #guide, #levels, #connect, #gameChip, #btnGear, #btnWeiter, #btnFs, #confirmDlg')) return;
    initAudio();
    switchPress();
  }, true);
  document.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  $('#trigSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-trig]');
    if (!b) return;
    learning = false;
    setOption('trigger', b.dataset.trig);
  });
  $('#keySeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-key]');
    if (!b) return;
    learning = false;
    setOption('switchKey', b.dataset.key);
  });
  $('#btnLearn').addEventListener('click', () => {
    learning = !learning;
    renderSwitch();
  });
  $('#optWeiter').addEventListener('change', (e) => {
    setOption('weiter', e.target.checked);
    if (state.current && !state.rolling) {
      stopLock();
      renderBoard();
    }
  });
  $('#lockSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lock]');
    if (b) setOption('lockSec', +b.dataset.lock);
  });
}

// ---------- Einstellungen ändern ----------

// Eigene Rückfrage statt confirm(): manche Browser (Kiosk-Modus, eingebettete Ansichten)
// unterdrücken confirm() und liefern sofort "Abbrechen".
function askConfirm(text) {
  const dlg = $('#confirmDlg');
  if (typeof dlg.showModal !== 'function') return Promise.resolve(true);
  $('#confirmText').textContent = text;
  return new Promise((resolve) => {
    const done = (ok) => {
      $('#confirmYes').onclick = $('#confirmNo').onclick = dlg.oncancel = null;
      dlg.close();
      resolve(ok);
    };
    $('#confirmYes').onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
    dlg.oncancel = (e) => { e.preventDefault(); done(false); };
    dlg.showModal();
    $('#confirmYes').focus();
  });
}

// Andere Rechenart, anderer Zahlenraum oder andere Reihen ergeben andere Aufgaben:
// dann beginnt eine neue Runde. Aus dem Topf genommen bleibt nur die 0.
async function changeGame(patch) {
  const next = { ...S, ...patch };
  if (JSON.stringify(next) === JSON.stringify(S)) return;
  if (state.history.length
      && !(await askConfirm(net.code
        ? 'Damit beginnt ein neues Spiel für alle verbundenen iPads. Die bisher gewürfelten Aufgaben werden gelöscht.'
        : 'Damit beginnt ein neues Spiel. Die bisher gewürfelten Aufgaben werden gelöscht.'))) {
    renderDrawer();
    return;
  }
  // Neue Aufgaben: Topf wieder voll (bis auf die 0). Nur „nur einmal“ geändert: Topf bleibt.
  const onlyUnique = Object.keys(patch).every((k) => k === 'unique');
  S = { ...next, excluded: onlyUnique ? S.excluded : S.excluded.filter((r) => r === 0) };
  pool = buildPool(S);
  net.gameTs = Date.now();
  newRound();
  backToTouch();
  renderDrawer();
}

// Zahlen im Topf ändern: die Runde läuft weiter, wie beim ABC-Bingo
function setExcluded(list) {
  S.excluded = [...new Set(list)].sort((a, b) => a - b);
  pool = buildPool(S);
  net.gameTs = Date.now();
  save();
  publish();
  renderBoard();
  renderDrawer();
}

// Einstellung, die für alle Geräte des Spiels gilt (Punktebild, Ergebnis): die Runde läuft weiter
function setGameOption(key, value) {
  S[key] = value;
  net.gameTs = Date.now();
  save();
  publish();
  renderBoard();
  renderDrawer();
}

function setOption(key, value) {
  S[key] = value;
  save();
  if (key === 'keepAwake') keepAwake();
  if (key === 'canRoll') renderBoard();
  renderDrawer();
}

// ---------- Bildschirm anlassen ----------
// Kein Ruhezustand, solange die App sichtbar ist (Wake Lock). iOS gibt die Sperre beim Verlassen der
// Seite von selbst frei, darum wird sie beim Zurückkommen und beim nächsten Tippen neu angefordert.
let wakeLock = null;

async function keepAwake() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (S.keepAwake && document.visibilityState === 'visible' && !wakeLock) {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    } else if (!S.keepAwake && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch (e) { wakeLock = null; /* ohne Erlaubnis oder Akku schwach: dann eben nicht */ }
}

// ---------- Niveau wählen ----------
// Erster Start und Zahnrad → Aufgaben → „Alle Niveaus ansehen“: Karten von leicht nach schwer.

let levelPick = 0;       // Index in PRESETS
let levelFirst = false;  // erster Start: es gibt noch nichts, was man abbrechen könnte

const presetIndexOf = (s) => PRESETS.findIndex((p) =>
  Object.keys(p.s).every((k) => JSON.stringify(p.s[k]) === JSON.stringify(s[k])));
const DEFAULT_LEVEL = PRESETS.findIndex((p) => p.name === 'Plus & Minus bis 20');

function renderLevels() {
  $('#levelGrid').innerHTML = PRESETS.map((p, i) => {
    const n = buildPool({ ...S, ...p.s, excluded: [] }).results.length;
    return `<button class="lvl ${i === levelPick ? 'on' : ''}" data-lvl="${i}" aria-pressed="${i === levelPick}">
      <span class="lvl-ex schrift">${p.ex}</span><span class="lvl-name">${p.name}</span>
      <span class="lvl-n">${n} Ergebnisse</span></button>`;
  }).join('');
  $('#btnLevelGo').textContent = levelFirst ? `Los geht’s mit „${PRESETS[levelPick].name}“` : 'Übernehmen';
  $('#btnLevelCancel').hidden = levelFirst;
}

function openLevels(first = false) {
  levelFirst = first;
  const cur = presetIndexOf(S);
  levelPick = cur >= 0 ? cur : DEFAULT_LEVEL;
  closeDrawer();
  renderLevels();
  $('#levels').hidden = false;
}

async function applyLevel(next = true) {
  const first = levelFirst;
  $('#levels').hidden = true;
  await changeGame(PRESETS[levelPick].s);
  save();   // auch ohne Änderung: damit der Bildschirm nicht wieder als „erster Start“ erscheint
  // Erster Start: gleich danach fragen, ob allein oder mit anderen Geräten gespielt wird
  if (first && next && !net.code) openConnect('menu', true);
}

// ---------- Schublade ----------

function toggleGridHtml(items, isOn, label = (x) => x) {
  return items.map((x) =>
    `<button data-val="${x}" class="${isOn(x) ? '' : 'off'}" aria-pressed="${isOn(x)}">${label(x)}</button>`).join('');
}

function renderDrawer() {
  for (const b of $$('#drawerTabs [data-tab]')) {
    b.classList.toggle('on', b.dataset.tab === S.settingsTab);
    b.setAttribute('aria-selected', String(b.dataset.tab === S.settingsTab));
  }
  for (const sec of $$('#drawerBody section')) sec.hidden = sec.dataset.tab !== S.settingsTab;

  // Spiel: gewürfelte Aufgaben
  $('#drawnCount').textContent = `${doneCount()} von ${totalCount()}`;
  $('#drawnHint').textContent = state.drawnSort === 'size'
    ? 'Nach Ergebnis sortiert, zum Prüfen bei „Bingo!“. Die neueste ist dunkel umrandet.'
    : 'In der Reihenfolge, in der sie gewürfelt wurden. Die neueste ist dunkel umrandet.';
  $('#btnSort').textContent = state.drawnSort === 'size' ? 'In Reihenfolge zeigen' : 'Nach Größe sortieren';
  const box = $('#drawnTasks');
  const drawn = visibleHistory();
  if (!drawn.length) {
    box.innerHTML = '<span class="drawn-empty">Noch nichts gewürfelt.</span>';
  } else {
    const last = drawn[drawn.length - 1];
    const list = state.drawnSort === 'size'
      ? [...drawn].sort((a, b) => a.r - b.r)
      : drawn;
    box.innerHTML = list.map((t) => (state.drawnSort === 'size'
      ? `<span class="chip ${t === last ? 'last' : ''}" style="background:${colorOf(t)}">${t.r}<small>${fmt(t)}</small></span>`
      : `<span class="chip ${t === last ? 'last' : ''}" style="background:${colorOf(t)}">${fmt(t)}<small>= ${t.r}</small></span>`)).join('');
  }
  $('#btnUndo').disabled = !drawn.length;
  $('#btnReset').disabled = !state.history.length;
  $('#btnSort').hidden = drawn.length < 2;

  // Spiel: Topf
  const ex = new Set(S.excluded);
  $('#topfGrid').innerHTML = toggleGridHtml(pool.results, (r) => !ex.has(r) && pool.byResult.has(r));
  $('#topfCount').textContent = `${pool.topf.length} von ${pool.results.length}`;
  $('#btnTopfNoZero').hidden = !pool.results.includes(0);
  $('#btnTopfNoZero').classList.toggle('light', !ex.has(0));

  // Aufgaben: Schnellwahl, Rechenart, Zahlenraum, Reihen
  $('#presets').innerHTML = PRESETS.map((p, i) => {
    const on = Object.keys(p.s).every((k) => JSON.stringify(p.s[k]) === JSON.stringify(S[k]));
    return `<button class="sbtn ${on ? '' : 'light'}" data-preset="${i}">${p.name}</button>`;
  }).join('');
  for (const b of $$('#modeSeg [data-mode]')) b.classList.toggle('on', b.dataset.mode === S.mode);
  $('#rowMax').hidden = $('#rowCrossing').hidden = $('#rowSmall').hidden = !hasAddSub(S);
  $('#rowRows').hidden = $('#rowSquares').hidden = !hasMulDiv(S);
  for (const b of $$('#maxSeg [data-max]')) b.classList.toggle('on', +b.dataset.max === S.max);
  $('#chkCrossing').checked = S.crossing;
  $('#chkSmall').checked = S.small;
  $('#rowGrid').innerHTML = toggleGridHtml(ALL_ROWS, (r) => S.rows.includes(r), (r) => `${r}er`);
  $('#chkSquares').checked = S.squares;
  for (const b of $$('#uniqueSeg [data-unique]')) b.classList.toggle('on', b.dataset.unique === S.unique);

  // Dieses iPad
  $('#colorRow').innerHTML = Object.entries(COLORS).map(([k, c]) =>
    `<button data-color="${k}" class="${k === S.color ? 'on' : ''}" style="background:${c.hex}" aria-label="Farbe ${c.name}" aria-pressed="${k === S.color}"></button>`).join('');
  for (const el of $$('[data-opt]')) {
    const v = S[el.dataset.opt];
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
  }
  for (const b of $$('#dotsSeg [data-show]')) b.classList.toggle('on', b.dataset.show === S.dotsShow);
  for (const b of $$('#resultSeg [data-show]')) b.classList.toggle('on', b.dataset.show === S.resultShow);
  $('#volVal').textContent = `${Math.round(S.volume * 100)} %`;
  $('#soundList').innerHTML = SOUND_LIST.map((s) =>
    `<button data-sound="${s.key}" class="${s.key === S.sound ? 'on' : ''}" aria-pressed="${s.key === S.sound}">${s.name}</button>`).join('');
  renderFullscreen();

  renderSwitch();
  renderSync();
}

function openDrawer() { learning = false; renderDrawer(); $('#drawer').hidden = false; }
function closeDrawer() { $('#drawer').hidden = true; }

// ---------- Vollbild ----------

const fsTarget = document.documentElement;
const canFullscreen = !!(fsTarget.requestFullscreen || fsTarget.webkitRequestFullscreen);
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
// Vom Home-Bildschirm gestartet: läuft schon ohne Browser-Leiste, Vollbild-Knopf überflüssig
const isHomeApp = () => navigator.standalone === true ||
  !!(window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches);

// Vollbild ein und aus: Knopf oben links, dazu Zahnrad → Dieses iPad.
// Vom Home-Bildschirm gibt es keine Browser-Leiste, darum dort keine Knöpfe.
const FS_ICONS = {
  on: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>',
};

function renderFullscreen() {
  const avail = canFullscreen && !isHomeApp();
  const fs = isFullscreen();
  const label = fs ? 'Vollbild beenden' : 'Vollbild';
  $('#rowFullscreen').hidden = !avail;
  $('#btnFullscreen').textContent = fs ? 'Beenden' : 'Einschalten';
  $('#btnFs').hidden = !avail;
  $('#btnFs').innerHTML = FS_ICONS[fs ? 'off' : 'on'];
  $('#btnFs').setAttribute('aria-label', label);
}

function toggleFullscreen() {
  if (isFullscreen()) exitFullscreen();
  else requestFullscreen();
}

function exitFullscreen() {
  try {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    const p = exit && exit.call(document);
    if (p && p.catch) p.catch(() => {});
  } catch (e) { /* schon beendet */ }
}

function requestFullscreen() {
  if (!canFullscreen || isFullscreen()) return;
  try {
    const req = fsTarget.requestFullscreen || fsTarget.webkitRequestFullscreen;
    const p = req.call(fsTarget);
    if (p && p.catch) p.catch(() => {});
  } catch (e) { /* Vollbild nicht erlaubt – dann eben im Fenster */ }
}

// ---------- Ereignisse ----------

function bind() {
  // Spiel: Tippen auf die Fläche würfelt (wenn erlaubt), sonst wird die Ansage wiederholt
  $('#screenBoard').addEventListener('click', screenTap);
  const quiet = (fn) => (e) => {
    e.stopPropagation();   // nicht zusätzlich die Ansage wiederholen
    if (switchClick()) return;   // der Taster würfelt nur
    fn();
    e.currentTarget.blur();
  };
  $('#btnBoardDots').addEventListener('click', quiet(() => revealToggle('dots')));
  $('#btnBoardResult').addEventListener('click', quiet(() => revealToggle('result')));
  $('#btnBoardList').addEventListener('click', quiet(() => listToggle(!shownList.on)));
  $('#boardList').addEventListener('click', () => listToggle(false));
  $('#dotsPop').addEventListener('click', (e) => {
    if (e.target.closest('#btnPopResult')) showResultNow();
    else revealToggle('dots');
  });
  $('#resultPop').addEventListener('click', () => revealToggle('result'));
  $('#btnWeiter').addEventListener('click', () => { if (!switchClick()) weiter(); });
  $('#btnGear').addEventListener('click', openDrawer);
  $('#levelGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lvl]');
    if (b) { levelPick = +b.dataset.lvl; renderLevels(); }
  });
  $('#btnLevelGo').addEventListener('click', applyLevel);
  $('#btnLevelCancel').addEventListener('click', () => { $('#levels').hidden = true; });
  $('#btnLevelPrint').addEventListener('click', async (e) => {
    e.preventDefault();
    await applyLevel(false);
    location.href = 'druck.html';
  });
  $('#btnAllLevels').addEventListener('click', () => openLevels(false));
  $('#btnCloseDrawer').addEventListener('click', closeDrawer);
  $('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });


  // Schublade
  $('#btnUndo').addEventListener('click', async () => {
    const last = visibleHistory().pop();
    if (!last || state.rolling) return;
    if (net.code && !(await askConfirm(`„${fmt(last)}“ für alle verbundenen iPads zurücknehmen?`))) return;
    undoLast();
  });
  $('#btnReset').addEventListener('click', async () => {
    if (!(await askConfirm(net.code
      ? 'Neues Spiel für alle verbundenen iPads starten? Die bisher gewürfelten Aufgaben werden gelöscht.'
      : 'Neues Spiel starten? Die bisher gewürfelten Aufgaben werden gelöscht.'))) return;
    newRound();
    backToTouch();
    renderDrawer();
  });
  $('#drawerTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    S.settingsTab = b.dataset.tab;
    save();
    renderDrawer();
    $('#drawerBody').scrollTop = 0;
  });
  $('#btnSort').addEventListener('click', () => {
    state.drawnSort = state.drawnSort === 'size' ? 'order' : 'size';
    renderDrawer();
  });
  $('#presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (b) changeGame(PRESETS[+b.dataset.preset].s);
  });
  $('#modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) changeGame({ mode: b.dataset.mode });
  });
  $('#maxSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-max]');
    if (b) changeGame({ max: +b.dataset.max });
  });
  $('#chkCrossing').addEventListener('change', (e) => changeGame({ crossing: e.target.checked }));
  $('#chkSmall').addEventListener('change', (e) => changeGame({ small: e.target.checked, max: e.target.checked ? 20 : S.max }));
  $('#chkSquares').addEventListener('change', (e) => changeGame({ squares: e.target.checked }));
  $('#rowGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    const r = +b.dataset.val;
    const rows = S.rows.includes(r) ? S.rows.filter((x) => x !== r) : [...S.rows, r].sort((a, c) => a - c);
    changeGame({ rows });
  });
  $('#uniqueSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unique]');
    if (b) changeGame({ unique: b.dataset.unique });
  });
  $('#btnRowsCore').addEventListener('click', () => changeGame({ rows: CORE_ROWS }));
  $('#btnRowsAll').addEventListener('click', () => changeGame({ rows: ALL_ROWS }));

  $('#topfGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    const r = +b.dataset.val;
    setExcluded(S.excluded.includes(r) ? S.excluded.filter((x) => x !== r) : [...S.excluded, r]);
  });
  $('#btnTopfAll').addEventListener('click', () => setExcluded([]));
  $('#btnTopfNone').addEventListener('click', () => setExcluded(pool.results));
  $('#btnTopfNoZero').addEventListener('click', () =>
    setExcluded(S.excluded.includes(0) ? S.excluded.filter((x) => x !== 0) : [...S.excluded, 0]));

  for (const el of $$('[data-opt]')) {
    const key = el.dataset.opt;
    const read = () => (el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value);
    el.addEventListener(el.type === 'range' ? 'input' : 'change', () => setOption(key, read()));
  }
  $('#dotsSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-show]');
    if (b) setGameOption('dotsShow', b.dataset.show);
  });
  $('#resultSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-show]');
    if (b) setGameOption('resultShow', b.dataset.show);
  });
  $('#colorRow').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    S.color = b.dataset.color;
    save();
    renderDrawer();
    renderBoard();
  });
  $('#soundList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sound]');
    if (!b) return;
    S.sound = b.dataset.sound;
    save();
    renderDrawer();
    previewSound(S.sound);
  });
  $('#btnTestVoice').addEventListener('click', () => { initAudio(); announce({ a: 7, op: '+', b: 3 }); });
  $('#btnFullscreen').addEventListener('click', () => { toggleFullscreen(); closeDrawer(); });
  $('#btnFs').addEventListener('click', (e) => {
    e.stopPropagation();
    if (switchClick()) return;   // der Maus-Taster würfelt nur
    toggleFullscreen();
    e.currentTarget.blur();
  });
  for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
    document.addEventListener(ev, () => { renderFullscreen(); if (!$('#drawer').hidden) renderDrawer(); });
  }
}

// ---------- Start ----------

joinFromUrl();
bind();
bindSwitch();
bindSync();
bindConnect();
bindGuide();
renderFullscreen();
backToTouch();
connect();
keepAwake();
if (firstRun && !net.code) openLevels(true);
