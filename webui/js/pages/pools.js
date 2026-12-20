// pages/pools.js — #/Pools: one card per mergerfs pool (issue #13).
// Ubunraid pools are the arrays themselves (each array = one mergerfs pool
// with its own parity) plus the array's cache tier. This page is the landing
// surface the wizard's output was missing: create from here, click through to
// the editor on #/Main. Data comes from the shared state snapshot — no new
// endpoints; the card reuses the shared card component (issue #8 rules).
import * as store from '../store.js';
import { esc, fmtBytes, pctOf } from '../util.js';
import { icon, statePill, usageRow, pill } from '../ui.js';

export const title = () => 'Pools';

export function subnav() {
  const pools = store.arrays();
  return `${pools
    .map((a) => `<a class="chip" href="#/Pools#${esc(a.name)}">${esc(a.name)} · ${esc(a.state)}</a>`)
    .join('')}
    <span class="sep"></span>
    <button class="btn sm" data-act="new-pool">${icon('plus')} New Pool</button>`;
}

/* ------------------------------------------------------------------ render */
export function render() {
  if (!store.system()) {
    return `<div class="card"><div class="card-body">${Array.from({ length: 4 }, () => '<div class="sk" style="margin:1rem 0"></div>').join('')}</div></div>`;
  }
  const pools = store.arrays();
  return `<div class="grid" style="gap:1.4rem">
    ${pools.length
      ? pools.map(poolCardHtml).join('')
      : `<div class="card"><div class="card-head"><h2>${icon('hdd')} Pools</h2></div>${emptyPools()}</div>`}
  </div>`;
}

function emptyPools() {
  return `<div class="empty cta">
    ${icon('hdd', 'big-ico')}
    <h3>No pools</h3>
    <p>A pool is a mergerfs set of disks — in Ubunraid every array owns one,
    guarded by its own parity. Create a pool and it appears here with live sizes.</p>
    <div class="row" style="justify-content:center">
      <button class="btn" data-act="new-pool">${icon('plus')} Create pool</button>
    </div>
  </div>`;
}

function poolCardHtml(a) {
  const members = (a.disks || []).filter((d) => d.disk);
  const parityCount = (a.parity || []).filter((p) => p.disk).length;
  const missing = (a.disks || []).filter((d) => !d.disk).length;
  const cache = a.cache || {};
  const mover = a.mover || {};
  const moverOn = mover.schedule && mover.schedule !== 'disabled';
  const usedPct = pctOf(a.sizes?.used_b, a.sizes?.total_b);
  return `<div class="card" id="pool-${esc(a.name)}">
    <div class="card-head">
      <h2>${icon('hdd')} ${esc(a.name)}</h2>
      ${statePill(a.state)}
      ${missing ? pill(`${missing} missing`, 'err') : ''}
      <span class="sep"></span>
      <span class="sub">${members.length} disk${members.length === 1 ? '' : 's'} · ${parityCount} parity · ${esc(a.fs)} · ${usedPct.toFixed(0)}% used</span>
      <a class="btn sm sec" href="#/Main#${esc(a.name)}" title="Open pool settings/editor on the Arrays page">${icon('pencil')} Edit</a>
    </div>
    <div class="card-body">
      <div class="arr-usage">
        <div>
          <h4>usage</h4>
          ${usageRow(a.sizes?.used_b, a.sizes?.total_b)}
          <p class="tiny mono" style="margin:.4rem 0 0">${esc(fmtBytes(a.sizes?.used_b))} used · ${esc(fmtBytes(a.sizes?.free_b))} free</p>
        </div>
        <div>
          <h4>members</h4>
          <dl class="kv">
            ${members.map((d) => `<dt>${esc(String(d.slot))} · ${esc(d.disk.model || d.disk.dev)}</dt><dd class="mono">${esc(fmtBytes(d.disk.size_b))}</dd>`).join('') || '<dt>no data disks</dt><dd></dd>'}
          </dl>
        </div>
        <div>
          <h4>cache &amp; mover</h4>
          <dl class="kv">
            <dt>cache pool</dt><dd>${esc(cache.mode || 'none')}${cache.mode && cache.mode !== 'none' ? ` · ${esc(fmtBytes(cache.used_b || 0))} used` : ''}</dd>
            <dt>mover</dt><dd>${moverOn ? esc(mover.schedule) : 'disabled'}</dd>
            ${mover.last?.at ? `<dt>last run</dt><dd>${esc(mover.last.result || 'ok')} · ${esc(String(mover.last.moved_files ?? 0))} files</dd>` : ''}
          </dl>
        </div>
      </div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------- mount */
export function mount(ctx, root) {
  const onClick = (e) => {
    if (!e.target.closest('[data-act="new-pool"]')) return;
    e.preventDefault();
    // The pool wizard lives on the Arrays page — lazy-load it and open it
    // right here, exactly where the empty state asks for it.
    import('./main.js').then((m) => m.addArrayWizard()).catch(() => { location.hash = '#/Main'; });
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}
