// ui.js — components: chrome (topbar/search/bell/power/status strip), sortable
// tables, dialogs, toasts, parity bars, gauges, skeletons, pills, generic forms.
import {
  esc, fmtBytes, fmtBytesC, fmtDur, fmtRate, fmtTemp, pctOf, rel, parse, ls, sortRows, clamp, uid, debounce, titleCase,
} from './util.js';
import { icon } from './icons.js';
import * as store from './store.js';
import * as api from './api.js';
import { NAV, SETTINGS_MENU, TOOLS_MENU, routeHref } from './router.js';

/* ================================================================ toasts */
let toastHost = null;
export function toast(msg, { level = 'info', detail = '', timeout = 5200, action = null } = {}) {
  if (!toastHost) toastHost = document.getElementById('toasts');
  if (!toastHost) {
    console.log(`[toast:${level}] ${msg} ${detail}`);
    return;
  }
  const t = document.createElement('div');
  t.className = `toast ${level === 'ok' ? 'ok' : level === 'err' ? 'err' : level === 'warn' ? 'warn' : ''}`;
  t.innerHTML = `<div class="row between"><b>${esc(msg)}</b><button class="linkbtn" data-x>✕</button></div>
    ${detail ? `<div class="muted tiny break">${esc(detail)}</div>` : ''}
    ${action ? `<div class="row" style="margin-top:.6rem"><button class="btn sm" data-a>${esc(action.label)}</button></div>` : ''}`;
  const kill = () => {
    t.style.opacity = '0';
    setTimeout(() => t.remove(), 200);
  };
  t.querySelector('[data-x]').onclick = kill;
  const a = t.querySelector('[data-a]');
  if (a) a.onclick = () => {
    kill();
    action.run?.();
  };
  toastHost.appendChild(t);
  if (timeout) setTimeout(kill, timeout);
  return { close: kill, el: t };
}

/* ================================================================ dialogs */
let modalRoot = null;
const modalStack = [];
function root_() {
  if (!modalRoot) modalRoot = document.getElementById('modal-root');
  return modalRoot;
}

/**
 * Modal dialog. `body`/`foot` are HTML strings or elements.
 * returns {el, body, foot, close(result), setResult}
 */
export function dialog({ title = '', body = '', foot = null, size = '', onOk = null, okLabel = 'Apply',
  cancelLabel = 'Cancel', dismissible = true, onMount = null, className = '' } = {}) {
  const host = root_();
  const back = document.createElement('div');
  back.className = 'mbd';
  const id = uid('dlg');
  back.innerHTML = `<div class="modal ${size} ${className}" role="dialog" aria-modal="true" aria-labelledby="${id}">
    <div class="modal-head"><h3 id="${id}">${esc(title)}</h3>
      ${dismissible ? `<button class="iconbtn x" data-close title="Close">${icon('x')}</button>` : ''}</div>
    <div class="modal-body"></div>
    <div class="modal-foot"></div></div>`;
  const modal = back.querySelector('.modal');
  const bodyEl = back.querySelector('.modal-body');
  const footEl = back.querySelector('.modal-foot');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else bodyEl.appendChild(body);
  if (foot === null && onOk) {
    footEl.innerHTML = `<div class="btnrow"><button class="btn sec" data-close>${esc(cancelLabel)}</button>
      <button class="btn" data-ok>${esc(okLabel)}</button></div>`;
  } else if (foot) {
    if (typeof foot === 'string') footEl.innerHTML = foot;
    else footEl.appendChild(foot);
  }
  const close = (result) => {
    const i = modalStack.indexOf(entry);
    if (i >= 0) modalStack.splice(i, 1);
    back.remove();
    if (!modalStack.length) document.removeEventListener('keydown', onKey);
    entry.result = result;
    entry.done?.(result);
  };
  const entry = { el: back, body: bodyEl, foot: footEl, modal, close, result: undefined };
  back.addEventListener('click', (e) => {
    if (e.target === back && dismissible) close(undefined);
    if (e.target.closest('[data-close]')) close(undefined);
    const okBtn = e.target.closest('[data-ok]');
    if (okBtn) {
      if (!onOk) return close(true);
      const r = onOk(entry);
      if (r === false) return; // keep open (validation)
      if (r && typeof r.then === 'function') {
        okBtn.classList.add('wait');
        r.then((v) => {
          okBtn.classList.remove('wait');
          close(v === undefined ? true : v);
        }).catch((err) => {
          okBtn.classList.remove('wait');
          toast(err?.message || 'Operation failed', { level: 'err', detail: err?.code });
        });
      } else close(r === undefined ? true : r);
    }
  });
  function onKey(e) {
    if (e.key === 'Escape' && dismissible && modalStack[modalStack.length - 1] === entry) close(undefined);
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onOk) back.querySelector('[data-ok]')?.click();
  }
  root_().appendChild(back);
  modalStack.push(entry);
  document.addEventListener('keydown', onKey);
  setTimeout(() => (back.querySelector('[autofocus]') || back.querySelector('input,select,textarea,button')).focus(), 30);
  onMount?.(entry);
  return entry;
}

