// pages/dashboard.js — #/Dashboard, the Unraid-style landing page (issue #1).
// Reachable by clicking the UBUNRAID wordmark/logo from any page — deliberately
// NOT a nav-tab label. Left 2/3: per-array status cards + cache summary +
// share usage bars. Right 1/3: resource meters, update/notification feed,
// mover status. All data from the shared state snapshot (+ /api/system for
// live disk I/O), so there is no new endpoint.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, fmtBytesC, fmtDur, fmtTemp, rel, pctOf } from '../util.js';
import { icon, statePill, usageRow, gaugeSvg, pill, parityBarHtml, bindParityBars } from '../ui.js';

export const title = () => 'Dashboard';

export async function render() {
  if (!store.system()) {
    return `<div class="grid" style="gap:1.4rem"><div class="card"><div class="card-body">${Array.from({ length: 6 }, () => '<div class="sk" style="margin:1rem 0"></div>').join('')}</div></div></div>`;
  }
  return `<div class="grid dash" style="gap:1.4rem">
    <div class="dash-left">
      ${arrayStripHtml()}
      ${cacheSummaryHtml()}
      ${shareBarsHtml()}
    </div>
    <div class="dash-right">
      ${metersHtml()}
      ${updatesHtml()}
      ${moverHtml()}
    </div>
  </div>`;
}

/* ---------------------------------------------------------------- left col */
function arrayStripHtml() {
  const arrays = store.arrays();
  if (!arrays.length) {
    return `<div class="card"><div class="card-head"><h2>${icon('array')} Arrays</h2></div>
      <div class="card-body"><p class="muted">No arrays yet — <a href="#/Main">create one</a> and it appears here.</p></div></div>`;
  }
  return arrays.map((a) => {
    const running = a.op && a.op.action !== 'idle';
    const parity = (a.parity || []).filter((p) => p.disk);
    const data = (a.disks || []).filter((d) => d.disk);
    return `<div class="card" id="dash-arr-${esc(a.name)}">
      <div class="card-head">
        <h2>${icon('array')} <a href="#/Main#${esc(a.name)}">${esc(a.name)}</a></h2>
        ${statePill(a.state)}
        ${a.need_sync ? pill('sync required', 'warn') : ''}
        <span class="sep"></span>
        <span class="sub mono">${esc(fmtBytesC(a.sizes?.used_b))} used · ${esc(fmtBytesC(a.sizes?.free_b))} free</span>
      </div>
      <div class="card-body tight">
        <dl class="kv">
          <dt>parity</dt><dd>${parity.length ? parity.map((p) => `${esc(p.slot)} · ${esc(fmtBytes(p.disk.size_b))}`).join(', ') : 'none'}</dd>
          <dt>data disks</dt><dd class="mono">${data.length}</dd>
        </dl>
        ${usageRow(a.sizes?.used_b, a.sizes?.total_b)}
      </div>
      ${running ? parityBarHtml(a, { canCancel: false }) : ''}
    </div>`;
  }).join('');
}

function cacheSummaryHtml() {
  const arrays = store.arrays().filter((a) => a.cache && a.cache.mode !== 'none');
  return `<div class="card"><div class="card-head"><h3>${icon('bolt')} Cache</h3>
      <span class="sep"></span><span class="sub">per-array write cache</span></div>
    <div class="card-body tight">
      ${arrays.length ? arrays.map((a) => {
        const c = a.cache;
        const used = c.used_b || 0, free = c.free_b || (c.bootfree?.enabled ? c.bootfree.free_b || 0 : 0);
        const total = used + free;
        return `<div class="row between" style="margin:.35rem 0">
          <span><b>${esc(a.name)}</b> <span class="sub">· ${esc(c.mode)}</span></span>
          <span class="mono sub">${esc(fmtBytesC(used))} / ${esc(fmtBytesC(total))}</span>
        </div>${usageRow(used, total, { cls: 'cache' })}`;
      }).join('') : '<p class="muted">No cache pools configured.</p>'}
    </div></div>`;
}

function shareBarsHtml() {
  const shares = store.shares();
  return `<div class="card"><div class="card-head"><h3>${icon('folder')} Share usage</h3></div>
    <div class="card-body tight">
      ${shares.length ? shares.map((s) => {
        const arr = store.arrayByName(s.array);
        const total = arr?.sizes?.total_b || 0;
        return `<div class="row between" style="margin:.4rem 0 .1rem">
          <span><a href="#/Shares#${esc(s.name)}">${esc(s.name)}</a> <span class="sub">· ${esc(s.array || '')}</span></span>
          <span class="mono sub">${esc(fmtBytesC(s.used_b))}</span>
        </div>${usageRow(s.used_b, total)}`;
      }).join('') : '<p class="muted">No shares yet.</p>'}
    </div></div>`;
}

