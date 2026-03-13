// ─── PixelParty – Browser Notifications ──────────────────────────────────────

// ── Detect environment ────────────────────────────────────────────────────────

function _isSafari() {
  return /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
}

function _isPWA() {
  return window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true;
}

// ── Register service worker ───────────────────────────────────────────────────

async function _registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try { await navigator.serviceWorker.register('/sw.js'); } catch (e) { /* ignore */ }
}

// ── PWA install banner (Safari non-PWA) ──────────────────────────────────────

function _showPWABanner() {
  if (document.getElementById('pwa-banner')) return;
  const banner = document.createElement('div');
  banner.id = 'pwa-banner';
  banner.className = 'pwa-banner';
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const instruction = isIOS
    ? 'Appuie sur <strong>Partager ⬆</strong> puis <strong>"Sur l\'écran d\'accueil"</strong>'
    : 'Ouvre le menu <strong>Fichier → Ajouter au Dock</strong>';
  banner.innerHTML = `
    <div class="pwa-content">
      <span class="pwa-icon">📲</span>
      <div class="pwa-text">
        <strong>Active les notifications</strong>
        <span>Sur Safari : ${instruction}</span>
      </div>
      <button class="pwa-close" onclick="document.getElementById('pwa-banner').remove()">✕</button>
    </div>
  `;
  document.body.appendChild(banner);
}

// ── Persuasion modal ──────────────────────────────────────────────────────────

function _showNotifPermissionModal() {
  if (document.getElementById('notif-permission-modal')) return;
  const modal = document.createElement('div');
  modal.id = 'notif-permission-modal';
  modal.className = 'notif-perm-overlay';
  modal.innerHTML = `
    <div class="notif-perm-box">
      <button class="notif-perm-dismiss" onclick="_dismissNotifModal(true)" title="Fermer">✕</button>
      <div class="notif-perm-icon">🔔</div>
      <h2>Ne rate aucune partie !</h2>
      <p>Active les notifications pour :</p>
      <ul class="notif-perm-list">
        <li>🟢 Savoir quand un ami se connecte</li>
        <li>🎮 Recevoir les invitations en temps réel</li>
        <li>🏆 Être alerté des résultats de partie</li>
      </ul>
      <div class="notif-perm-actions">
        <button class="btn btn-primary full" onclick="_requestNotifPermission()">
          🔔 Activer les notifications
        </button>
        <button class="btn btn-ghost full" style="margin-top:8px" onclick="_dismissNotifModal(false)">
          Plus tard
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  // Animate in
  requestAnimationFrame(() => modal.classList.add('notif-perm-visible'));
}

async function _requestNotifPermission() {
  _closeNotifModal();
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    // Small celebration toast
    if (typeof showToast === 'function') showToast('Notifications activées ! 🎉');
  }
}

function _dismissNotifModal(permanent) {
  if (permanent) localStorage.setItem('pp_notif_dismissed', '1');
  _closeNotifModal();
}

function _closeNotifModal() {
  const modal = document.getElementById('notif-permission-modal');
  if (!modal) return;
  modal.classList.remove('notif-perm-visible');
  setTimeout(() => modal.remove(), 300);
}

// ── Main init (called once identity is ready) ─────────────────────────────────

async function initNotifications() {
  await _registerSW();

  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') return;
  if (Notification.permission === 'denied')  return;

  // User permanently dismissed it
  if (localStorage.getItem('pp_notif_dismissed') === '1') return;

  if (_isSafari() && !_isPWA()) {
    _showPWABanner();
    return;
  }

  // Show persuasion modal after a short delay (don't bombard immediately)
  setTimeout(() => _showNotifPermissionModal(), 3000);
}

// ── Send a native notification ────────────────────────────────────────────────

function pushNotif(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, {
    body,
    icon:  '/icons/icon.svg',
    badge: '/icons/icon.svg',
    tag:   tag || 'pixelparty',
  });
  n.onclick = () => { window.focus(); n.close(); };
}
