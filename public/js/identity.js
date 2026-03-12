// ─── PixelParty Identity & Social System ──────────────────────────────────

const GENDER_ICONS = { homme: '♂', femme: '♀', autre: '⚧' };
let identitySocket  = null;
let onlineUsers     = [];   // [{ tag, pseudo }]
let pendingInvite   = null;
let _prevOnlineTags = new Set();

// ── Storage helpers ────────────────────────────────────────────────────────

function getProfile() {
  const pseudo  = localStorage.getItem('pp_pseudo');
  const tag     = localStorage.getItem('pp_tag');
  const gender  = localStorage.getItem('pp_gender');
  return (pseudo && tag && gender) ? { pseudo, tag, gender } : null;
}

function getFriends() {
  try { return JSON.parse(localStorage.getItem('pp_friends') || '[]'); }
  catch { return []; }
}

function saveFriends(f) { localStorage.setItem('pp_friends', JSON.stringify(f)); }

function generateTag() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let t = '#';
  for (let i = 0; i < 4; i++) t += chars[Math.floor(Math.random() * chars.length)];
  return t;
}

// ── Onboarding ─────────────────────────────────────────────────────────────

function completeOnboarding() {
  const input  = document.getElementById('ob-pseudo');
  const pseudo = (input ? input.value.trim() : '').slice(0, 16);
  if (!pseudo) { if (input) input.focus(); return; }
  const sel    = document.getElementById('ob-gender');
  const gender = sel ? sel.value : 'autre';
  const tag    = generateTag();
  localStorage.setItem('pp_pseudo', pseudo);
  localStorage.setItem('pp_tag',    tag);
  localStorage.setItem('pp_gender', gender);
  const modal = document.getElementById('onboarding-modal');
  if (modal) modal.style.display = 'none';
  initIdentity();
}

// ── Init ───────────────────────────────────────────────────────────────────

function initIdentity() {
  const profile = getProfile();
  if (!profile) {
    const modal = document.getElementById('onboarding-modal');
    if (modal) modal.style.display = 'flex';
    return;
  }
  renderProfileWidget(profile);
  connectIdentitySocket(profile);
  if (typeof initNotifications === 'function') initNotifications();
  // Fire hook for pages that need to react after identity is ready
  if (typeof window.onIdentityReady === 'function') window.onIdentityReady();
  window._identityReady = true;
}

// ── Profile widget ─────────────────────────────────────────────────────────

function renderProfileWidget(profile) {
  const widget = document.getElementById('profile-widget');
  if (!widget) return;
  const icon = GENDER_ICONS[profile.gender] || '⚧';
  widget.innerHTML = `
    <div class="profile-pill" id="profile-pill" onclick="toggleFriendsPanel(event)">
      <span class="profile-gender">${icon}</span>
      <span class="profile-name">${escHtml(profile.pseudo)}</span>
      <span class="profile-tag-label">${escHtml(profile.tag)}</span>
      <span class="notif-badge" id="notif-badge" style="display:none">!</span>
    </div>
    <div id="friends-panel" class="friends-panel">
      <div class="fp-header">
        <span>Amis</span>
        <button class="fp-close" onclick="toggleFriendsPanel(event)">✕</button>
      </div>
      <div class="fp-add">
        <input id="friend-tag-input" type="text" placeholder="Pseudo#XXXX" maxlength="24"
               onkeydown="if(event.key==='Enter')addFriend()" />
        <button class="btn btn-secondary sm" onclick="addFriend()">+</button>
      </div>
      <div id="friends-list"></div>
    </div>
  `;
  renderFriendsList();
}

function toggleFriendsPanel(e) {
  if (e) e.stopPropagation();
  const panel = document.getElementById('friends-panel');
  if (panel) panel.classList.toggle('fp-open');
}

document.addEventListener('click', (e) => {
  const widget = document.getElementById('profile-widget');
  const panel  = document.getElementById('friends-panel');
  if (panel && widget && !widget.contains(e.target)) {
    panel.classList.remove('fp-open');
  }
});

