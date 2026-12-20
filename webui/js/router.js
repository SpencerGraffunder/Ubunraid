// router.js — hash router (#/Main, #/Settings/<section>, #/Tools/<section>, …)
// Page modules are lazy ES modules: render(ctx) -> html, mount(ctx, root) -> cleanup.
import { qs, esc } from './util.js';

/** Top-level nav: identical order & casing to Unraid 7. */
export const NAV = [
  { id: 'Main', label: 'Main' },
  { id: 'Shares', label: 'Shares' },
  { id: 'Apps', label: 'Apps' },
  { id: 'Docker', label: 'Docker' },
  { id: 'VMs', label: 'VMs' },
  { id: 'Activity', label: 'Activity' },
  { id: 'Settings', label: 'Settings' },
  { id: 'Tools', label: 'Tools' },
];

const ROUTES = [
  // Dashboard is the default landing page (issue #1): ROUTES[0] is the
  // fallback route, and it is intentionally absent from NAV — you reach it
  // by clicking the UBUNRAID wordmark/logo, never a nav-tab label.
  { id: 'Dashboard', load: () => import('./pages/dashboard.js') },
  { id: 'Main', load: () => import('./pages/main.js') },
  { id: 'Shares', load: () => import('./pages/shares.js') },
  { id: 'Apps', load: () => import('./pages/apps.js') },
  { id: 'Docker', load: () => import('./pages/docker.js') },
  { id: 'VMs', load: () => import('./pages/vms.js') },
  { id: 'Activity', load: () => import('./pages/activity.js') },
  { id: 'Settings', children: true, load: () => import('./pages/settings.js') },
  { id: 'Tools', children: true, load: () => import('./pages/tools.js') },
  { id: 'Boot', load: () => import('./pages/boot.js') },
  { id: 'login', load: () => import('./pages/login.js'), bare: true },
];

/** Settings menu, grouped Unraid-style. `api` = GET/PUT /api/settings/<api>. */
export const SETTINGS_MENU = [
  {
    group: 'System',
    items: [
      { key: 'management', label: 'Management' },
      { key: 'identification', label: 'Identification', api: 'identification' },
      { key: 'display', label: 'Display Settings', api: 'display' },
      { key: 'datetime', label: 'Date & Time', api: 'identification', note: 'folded into Identification' },
      { key: 'network', label: 'Network Settings', api: 'network' },
      { key: 'usb', label: 'Boot Device Mode', api: 'usb' },
      { key: 'boot', label: 'Boot Device', href: '#/Boot' },
    ],
  },
  {
    group: 'Network access',
    items: [
      { key: 'access', label: 'Management Access', api: 'access' },
      { key: 'smb', label: 'SMB', api: 'smb' },
      { key: 'nfs', label: 'NFS', api: 'nfs' },
      { key: 'ftp', label: 'FTP', stub: 'M2 — vsftpd settings' },
      { key: 'users', label: 'Users', api: 'users' },
    ],
  },
  {
    group: 'Shares & disks',
    items: [
      { key: 'share', label: 'Share Defaults', api: 'share' },
      { key: 'disk', label: 'Disk Settings', api: 'disk' },
      { key: 'scheduler', label: 'Schedule', api: 'scheduler' },
    ],
  },
  {
    group: 'Services',
    items: [
      { key: 'docker', label: 'Docker', api: 'docker' },
      { key: 'vm', label: 'VM Manager', api: 'vm' },
      { key: 'cpupin', label: 'CPU Pinning', stub: 'M3' },
    ],
  },
  {
    group: 'Notifications',
    items: [
      { key: 'notifications', label: 'Notifications', api: 'notifications' },
      { key: 'smtp', label: 'SMTP Email', api: 'smtp' },
    ],
  },
  {
    group: 'Logging',
    items: [{ key: 'syslog', label: 'Syslog Settings', api: 'syslog' }],
  },
  {
    group: 'WebUI',
    items: [
      { key: 'web', label: 'WebUI Settings', api: 'web' },
      { key: 'terminal', label: 'Web Terminal', stub: 'M2 — xterm.js over daemon pty' },
      { key: 'language', label: 'Language', stub: 'planned' },
    ],
  },
];

export const TOOLS_MENU = [
  {
    group: 'Log',
    items: [
      { key: 'syslog', label: 'Syslog' },
      { key: 'ubunraid', label: 'Ubunraid Log' },
      { key: 'dmesg', label: 'dmesg' },
      { key: 'parity', label: 'Parity History' },
      { key: 'mover', label: 'Mover Log' },
      { key: 'dockerlogs', label: 'Docker Logs' },
      { key: 'vmlogs', label: 'VM Logs' },
      { key: 'logs', label: 'Logs (rotate / delete)' },
    ],
  },
  {
    group: 'System',
    items: [
      { key: 'info', label: 'System Info' },
      { key: 'usage', label: 'Share Usage' },
      { key: 'search', label: 'Search' },
      { key: 'ports', label: 'Prohibited Ports' },
      { key: 'diagnostics', label: 'Diagnostics' },
      { key: 'newdev', label: 'New Device', stub: 'M2' },
      { key: 'updates', label: 'Apply Updates', stub: 'M2 — /api/update*' },
      { key: 'terminal', label: 'Terminal', stub: 'M2 — xterm.js' },
      { key: 'perms', label: 'Permissions', stub: 'M2' },
    ],
  },
];

