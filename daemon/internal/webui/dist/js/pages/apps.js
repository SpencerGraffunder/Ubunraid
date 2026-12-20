// pages/apps.js — #/Apps: browse + search the Unraid Community Applications
// feed (issues #3 / #14). Ubunraid reads the same public app feed CA reads;
// nothing renders from a private store and nothing installs silently: "Add
// container" pre-fills the Docker review form from the app's own template.
import { esc } from '../util.js';
import { icon } from '../icons.js';
import { dialog, toast } from '../ui.js';
import * as api from '../api.js';
import { containerDialog } from './docker.js';

export const title = () => 'Apps';

const st = {
  q: '', category: '', sort: '',
  items: [], total: 0, categories: [], info: {},
  loading: true, error: '', seq: 0,
};

function relTime(secs) {
  if (!secs) return '—';
  const d = Date.now() / 1000 - secs;
  if (d < 86400) return 'today';
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d ago`;
  if (d < 86400 * 365) return `${Math.round(d / 86400 / 30)}mo ago`;
  return `${Math.round(d / 86400 / 365)}y ago`;
}

function hueFor(s) {
  let h = 0;
  for (let i = 0; i < (s || '').length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}

// Letter tile instead of the CA icon URL: the CSP is img-src 'self' and we
// keep it that way — no third-party pixels inside the admin UI.
function tile(a) {
  const c = (a.name || a.repository || '?')[0].toUpperCase();
  return `<span class="apptile" style="background:hsl(${hueFor(a.repository || a.name)} 45% 28%)">${esc(c)}</span>`;
}

const downloads = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n || 0));

export function render() {
  return `<div class="card">
    <div class="card-head">
      <h2>${icon('apps')} Apps</h2>
      <span class="sep"></span>
      <span class="sub" id="apps-sub">${st.loading ? 'loading feed…' : ''}</span>
      <button class="btn sm" data-act="apps-refresh">${icon('refresh')} Refresh feed</button>
    </div>
    <div class="card-body">
      <div class="row" style="gap:.6rem;flex-wrap:wrap">
        <input id="apps-q" type="search" placeholder="Search Community Apps…" value="${esc(st.q)}" aria-label="Search apps" style="max-width:26rem">
        <select id="apps-sort" aria-label="Sort apps">
          <option value=""${st.sort === '' ? ' selected' : ''}>Most downloaded</option>
          <option value="updated"${st.sort === 'updated' ? ' selected' : ''}>Recently updated</option>
          <option value="name"${st.sort === 'name' ? ' selected' : ''}>Name</option>
        </select>
      </div>
      <div class="row" style="gap:.4rem;flex-wrap:wrap;margin-top:.7rem" id="apps-cats"></div>
    </div>
    <div id="apps-list" class="card-body tight"></div>
  </div>`;
}

function subnavHtml() {
  const info = st.info || {};
  const fresh = info.fetched ? `feed updated ${relTime(info.updated || info.fetched)}` : 'feed: never fetched';
  return `<span class="chip">${st.total} of ${info.count || '?'} apps</span>
    <span class="chip">${esc(fresh)}</span>
    ${info.stale ? '<span class="chip-warn" title="Cached feed is older than 12h — a refresh runs automatically">stale feed</span>' : ''}
    ${info.last_error ? `<span class="chip-warn" title="${esc(info.last_error)}">last refresh failed</span>` : ''}`;
}

export function subnav() {
  return subnavHtml();
}

function catsHtml() {
  const chip = (name, label) =>
    `<a class="chip${st.category === name || (!name && !st.category) ? ' on' : ''}" href="#" data-act="apps-cat" data-cat="${esc(name)}">${esc(label)}</a>`;
  return chip('', 'All') + st.categories.slice(0, 10).map((c) => chip(c.name, `${c.name} ${c.count}`)).join('');
}

function rowsHtml() {
  if (st.loading) {
    return Array.from({ length: 6 }, () => '<div class="skel" style="height:3.4rem;margin:.4rem 0"></div>').join('');
  }
  if (st.error) {
    return `<div class="empty"><h3>App feed unreachable</h3><p>${esc(st.error)}</p>
      <div class="row" style="justify-content:center"><button class="btn" data-act="apps-refresh">${icon('refresh')} Retry</button></div></div>`;
  }
  if (!st.items.length) {
    return `<div class="empty"><h3>No apps match</h3>
      <p>Try another term${st.category ? ` or clear the ${esc(st.category)} category` : ''}. The feed only lists
      containers reviewed by the Community Applications maintainers.</p></div>`;
  }
  return `<table class="tbl apps-tbl"><tbody>
    ${st.items.map((a) => `<tr data-act="apps-open" data-repo="${esc(a.repository)}" tabindex="0">
      <td class="app-tile-td">${tile(a)}</td>
      <td class="nowrap"><b>${esc(a.name)}</b><div class="tiny muted">${esc(a.repository)}</div></td>
      <td class="tiny muted app-desc">${esc(a.overview)}</td>
      <td class="num tiny muted nowrap" title="${esc(String(a.downloads || 0))} downloads">${downloads(a.downloads)}</td>
      <td class="tiny muted nowrap" title="template last scanned">${relTime(a.updated)}</td>
    </tr>`).join('')}
  </tbody></table>`;
}

let rootEl = null;
const redraw = () => {
  if (!rootEl) return;
  rootEl.querySelector('#apps-list').innerHTML = rowsHtml();
  rootEl.querySelector('#apps-cats').innerHTML = catsHtml();
  const info = st.info || {};
  rootEl.querySelector('#apps-sub').textContent = st.loading ? 'loading feed…'
    : `${st.total} app${st.total === 1 ? '' : 's'}${st.q ? ` for “${st.q}”` : ''}${info.count ? ` · ${info.count} in feed` : ''}`;
  // The router renders the subnav at mount only; async data needs a manual
  // refresh here (same markup, guarded so other routes are untouched).
  const sn = document.getElementById('subnav');
  if (sn && !sn.hidden) sn.innerHTML = subnavHtml();
};

async function load() {
  const mySeq = ++st.seq;
  if (!st.items.length) { st.loading = true; redraw(); }
  try {
    const r = await api.appsCatalog({ q: st.q, category: st.category, sort: st.sort });
    if (mySeq !== st.seq) return;
    st.items = r.items || [];
    st.total = r.total || 0;
    st.categories = r.categories || [];
    st.info = r.info || {};
    st.error = '';
  } catch (e) {
    if (mySeq !== st.seq) return;
    st.error = e?.message || String(e);
    st.items = [];
    st.total = 0;
  }
  if (mySeq !== st.seq) return;
  st.loading = false;
  redraw();
}

function openApp(a) {
  const links = [
    a.project ? `<a href="${esc(a.project)}" target="_blank" rel="noopener noreferrer">Project</a>` : '',
    a.support ? `<a href="${esc(a.support)}" target="_blank" rel="noopener noreferrer">Support</a>` : '',
  ].filter(Boolean).join(' · ');
  dialog({
    title: a.name,
    size: 'wide',
    body: `<div class="stack">
      <div class="row" style="gap:.9rem;align-items:flex-start">
        ${tile(a)}
        <div>
          <div class="big"><b>${esc(a.name)}</b></div>
          <div class="mono tiny muted">${esc(a.repository)}</div>
          <div class="tiny muted" style="margin-top:.3rem">${(a.categories || []).map(esc).join(' · ') || 'uncategorized'}
            · ${downloads(a.downloads)} downloads · updated ${relTime(a.updated)}</div>
        </div>
      </div>
      <p>${esc(a.overview)}</p>
      ${links ? `<div class="tiny">${links}</div>` : ''}
      <p class="tiny muted">“Add container” reads the app's own template from its author and pre-fills the Docker
      review form — ports, paths and variables are always shown before anything is created. Ubunraid never
      runs a container straight from the feed.</p>
    </div>`,
    okLabel: 'Add container',
    onOk: async () => {
      if (!a.template) throw new Error('this app has no template URL in the feed');
      let r;
      try {
        r = await api.appTemplate({ url: a.template, name: a.name, repository: a.repository });
      } catch (e) {
        throw new Error('template fetch failed: ' + (e?.message || e));
      }
      containerDialog(r.preset); // opens over the (closing) detail dialog
    },
  });
}

export function mount(ctx, r) {
  rootEl = r;
  const offs = [];
  const input = rootEl.querySelector('#apps-q');
  let timer = null;
  const debounced = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  input.addEventListener('input', () => { st.q = input.value.trim(); debounced(); });
  rootEl.querySelector('#apps-sort').addEventListener('change', (e) => { st.sort = e.target.value; load(); });
  offs.push(() => clearTimeout(timer));

  const onClick = async (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || !rootEl?.contains(t)) return;
    const act = t.dataset.act;
    if (act === 'apps-cat') {
      e.preventDefault();
      st.category = t.dataset.cat === st.category ? '' : t.dataset.cat;
      load();
    } else if (act === 'apps-refresh') {
      t.classList.add('wait');
      try {
        const res = await api.appsRefresh();
        st.info = { ...st.info, ...(res.info || {}) };
        toast(`App feed refreshed — ${res.count} apps`, { level: 'ok' });
        await load();
      } catch (err) {
        toast('Feed refresh failed: ' + (err?.message || err), { level: 'err' });
      } finally {
        t.classList.remove('wait');
      }
    } else if (act === 'apps-open') {
      const a = st.items.find((x) => x.repository === t.dataset.repo);
      if (a) openApp(a);
    }
  };
  document.addEventListener('click', onClick);
  offs.push(() => document.removeEventListener('click', onClick));

  load();
  return () => { rootEl = null; offs.forEach((f) => f()); };
}
