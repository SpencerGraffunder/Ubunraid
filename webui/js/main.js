// main.js — bootstrap: mock? → /api/status → auth gate → state → chrome → router → SSE.
import { installSprite } from './icons.js';
import * as api from './api.js';
import * as store from './store.js';
import { startRouter, navigate, parseHash } from './router.js';
import { mountChrome, toast, icon } from './ui.js';
import { connectSse, closeSse } from './sse.js';

const urlParams = new URLSearchParams(location.search);
const hashParams = new URLSearchParams((location.hash.split('?')[1] || ''));

/** ?mock=1|rich|min|usb (works in the query string or after the hash). */
function mockVariant() {
  const raw = urlParams.get('mock') ?? hashParams.get('mock');
  if (raw === null) return null;
  if (raw === '' || raw === '1' || raw === 'true') return 'rich';
  return ['min', 'usb', 'rich'].includes(raw) ? raw : 'rich';
}

function guard(ctx) {
  const st = store.S.status;
  const onLogin = ctx.route === 'login';
  const bypass = sessionStorage.getItem('ub:bypass') === '1';
  if (st?.need_password && !bypass) return onLogin ? null : '/login?mode=setpw';
  if (!store.S.me && !onLogin && !st?.insecure && !(st?.need_password && bypass)) return '/login';
  if (store.S.me && onLogin) return '/Main';
  return null;
}

let chromeCleanup = null;
async function afterAuth() {
  if (!store.snap()) await store.forceRefresh();
  if (!chromeCleanup) chromeCleanup = mountChrome();
  api.getSettings('display').then((d) => {
    if (d?.temperature_unit) store.S.prefs.tempUnit = d.temperature_unit;
  }).catch(() => {});
  connectSse();
  const ver = store.S.status?.version || store.system()?.version;
  if (ver) document.querySelector('#brand')?.setAttribute('title', `Ubunraid ${ver}`);
  if (store.S.status?.insecure) showInsecureChip();
}

function showInsecureChip() {
  const host = document.getElementById('tb-right');
  if (!host || document.getElementById('insecure-chip')) return;
  const a = document.createElement('a');
  a.id = 'insecure-chip';
  a.className = 'chip-warn';
  a.href = '#/login?mode=setpw';
  a.title = 'No root password set — the web UI is open to anyone on this network';
  a.innerHTML = `${icon('lock')}<span>unprotected</span>`;
  host.prepend(a);
}

async function boot() {
  installSprite();
  const variant = mockVariant();
  if (variant) {
    try {
      const { installMock } = await import('./mock.js');
      const p = new URLSearchParams(urlParams);
      for (const [k, v] of hashParams) if (!p.has(k)) p.set(k, v);
      const info = await installMock(variant, p);
      document.body.dataset.mock = info.variant;
    } catch (e) {
      fatal(`Mock mode needs the fixtures/ folder (${e.message}).`);
      return;
    }
  }

  let status;
  try {
    status = await api.getStatus();
  } catch (e) {
    if (e?.status === 401) status = { need_password: false, insecure: false, version: '?' };
    else {
      fatal(`Ubunraid service unreachable: ${e.message}`, true);
      return;
    }
  }
  store.setStatus(status);

  if (!status.need_password) {
    try {
      store.setMe(await api.getMe());
    } catch (e) {
      if (!e.isAuth) {
        fatal(`Cannot read the session: ${e.message}`, true);
        return;
      }
      store.setMe(null);
    }
  }

  if (!location.hash || location.hash === '#') history.replaceState(null, '', '#/Main');

  if (store.S.me) await afterAuth();
  await startRouter({ outlet: '#outlet', subnav: '#subnav', nav: '#nav', guard, sticky: variant ? { mock: variant === 'rich' ? '1' : variant } : {} });

  addEventListener('ub:authed', async () => {
    await afterAuth();
    navigate('/Main');
  });
  store.on('unauthorized', () => {
    closeSse();
    // A 401 while authenticated means the SERVER rejected the session
    // (password rotated / machine secret gone) — say so on the login card
    // instead of an anonymous form (issue #19).
    if (store.S.me) store.S.sessionEnded = true;
    store.setMe(null);
    navigate('/login', { replace: true });
  });
  document.getElementById('boot-splash')?.remove();
}

function fatal(message, offerRetry = false) {
  const outlet = document.getElementById('outlet');
  const splash = document.getElementById('boot-splash');
  splash?.remove();
  if (outlet) {
    outlet.innerHTML = `<div class="card"><div class="card-body">
      <h3>Ubunraid web UI could not start</h3>
      <p class="muted break">${message}</p>
      <p>Check that <code>ubunraid.service</code> is running on this machine
      (<code>systemctl status ubunraid</code>), then reload.</p>
      ${offerRetry ? '<button class="btn" type="button" onclick="location.reload()">Reload</button>' : ''}
    </div></div>`;
  }
  const nav = document.getElementById('nav');
  if (nav) nav.innerHTML = '';
}

let lastErrToast = 0;
addEventListener('unhandledrejection', (e) => {
  const msg = e.reason?.message || String(e.reason || '');
  if (/abort/i.test(msg) || e.reason?.name === 'AbortError') return;
  if (Date.now() - lastErrToast > 8000) {
    lastErrToast = Date.now();
    toast('Unexpected error', { level: 'err', detail: msg });
  }
  console.error(e.reason);
});

boot().catch((e) => {
  console.error(e);
  fatal(`Startup failed: ${e?.message || e}`, true);
});
