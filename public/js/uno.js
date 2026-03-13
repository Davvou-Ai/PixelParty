// ─── PixelParty – UNO ────────────────────────────────────────────────────────

let unoSocket   = null;
let unoPlayerId = null;
let unoRoomId   = null;
let unoState    = null; // latest state from server
let pendingWild = null; // card index awaiting color choice

// ── Color labels ─────────────────────────────────────────────────────────────
const UNO_COLOR_FR = { rouge: 'Rouge', bleu: 'Bleu', vert: 'Vert', jaune: 'Jaune', wild: '?' };
const UNO_SYMBOLS  = {
  skip: '🚫', reverse: '🔄', draw2: '+2', wild: '🌈', wild4: '+4',
};

// ── Init (called when identity is ready) ─────────────────────────────────────

window.onIdentityReady = function () {
  const profile = getProfile();
  if (!profile) return;

  const params  = new URLSearchParams(window.location.search);
  const autoRoom = params.get('room');
  const autoPlay = params.get('auto') === '1';

  // Pre-fill pseudo
  const nameInput = document.getElementById('uno-input-name');
  if (nameInput) nameInput.value = profile.pseudo;

  if (autoRoom) {
    const roomInput = document.getElementById('uno-input-room');
    if (roomInput) roomInput.value = autoRoom.toUpperCase();
    if (autoPlay) setTimeout(() => joinUnoRoom(), 300);
  }
};

// ── Join / Leave ─────────────────────────────────────────────────────────────

function joinUnoRoom() {
  const nameEl = document.getElementById('uno-input-name');
  const roomEl = document.getElementById('uno-input-room');
  const name = (nameEl ? nameEl.value.trim() : '') || 'Anonyme';
  const roomId = (roomEl ? roomEl.value.trim().toUpperCase() : '');
  if (!roomId) { if (roomEl) roomEl.focus(); return; }

  unoSocket = io();
  unoRoomId = roomId;

  unoSocket.on('connect', () => {
    unoSocket.emit('uno:join', { roomId, name });
  });

  unoSocket.on('uno:joined', ({ playerId }) => {
    unoPlayerId = playerId;
    showPage('uno-game');
  });

  unoSocket.on('uno:update', (data) => {
    unoState = data;
    renderUnoGame(data);
  });

  unoSocket.on('uno:chat', (msg) => appendUnoChat(msg));

  unoSocket.on('uno:end', (data) => showUnoEnd(data));

  unoSocket.on('uno:error', ({ msg }) => {
    if (typeof showToast === 'function') showToast(msg);
  });
}

function leaveUnoGame() {
  if (unoSocket) { unoSocket.disconnect(); unoSocket = null; }
  unoPlayerId = null; unoRoomId = null; unoState = null;
  showPage('home');
}

// ── Render ────────────────────────────────────────────────────────────────────

function renderUnoGame(data) {
  const { state, players, myHand, topCard, currentColor, currentPlayerId,
          direction, pendingDraw, deckCount } = data;

  const me = players.find(p => p.id === unoPlayerId);
  const isMyTurn = currentPlayerId === unoPlayerId;

  // Overlay lobby
  const lobbyOverlay = document.getElementById('uno-overlay-lobby');
  if (lobbyOverlay) {
    lobbyOverlay.style.display = state === 'lobby' ? 'flex' : 'none';
  }

  // Game end overlay
  const endOverlay = document.getElementById('uno-overlay-end');
  if (endOverlay && state !== 'gameEnd') endOverlay.style.display = 'none';

  // Room code
  const codeEl = document.getElementById('uno-room-code');
  if (codeEl) codeEl.textContent = unoRoomId || '';

  // Top card
  renderTopCard(topCard, currentColor);

  // Turn indicator
  const turnEl = document.getElementById('uno-turn-indicator');
  if (turnEl) {
    const cp = players.find(p => p.id === currentPlayerId);
    if (state === 'playing') {
      turnEl.textContent = isMyTurn ? '🎯 À ton tour !' : `⏳ Tour de ${cp ? cp.name : '…'}`;
      turnEl.className = 'uno-turn-indicator' + (isMyTurn ? ' my-turn' : '');
    } else {
      turnEl.textContent = '';
    }
  }

  // Direction
  const dirEl = document.getElementById('uno-direction');
  if (dirEl) dirEl.textContent = direction === 1 ? '↻ Sens horaire' : '↺ Sens anti-horaire';

  // Pending draw badge
  const drawBadge = document.getElementById('uno-draw-badge');
  if (drawBadge) {
    drawBadge.textContent = pendingDraw > 0 ? `+${pendingDraw} en attente !` : '';
    drawBadge.style.display = pendingDraw > 0 ? 'block' : 'none';
  }

  // Draw button
  const drawBtn = document.getElementById('uno-draw-btn');
  if (drawBtn) {
    drawBtn.disabled = !isMyTurn || state !== 'playing';
    drawBtn.textContent = pendingDraw > 0 ? `Prendre +${pendingDraw} 🃏` : 'Piocher 🃏';
  }

  // UNO button
  const unoBtn = document.getElementById('uno-say-uno-btn');
  if (unoBtn) {
    unoBtn.style.display = (me && myHand && myHand.length === 1) ? 'flex' : 'none';
  }

  // Deck count
  const deckEl = document.getElementById('uno-deck-count');
  if (deckEl) deckEl.textContent = `${deckCount} cartes`;

  // Players sidebar
  renderUnoPlayers(players, currentPlayerId);

  // Lobby waiting room
  renderUnoLobby(players);

  // My hand
  renderUnoHand(myHand || [], topCard, currentColor, isMyTurn, state, pendingDraw);

  // Start button visibility
  const startBtn = document.getElementById('uno-start-btn');
  if (startBtn) {
    const amFirst = players.length > 0 && players[0].id === unoPlayerId;
    startBtn.style.display = (state === 'lobby' && amFirst && players.length >= 2) ? 'block' : 'none';
  }
}