// ── Friends management ─────────────────────────────────────────────────────

function addFriend() {
  const input = document.getElementById('friend-tag-input');
  if (!input) return;
  const val = input.value.trim();
  const m   = val.match(/^(.+)(#[A-Z0-9]{3,5})$/i);
  if (!m) { showToast('Format attendu : Pseudo#XXXX'); return; }
  const tag    = m[2].toUpperCase();
  const pseudo = m[1].trim();
  const me     = getProfile();
  if (me && tag === me.tag) { showToast('C\'est ton propre tag !'); return; }
  const friends = getFriends();
  if (friends.find(f => f.tag === tag)) { showToast('Déjà dans ta liste !'); return; }
  friends.push({ pseudo, tag });
  saveFriends(friends);
  input.value = '';
  renderFriendsList();
  renderWaitingFriends();
  showToast(`${pseudo}${tag} ajouté !`);
}

function removeFriend(tag) {
  saveFriends(getFriends().filter(f => f.tag !== tag));
  renderFriendsList();
  renderWaitingFriends();
}

function renderFriendsList() {
  const list = document.getElementById('friends-list');
  if (!list) return;
  const friends   = getFriends();
  const onlineTags = new Set(onlineUsers.map(u => u.tag));
  if (!friends.length) {
    list.innerHTML = '<div class="fp-empty">Aucun ami pour l\'instant.<br>Ajoute quelqu\'un avec son <b>#tag</b> !</div>';
    return;
  }
  // Sort: online first
  const sorted = [...friends].sort((a, b) => {
    const ao = onlineTags.has(a.tag) ? 0 : 1;
    const bo = onlineTags.has(b.tag) ? 0 : 1;
    return ao - bo;
  });
  list.innerHTML = sorted.map(f => {
    const online = onlineTags.has(f.tag);
    return `
      <div class="friend-item">
        <span class="presence-dot ${online ? 'dot-online' : 'dot-offline'}"></span>
        <span class="fi-name">${escHtml(f.pseudo)}<span class="fi-tag">${escHtml(f.tag)}</span></span>
        <button class="fi-remove" onclick="removeFriend('${escHtml(f.tag)}')" title="Retirer">✕</button>
      </div>
    `;
  }).join('');
}

// ── Waiting room friends (invite list shown in lobby) ──────────────────────

function renderWaitingFriends(roomId, gameName) {
  if (roomId && gameName) window.currentGameContext = { roomId, gameName };
  const ctx       = window.currentGameContext;
  const container = document.getElementById('waiting-friends-list');
  if (!container) return;
  const friends    = getFriends();
  const onlineTags = new Set(onlineUsers.map(u => u.tag));
  const online     = friends.filter(f => onlineTags.has(f.tag));

  if (!online.length) {
    container.innerHTML = '<div class="wf-empty">Aucun ami en ligne pour l\'instant.</div>';
    return;
  }
  container.innerHTML = online.map(f => `
    <div class="wf-item">
      <span class="presence-dot dot-online"></span>
      <span class="wf-name">${escHtml(f.pseudo)}<span class="fi-tag">${escHtml(f.tag)}</span></span>
      <button class="btn btn-secondary sm wf-invite-btn"
              onclick="inviteFriend('${escHtml(f.tag)}','${escHtml(f.pseudo)}',this)"
              ${!ctx ? 'disabled title="Lance une partie d\'abord"' : ''}>Inviter</button>
    </div>
  `).join('');
}

function inviteFriend(tag, pseudo, btnEl) {
  const ctx = window.currentGameContext;
  if (!ctx) { showToast('Lance une partie d\'abord !'); return; }
  if (!identitySocket || !identitySocket.connected) { showToast('Connexion en cours…'); return; }
  const me = getProfile();
  identitySocket.emit('user:invite', {
    targetTag:     tag,
    roomId:        ctx.roomId,
    gameName:      ctx.gameName,
    inviterPseudo: me ? me.pseudo : '?',
    inviterTag:    me ? me.tag    : '#???',
  });
  if (btnEl) { btnEl.textContent = '✓ Envoyé'; btnEl.disabled = true; }
}

// ── Socket (identity/social) ───────────────────────────────────────────────

function connectIdentitySocket(profile) {
  identitySocket = io();
  identitySocket.on('connect', () => {
    identitySocket.emit('user:register', {
      pseudo: profile.pseudo,
      tag:    profile.tag,
      gender: profile.gender,
    });
  });
  identitySocket.on('users:presence', (users) => {
    const newTags  = new Set((users || []).map(u => u.tag));
    const myTag    = profile.tag;
    const friends  = getFriends();

    // Notify for each friend that just came online
    friends.forEach(f => {
      if (newTags.has(f.tag) && !_prevOnlineTags.has(f.tag) && f.tag !== myTag) {
        pushNotif('Ami en ligne 🟢', `${f.pseudo}${f.tag} vient de se connecter !`, `online-${f.tag}`);
      }
    });

    _prevOnlineTags = newTags;
    onlineUsers = users || [];
    renderFriendsList();
    renderWaitingFriends();
  });
  identitySocket.on('user:invited', (data) => {
    showInviteNotification(data);
  });
}

// ── Invite notification ────────────────────────────────────────────────────

function showInviteNotification({ roomId, gameName, inviterPseudo, inviterTag }) {
  pendingInvite = { roomId, gameName };
  pushNotif(`Invitation 🎮 ${gameName}`, `${inviterPseudo}${inviterTag} t'invite à jouer !`, 'invite');
  const notif = document.getElementById('invite-notification');
  if (!notif) return;
  const fromEl = document.getElementById('invite-from');
  const gameEl = document.getElementById('invite-game');
  if (fromEl) fromEl.textContent = `${inviterPseudo}${inviterTag}`;
  if (gameEl) gameEl.textContent = gameName;
  notif.classList.add('inv-visible');
}

function acceptInvite() {
  if (!pendingInvite) return;
  const { roomId, gameName } = pendingInvite;
  dismissInvite();
  const routes = {
    'Dessine & Devine': () => autoJoinSketch(roomId),
    'Quiz Éclair':      () => { window.location = `/quiz.html?room=${roomId}&auto=1`; },
    'Bombe à Mots':     () => { window.location = `/bomb.html?room=${roomId}&auto=1`; },
    'Menteur !':        () => { window.location = `/liar.html?room=${roomId}&auto=1`; },
  };
  const fn = routes[gameName];
  if (fn) fn();
}

function dismissInvite() {
  pendingInvite = null;
  const n = document.getElementById('invite-notification');
  if (n) n.classList.remove('inv-visible');
}

// ── Auto-join sketch (from another page via invite) ────────────────────────

function autoJoinSketch(roomId) {
  const profile = getProfile();
  if (!profile) return;
  const path = window.location.pathname;
  if (path !== '/' && !path.endsWith('index.html')) {
    window.location = `/?room=${roomId}&auto=1`;
    return;
  }
  const ni = document.getElementById('input-name');
  const ri = document.getElementById('input-room');
  if (ni) ni.value = profile.pseudo;
  if (ri) ri.value = roomId;
  if (typeof joinSketchRoom === 'function') joinSketchRoom();
}

// ── Utility ────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function showToast(msg) {
  let t = document.getElementById('pp-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'pp-toast';
    t.className = 'pp-toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('toast-show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('toast-show'), 2500);
}

// ── Boot ───────────────────────────────────────────────────────────────────

window.addEventListener('DOMContentLoaded', () => {
  // Enter key in onboarding
  const obInput = document.getElementById('ob-pseudo');
  if (obInput) obInput.addEventListener('keydown', e => { if (e.key === 'Enter') completeOnboarding(); });

  initIdentity();
});
