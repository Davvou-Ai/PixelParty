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
  // Detect iOS vs macOS Safari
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

// ── Main init (called once identity is ready) ─────────────────────────────────

async function initNotifications() {
  await _registerSW();

  if (!('Notification' in window)) return; // browser doesn't support it

  if (Notification.permission === 'granted') return; // already OK
  if (Notification.permission === 'denied')  return; // user blocked — respect choice

  if (_isSafari() && !_isPWA()) {
    // Safari without PWA install: can't request — show install banner instead
    _showPWABanner();
    return;
  }

  // All other browsers (Chrome, Firefox, Edge, Safari PWA): ask for permission
  await Notification.requestPermission();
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
