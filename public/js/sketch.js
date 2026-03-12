// ─── SketchRush client ───────────────────────────────────────────────────────

const COLORS = [
  '#000000','#ffffff','#ef4444','#f97316','#facc15','#84cc16',
  '#22c55e','#14b8a6','#3b82f6','#8b5cf6','#ec4899','#f43f5e',
  '#7c3aed','#0ea5e9','#10b981','#a3e635','#fb923c','#fbbf24',
  '#6b7280','#374151',
];

const AVATAR_COLORS = ['#7c6aff','#ff6ab0','#6affca','#facc15','#f97316','#ef4444','#22c55e','#3b82f6'];

let socket = null;
let myId   = null;
let myRoom = null;
let isDrawing   = false;
let canDraw     = false;
let tool        = 'brush';
let brushColor  = '#000000';
let brushSize   = 6;
let lastX = 0, lastY = 0;
let maxTime = 80;

const canvas  = () => document.getElementById('game-canvas');
const ctx     = () => canvas().getContext('2d');
const $       = id => document.getElementById(id);

// ─── Canvas helpers ──────────────────────────────────────────────────────────
function resizeCanvas() {
  const c = canvas();
  const wrap = c.parentElement;
  const W = wrap.clientWidth;
  const H = wrap.clientHeight;
  // Save image
  const tmp = document.createElement('canvas');
  tmp.width  = c.width;  tmp.height = c.height;
  tmp.getContext('2d').drawImage(c, 0, 0);
  c.width = W; c.height = H;
  const cx = ctx();
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, W, H);
  cx.drawImage(tmp, 0, 0, W, H);
}

function canvasPos(e) {
  const c   = canvas();
  const r   = c.getBoundingClientRect();
  const src = e.touches ? e.touches[0] : e;
  return {
    x: (src.clientX - r.left) * (c.width  / r.width),
    y: (src.clientY - r.top)  * (c.height / r.height),
  };
}

function drawLine(cx, x0, y0, x1, y1, color, size, erase) {
  cx.save();
  cx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  cx.strokeStyle = color;
  cx.lineWidth   = size;
  cx.lineCap = cx.lineJoin = 'round';
  cx.beginPath();
  cx.moveTo(x0, y0);
  cx.lineTo(x1, y1);
  cx.stroke();
  cx.restore();
}

function floodFill(cx, startX, startY, fillColor) {
  const c = canvas();
  const W = c.width, H = c.height;
  const imgData = cx.getImageData(0, 0, W, H);
  const data    = imgData.data;

  const idx = (x, y) => (y * W + x) * 4;
  const px  = idx(Math.floor(startX), Math.floor(startY));

  const targetR = data[px], targetG = data[px+1], targetB = data[px+2], targetA = data[px+3];

  const [fr, fg, fb] = hexToRgb(fillColor);
  if (fr === targetR && fg === targetG && fb === targetB) return;

  const stack = [[Math.floor(startX), Math.floor(startY)]];
  const visited = new Uint8Array(W * H);

  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || x >= W || y < 0 || y >= H) continue;
    const i = y * W + x;
    if (visited[i]) continue;
    visited[i] = 1;
    const p = i * 4;
    if (Math.abs(data[p]-targetR) > 30 || Math.abs(data[p+1]-targetG) > 30 || Math.abs(data[p+2]-targetB) > 30) continue;
    data[p]=fr; data[p+1]=fg; data[p+2]=fb; data[p+3]=255;
    stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
  }
  cx.putImageData(imgData, 0, 0);
}

function hexToRgb(hex) {
  const r = parseInt(hex.slice(1,3),16);
  const g = parseInt(hex.slice(3,5),16);
  const b = parseInt(hex.slice(5,7),16);
  return [r,g,b];
}

function fillCanvas(color) {
  const c = canvas();
  const cx = ctx();
  cx.fillStyle = color;
  cx.fillRect(0, 0, c.width, c.height);
}

// ─── Toolbar setup ───────────────────────────────────────────────────────────
function setupToolbar() {
  const palette = document.getElementById('color-palette');
  palette.innerHTML = '';
  COLORS.forEach(color => {
    const d = document.createElement('div');
    d.className = 'color-dot' + (color === brushColor ? ' active' : '');
    d.style.background = color;
    d.style.border = color === '#ffffff' ? '2px solid #555' : '2px solid transparent';
    d.onclick = () => {
      brushColor = color;
      document.querySelectorAll('.color-dot').forEach(x => x.classList.remove('active'));
      d.classList.add('active');
      if (tool === 'eraser') setTool('brush');
    };
    palette.appendChild(d);
  });

  document.getElementById('brush-size').addEventListener('input', e => {
    brushSize = +e.target.value;
  });
}

