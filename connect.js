'use strict';

// Verbinden mit 4 Buchstaben: Start-Fenster (Neues Spiel / Beitreten / Nur dieses Gerät),
// Code-Anzeige mit QR-Code und der Chip „Spiel ABCD · 2 Geräte“ in der Ecke.
// Die Technik dahinter steht in sync.js, die reinen Regeln in code.js.

let connectView = 'menu';   // menu | host | join
let connectFirst = false;   // erster Start
let typedCode = '';         // beim Beitreten bisher getippt
let joinMsg = '';
let joining = false;

function openConnect(view = 'menu', first = false) {
  connectFirst = first;
  connectView = net.code && view === 'menu' ? 'host' : view;
  typedCode = ''; joinMsg = ''; joining = false;
  closeDrawer();
  $('#connect').hidden = false;
  renderConnect();
  loadLibs().then(renderConnect, renderConnect);
}

function closeConnect() { $('#connect').hidden = true; }

function startNewGame() {
  startShared();            // sucht einen freien Code und verbindet
  connectView = 'host';
  renderConnect();
}

function attemptJoin() {
  const r = codeFromText(typedCode);
  if (!r) return;
  joining = true;
  joinMsg = '';
  renderConnect();
  joinGame({ code: r.code, server: 0, board: false, fixedServer: false });
  backToTouch();
  connect();
}

// sync.js meldet: Code ist frei bzw. Spiel gefunden
function onGameReady() {
  if ($('#connect').hidden) { renderGameChip(); return; }
  if (connectView === 'join') { joining = false; closeConnect(); }   // beigetreten
  else renderConnect();
  renderGameChip();
}

// sync.js meldet: Beitreten hat nicht geklappt
function joinFailed(reason) {
  joining = false;
  typedCode = '';
  joinMsg = reason === 'keine-verbindung'
    ? 'Keine Verbindung zum Internet. Versuche es gleich nochmal.'
    : 'Diesen Code kenne ich nicht. Prüfe die Buchstaben und versuche es nochmal.';
  connectView = 'join';
  $('#connect').hidden = false;
  renderConnect();
}

function renderGameChip() {
  const chip = $('#gameChip');
  const n = deviceCount();
  const label = isGameCode(net.code) ? `Spiel ${net.code}` : 'Spiel';
  chip.hidden = !net.code || (probe && probe.mode === 'join');
  chip.textContent = isOnline() ? `${label} · ${n} ${n === 1 ? 'Gerät' : 'Geräte'}` : `${label} · keine Verbindung`;
  const count = $('#connectCount');
  if (count) count.textContent = isOnline() ? `${n} ${n === 1 ? 'Gerät' : 'Geräte'} im Spiel` : 'Keine Verbindung';
}