/** Unraid-style destructive confirm ("Yes, I want to do this"). */
export function confirmDialog({ title = 'Are you sure?', message = '', detail = '', confirmLabel = 'Yes, I want to do this',
  cancelLabel = 'Cancel', danger = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const d = dialog({
      title,
      size: 'narrow',
      body: `<div class="stack">${message ? `<p class="big">${message}</p>` : ''}${
        detail ? `<p class="muted break">${detail}</p>` : ''
      }</div>`,
      foot: `<div class="btnrow"><button class="btn sec" data-cancel>${esc(cancelLabel)}</button>
        <button class="btn ${danger ? 'dgr' : ''}" data-confirm>${esc(confirmLabel)}</button></div>`,
    });
    d.el.addEventListener('click', (e) => {
      if (e.target.closest('[data-confirm]')) {
        finish(true);
        d.close(true);
      } else if (e.target.closest('[data-cancel]')) {
        finish(false);
        d.close(false);
      } else if (e.target === d.el) finish(false); // backdrop
    });
    d.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') finish(false);
    });
  });
}

export function alertDialog(title, bodyHtml, { level = 'info' } = {}) {
  return dialog({ title, size: 'narrow', body: bodyHtml, foot: `<div class="btnrow"><button class="btn" data-close>OK</button></div>`,
    className: level === 'err' ? 'dlg-err' : '' });
}

/* ================================================================ pills / meters */
export const pill = (text, kind = 'mute') => `<span class="pill ${kind}">${esc(text)}</span>`;

export function statePill(state) {
  const map = { started: ['Started', 'ok'], stopped: ['Stopped', 'mute'], degraded: ['Degraded', 'warn'], missing: ['Missing', 'err'] };
  const [l, k] = map[state] || [titleCase(state), 'mute'];
  return pill(l, k);
}

export function usageBar(used, total, { cls = '', title = '' } = {}) {
  const p = pctOf(used, total);
  const sev = p >= 97 ? 'crit' : p >= 90 ? 'warn' : '';
  return `<span class="ubar ${cls} ${sev}" title="${esc(title || `${p.toFixed(1)}% used — ${fmtBytes(total - used)} free`)}"
    role="img" aria-label="${p.toFixed(0)} percent used"><i style="width:${p.toFixed(2)}%"></i></span>`;
}

export function usageRow(used, total, { cls = '' } = {}) {
  const p = pctOf(used, total);
  return `<div class="ubar-row">${usageBar(used, total, { cls })}
    <span class="tiny mono nowrap">${fmtBytesC(used)} / ${fmtBytesC(total)}</span></div>`;
}

/** Inline-SVG donut gauge. */
export function gaugeSvg({ pct = 0, label = '', sub = '', size = 64, cls = '' } = {}) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const off = c * (1 - clamp(pct, 0, 100) / 100);
  const kind = pct >= 97 ? 'err' : pct >= 90 ? 'warn' : pct > 0 ? 'ok' : '';
  return `<svg class="gauge" width="${size}" height="${size}" viewBox="0 0 64 64" role="img" aria-label="${esc(label)} ${Math.round(pct)}%">
    <circle class="bgc" cx="32" cy="32" r="${r}" fill="none" stroke-width="7"/>
    <circle class="fgc ${cls || kind}" cx="32" cy="32" r="${r}" fill="none" stroke-width="7"
      stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 32 32)"/>
    <text x="32" y="31">${esc(label || `${Math.round(pct)}%`)}</text>
    ${sub ? `<text class="u" x="32" y="41">${esc(sub)}</text>` : ''}</svg>`;
}

export const skeletonRows = (n = 5, cols = 6) =>
  Array.from({ length: n }, () => `<tr class="skel-row">${Array.from(
    { length: cols },
    () => `<td><span class="sk" style="width:${40 + Math.random() * 55}%"></span></td>`,
  ).join('')}</tr>`).join('');

export function emptyState({ ic = 'array', title, text = '', actions = '' } = {}) {
  return `<div class="empty cta">${icon(ic, 'big-ico')}<h3>${esc(title)}</h3>
    ${text ? `<p>${text}</p>` : ''}${actions ? `<div class="row" style="justify-content:center">${actions}</div>` : ''}</div>`;
}