function setTool(t) {
  tool = t;
  ['brush','eraser','fill'].forEach(id => {
    document.getElementById('tool-'+id)?.classList.toggle('active', id === t);
  });
  canvas().style.cursor = t === 'eraser' ? 'cell' : t === 'fill' ? 'crosshair' : 'crosshair';
}

// ─── Canvas events ───────────────────────────────────────────────────────────
function initCanvasEvents() {
  const c = canvas();

  const onStart = (e) => {
    if (!canDraw) return;
    e.preventDefault();
    isDrawing = true;
    const p = canvasPos(e);
    lastX = p.x; lastY = p.y;

    if (tool === 'fill') {
      const color = brushColor;
      floodFill(ctx(), lastX, lastY, color);
      socket.emit('canvas:fill', { roomId: myRoom, color: brushColor });
      // Store start position for server replay
      socket.emit('draw', { roomId: myRoom, data: { type: 'fill-pos', x: lastX, y: lastY, color: brushColor, cw: c.width, ch: c.height } });
      isDrawing = false;
    }
  };

  const onMove = (e) => {
    if (!canDraw || !isDrawing || tool === 'fill') return;
    e.preventDefault();
    const p = canvasPos(e);
    const erase = tool === 'eraser';
    const color = erase ? '#ffffff' : brushColor;
    const size  = brushSize;
    drawLine(ctx(), lastX, lastY, p.x, p.y, color, size, erase);
    socket.emit('draw', {
      roomId: myRoom,
      data: {
        type: 'line', x0: lastX, y0: lastY, x1: p.x, y1: p.y,
        color, size, erase, cw: c.width, ch: c.height,
      },
    });
    lastX = p.x; lastY = p.y;
  };

  const onEnd = () => { isDrawing = false; };

  c.addEventListener('mousedown',  onStart);
  c.addEventListener('mousemove',  onMove);
  c.addEventListener('mouseup',    onEnd);
  c.addEventListener('mouseleave', onEnd);
  c.addEventListener('touchstart', onStart, { passive: false });
  c.addEventListener('touchmove',  onMove,  { passive: false });
  c.addEventListener('touchend',   onEnd);
}

function clearCanvas() {
  if (!canDraw) return;
  const c = canvas();
  ctx().fillStyle = '#fff';
  ctx().fillRect(0, 0, c.width, c.height);
  socket.emit('canvas:clear', { roomId: myRoom });
}