/* --------------------------------------------------------------- right col */
function metersHtml() {
  const sy = store.system();
  const cpu = sy.cpu || {}, mem = sy.mem || {};
  const cpuPct = Math.min(100, Math.round(((cpu.load1 || 0) / Math.max(1, cpu.cores || 1)) * 100));
  const memPct = pctOf(mem.used_b, mem.total_b);
  return `<div class="card"><div class="card-head"><h3>${icon('cpu')} Resources</h3></div>
    <div class="card-body">
      <div class="row" style="gap:1.2rem;justify-content:space-around;flex-wrap:wrap" id="dash-gauges">
        ${gaugeSvg({ pct: cpuPct, label: cpuPct + '%', sub: `load ${cpu.load1?.toFixed?.(2) ?? cpu.load1 ?? '-'}/${cpu.cores || '?'} cores` })}
        ${gaugeSvg({ pct: memPct, label: memPct + '%', sub: `${fmtBytesC(mem.used_b)} / ${fmtBytesC(mem.total_b)}` })}
        <span id="dash-io">${gaugeSvg({ pct: 0, label: '—', sub: 'disk io' })}</span>
        ${gaugeSvg({ pct: Math.min(100, Math.round((sy.temp_c || 0) * 1.4)), label: fmtTemp(sy.temp_c), sub: 'cpu temp' })}
      </div>
      <dl class="kv" style="margin-top:.6rem">
        <dt>uptime</dt><dd>${esc(sy.uptime_s ? fmtDur(sy.uptime_s) : '-')}</dd>
        <dt>kernel</dt><dd class="mono">${esc(sy.kernel || '-')}</dd>
      </dl>
    </div></div>`;
}

function updatesHtml() {
  const sy = store.system();
  const up = sy.update || {};
  const notes = store.notifications().filter((n) => !n.ack).slice(0, 6);
  return `<div class="card"><div class="card-head"><h3>${icon('bell')} Updates &amp; notices</h3>
      <span class="sep"></span><a class="sub" href="#/Activity">all →</a></div>
    <div class="card-body tight">
      ${up.available ? `<div class="warn-box" style="margin:.4rem 0">${icon('bolt')} <b>Update ${esc(up.latest)}</b> available (running ${esc(up.current)}).</div>`
      : `<p class="muted" style="margin:.4rem 0">Running ${esc(sy.version || '?')} — no updates available.</p>`}
      ${notes.length ? notes.map((n) => `<div class="row between" style="padding:.3rem 0;border-top:1px solid var(--border)">
        <span class="${n.level === 'error' || n.level === 'alert' ? 'err' : n.level === 'warn' ? 'warn' : ''}">${esc(n.subject)}</span>
        <span class="sub tiny">${esc(rel(n.at))}</span></div>`).join('') : ''}
    </div></div>`;
}

function moverHtml() {
  const arrays = store.arrays();
  return `<div class="card"><div class="card-head"><h3>${icon('move')} Mover</h3></div>
    <div class="card-body tight">
      ${arrays.length ? arrays.map((a) => {
        const last = a.mover?.last;
        return `<div class="row between" style="padding:.3rem 0">
          <span>${esc(a.name)} <span class="sub">· ${esc(a.mover?.schedule || 'disabled')}</span></span>
          <span class="sub mono">${last?.at ? `${esc(last.result || 'ok')} · ${esc(rel(last.at))}` : 'never run'}</span>
        </div>`;
      }).join('') : '<p class="muted">No arrays configured.</p>'}
    </div></div>`;
}

/* ------------------------------------------------------------------- mount */
export function mount(ctx, root) {
  // Live parity bars (SSE-driven, same binder as the Arrays page).
  const offBars = bindParityBars(root);
  // One cheap /api/system fetch upgrades the I/O gauge; state SSE keeps the rest fresh.
  let dead = false;
  api.getSystem().then((sys) => {
    if (dead) return;
    const host = root.querySelector('#dash-io');
    const dq = sys?.disk_queue;
    if (!host || !dq || typeof dq !== 'object') return;
    const busiest = Math.max(0, ...Object.values(dq).map((v) => Number(v) || 0));
    const pct = Math.min(100, Math.round(busiest * 100));
    host.innerHTML = gaugeSvg({ pct, label: pct + '%', sub: 'disk io' });
  }).catch(() => { /* gauge stays neutral */ });
  return () => { dead = true; try { offBars?.(); } catch { /* already gone */ } };
}