function renderTopCard(card, currentColor) {
  const el = document.getElementById('uno-top-card');
  if (!el) return;
  if (!card) { el.innerHTML = '<span style="color:var(--text-dim)">—</span>'; return; }
  el.innerHTML = buildCardHtml(card, currentColor, false, false);
}

function renderUnoPlayers(players, currentPlayerId) {
  const list = document.getElementById('uno-players-list');
  if (!list) return;
  list.innerHTML = players.map(p => {
    const isMe = p.id === unoPlayerId;
    const isCurrent = p.id === currentPlayerId;
    return `
      <div class="uno-player-row ${isCurrent ? 'uno-player-active' : ''} ${p.isOut ? 'uno-player-out' : ''}">
        <span class="uno-player-name">${escHtml(p.name)}${isMe ? ' (toi)' : ''}</span>
        <span class="uno-player-cards">${p.cardCount} 🃏</span>
        ${p.saidUno ? '<span class="uno-badge-uno">UNO!</span>' : ''}
        ${!isMe && p.cardCount === 1 && !p.saidUno
          ? `<button class="btn btn-danger sm" onclick="calloutUno('${p.id}')">⚠️</button>`
          : ''}
      </div>
    `;
  }).join('');
}

function renderUnoLobby(players) {
  const slots = document.getElementById('uno-wr-slots');
  if (!slots) return;
  slots.innerHTML = players.map(p => `
    <div class="wr-player-slot filled">
      <span>${escHtml(p.name)}</span>
    </div>
  `).join('');

  const countEl = document.getElementById('uno-players-count');
  if (countEl) countEl.textContent = `${players.length}/10`;

  const codeEl = document.getElementById('uno-overlay-room-code');
  if (codeEl) codeEl.textContent = unoRoomId || '';

  const hint = document.getElementById('uno-overlay-hint');
  if (hint) hint.textContent = players.length < 2 ? 'En attente d\'un autre joueur…' : 'Prêt à démarrer !';

  // Update waiting friends context
  if (typeof renderWaitingFriends === 'function') renderWaitingFriends(unoRoomId, 'UNO');
}

function renderUnoHand(hand, topCard, currentColor, isMyTurn, state, pendingDraw) {
  const container = document.getElementById('uno-hand');
  if (!container) return;
  if (!hand.length) { container.innerHTML = '<span class="uno-empty-hand">Aucune carte</span>'; return; }

  container.innerHTML = hand.map((card, i) => {
    const playable = isMyTurn && state === 'playing' && canPlayCard(card, topCard, currentColor, pendingDraw);
    return `
      <div class="uno-card-wrap ${playable ? 'playable' : ''}" onclick="${playable ? `playUnoCard(${i})` : ''}">
        ${buildCardHtml(card, null, true, !playable)}
      </div>
    `;
  }).join('');
}

function buildCardHtml(card, forceColor, showBack, dimmed) {
  const color = (card.color === 'wild' && forceColor) ? forceColor : card.color;
  const label = UNO_SYMBOLS[card.value] || card.value;
  return `
    <div class="uno-card uno-card-${color} ${dimmed ? 'uno-card-dimmed' : ''}">
      <span class="uno-card-tl">${label}</span>
      <span class="uno-card-center">${label}</span>
      <span class="uno-card-br">${label}</span>
    </div>
  `;
}