const state = {
  outlet: null,
  subnavEl: null,
  navEl: null,
  guard: null,
  cleanup: null,
  current: null,
  sticky: {},
  pending: 0,
};

export function parseHash(hash = location.hash) {
  const raw = (hash || '').replace(/^#/, '') || '/Dashboard';
  const [pathPart, queryPart = ''] = raw.split('?');
  let segs = pathPart.split('/').filter(Boolean);
  if (!segs.length) segs = ['Dashboard'];
  const seg0 = segs[0].charAt(0).toUpperCase() + segs[0].slice(1);
  const query = { ...state.sticky, ...Object.fromEntries(new URLSearchParams(queryPart)) };
  return { seg0, rest: segs.slice(1), query, path: '/' + segs.join('/') };
}

function findRoute(seg0) {
  return ROUTES.find((r) => r.id.toLowerCase() === String(seg0).toLowerCase()) || ROUTES[0];
}

export function navigate(to, { replace = false } = {}) {
  const hash = to.startsWith('#') ? to : '#' + (to.startsWith('/') ? to : '/' + to);
  if (location.hash === hash) return render();
  if (replace) {
    // replaceState does NOT fire hashchange — render here or the view never updates.
    history.replaceState(null, '', hash);
    return render();
  }
  location.hash = hash;
}

export function setGuard(fn) {
  state.guard = fn;
}

export function routeHref(id, section) {
  return '#' + (section ? `/${id}/${section}` : `/${id}`);
}

export async function render() {
  const { seg0, rest, query, path } = parseHash();
  const route = findRoute(seg0);
  const ctx = { params: { section: rest[0] || '' }, query, path, route: route.id, navigate };

  if (state.guard) {
    const redirect = state.guard(ctx);
    if (redirect) return navigate(redirect, { replace: true });
  }

  const token = ++state.pending;
  const outlet = state.outlet;
  if (!outlet) return;
  if (state.cleanup) {
    try {
      state.cleanup();
    } catch (e) {
      console.warn('page cleanup', e);
    }
    state.cleanup = null;
  }
  document.body.classList.remove('has-subnav');
  outlet.innerHTML = pageSkeleton();
  let mod;
  try {
    mod = await route.load();
  } catch (e) {
    outlet.innerHTML = `<div class="card"><div class="card-body"><h3>Could not load ${esc(route.id)}</h3>
      <p class="muted">${esc(e?.message || e)}</p><p><button class="btn" type="button" onclick="location.reload()">Reload</button></p></div></div>`;
    return;
  }
  if (token !== state.pending) return;
  state.current = { route, ctx, mod };

  const html = await mod.render(ctx);
  if (token !== state.pending) return;
  outlet.innerHTML = html;
  document.title = (typeof mod.title === 'function' ? mod.title(ctx) : mod.title) || route.id;

  const sub = mod.subnav ? await mod.subnav(ctx) : '';
  if (sub) {
    document.body.classList.add('has-subnav');
    if (state.subnavEl) {
      state.subnavEl.innerHTML = sub;
      state.subnavEl.hidden = false;
    }
  } else if (state.subnavEl) {
    state.subnavEl.innerHTML = '';
    state.subnavEl.hidden = true;
  }

  markActiveNav(route.id);
  try {
    const c = mod.mount ? await mod.mount(ctx, outlet) : null;
    if (token !== state.pending) {
      if (typeof c === 'function') c();
      return;
    }
    state.cleanup = typeof c === 'function' ? c : null;
  } catch (e) {
    console.error('page mount failed', e);
  }
  if (!route.bare) window.scrollTo(0, 0);
}

function markActiveNav(id) {
  if (!state.navEl) return;
  for (const a of state.navEl.querySelectorAll('a[data-nav]')) {
    a.classList.toggle('on', a.dataset.nav === id);
    if (a.dataset.nav === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function pageSkeleton() {
  return `<div class="card"><div class="card-body">
    ${Array.from({ length: 5 }, () => '<div class="sk sk-row" style="margin:.9rem 0"></div>').join('')}
  </div></div>`;
}

export function startRouter({ outlet, subnav, nav, guard, sticky } = {}) {
  state.outlet = typeof outlet === 'string' ? qs(outlet) : outlet;
  state.subnavEl = typeof subnav === 'string' ? qs(subnav) : subnav;
  state.navEl = typeof nav === 'string' ? qs(nav) : nav;
  state.guard = guard || null;
  state.sticky = sticky || {};
  addEventListener('hashchange', () => render());
  return render();
}

export const currentRoute = () => state.current;
export const currentCtx = () => state.current?.ctx || parseHash();