// ─── Socket setup ─────────────────────────────────────────────────────────────
function initSocket() {
  if (socket) { socket.disconnect(); socket = null; }
  socket = io();

  socket.on('connect', () => { myId = socket.id; });

  socket.on('room:joined', ({ roomId, playerId }) => {
    myId = playerId;
    myRoom = roomId;
    window.currentGameContext = { roomId, gameName: 'Dessine & Devine' };
    showPage('sketch-game');
    $('overlay-room-code').textContent = roomId;
    $('room-code-display').innerHTML = `<span class="room-code-tag">${roomId}</span>`;
    setupCanvas();
    if (typeof spawnParticlesInto === 'function') spawnParticlesInto('lobby-particles', 30);
    if (typeof renderWaitingFriends === 'function') renderWaitingFriends(roomId, 'Dessine & Devine');
  });

  socket.on('room:update', (data) => {
    updatePlayers(data.players);
    updateRoundInfo(data.round, data.maxRounds);

    const isMyTurn = data.currentDrawerId === myId;
    canDraw = (data.state === 'drawing' && isMyTurn);
    $('draw-toolbar').classList.toggle('disabled', !canDraw);

    // Handle overlay states
    if (data.state === 'lobby' || data.state === 'gameEnd') {
      showOverlay('lobby');
      const amFirst = data.players.length > 0 && data.players[0].id === myId;
      $('btn-start').style.display = (amFirst && data.players.length >= 2) ? '' : 'none';
      renderWaitingSlots(data.players);
    } else if (data.state === 'drawing' || data.state === 'choosing') {
      hideAllOverlays();
    }

    if (data.state === 'drawing') {
      $('word-display').style.display = '';
      if (isMyTurn) {
        $('word-display').classList.remove('hint');
      }
    }
  });

  socket.on('word:choices', (choices) => {
    $('word-display').style.display = 'none';
    const wc = $('word-choices');
    wc.innerHTML = '';
    choices.forEach(w => {
      const b = document.createElement('button');
      b.className = 'word-choice-btn';
      b.textContent = w;
      b.onclick = () => {
        socket.emit('word:pick', { roomId: myRoom, word: w });
        wc.classList.add('hidden');
        $('word-display').style.display = '';
        $('word-display').textContent = w;
        $('word-display').classList.remove('hint');
      };
      wc.appendChild(b);
    });
    wc.classList.remove('hidden');
  });

  socket.on('word:chosen', ({ word }) => {
    $('word-choices').classList.add('hidden');
    $('word-display').style.display = '';
    $('word-display').textContent = word;
    $('word-display').classList.remove('hint');
  });

  socket.on('hint:update', ({ hint }) => {
    $('word-display').textContent = hint;
    $('word-display').classList.add('hint');
  });

  socket.on('draw', (data) => {
    applyDrawData(data);
  });

  socket.on('canvas:clear', () => {
    const c = canvas();
    ctx().fillStyle = '#fff';
    ctx().fillRect(0, 0, c.width, c.height);
  });

  socket.on('canvas:fill', ({ color }) => {
    fillCanvas(color);
  });

  socket.on('timer', (t) => {
    updateTimer(t);
  });

  socket.on('round:end', ({ word, players }) => {
    showOverlay('roundend');
    $('reveal-word').textContent = word;
    updatePlayers(players);
    $('word-display').textContent = word;
    $('word-display').classList.remove('hint');
    // Clear canvas for next round
    setTimeout(() => {
      const c = canvas();
      ctx().fillStyle = '#fff';
      ctx().fillRect(0, 0, c.width, c.height);
    }, 4500);
    setTimeout(() => hideAllOverlays(), 5000);
  });

  socket.on('game:end', ({ players }) => {
    showGameEndOverlay(players);
    startRestartCountdown();
  });

  socket.on('chat:message', (msg) => {
    addChatMessage(msg);
  });

  socket.on('error', ({ msg }) => {
    alert(msg);
  });
}

function applyDrawData(data) {
  if (!data) return;
  const c = canvas();
  const cx = ctx();
  if (data.type === 'line') {
    const scaleX = c.width  / (data.cw || c.width);
    const scaleY = c.height / (data.ch || c.height);
    drawLine(cx, data.x0*scaleX, data.y0*scaleY, data.x1*scaleX, data.y1*scaleY, data.color, data.size, data.erase);
  } else if (data.type === 'fill-pos') {
    const scaleX = c.width  / (data.cw || c.width);
    const scaleY = c.height / (data.ch || c.height);
    floodFill(cx, data.x * scaleX, data.y * scaleY, data.color);
  }
}

// ─── UI helpers ──────────────────────────────────────────────────────────────
function setupCanvas() {
  const c = canvas();
  const wrap = c.parentElement;
  c.width  = wrap.clientWidth  || 800;
  c.height = wrap.clientHeight || 520;
  const cx = ctx();
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, c.width, c.height);
  showOverlay('lobby');
  updateTimer(80);
}

function showOverlay(name) {
  $('overlay-lobby').classList.toggle('hidden', name !== 'lobby');
  $('overlay-roundend').classList.toggle('hidden', name !== 'roundend');
  $('overlay-gameend').classList.toggle('hidden', name !== 'gameend');
}

function hideAllOverlays() {
  $('overlay-lobby').classList.add('hidden');
  $('overlay-roundend').classList.add('hidden');
  $('overlay-gameend').classList.add('hidden');
}

function showGameEndOverlay(players) {
  showOverlay('gameend');
  const fs = $('final-scores');
  fs.innerHTML = '';
  const medals = ['🥇','🥈','🥉'];
  players.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = `final-row rank-${i+1}`;
    row.innerHTML = `
      <div class="final-rank">${medals[i] || (i+1)}</div>
      <div class="final-name">${escHtml(p.name)}${p.id===myId?' (toi)':''}</div>
      <div class="final-score">${p.score} pts</div>
    `;
    fs.appendChild(row);
  });
}

let restartTimer = null;
function startRestartCountdown() {
  clearInterval(restartTimer);
  let t = 15;
  $('restart-countdown').textContent = t;
  restartTimer = setInterval(() => {
    t--;
    if ($('restart-countdown')) $('restart-countdown').textContent = t;
    if (t <= 0) clearInterval(restartTimer);
  }, 1000);
}