function renderConnect() {
  const body = $('#connectBody');
  if (connectView === 'menu') {
    body.innerHTML = `
      <h2>Wie spielt ihr?</h2>
      <p class="tiny">Mit mehreren Geräten (iPads und Tafel) sehen alle dasselbe. Verbunden wird mit einem Code aus 4 Buchstaben.</p>
      <div class="cgrid">
        <button class="ccard" data-act="new"><span class="ct">Neues Spiel starten</span>
          <span class="cd">Du bekommst einen Code. Die anderen Geräte tippen ihn ein oder scannen den QR-Code.</span></button>
        <button class="ccard" data-act="join"><span class="ct">Spiel beitreten</span>
          <span class="cd">Du tippst den Code von einem anderen Gerät ein.</span></button>
        <button class="ccard" data-act="solo"><span class="ct">Nur dieses Gerät</span>
          <span class="cd">Ohne Verbindung spielen. Verbinden geht später unter Zahnrad → Verbinden.</span></button>
      </div>`;
  } else if (connectView === 'host') {
    const waiting = !!probe || !net.code;
    body.innerHTML = waiting
      ? `<h2>Dein Spielcode</h2><p class="tiny" id="connectWait">${isOnline() ? 'Freien Code suchen …' : 'Verbinden … Das braucht Internet.'}</p>
         <div class="cfoot"><button class="sbtn light" data-act="leave">Abbrechen</button></div>`
      : `<h2>Spielcode</h2>
         <div id="connectCode" class="schrift" aria-label="Spielcode ${net.code.split('').join(' ')}">${isGameCode(net.code) ? net.code : displayCode()}</div>
         <p class="tiny">Auf dem anderen Gerät „Spiel beitreten“ wählen und den Code eintippen, oder den QR-Code scannen.</p>
         <div id="connectQr" class="qr"></div>
         <p class="tiny" id="connectCount"></p>
         <div class="cfoot">
           <button class="sbtn" data-act="done">Fertig</button>
           <button class="sbtn light" data-act="other">Anderen Code eingeben</button>
           <button class="sbtn light" data-act="leave">Spiel verlassen</button>
         </div>`;
    if (!waiting && window.qrcode) renderQr($('#connectQr'), shareUrl());
    renderGameChip();
  } else {
    const boxes = [0, 1, 2, 3].map((i) =>
      `<span class="cbox schrift ${i === typedCode.length ? 'cur' : ''}">${typedCode[i] || ''}</span>`).join('');
    const keys = CODE_LETTERS.split('').map((ch) =>
      `<button class="ckey" data-ch="${ch}" ${joining ? 'disabled' : ''}>${ch}</button>`).join('');
    body.innerHTML = `
      <h2>Spiel beitreten</h2>
      <p class="tiny">Den Code von einem anderen Gerät eintippen.</p>
      <div id="connectBoxes" aria-live="polite">${boxes}</div>
      <p class="tiny cmsg" id="connectMsg">${joining ? 'Spiel suchen …' : joinMsg}</p>
      <div id="connectKeys">${keys}<button class="ckey wide" data-act="del" ${joining ? 'disabled' : ''}>Löschen</button></div>
      <div class="cfoot"><button class="sbtn light" data-act="back">Zurück</button></div>`;
  }
}

function bindConnect() {
  $('#gameChip').addEventListener('click', (e) => {
    e.stopPropagation();
    if (switchClick()) return;
    openConnect('host');
    e.currentTarget.blur();
  });
  $('#connectBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act], [data-ch]');
    if (!b) return;
    if (b.dataset.ch) { addCodeLetter(b.dataset.ch); return; }
    const act = b.dataset.act;
    if (act === 'new') startNewGame();
    else if (act === 'join') { connectView = 'join'; typedCode = ''; joinMsg = ''; renderConnect(); }
    else if (act === 'solo' || act === 'done') closeConnect();
    else if (act === 'del') { typedCode = typedCode.slice(0, -1); renderConnect(); }
    else if (act === 'back') { connectView = net.code ? 'host' : 'menu'; if (!net.code && !connectFirst) closeConnect(); else renderConnect(); }
    else if (act === 'leave') { leaveShared(); if (connectFirst) { connectView = 'menu'; renderConnect(); } else closeConnect(); }
    else if (act === 'other') {
      if (await askConfirm('Dieses Gerät verlässt das Spiel und tritt einem anderen bei?')) {
        leaveShared(); connectView = 'join'; typedCode = ''; joinMsg = ''; renderConnect();
      }
    }
  });
  // Buchstaben auch von einer Tastatur
  document.addEventListener('keydown', (e) => {
    if ($('#connect').hidden || connectView !== 'join' || joining) return;
    if (e.key === 'Backspace') typedCode = typedCode.slice(0, -1);
    else if (/^[a-zA-Z]$/.test(e.key)) { addCodeLetter(e.key.toUpperCase()); e.preventDefault(); e.stopPropagation(); return; }
    else return;
    e.preventDefault(); e.stopPropagation();
    renderConnect();
  }, true);
  setInterval(renderGameChip, 15000);
  renderGameChip();
}

function addCodeLetter(ch) {
  if (joining || !CODE_LETTERS.includes(ch) || typedCode.length >= 4) return;
  typedCode += ch;
  joinMsg = '';
  renderConnect();
  if (typedCode.length === 4) attemptJoin();
}
