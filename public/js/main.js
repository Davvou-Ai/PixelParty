// ─── Page navigation ─────────────────────────────────────────────────────────
function showPage(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const target = document.getElementById('page-' + name);
  if (target) target.classList.add('active');
}

function showSketchLobby() {
  showPage('sketch-lobby');
}

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function generateRoomCode() {
  const code = genRoomCode();
  const el = document.getElementById('input-room');
  if (el) el.value = code;
  return code;
}

function joinSketchRoom() {
  const name = document.getElementById('input-name').value.trim();
  let   room = document.getElementById('input-room').value.trim().toUpperCase();

  if (!name) { alert('Entre un pseudo !'); return; }
  if (!room) { room = genRoomCode(); document.getElementById('input-room').value = room; }

  localStorage.setItem('pp_pseudo', name);

  initSocket();
  setupToolbar();
  initCanvasEvents();

  // Wait for socket connect then join
  socket.once('connect', () => {
    socket.emit('room:join', { roomId: room, name });
  });
  // If already connected
  if (socket.connected) {
    socket.emit('room:join', { roomId: room, name });
  }
}

// ─── Auto-play helpers (called from home page card buttons) ───────────────────
function autoPlaySketch(roomId) {
  const profile = typeof getProfile === 'function' ? getProfile() : null;
  if (!profile) return; // onboarding modal will show
  const code = roomId || genRoomCode();
  const ni = document.getElementById('input-name');
  const ri = document.getElementById('input-room');
  if (ni) ni.value = profile.pseudo;
  if (ri) ri.value = code;
  window.currentGameContext = { roomId: code, gameName: 'Dessine & Devine' };
  joinSketchRoom();
  setTimeout(() => {
    if (typeof renderWaitingFriends === 'function') renderWaitingFriends(code, 'Dessine & Devine');
  }, 300);
}

function autoPlayGame(page) {
  const code = genRoomCode();
  window.location = `/${page}.html?room=${code}&auto=1`;
}

// ─── Particles helper ────────────────────────────────────────────────────────
function spawnParticlesInto(containerId, count) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const colors = ['#7c6aff','#ff6ab0','#6affca','#facc15'];
  for (let i = 0; i < count; i++) {
    const p = document.createElement('div');
    p.className = 'particle';
    p.style.left     = Math.random() * 100 + 'vw';
    p.style.bottom   = '-10px';
    p.style.background = colors[Math.floor(Math.random() * colors.length)];
    p.style.animationDuration  = (6 + Math.random() * 10) + 's';
    p.style.animationDelay     = (Math.random() * 10) + 's';
    p.style.width = p.style.height = (2 + Math.random() * 4) + 'px';
    container.appendChild(p);
  }
}

function spawnParticles() { spawnParticlesInto('particles', 30); }

// ─── Init ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  if (!document.getElementById('page-home')) return; // not on index.html
  showPage('home');
  spawnParticles();

  // Handle invite accept or auto-play redirected from another page
  const qp       = new URLSearchParams(window.location.search);
  const urlRoom  = qp.get('room');
  const isAuto   = qp.get('auto') === '1';

  if (urlRoom && isAuto) {
    // Wait for identity to init (it fires just before this in DOMContentLoaded order)
    setTimeout(() => autoPlaySketch(urlRoom), 50);
  }
});