/* ================================================================ tables */
export class Table {
  /**
   * opts: {host, id (sort persistence key), columns:[{k,l,num,c,cls,val,html,hide,sortVal}],
   *  rows, sort:{key,dir}, stack=true, empty=html, foot=(rows)=>html, rowClass, rowId,
   *  expand=(row)=>html|undefined, dense}
   */
  constructor(opts) {
    this.o = opts;
    this.host = typeof opts.host === 'string' ? document.querySelector(opts.host) : opts.host;
    this.rows = opts.rows || [];
    const saved = opts.id ? ls.get(`sort:${opts.id}`) : null;
    this.sort = opts.sort || saved || { key: opts.columns[0]?.k || null, dir: 'asc' };
    this.expanded = new Set();
    this.el = document.createElement('div');
    this.el.className = 'tblwrap';
    this.host?.appendChild(this.el);
    this.el.addEventListener('click', (e) => {
      const th = e.target.closest('th.sort');
      if (th) {
        const k = th.dataset.k;
        this.sort = this.sort.key === k ? { key: k, dir: this.sort.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: 'asc' };
        if (this.o.id) ls.set(`sort:${this.o.id}`, this.sort);
        this.render();
        return;
      }
      const ex = e.target.closest('[data-expand]');
      if (ex) {
        const rid = ex.closest('tr').dataset.rid;
        this.expanded.has(rid) ? this.expanded.delete(rid) : this.expanded.add(rid);
        this.render();
      }
    });
    this.render();
  }
  update(rows, { keepSort = true } = {}) {
    this.rows = rows;
    if (!keepSort) this.sort = this.o.sort || this.sort;
    this.render();
  }
  valueOf(row, col) {
    if (col.sortVal) return col.sortVal(row);
    if (col.val) return col.val(row);
    const v = row[col.k];
    return v && typeof v === 'object' ? JSON.stringify(v) : v;
  }
  render() {
    const { columns, empty = '', foot, stack = true, dense } = this.o;
    const cols = columns.filter((c) => !c.hide);
    let rows = this.rows;
    if (this.sort?.key) {
      const col = cols.find((c) => c.k === this.sort.key);
      const acc = (r) => (col ? this.valueOf(r, col) : r[this.sort.key]);
      rows = sortRows(rows, this.sort.key, this.sort.dir, acc);
    }
    const head = `<tr>${cols
      .map(
        (c) =>
          `<th class="${c.k === this.sort?.key ? (this.sort.dir === 'asc' ? 'asc' : 'desc') : ''} ${c.num ? 'num' : ''} ${c.c ? 'c' : ''} ${
            c.sortable === false ? '' : 'sort'
          }" data-k="${esc(c.k)}"${c.t ? ` title="${esc(c.t)}"` : ''}>${esc(c.l)}</th>`,
      )
      .join('')}</tr>`;
    const body = rows.length
      ? rows
          .map((r, i) => {
            const rid = this.o.rowId ? String(this.o.rowId(r)) : String(i);
            const tds = cols
              .map(
                (c) =>
                  `<td data-l="${esc(c.l)}" class="${c.num ? 'num' : ''} ${c.c ? 'c' : ''} ${c.cls || ''}"${
                    c.tdStyle ? ` style="${c.tdStyle}"` : ''
                  }>${c.html ? c.html(r) : esc(this.valueOf(r, c))}</td>`,
              )
              .join('');
            const main = `<tr class="${this.o.rowClass ? this.o.rowClass(r) : ''}" data-rid="${esc(rid)}">${tds}</tr>`;
            const sub =
              this.o.expand && this.expanded.has(rid)
                ? `<tr class="sub"><td colspan="${cols.length}">${this.o.expand(r) || ''}</td></tr>`
                : '';
            return main + sub;
          })
          .join('')
      : `<tr><td colspan="${cols.length}" class="center muted" style="padding:2.6rem">${empty}</td></tr>`;
    this.el.innerHTML = `<table class="tbl ${stack ? 'stack' : ''} ${dense ? 'dense' : ''}"><thead>${head}</thead>
      <tbody>${body}</tbody>${foot ? `<tfoot>${foot(rows)}</tfoot>` : ''}</table>`;
  }
}

/** Event delegation: {act_name: (elm, ev) => void} bound to [data-act]. */
export function wireActions(root, map, { evt = 'click' } = {}) {
  const handler = (ev) => {
    const t = ev.target.closest('[data-act]');
    if (!t || !root.contains(t)) return;
    const fn = map[t.dataset.act];
    if (!fn) return;
    if (evt === 'click') ev.preventDefault();
    fn(t, ev);
  };
  root.addEventListener(evt, handler);
  return () => root.removeEventListener(evt, handler);
}

/** Run an async action with a busy button, toast on error, optional rollback. */
export async function busy(btn, fn, { rollback } = {}) {
  if (!btn) return fn();
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add('wait');
  try {
    return await fn();
  } catch (e) {
    rollback?.(e);
    toast(e?.message || 'Operation failed', { level: 'err', detail: e?.code ? `code: ${e.code}` : '' });
    return undefined;
  } finally {
    btn.disabled = false;
    btn.classList.remove('wait');
    if (btn.innerHTML === prevHtml || btn.classList.contains('wait')) btn.innerHTML = prevHtml;
  }
}

/**
 * Optimistic toggle: flip UI now, POST/PATCH, roll back + toast on failure.
 * {el (input/switch), apply: async()=>{}, revert: ()=>{}, label}
 */
export async function optimisticToggle({ el, apply, revert, label = 'Setting' }) {
  if (el) {
    el.disabled = true;
    el.dataset.prev = el.checked ? '1' : '0';
  }
  try {
    await apply();
    toast(`${label} enabled`, { level: 'ok', timeout: 2600 });
  } catch (e) {
    if (el) el.checked = el.dataset.prev === '1';
    revert?.();
    toast(`${label} not changed`, { level: 'err', detail: e?.message });
  } finally {
    if (el) el.disabled = false;
  }
}

/* ================================================================ parity bar */
const OP_LABELS = {
  sync: 'Parity-Sync',
  check: 'Parity-Check',
  scrub: 'Parity-Scrub',
  fix: 'Parity-Sync (write corrections)',
  rebuild: 'Disk-Rebuild',
  canceling: 'Cancelling',
};
export const opLabel = (action, { dry = false, disk = null } = {}) => {
  if (!action || action === 'idle') return 'Idle';
  if (action === 'check' && dry) return 'Read-Check (dry run)';
  if (action === 'check' && disk) return `Read-Check disk ${disk}`;
  return OP_LABELS[action] || titleCase(action);
};

export function parityBarHtml(array, { canCancel = true } = {}) {
  const live = store.parityOf(array.name) || {};
  const op = { ...(array.op || {}), ...live };
  const running = op.action && op.action !== 'idle';
  if (!running) return '';
  const pct = clamp(Number(op.pct) || 0, 0, 100);
  const cls = op.action === 'fix' ? 'fix' : op.action === 'canceling' ? '' : '';
  const startedMs = op.started ? Date.now() - parse(op.started).getTime() : 0;
  return `<div class="pbar-wrap" data-pbar="${esc(array.name)}" data-op="${esc(op.action)}" data-dry="${op.dry ? 1 : 0}"
    data-disk="${esc(op.disk ?? '')}" data-started="${esc(op.started || '')}">
    <div class="pbar-top">
      <span class="op">${esc(opLabel(op.action, { dry: op.dry, disk: op.disk }))} in progress${
        array.name ? ` — ${esc(array.name)}` : ''
      }</span>
      <span class="stat" data-p="sub">${op.errors ? `<span class="err">${op.errors} errors</span>` : 'snapraid running'}</span>
      <span class="pct" data-p="pct">${pct.toFixed(1)}%</span>
    </div>
    <div class="pbar ${cls}"><i style="width:${pct.toFixed(2)}%"></i></div>
    <div class="pbar-foot">
      <span>Speed <b data-p="rate">${fmtRate(op.mbps)}</b></span>
      <span>ETA <b data-p="eta">${fmtDur(op.eta_s)}</b></span>
      <span>Elapsed <b data-p="elapsed">${fmtDur(startedMs / 1000)}</b></span>
      <span>Errors <b data-p="errors" class="${op.errors ? 'err' : ''}">${esc(op.errors ?? 0)}</b></span>
      <span class="sep"></span>
      ${canCancel ? `<button class="btn sm dgr" data-act="cancel-op" data-array="${esc(array.name)}">Cancel</button>` : ''}
    </div>
  </div>`;
}

/**
 * Animate every parity bar in `root` from SSE 'parity' events only.
 * Widths/pct are lerped toward the last reported value for smooth motion.
 */
export function bindParityBars(root) {
  const anims = new Map();
  let raf = null;

  const barFor = (name) => root.querySelector(`[data-pbar="${CSS.escape(name)}"]`);

  function pump() {
    const now = performance.now();
    let alive = false;
    for (const [name, a] of anims) {
      const bar = barFor(name);
      if (!bar) {
        anims.delete(name);
        continue;
      }
      const dt = Math.min(0.1, (now - a.t) / 1000);
      a.t = now;
      const dPct = a.pct - a.shown;
      a.shown += dPct * Math.min(1, dt * 3.2);
      if (Math.abs(dPct) > 0.02) alive = true;
      const fill = bar.querySelector('.pbar>i');
      if (fill) fill.style.width = clamp(a.shown, 0, 100).toFixed(2) + '%';
      const pctEl = bar.querySelector('[data-p="pct"]');
      if (pctEl) pctEl.textContent = clamp(a.shown, 0, 100).toFixed(1) + '%';
      const rate = bar.querySelector('[data-p="rate"]');
      if (rate) rate.textContent = fmtRate(a.mbps);
      const eta = bar.querySelector('[data-p="eta"]');
      if (eta) eta.textContent = fmtDur(a.eta_s);
      const err = bar.querySelector('[data-p="errors"]');
      if (err) {
        err.textContent = String(a.errors ?? 0);
        err.className = a.errors ? 'err' : '';
      }
      const sub = bar.querySelector('[data-p="sub"]');
      if (sub && a.errors) sub.innerHTML = `<span class="err">${a.errors} errors</span>`;
    }
    // elapsed clocks forward every second even between events
    for (const [name, a] of anims) {
      const bar = barFor(name);
      const el2 = bar?.querySelector('[data-p="elapsed"]');
      if (el2 && a.started) el2.textContent = fmtDur((Date.now() - parse(a.started).getTime()) / 1000);
    }
    if (anims.size) raf = requestAnimationFrame(pump);
    else raf = null;
    void alive;
  }

  function ensure(name) {
    if (!anims.has(name)) anims.set(name, { pct: 0, shown: 0, mbps: null, eta_s: null, errors: 0, t: performance.now() });
    return anims.get(name);
  }

  function syncFromDom() {
    for (const bar of root.querySelectorAll('[data-pbar]')) {
      const name = bar.dataset.pbar;
      const a = ensure(name);
      const fill = bar.querySelector('.pbar>i');
      a.shown = parseFloat(fill?.style.width) || 0;
      a.pct = a.shown;
      a.started = bar.dataset.started || null;
    }
  }
  syncFromDom();

  const unsub = store.on('parity', (ev) => {
    if (!ev?.array) return;
    if (ev.action === 'idle') {
      anims.delete(ev.array);
      return;
    }
    const bar = barFor(ev.array);
    if (!bar) return;
    const a = ensure(ev.array);
    a.pct = clamp(Number(ev.pct) || 0, 0, 100);
    a.mbps = ev.mbps;
    a.eta_s = ev.eta_s;
    a.errors = ev.errors ?? a.errors;
    a.started = a.started || bar.dataset.started || null;
    if (ev.action === 'canceling') bar.querySelector('.pbar')?.classList.remove('fix');
    if (!raf) raf = requestAnimationFrame(pump);
  });
  const timer = setInterval(() => {
    if (anims.size && !raf) raf = requestAnimationFrame(pump);
  }, 1000);
  if (anims.size) raf = requestAnimationFrame(pump);

  return () => {
    unsub();
    clearInterval(timer);
    if (raf) cancelAnimationFrame(raf);
    anims.clear();
  };
}

/* ================================================================ forms */
/**
 * Generic settings/share form.
 * field: {k,l,t:'text|number|password|textarea|select|check|switch|list|seg|multi|info',opts,hint,min,max,step,ph,dis,rows,when,mono}
 */
export function formHtml(fields, values = {}) {
  return `<div class="form" data-form>${fields
    .filter((f) => !f.when || f.when(values))
    .map((f) => fieldHtml(f, values[f.k] ?? f.dflt ?? ''))
    .join('')}</div>`;
}

function optsHtml(opts, v, multiple) {
  const list = (opts || []).map((o) => (typeof o === 'string' ? { v: o, l: o } : o));
  return list
    .map(
      (o) =>
        `<option value="${esc(o.v)}"${String(o.v) === String(v) || (Array.isArray(v) && v.includes(o.v)) ? ' selected' : ''}>${esc(
          o.l,
        )}</option>`,
    )
    .join('');
}

function fieldHtml(f, v) {
  const id = `f-${f.k.replace(/[^a-z0-9]/gi, '')}`;
  const dis = f.dis ? ' disabled' : '';
  const hint = f.hint ? `<span class="hint">${f.hint}</span>` : '';
  const head = `<label class="lbl" for="${id}">${esc(f.l)}</label>`;
  let ctrl = '';
  switch (f.t) {
    case 'info':
      ctrl = `<div class="row" style="min-height:3rem">${f.html || `<span class="mono">${esc(v ?? '')}</span>`}</div>`;
      break;
    case 'textarea':
      ctrl = `<textarea id="${id}" data-k="${esc(f.k)}" rows="${f.rows || 5}" placeholder="${esc(f.ph || '')}"${dis} class="${
        f.mono ? 'mono' : ''
      }">${esc(v)}</textarea>`;
      break;
    case 'select':
      ctrl = `<select id="${id}" data-k="${esc(f.k)}"${dis}>${optsHtml(f.opts, v)}</select>`;
      break;
    case 'multi':
      ctrl = `<select id="${id}" data-k="${esc(f.k)}" multiple size="${f.size || 4}"${dis}>${optsHtml(f.opts, Array.isArray(v) ? v : [])}</select>
        <span class="hint">ctrl/cmd-click for several</span>`;
      break;
    case 'check':
      ctrl = `<span class="row" style="min-height:3rem"><input type="checkbox" id="${id}" data-k="${esc(f.k)}"${
        v ? ' checked' : ''
      }${dis}><span>${esc(f.box || '')}</span></span>`;
      break;
    case 'switch':
      ctrl = `<span class="row" style="min-height:3rem"><label class="switch"><input type="checkbox" id="${id}" data-k="${esc(
        f.k,
      )}"${v ? ' checked' : ''}${dis}><span class="track"></span></label><span class="muted">${esc(f.box || '')}</span></span>`;
      break;
    case 'seg':
      ctrl = `<span class="seg" data-k="${esc(f.k)}"${dis}>${(f.opts || [])
        .map((o) => {
          const oo = typeof o === 'string' ? { v: o, l: o } : o;
          return `<button type="button" data-v="${esc(oo.v)}" class="${String(oo.v) === String(v) ? 'on' : ''}">${esc(oo.l)}</button>`;
        })
        .join('')}</span>`;
      break;
    case 'list':
      ctrl = `<input type="text" id="${id}" data-k="${esc(f.k)}" data-t="list" value="${esc(
        Array.isArray(v) ? v.join(f.sep || ', ') : v,
      )}" placeholder="${esc(f.ph || '')}"${dis}>`;
      break;
    default:
      ctrl = `<input type="${f.t || 'text'}" id="${id}" data-k="${esc(f.k)}" value="${esc(v)}"${
        f.step ? ` step="${f.step}"` : ''
      }${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}${
        f.ph ? ` placeholder="${esc(f.ph)}"` : ''
      }${dis}${f.autofocus ? ' autofocus' : ''}>`;
  }
  return `<div class="field ${f.wide ? 'wide' : ''}">${head}${ctrl}${hint}</div>`;
}