function canPlayCard(card, top, currentColor, pendingDraw) {
  if (pendingDraw > 0) {
    if (top && top.value === 'draw2') return card.value === 'draw2' || card.type === 'wild4';
    if (top && top.value === 'wild4') return card.type === 'wild4';
    return false;
  }
  if (card.type === 'wild' || card.type === 'wild4') return true;
  if (card.color === currentColor) return true;
  if (top && card.value === top.value) return true;
  return false;
}

// ── Actions ───────────────────────────────────────────────────────────────────

function playUnoCard(cardIndex) {
  if (!unoSocket || !unoRoomId) return;
  const card = unoState && unoState.myHand ? unoState.myHand[cardIndex] : null;
  if (!card) return;

  if (card.type === 'wild' || card.type === 'wild4') {
    pendingWild = cardIndex;
    showColorPicker();
    return;
  }

  unoSocket.emit('uno:play', { roomId: unoRoomId, cardIndex });
}

function showColorPicker() {
  const picker = document.getElementById('uno-color-picker');
  if (picker) picker.style.display = 'flex';
}

function chooseWildColor(color) {
  const picker = document.getElementById('uno-color-picker');
  if (picker) picker.style.display = 'none';
  if (pendingWild === null || !unoSocket) return;
  unoSocket.emit('uno:play', { roomId: unoRoomId, cardIndex: pendingWild, chosenColor: color });
  pendingWild = null;
}

function cancelColorPicker() {
  const picker = document.getElementById('uno-color-picker');
  if (picker) picker.style.display = 'none';
  pendingWild = null;
}

function drawUnoCard() {
  if (!unoSocket || !unoRoomId) return;
  unoSocket.emit('uno:draw', { roomId: unoRoomId });
}

function sayUno() {
  if (!unoSocket || !unoRoomId) return;
  unoSocket.emit('uno:uno', { roomId: unoRoomId });
}

function calloutUno(targetId) {
  if (!unoSocket || !unoRoomId) return;
  unoSocket.emit('uno:callout', { roomId: unoRoomId, targetId });
}

function startUnoGame() {
  if (!unoSocket || !unoRoomId) return;
  unoSocket.emit('uno:start', { roomId: unoRoomId });
}

function sendUnoChat() {
  const input = document.getElementById('uno-chat-input');
  if (!input || !unoSocket || !unoRoomId) return;
  const text = input.value.trim();
  if (!text) return;
  unoSocket.emit('uno:chat', { roomId: unoRoomId, text });
  input.value = '';
}

// ── Chat ──────────────────────────────────────────────────────────────────────

function appendUnoChat(msg) {
  const box = document.getElementById('uno-chat-messages');
  if (!box) return;
  const div = document.createElement('div');
  div.className = `chat-msg chat-${msg.type || 'msg'}`;
  if (msg.type === 'system') {
    div.textContent = msg.text;
  } else {
    div.innerHTML = `<strong>${escHtml(msg.name)}:</strong> ${escHtml(msg.text)}`;
  }
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

// ── Game end ──────────────────────────────────────────────────────────────────

function showUnoEnd({ winnerId, winnerName, players }) {
  const overlay = document.getElementById('uno-overlay-end');
  if (!overlay) return;
  overlay.style.display = 'flex';

  const winnerEl = document.getElementById('uno-winner-name');
  if (winnerEl) winnerEl.textContent = winnerName;

  const scoresList = document.getElementById('uno-end-scores');
  if (scoresList) {
    const sorted = [...players].sort((a, b) => a.cardCount - b.cardCount);
    scoresList.innerHTML = sorted.map((p, i) => `
      <div class="score-row ${p.id === winnerId ? 'score-winner' : ''}">
        <span class="score-rank">${i === 0 ? '🏆' : (i + 1) + '.'}</span>
        <span class="score-name">${escHtml(p.name)}</span>
        <span class="score-pts">${p.cardCount} carte${p.cardCount !== 1 ? 's' : ''} restante${p.cardCount !== 1 ? 's' : ''}</span>
      </div>
    `).join('');
  }

  let cd = 15;
  const cdEl = document.getElementById('uno-restart-countdown');
  const cdTimer = setInterval(() => {
    cd--;
    if (cdEl) cdEl.textContent = cd;
    if (cd <= 0) {
      clearInterval(cdTimer);
      if (overlay) overlay.style.display = 'none';
    }
  }, 1000);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

window.addEventListener('DOMContentLoaded', () => {
  showPage('uno-lobby');
});