function renderWaitingSlots(players) {
  const MAX_SLOTS = 6;
  const container = $('wr-player-slots');
  if (!container) return;

  const countEl = $('overlay-players-count');
  if (countEl) countEl.textContent = `${players.length}/${MAX_SLOTS}`;

  container.innerHTML = '';

  // Filled slots
  players.forEach((p, i) => {
    const isHost = i === 0;
    const isMe   = p.id === myId;
    const color  = AVATAR_COLORS[i % AVATAR_COLORS.length];
    const div    = document.createElement('div');
    div.className = 'wr-slot filled' + (isMe ? ' is-me' : '');
    div.innerHTML = `
      <div class="wr-slot-avatar" style="background:${color}30;color:${color}">
        ${escHtml(p.name.charAt(0).toUpperCase())}
      </div>
      <span class="wr-slot-name">
        ${escHtml(p.name)}${isMe ? ' <span class="wr-slot-badge">(toi)</span>' : ''}
      </span>
      ${isHost ? '<span class="wr-slot-crown">👑</span>' : ''}
    `;
    container.appendChild(div);
  });

  // Empty slots
  for (let i = players.length; i < MAX_SLOTS; i++) {
    const div = document.createElement('div');
    div.className = 'wr-slot empty';
    div.innerHTML = `<span class="wr-slot-badge" style="margin-left:8px">En attente…</span>`;
    container.appendChild(div);
  }
}

function updatePlayers(players) {
  const list = $('players-list');
  list.innerHTML = '';
  players.forEach((p, i) => {
    const div = document.createElement('div');
    div.className = 'player-item' +
      (p.id === myId ? ' me' : '') +
      (p.isDrawing ? ' drawing' : '');
    const color = AVATAR_COLORS[i % AVATAR_COLORS.length];
    div.innerHTML = `
      <div class="player-avatar" style="background:${color}20;color:${color}">
        ${escHtml(p.name.charAt(0).toUpperCase())}
      </div>
      <div class="player-info">
        <div class="player-name">${escHtml(p.name)}${p.id===myId?' ✨':''}</div>
        <div class="player-score">${p.score} pts</div>
      </div>
      ${p.isDrawing ? '<span class="player-badge">✏️</span>' : ''}
    `;
    list.appendChild(div);
  });
}

function updateRoundInfo(round, max) {
  $('round-num').textContent = round;
  $('round-max').textContent = max;
}

function updateTimer(t) {
  $('timer-text').textContent = t;
  maxTime = maxTime || 80;
  const circumference = 2 * Math.PI * 20; // r=20
  const offset = circumference * (1 - t / 80);
  const circle = $('timer-circle');
  circle.style.strokeDashoffset = offset;
  circle.classList.toggle('warn',   t <= 30 && t > 10);
  circle.classList.toggle('danger', t <= 10);
}

function addChatMessage(msg) {
  const chat = $('chat-messages');
  const div = document.createElement('div');

  if (msg.type === 'system') {
    div.className = 'chat-msg system';
    div.textContent = msg.text;
  } else if (msg.type === 'correct') {
    div.className = 'chat-msg correct';
    div.textContent = msg.text;
  } else if (msg.type === 'guess' || msg.type === 'msg') {
    div.className = 'chat-msg guess';
    div.innerHTML = `<span class="sender">${escHtml(msg.name)}:</span>${escHtml(msg.text)}`;
  }

  chat.appendChild(div);
  chat.scrollTop = chat.scrollHeight;
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function sendGuess() {
  const input = $('chat-input');
  const text = input.value.trim();
  if (!text || !socket) return;
  socket.emit('chat:guess', { roomId: myRoom, text });
  input.value = '';
}

document.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const ci = $('chat-input');
    if (document.activeElement === ci || $('page-sketch-game').classList.contains('active')) {
      ci?.focus();
      sendGuess();
    }
  }
});

function startGame() {
  if (!socket) return;
  socket.emit('game:start', { roomId: myRoom });
}

function leaveGame() {
  if (socket) { socket.disconnect(); socket = null; }
  showPage('home');
  $('overlay-lobby').classList.remove('hidden');
  $('overlay-roundend').classList.add('hidden');
  $('overlay-gameend').classList.add('hidden');
  $('chat-messages').innerHTML = '';
  $('players-list').innerHTML  = '';
  $('word-display').textContent = 'En attente...';
  $('word-choices').classList.add('hidden');
}

window.addEventListener('resize', resizeCanvas);