export function readForm(root, fields) {
  const out = {};
  for (const f of fields) {
    if (f.t === 'info') continue;
    if (f.when && !f.when(out)) continue;
    const node = root.querySelector(`[data-k="${cssEsc(f.k)}"]`);
    if (!node) continue;
    if (f.t === 'check' || f.t === 'switch') out[f.k] = node.checked;
    else if (f.t === 'seg') out[f.k] = node.querySelector('button.on')?.dataset.v;
    else if (f.t === 'multi') out[f.k] = Array.from(node.selectedOptions).map((o) => o.value);
    else if (f.t === 'list') {
      const sep = node.dataset.sep || f.sep || /[,;\n]/;
      out[f.k] = String(node.value)
        .split(sep)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (f.t === 'number') out[f.k] = node.value === '' ? null : Number(node.value);
    else out[f.k] = node.value;
  }
  return out;
}

/** Segment buttons + nothing else; returns a detach fn. */
export function wireForm(root) {
  const onClick = (e) => {
    const b = e.target.closest('.seg button');
    if (!b || b.disabled || b.parentElement.hasAttribute('disabled')) return;
    b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

/* ================================================================ chrome */
const searchProviders = [];
/** pages can add live search entries: fn(query) -> [{page,label,href}] */
export function registerSearchProvider(fn) {
  searchProviders.push(fn);
  return () => {
    const i = searchProviders.indexOf(fn);
    if (i >= 0) searchProviders.splice(i, 1);
  };
}

function localSearchIndex() {
  const hits = [];
  for (const n of NAV) hits.push({ page: n.label, label: `${n.label} page`, href: routeHref(n.id), grp: 'Pages' });
  for (const g of SETTINGS_MENU) for (const it of g.items)
    hits.push({ page: 'Settings', label: it.label, href: it.href || `#/Settings/${it.key}`, grp: `Settings · ${g.group}` });
  for (const g of TOOLS_MENU) for (const it of g.items) hits.push({ page: 'Tools', label: it.label, href: `#/Tools/${it.key}`, grp: `Tools · ${g.group}` });
  hits.push({ page: 'Boot', label: 'Boot device', href: '#/Boot', grp: 'Pages' });
  for (const a of store.arrays()) {
    hits.push({ page: 'Main', label: `${a.name} (array)`, href: `#/Main#${a.name}`, grp: 'Arrays' });
    for (const d of a.disks || [])
      if (d.disk) hits.push({ page: 'Main', label: `${a.name} disk ${d.slot}: ${d.disk.model || d.disk.dev}`, href: `#/Main#${a.name}`, grp: 'Arrays' });
    for (const p of a.parity || [])
      if (p.disk) hits.push({ page: 'Main', label: `${a.name} ${p.slot}: ${p.disk.model || p.disk.dev}`, href: `#/Main#${a.name}`, grp: 'Arrays' });
  }
  for (const s of store.shares()) hits.push({ page: 'Shares', label: `${s.name} (share)`, href: `#/Shares#${s.name}`, grp: 'Shares' });
  return hits;
}

function powerMenuHtml() {
  const insecure = store.S.status?.insecure;
  return `<div class="grp">${esc(store.S.me?.user || 'root')} · ${esc(store.S.me?.role || 'admin')}</div>
    <button data-act="pl-reboot">${icon('refresh')} Reboot</button>
    <button data-act="pl-powerdown">${icon('power')} Power Down</button>
    <button data-act="pl-shutdown">${icon('stop')} Shutdown</button>
    <div class="sep"></div>
    <button data-act="pl-spindown">${icon('hdd')} Spin down all disks</button>
    <div class="sep"></div>
    ${insecure ? `<button data-act="pl-setpw">${icon('key')} Set root password</button>` : `<button data-act="pl-setpw">${icon('key')} Change password</button>`}
    <button data-act="pl-logout">${icon('log-out')} Log Out</button>`;
}

function bellHtml(tasks = '') {
  const list = store.notifications().slice(0, 12);
  if (!tasks && !list.length) return `<div class="grp">No notifications</div>`;
  return (
    tasks + (list.length
    ? list
      .map(
        (n) => `<button data-act="notif-open" data-id="${esc(n.id)}" class="notif-b ${n.ack ? 'mute' : ''}" style="gap:.8rem">
        ${icon(levelIcon(n.level))}<span style="flex:1 1 auto;min-width:0">
          <span class="tiny" style="display:block">${esc(n.subject)}</span>
          <span class="tiny muted" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(
            n.description || '',
          )}</span></span>
        <span class="k">${esc(rel(n.at))}</span></button>`,
      )
      .join('') + `<div class="sep"></div><button data-act="notif-ackall">${icon('check')} Mark all read</button>
      <button data-act="goto-activity">${icon('clock')} Full history</button>`
    : '')
  );
}

const levelIcon = (l) => (l === 'error' || l === 'alert' ? 'alert' : l === 'warn' ? 'alert' : l === 'info' ? 'info' : 'info');

export function statusStripHtml() {
  const sy = store.system();
  if (!sy) return '';
  const busyOps = store.arrays().filter((a) => a.op && a.op.action !== 'idle');
  const pars = busyOps.length
    ? busyOps
        .map((a) => {
          const live = store.parityOf(a.name);
          const pct = live?.pct ?? a.op.pct;
          return `${a.name} ${opLabel(a.op.action)} ${Number(pct || 0).toFixed(0)}%`;
        })
        .join(' · ')
    : store
        .arrays()
        .map((a) => `${a.name} ${a.state}${a.need_sync ? ' (sync needed)' : ''}`)
        .join(' · ') || 'no array';
  const nErr = store.unacked().filter((n) => n.level === 'error' || n.level === 'alert').length;
  return `<span class="dot ${busyOps.length ? 'busy' : nErr ? 'err' : 'ok'}"></span>
    <b>${esc(sy.hostname)}</b>
    <span>${esc((sy.ip || []).join(', '))}</span>
    <span>load <b>${esc(sy.cpu?.load1?.toFixed(2) ?? '—')}</b>/${esc(sy.cpu?.cores ?? '?')}</span>
    <span>mem <b>${esc(fmtBytesC(sy.mem?.used_b))}</b>/${esc(fmtBytesC(sy.mem?.total_b))}</span>
    <span>temp <b>${esc(fmtTemp(sy.temp_c, store.tempUnit()))}</b></span>
    <span class="sep"></span>
    <span title="Arrays">${esc(pars)}</span>
    <span>${sy.mode === 'usb' ? 'USB-protected' : 'SSD'} boot</span>
    <a href="#/Boot" title="Boot device">v${esc(sy.version)}</a>`;
}

/** Mount topbar nav, search, bell, power menu and the status strip. Returns cleanup. */
export function mountChrome() {
  const navEl = document.getElementById('nav');
  const tbRight = document.getElementById('tb-right');
  const bell = document.getElementById('bell');
  const bellCount = document.getElementById('bell-count');
  const bellDd = document.createElement('div');
  bellDd.className = 'dd dd-right';
  bellDd.hidden = true;
  bellDd.id = 'bell-dd';
  bell.after(bellDd);
  const powerBtn = document.getElementById('powerbtn');
  const powerMenu = document.getElementById('powermenu');
  const conn = document.getElementById('conn');
  const strip = document.getElementById('statusstrip');
  const searchEl = document.getElementById('search');
  const searchDd = document.getElementById('search-results');

  navEl.innerHTML = NAV.map((n) => `<a href="${routeHref(n.id)}" data-nav="${n.id}">${n.label}</a>`).join('');
  strip.hidden = false;

  const closeAll = () => {
    bellDd.hidden = true;
    powerMenu.hidden = true;
    searchDd.hidden = true;
    bell.classList.remove('on');
    powerBtn.classList.remove('on');
  };
  const onDocClick = (e) => {
    if (!e.target.closest('#bell-dd') && !e.target.closest('#bell') && !e.target.closest('#powermenu') && !e.target.closest('#powerbtn') && !e.target.closest('#search-wrap')) closeAll();
  };
  document.addEventListener('click', onDocClick);

  /* live tasks (#7): GUI-started jobs track progress in the bell, never in toasts */
  const tasks = new Map();
  const dropTask = (id) => {
    if (tasks.delete(id)) renderBell();
  };
  const onJob = (j) => {
    if (!j?.id) return;
    const t = tasks.get(j.id) || { startedAt: Date.now() };
    Object.assign(t, j);
    if ((j.pct ?? 0) >= 100 && !t.doneAt) {
      t.doneAt = Date.now();
      setTimeout(() => dropTask(j.id), 15000);
    }
    tasks.set(j.id, t);
    renderBell();
  };
  const tasksHtml = () => {
    const list = [...tasks.values()];
    if (!list.length) return '';
    const elapsed = (t) => {
      const s = Math.max(1, Math.round(((t.doneAt || Date.now()) - t.startedAt) / 1000));
      return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
    };
    return (
      list
        .map((t) => {
          const done = (t.pct ?? 0) >= 100;
          const pct = Math.round(Math.min(100, t.pct || 0));
          return `<div class="notif-b" style="gap:.8rem;cursor:default">
            <span style="flex:1 1 auto;min-width:0">
              <span class="tiny" style="display:block">${esc(t.label || t.id)}</span>
              <span class="tiny muted" style="display:block">${esc(done ? 'finished' : t.step || 'running')} · ${esc(elapsed(t))}${done ? '' : ` · ${pct}%`}</span>
            </span>
            ${done ? `<span class="pill ok">${icon('check')} done</span>` : `<span style="width:5.5rem;flex:0 0 auto"><span class="pbar" style="display:block;height:1rem"><i style="width:${pct}%"></i></span></span>`}
          </div>`;
        })
        .join('') + `<div class="sep"></div>`
    );
  };

  const renderBell = () => {
    bellDd.innerHTML = bellHtml(tasksHtml());
    const n = store.unacked().length;
    bellCount.hidden = !n;
    bellCount.textContent = n > 99 ? '99+' : String(n);
    bellCount.className = 'badge' + (store.unacked().some((x) => x.level === 'error' || x.level === 'alert') ? ' badge-crit' : '');
  };
  renderBell();

  const renderStrip = () => {
    strip.innerHTML = statusStripHtml();
  };
  renderStrip();
  if (store.S.conn === 'wait') conn.className = 'conn wait';

  const onConn = ({ conn: c, note }) => {
    conn.className = `conn ${c}`;
    conn.title = c === 'on' ? 'Live updates connected' : c === 'wait' ? `Reconnecting… ${note || ''}` : `Disconnected${note ? ': ' + note : ''}`;
    conn.hidden = false;
  };
  const u1 = store.on('state', () => {
    renderBell();
    renderStrip();
  });
  const u2 = store.on('notify', renderBell);
  const u3 = store.on('notif-ack', renderBell);
  const u4 = store.on('conn', onConn);
  const u5 = store.on('parity', renderStrip);
  const u6 = store.on('job', onJob);

  /* search */
  const doSearch = debounce(async (q) => {
    const query = q.trim().toLowerCase();
    if (query.length < 1) {
      searchDd.hidden = true;
      return;
    }
    let hits = localSearchIndex()
      .filter((h) => (h.label + ' ' + h.page + ' ' + h.grp).toLowerCase().includes(query))
      .slice(0, 12);
    for (const p of searchProviders) {
      try {
        hits = hits.concat(p(query));
      } catch {
        /* provider offline */
      }
    }
    hits = hits.slice(0, 16);
    searchDd.innerHTML = hits.length
      ? hits
          .map(
            (h) =>
              `<a href="${esc(h.href)}"><span style="flex:1 1 auto">${esc(h.label)}</span><span class="k">${esc(h.grp || h.page)}</span></a>`,
          )
          .join('') + `<div class="sep"></div><a href="#/Tools/search?q=${encodeURIComponent(q)}">${icon('search')} Search everywhere…</a>`
      : `<div class="grp">No match for “${esc(q)}”</div>`;
    searchDd.hidden = false;
    // server-side hits (arrays/shares/containers) merged asynchronously
    try {
      const r = await api.search(q.trim());
      const extra = (r?.hits || []).filter((h) => !hits.some((x) => x.href === h.href)).slice(0, 8);
      if (extra.length && !searchDd.hidden) {
        const d = document.createElement('div');
        d.innerHTML = `<div class="sep"></div><div class="grp">From server</div>${extra
          .map((h) => `<a href="${esc(h.href)}"><span style="flex:1 1 auto">${esc(h.label)}</span><span class="k">${esc(h.page)}</span></a>`)
          .join('')}`;
        searchDd.appendChild(d);
      }
    } catch {
      /* server search optional */
    }
  }, 180);
  const onSearch = (e) => doSearch(e.target.value);
  searchEl.addEventListener('input', onSearch);
  searchEl.addEventListener('focus', () => searchEl.value && doSearch(searchEl.value));
  const onSearchKey = (e) => {
    if (e.key === 'Escape') {
      searchEl.value = '';
      searchDd.hidden = true;
    }
    if (e.key === 'Enter') searchDd.querySelector('a')?.click();
  };
  searchEl.addEventListener('keydown', onSearchKey);
  const onGlobalKey = (e) => {
    if (e.key === '/' && !/input|textarea|select/i.test(e.target.tagName)) {
      e.preventDefault();
      searchEl.focus();
    }
  };
  document.addEventListener('keydown', onGlobalKey);

  /* bell + power toggles */
  const onBell = (e) => {
    e.stopPropagation();
    const wasHidden = bellDd.hidden;
    closeAll();
    bellDd.hidden = !wasHidden;
    bell.classList.toggle('on', wasHidden);
    if (wasHidden) renderBell();
  };
  const onPower = (e) => {
    e.stopPropagation();
    const wasHidden = powerMenu.hidden;
    closeAll();
    powerMenu.hidden = !wasHidden;
    powerMenu.innerHTML = powerMenuHtml();
    powerBtn.classList.toggle('on', wasHidden);
  };
  bell.addEventListener('click', onBell);
  powerBtn.addEventListener('click', onPower);

  const cleanupActions = wireActions(document.body, {
    'notif-open': (t) => {
      closeAll();
      location.hash = '#/Activity?notif=' + encodeURIComponent(t.dataset.id);
    },
    'notif-ackall': async () => {
      const unread = store.unacked();
      for (const n of unread.slice(0, 40)) {
        store.setNotifAck(n.id, true);
        api.ackNotification(n.id, true).catch(() => {});
      }
      toast(`${unread.length} notification(s) marked read`, { level: 'ok', timeout: 2600 });
      renderBell();
    },
    'goto-activity': () => {
      closeAll();
      location.hash = '#/Activity';
    },
    'pl-reboot': () => powerFlow('reboot', 'Reboot the server?'),
    'pl-shutdown': () => powerFlow('shutdown', 'Shut the server down?'),
    'pl-powerdown': () => powerFlow('powerdown', 'Power down the server?'),
    'pl-spindown': async () => {
      closeAll();
      const disks = store.allDisks();
      try {
        await Promise.all(disks.map((d) => api.spindown(d.id, 1)));
        toast(`Spin-down requested for ${disks.length} disk(s)`, { level: 'ok' });
      } catch (e) {
        toast('Spin-down failed', { level: 'err', detail: e?.message });
      }
    },
    'pl-setpw': async () => {
      closeAll();
      const { setPasswordDialog } = await import('./pages/login.js');
      setPasswordDialog();
    },
    'pl-logout': async () => {
      closeAll();
      try {
        await api.logout();
      } catch {
        /* ignore */
      }
      store.setMe(null);
      location.hash = '#/login';
      setTimeout(() => location.reload(), 60);
    },
  });

  async function powerFlow(action, question) {
    closeAll();
    const ok = await confirmDialog({
      title: question,
      message: `This will <b>${action}</b> ${esc(store.system()?.hostname || 'the server')}.`,
      detail: 'Arrays will be stopped first; any running parity operation is cancelled gracefully.',
      confirmLabel: 'Yes, do it',
    });
    if (!ok) return;
    try {
      await api.power(action);
      toast(`${titleCase(action)} requested`, { level: 'ok', timeout: 8000 });
    } catch (e) {
      toast(`${titleCase(action)} failed`, { level: 'err', detail: e?.message });
    }
  }

  return () => {
    [u1, u2, u3, u4, u5, u6].forEach((u) => u());
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onGlobalKey);
    searchEl.removeEventListener('input', onSearch);
    searchEl.removeEventListener('keydown', onSearchKey);
    bell.removeEventListener('click', onBell);
    powerBtn.removeEventListener('click', onPower);
    cleanupActions();
  };
}

const cssEsc = (s) => (window.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

export { fmtBytes, fmtBytesC, fmtDur, fmtRate, fmtTemp, rel, esc, icon, titleCase, clamp, pctOf, parse };
