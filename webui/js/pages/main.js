// pages/main.js — #/Main (ARRAYS tab) dashboard: Management Access strip, one card per array
// (parity management, disk table, cache + bootfree, mover, parity history),
// the multi-array "Add Array" wizard, and the empty state.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, fmtBytesC, fmtDur, fmtTemp, rel, pctOf, slug, ls } from '../util.js';
import {
  icon, pill, statePill, usageBar, usageRow, gaugeSvg, parityBarHtml, bindParityBars, Table, wireActions, dialog,
  confirmDialog, toast, busy, formHtml, readForm, wireForm, opLabel, optimisticToggle,
} from '../ui.js';
import { navigate } from '../router.js';

export const title = () => 'Arrays';

export function subnav() {
  const arrays = store.arrays();
  const up = store.system()?.update;
  return `${arrays
    .map((a) => `<a class="chip" href="#/Main#${esc(a.name)}">${esc(a.name)} · ${esc(a.state)}</a>`)
    .join('')}
    <a class="chip" href="#/Shares">${store.shares().length} shares</a>
    <a class="chip" href="#/Main">unassigned ${store.freeDevices().length}</a>
    <span class="sep"></span>
    ${up?.available ? `<a class="chip-warn" href="#/Tools/updates">update ${esc(up.latest)} available</a>` : ''}
    <button class="btn sm" data-act="add-array">${icon('plus')} Add Array</button>`;
}

/* ------------------------------------------------------------------ render */
export function render() {
  const sy = store.system();
  if (!sy) return `<div class="card"><div class="card-body">${Array.from({ length: 6 }, () => '<div class="sk" style="margin:1rem 0"></div>').join('')}</div></div>`;
  const arrays = store.arrays();
  return `<div class="grid" style="gap:1.4rem">
    ${mgmtAccessHtml()}
    ${
      arrays.length
        ? arrays.map(arrayCardHtml).join('')
        : `<div class="card"><div class="card-head"><h2>${icon('array')} System arrays</h2>
            <span class="sep"></span><span class="sub">${store.freeDevices().length} unassigned device(s)</span></div>
        ${emptyStateMain()}
        <div class="card-body" id="free-pool-mini"></div></div>`
    }
    <div class="card"><div class="card-head"><h3>${icon('hdd')} Unassigned devices</h3>
      <span class="sep"></span><span class="sub">free pool — not a member of any array</span></div>
      <div class="card-body tight" id="free-pool"></div></div>
  </div>`;
}

function emptyStateMain() {
  return `<div class="empty cta">
    ${icon('array', 'big-ico')}
    <h3>No array yet</h3>
    <p>Ubunraid combines disks with <b>snapraid</b> parity and <b>mergerfs</b> pools. Create as many arrays as you
      like — each one gets its own parity (0–2 disks), data disks, write cache, shares, mover schedule and parity
      history.</p>
    <p class="tiny">${store.freeDevices().length} device(s) are available${
      store.isUsb() ? ' · boot-drive cache is not offered in USB mode' : ' · free space on the boot drive can act as a cache'
    }</p>
    <div class="row" style="justify-content:center">
      <button class="btn" data-act="add-array">${icon('plus')} Add Array</button>
      <a class="btn sec" href="#/Tools/info">${icon('info')} Inspect hardware</a>
    </div>
  </div>`;
}

/* ------------------------------------------------------- management access */
const mgmtCache = { access: null, smb: null, ident: null };
function mgmtAccessHtml() {
  const sy = store.system();
  const svc = store.services();
  const acc = mgmtCache.access;
  const smb = mgmtCache.smb;
  const ident = mgmtCache.ident;
  const port = acc?.web?.port_http ?? 80;
  const https = acc?.web?.https_enabled ? acc?.web?.port_https || 443 : null;
  const insecure = store.S.status?.insecure || store.S.status?.need_password;
  return `<div class="card" id="mgmt-access"><div class="card-head">
      <h2>${icon('shield')} Management Access</h2><span class="sep"></span>
      ${insecure ? `<a class="chip-warn" href="#/login?mode=setpw">${icon('lock')} unprotected</a>` : pill('password protected', 'ok')}
      <span class="sub">this system</span></div>
    <div class="card-body">
      <dl class="kv cols">
        <dt>Management</dt><dd>Web UI (Ubunraid ${esc(sy.version)})</dd>
        <dt>Protocol</dt><dd>${https ? 'http → https' : 'http'}${https ? ' <span class="tag">TLS</span>' : ''}</dd>
        <dt>Port</dt><dd class="mono">${port}${https ? ` / ${https}` : ''}</dd>
        <dt>Addresses</dt><dd class="mono">${(sy.ip || []).map((i) => esc(i)).join(', ') || '—'}</dd>
        <dt>Domain</dt><dd>${esc(ident?.workgroup || smb?.workgroup || 'WORKGROUP')}</dd>
        <dt>SMB</dt><dd>${svc.smb?.installed ? (svc.smb?.running ? pill('running', 'ok') : pill('stopped', 'mute')) : pill('not installed', 'mute')}
          ${smb?.guest_ok ? '<span class="tiny muted"> guest access allowed</span>' : ''}</dd>
        <dt>NFS</dt><dd>${svc.nfs?.installed ? pill(svc.nfs?.running ? 'running' : 'stopped', svc.nfs?.running ? 'ok' : 'mute') : pill('not installed', 'mute')}</dd>
        <dt>SSH</dt><dd>${acc?.ssh?.enabled ? pill('enabled', 'ok') : pill('disabled', 'mute')}
          ${acc?.ssh?.root && acc.ssh.root !== 'yes' ? `<span class="tiny muted"> root: ${esc(acc.ssh.root)}</span>` : ''}</dd>
        <dt>Uptime</dt><dd>${esc(fmtDur(sy.uptime_s))} · kernel ${esc(sy.kernel || '—')}</dd>
      </dl>
    </div></div>`;
}

/* ------------------------------------------------------------- array cards */
function arrayCardHtml(a) {
  const running = a.op && a.op.action !== 'idle';
  const editable = a.state === 'stopped';
  const parityCount = (a.parity || []).filter((p) => p.disk).length;
  const usedPct = pctOf(a.sizes?.used_b, a.sizes?.total_b);
  const missing = (a.disks || []).filter((d) => !d.disk);
  return `<div class="card" id="arr-${esc(a.name)}">
    <div class="card-head">
      <h2>${icon('array')} ${esc(a.name)}</h2>
      ${statePill(a.state)}
      ${a.need_sync ? pill('sync required', 'warn') : ''}
      ${missing.length ? pill(`${missing.length} emulated`, 'err') : ''}
      <span class="sep"></span>
      <span class="sub">${a.disks.filter((d) => d.disk).length} data · ${parityCount} parity · cache ${esc(a.cache?.mode || 'none')} · ${esc(a.fs)}</span>
      ${running ? '' : `<div class="row" style="gap:.5rem">
        <button class="btn sm ${a.state === 'started' || a.state === 'degraded' ? 'sec' : ''}" data-act="${a.state === 'started' || a.state === 'degraded' ? 'stop-array' : 'start-array'}" data-array="${esc(a.name)}">
          ${icon(a.state === 'started' || a.state === 'degraded' ? 'stop' : 'play')} ${a.state === 'started' || a.state === 'degraded' ? 'Stop' : 'Start'}</button>
      </div>`}
      <button class="iconbtn fold" data-act="fold" data-target="arr-${esc(a.name)}" title="Collapse">${icon('chevron-down')}</button>
    </div>

    ${a.need_sync ? `<div class="pbar-wrap" style="background:#3a2a08"><div class="row between">
      <span class="warn">${icon('alert')} <b>This array needs a sync</b> — parity is out of date after the last change.</span>
      ${parityCount ? `<button class="btn sm" data-act="parity-op" data-array="${esc(a.name)}" data-op="sync">${icon('sync')} Parity-Sync now</button>` : '<span class="tiny">no parity disk</span>'}
      </div></div>` : ''}
    ${missing.length && parityCount ? `<div class="pbar-wrap" style="background:#3a1010"><div class="row between">
      <span class="err">${icon('hdd-x')} <b>Disk${missing.length > 1 ? 's' : ''} ${missing.map((d) => d.slot).join(', ')} missing</b> — emulated from parity. Data is safe but the array is not redundant while rebuilding.</span>
      <button class="btn sm dgr" data-act="rebuild" data-array="${esc(a.name)}" data-slot="${esc(missing[0].slot)}">${icon('swap')} Rebuild to spare disk</button>
      </div></div>` : ''}

    ${parityBarHtml(a)}

    <div class="card-body">
      <div class="arr-usage">
        <div>${gaugeSvg({ pct: usedPct, size: 92, label: `${usedPct.toFixed(0)}%`, sub: fmtBytesC(a.sizes?.used_b) })}</div>
        <div>
          <dl class="kv">
            <dt>Capacity</dt><dd class="mono">${esc(fmtBytes(a.sizes?.total_b))}</dd>
            <dt>Used</dt><dd class="mono">${esc(fmtBytes(a.sizes?.used_b))}</dd>
            <dt>Free</dt><dd class="mono">${esc(fmtBytes(a.sizes?.free_b))}</dd>
          </dl>
        </div>
        <div style="min-width:20rem">
          <h4>array usage</h4>
          ${usageRow(a.sizes?.used_b, a.sizes?.total_b)}
          <h4 style="margin-top:1rem">pool ${esc(a.name)}</h4>
          ${usageRow(a.sizes?.used_b + (a.cache?.used_b || 0), (a.sizes?.total_b || 0) + (a.cache?.free_b || 0) + (a.cache?.used_b || 0), { cls: 'cache' })}
        </div>
        <div>
          <h4>parity operations${a.op?.action && a.op.action !== 'idle' ? '' : ' — idle'}</h4>
          <div class="row" style="gap:.6rem">
            <select data-k="opaction" data-array="${esc(a.name)}" ${running || !parityCount ? 'disabled' : ''} style="max-width:20rem">
              <option value="">${running ? esc(opLabel(a.op.action)) + ' running…' : parityCount ? 'Parity operation…' : 'no parity disk'}</option>
              <option value="sync">Parity-Sync</option>
              <option value="check">Parity-Check (dry, no writes)</option>
              <option value="scrub">Parity-Scrub</option>
              <option value="fix">Parity-Sync with write corrections</option>
              ${(a.disks || []).filter((d) => d.disk).map((d) => `<option value="read:${d.slot}">Read-Check disk ${d.slot}</option>`).join('')}
            </select>
            <button class="btn sm" data-act="op-select" data-array="${esc(a.name)}" ${running || !parityCount ? 'disabled' : ''}>${icon('play')} Start</button>
          </div>
          ${a.last_op ? `<p class="tiny muted" style="margin-top:.6rem">Last: ${esc(a.last_op.action)} ${esc(a.last_op.result)} · ${esc(fmtDur(a.last_op.duration_s))} · ${esc(rel(a.last_op.at))}${a.last_op.errors ? ` · <span class="err">${a.last_op.errors} errors</span>` : ''}</p>` : '<p class="tiny muted">No parity operation recorded yet.</p>'}
        </div>
      </div>
    </div>

    <div class="card-body tight">
      <div id="tbl-${esc(a.name)}"></div>
    </div>

    <div class="card-body">
      <div class="grid c2">
        <div>
          <h4>cache pool</h4>
          <div id="cache-${esc(a.name)}"></div>
        </div>
        <div>
          <h4>mover</h4>
          <div class="row between"><div>${moverHtml(a)}</div>
            <button class="btn sm sec" data-act="mover-run" data-array="${esc(a.name)}" ${a.cache?.mode === 'none' ? 'disabled title="This array has no cache pool"' : ''}>${icon('move')} Mover now</button></div>
          <h4 style="margin-top:1.2rem">parity history</h4>
          ${historyHtml(a)}
        </div>
      </div>
    </div>
    <div class="card-foot">
      <button class="btn sm lnk" data-act="array-menu" data-array="${esc(a.name)}">${icon('cog')} Array management</button>
      <span class="sep"></span>
      <span class="tiny muted">${esc(a.name)} mounts /mnt/${esc(a.name)} · snapraid config /etc/ubunraid/snapraid/${esc(a.name)}.conf</span>
    </div>
  </div>`;
}

function moverHtml(a) {
  const m = a.mover || {};
  const days = (m.days || []).length === 7 ? 'every day' : `days ${(m.days || []).join(',')}`;
  return `<dl class="kv">
    <dt>Schedule</dt><dd>${esc(m.schedule || 'daily')} · ${esc(days)} · files older than ${esc(m.agedays ?? 7)} days</dd>
    <dt>Last run</dt><dd>${m.last ? `${esc(rel(m.last.at))} — ${esc(m.last.moved_files)} files (${esc(fmtBytes(m.last.moved_b))}) ${esc(m.last.result)}` : 'never'}</dd>
  </dl>`;
}

function historyHtml(a) {
  const h = (a.history || []).slice(0, 5);
  if (!h.length) return '<p class="tiny muted">No parity history for this array yet.</p>';
  return `<table class="kvtable" style="font-size:1.2rem"><tbody>${h
    .map(
      (r) => `<tr><td>${esc(r.at ? new Date(r.at).toLocaleDateString() : '—')}</td>
      <td>${pill(r.action, r.result === 'ok' ? 'ok' : r.result === 'error' ? 'err' : 'warn')}</td>
      <td class="mono">${esc(fmtDur(r.duration_s))}</td>
      <td class="${r.errors ? 'err' : 'muted'}">${r.errors || 0} err</td></tr>`,
    )
    .join('')}</tbody></table>
    <p class="tiny" style="margin-top:.5rem"><a href="#/Tools/parity">full parity history →</a></p>`;
}

/* ------------------------------------------------------------------ tables */
function diskRows(a) {
  const rows = [];
  for (const p of a.parity || []) {
    rows.push({ kind: p.slot === 'parity' ? 'parity' : 'parity2', slot: p.slot, disk: p.disk, array: a.name, emulated: false,
      key: `${a.name}:${p.slot}` });
  }
  for (const d of a.disks || []) {
    rows.push({ kind: 'data', slot: d.slot, disk: d.disk, array: a.name, emulated: d.emulated, key: `${a.name}:d${d.slot}` });
  }
  return rows;
}

function slotChip(kind, slot) {
  const cls = kind === 'data' ? '' : kind === 'parity' ? 'p' : 'p';
  const label = kind === 'data' ? slot : kind === 'parity' ? 'P' : 'P2';
  return `<span class="slotchip ${cls}" title="${esc(kind)} disk">${esc(label)}</span>`;
}

function diskCell(row) {
  const d = row.disk;
  if (!d) {
    return row.emulated
      ? `<span class="err">${icon('hdd-x')} emulated</span><div class="dev">device missing</div>`
      : `<span class="muted">— empty —</span><div class="dev">unassigned slot</div>`;
  }
  const led = `<button class="btn sm lnk" data-act="identify" data-id="${esc(d.id)}" title="Blink the activity LED">${icon('eye')}</button>`;
  return `<div class="row" style="gap:.4rem"><span class="dev">${esc(d.dev)}</span>${led}</div>
    <div class="tiny muted">${esc(d.transport)}${d.removable ? ' · removable' : ''} · ${esc(d.smart)} · ${esc(d.spin)}</div>`;
}

function arrayTableColumns() {
  return [
    { k: 'slot', l: 'Slot', c: true, html: (r) => slotChip(r.kind, r.slot), sortVal: (r) => (r.kind === 'parity' ? 0 : r.kind === 'parity2' ? 0.5 : Number(r.slot)) },
    { k: 'dev', l: 'Device', html: (r) => diskCell(r), sortVal: (r) => r.disk?.dev || '' },
    { k: 'model', l: 'Disk description', html: (r) => r.disk ? `<div class="name">${esc(r.disk.model)}</div>
        <div class="dev">${esc(r.disk.serial)}${(r.disk.flags || []).filter((f) => f.startsWith('member_of')).map((f) => ` · ${f}`).join('')}</div>` : '<span class="muted">—</span>',
      sortVal: (r) => r.disk?.model || '' },
    { k: 'size', l: 'Size', num: true, html: (r) => fmtBytes(r.disk?.size_b), sortVal: (r) => r.disk?.size_b || 0 },
    { k: 'fs', l: 'File system', html: (r) => (r.disk?.fs ? `<span class="tag">${esc(r.disk.fs)}</span>` : '<span class="muted">—</span>') },
    { k: 'used', l: 'Used', num: true, html: (r) => (r.disk ? usageRow(r.disk.used_b, r.disk.size_b) : '—'),
      sortVal: (r) => pctOf(r.disk?.used_b, r.disk?.size_b) },
    { k: 'avail', l: 'Free', num: true, html: (r) => fmtBytes(r.disk?.free_b), sortVal: (r) => r.disk?.free_b || 0 },
    { k: 'temp', l: 'Temp', num: true, html: (r) => {
        if (!r.disk) return '—';
        const t = r.disk.temp_c;
        const cls = t >= 50 ? 'temp-crit' : t >= 45 ? 'temp-hot' : '';
        return `<span class="${cls}">${icon('thermo')} ${esc(fmtTemp(t, store.tempUnit()))}</span>`;
      }, sortVal: (r) => r.disk?.temp_c ?? -1 },
    { k: 'events', l: 'Last checks', html: (r) => {
        const h = (store.arrayByName(r.array)?.history || []).slice(0, 5).reverse();
        return `<span class="dotlist">${h.map((x) => `<span class="d ${x.result === 'ok' ? 'ok' : x.result === 'error' ? 'err' : 'warn'}" title="${esc(x.action)} ${esc(x.result)} ${esc(x.at)}"></span>`).join('') || '<span class="muted tiny">no history</span>'}</span>`;
      } },
    { k: 'acts', l: 'Actions', c: true, sortable: false, html: (r) => (r.disk ? `<div class="acts">
        <button class="btn sm lnk" data-act="smart-test" data-id="${esc(r.disk.id)}" data-test="short" title="Short SMART test">short</button>
        <button class="btn sm lnk" data-act="smart-test" data-id="${esc(r.disk.id)}" data-test="long" title="Long SMART test">long</button>
        <button class="btn sm lnk" data-act="spindown" data-id="${esc(r.disk.id)}" title="Spin down now">${icon('pause')}</button>
        <button class="btn sm lnk" data-act="disk-info" data-id="${esc(r.disk.id)}" title="SMART report">${icon('doc')}</button>
      </div>` : `<div class="acts"><button class="btn sm lnk" data-act="assign" data-array="${esc(r.array)}" data-slot="${esc(r.slot)}">assign</button></div>`) },
  ];
}

function cacheTableHtml(a) {
  const devs = a.cache?.devices || [];
  const bf = a.cache?.bootfree;
  const rows = devs.length
    ? `<table class="tbl"><thead><tr><th>Device</th><th>Model</th><th class="num">Size</th><th>FS</th><th class="num">Used</th><th class="num">Free</th><th class="num">Temp</th></tr></thead>
      <tbody>${devs
        .map(
          (d) => `<tr><td><span class="dev">${esc(d.dev)}</span></td><td>${esc(d.model)}</td>
          <td class="num mono">${esc(fmtBytes(d.size_b))}</td><td><span class="tag">${esc(d.fs || 'none')}</span></td>
          <td class="num">${usageBar(d.used_b, d.size_b, { cls: 'cache' })}</td>
          <td class="num mono">${esc(fmtBytes(d.free_b))}</td><td class="num">${esc(fmtTemp(d.temp_c, store.tempUnit()))}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="tiny muted">No cache devices assigned — new writes go straight to the array disks.</p>';
  const missingBar = a.cache?.missing
    ? `<div class="warn-box" style="margin-bottom:.5rem">${icon('hdd-x')} A cache device is missing — the pool runs without that tier and cache contents were lost (cache is not parity-protected).
       <button class="btn sm dgr" data-act="replace-cache" data-array="${esc(a.name)}">${icon('swap')} Replace cache disk</button></div>`
    : '';
  const bootfree = bf?.offered
    ? `<div class="field" style="grid-template-columns:1fr auto">
        <span class="lbl">Use free space on the boot drive as cache
          <span class="hint tiny">Separate partition on ${esc(store.system()?.boot?.dev || 'the install target')}${
            bf.enabled ? ` — ${esc(fmtBytes(bf.used_b))} of ${esc(fmtBytes(bf.size_b))} used` : ''}</span></span>
        <label class="switch"><input type="checkbox" data-act="bootfree" data-array="${esc(a.name)}" ${bf.enabled ? 'checked' : ''}>
          <span class="track"></span></label></div>`
    : store.isUsb()
      ? '<p class="tiny muted">Boot-drive cache is unavailable while booted from USB (wear protection).</p>'
      : '';
  return `${missingBar}${rows}${bootfree}`;
}

function freePoolTable() {
  const free = store.freeDevices();
  if (!free.length) return '<p class="tiny muted" style="padding:1rem">Every device is assigned to an array.</p>';
  return `<table class="tbl stack"><thead><tr><th>Device</th><th>Model</th><th class="num">Size</th><th>Transport</th><th>File system</th><th>Flags</th><th class="c">Actions</th></tr></thead>
    <tbody>${free
      .map(
        (d) => `<tr><td><span class="dev">${esc(d.dev)}</span></td><td>${esc(d.model)}<div class="dev">${esc(d.serial)}</div></td>
        <td class="num mono">${esc(fmtBytes(d.size_b))}</td><td>${esc(d.transport)}${d.removable ? ' <span class="tag">removable</span>' : ''}</td>
        <td>${d.fs ? `<span class="tag warn">${esc(d.fs)} <span class="tiny">foreign</span></span>` : '<span class="muted">blank</span>'}</td>
        <td class="tiny muted">${(d.flags || []).map(esc).join(', ') || '—'}</td>
        <td class="c"><button class="btn sm lnk" data-act="assign-free" data-id="${esc(d.id)}">assign to array…</button></td></tr>`,
      )
      .join('')}</tbody></table>`;
}

/* ------------------------------------------------------------------- mount */
export function mount(ctx, root) {
  const tables = new Map();
  let sig = '';

  const renderTables = () => {
    for (const a of store.arrays()) {
      const host = root.querySelector(`#tbl-${cssEsc(a.name)}`);
      if (!host) continue;
      if (!tables.has(a.name)) {
        tables.set(a.name, new Table({ host, id: `array:${a.name}`, columns: arrayTableColumns(), rows: [],
          empty: 'no disks', rowClass: (r) => (!r.disk && r.emulated ? 'hi' : '') }));
      }
      tables.get(a.name).update(diskRows(a));
      const cacheHost = root.querySelector(`#cache-${cssEsc(a.name)}`);
      if (cacheHost) cacheHost.innerHTML = cacheTableHtml(a);
    }
    const fp = root.querySelector('#free-pool');
    if (fp) fp.innerHTML = freePoolTable();
    const fpm = root.querySelector('#free-pool-mini');
    if (fpm) fpm.innerHTML = '';
  };

  const structureSig = () =>
    JSON.stringify([
      store.arrays().map((a) => [a.name, a.state, a.need_sync, a.op?.action, a.sizes?.used_b, a.disks.length,
        (a.cache?.devices || []).length, a.cache?.bootfree?.enabled, a.history?.length, a.disks.map((d) => d.disk?.temp_c).join(),
        a.parity.map((p) => p.disk?.id || '-').join()]),
      store.freeDevices().length,
      store.shares().length,
    ]);

  let parityCleanup = bindParityBars(root);
  const paint = () => {
    const s = structureSig();
    if (s !== sig) {
      sig = s;
      const scroll = window.scrollY;
      const collapsed = new Set([...root.querySelectorAll('.card.collapsed')].map((c) => c.id));
      root.innerHTML = render();
      renderTables();
      for (const id of collapsed) root.querySelector(`#${cssEsc(id)}`)?.classList.add('collapsed');
      parityCleanup();
      parityCleanup = bindParityBars(root);
      window.scrollTo(0, scroll);
      wire();
    }
  };
  renderTables();

  /* management access needs three small settings reads */
  let cancelled = false;
  (async () => {
    const [acc, smb, ident] = await Promise.all([
      api.getSettings('access').catch(() => null),
      api.getSettings('smb').then((s) => ({ ...s })).catch(() => null),
      api.getSettings('identification').catch(() => null),
    ]);
    if (cancelled) return;
    mgmtCache.access = acc;
    mgmtCache.smb = smb;
    mgmtCache.ident = ident;
    const card = root.querySelector('#mgmt-access');
    if (card) card.outerHTML = mgmtAccessHtml();
  })();

  const unsub = store.on('state', paint);
  const onSubnav = (e) => {
    if (e.target.closest('[data-act="add-array"]')) {
      e.preventDefault();
      addArrayWizard();
    }
  };
  document.getElementById('subnav')?.addEventListener('click', onSubnav);
  const unsubJob = store.on('job', (j) => {
    if (j.pct >= 100) toast(`${j.label}: done`, { level: 'ok' });
  });

  let off = [];
  function wire() {
    off.forEach((f) => f());
    off = [];
    off.push(
      wireActions(root, {
        'add-array': () => addArrayWizard(),
        fold: (t) => root.querySelector(`#${cssEsc(t.dataset.target)}`)?.classList.toggle('collapsed'),
        'start-array': (t) => busy(t, async () => {
          try {
            await api.startArray(t.dataset.array);
            toast(`Starting ${t.dataset.array}…`, { level: 'ok' });
          } catch (e) {
            if (e.code === 'format_required') {
              const ok = await confirmDialog({ title: 'Format the foreign disk?',
                message: 'A member disk holds a filesystem Ubunraid does not own.',
                detail: 'Starting with format will ERASE that disk. Cancel and re-assign it if that is not what you want.' });
              if (ok) await api.startArray(t.dataset.array, { format_missing: true });
            } else throw e;
          }
        }),
        'stop-array': async (t) => {
          const ok = await confirmDialog({ title: `Stop ${t.dataset.array}?`,
            message: 'Stopping takes the array offline.',
            detail: 'Mergerfs is unmounted, SMB/NFS exports for this array disappear, and a running parity operation is cancelled. Shares stay visible but appear empty until the array starts again.' });
          if (!ok) return;
          await busy(t, async () => {
            await api.stopArray(t.dataset.array);
            toast(`Stopping ${t.dataset.array}…`, { level: 'warn' });
          });
        },
        'parity-op': (t) => startOp(t.dataset.array, t.dataset.op, {}),
        'op-select': (t) => {
          const sel = root.querySelector(`select[data-k="opaction"][data-array="${cssEsc(t.dataset.array)}"]`);
          const v = sel?.value;
          if (!v) return toast('Pick a parity operation first', { level: 'warn' });
          if (v.startsWith('read:')) return startOp(t.dataset.array, 'check', { dry: true, disk: Number(v.split(':')[1]) });
          return startOp(t.dataset.array, v, {});
        },
        'cancel-op': (t) => busy(t, async () => {
          const ok = await confirmDialog({ title: 'Cancel the running operation?', message: 'A graceful cancel keeps everything already written.',
            detail: 'The next run resumes from the saved bitmap position.', confirmLabel: 'Cancel operation', danger: false });
          if (!ok) return;
          await api.cancelParity(t.dataset.array);
          toast('Cancelling — snapraid will stop at a safe point', { level: 'warn' });
        }),
        'mover-run': (t) => busy(t, async () => {
          await api.runMover(t.dataset.array);
          toast(`Mover started for ${t.dataset.array}`, { level: 'info' });
        }),
        rebuild: (t) => rebuildDialog(t.dataset.array, t.dataset.slot),
        'replace-cache': (t) => replaceCacheDialog(t.dataset.array),
        'array-menu': (t) => arrayMenu(t.dataset.array),
        identify: async (t) => {
          t.classList.add('wait');
          try {
            await api.identifyDisk(t.dataset.id, true);
            toast('Identify LED on for 30 s', { level: 'ok', timeout: 3000 });
            setTimeout(() => api.identifyDisk(t.dataset.id, false).catch(() => {}), 30000);
          } finally {
            t.classList.remove('wait');
          }
        },
        'smart-test': (t) => busy(t, async () => {
          await api.smartTest(t.dataset.id, t.dataset.test);
          toast(`${t.dataset.test} SMART test started`, { level: 'info' });
        }),
        spindown: (t) => busy(t, async () => {
          await api.spindown(t.dataset.id, 30);
          toast('Spin-down in 30 minutes of idle', { level: 'info' });
        }),
        'disk-info': async (t) => {
          const r = await api.smartReport(t.dataset.id).catch((e) => toast('No SMART report', { level: 'err', detail: e?.message }));
          if (!r) return;
          dialog({ title: `SMART report — ${r.model_name || t.dataset.id}`, size: 'wide',
            body: `<pre class="logbox">${esc(JSON.stringify(r, null, 1))}</pre>`,
            foot: `<div class="btnrow"><button class="btn sec" data-close>Close</button></div>` });
        },
        assign: (t) => addArrayWizard({ presetArray: t.dataset.array, presetSlot: t.dataset.slot }),
        'assign-free': (t) => arrayPickerForDevice(t.dataset.id),
        bootfree: (t, ev) => {
          const a = store.arrayByName(t.dataset.array);
          const next = t.checked;
          optimisticToggle({
            el: t,
            label: 'Boot-drive cache',
            apply: async () => {
              await api.patchArray(a.name, { cache: { devices: (a.cache?.devices || []).map((d) => d.id), bootfree: next,
                agedays: a.mover?.agedays ?? 7 } });
              store.patchSnapshot((s) => {
                const arr = s.arrays.find((x) => x.name === a.name);
                arr.cache.bootfree.enabled = next;
                arr.cache.mode = next ? (arr.cache.devices.length ? 'devices+bootfree' : 'bootfree') : arr.cache.devices.length ? 'devices' : 'none';
              });
            },
            revert: () => {
              t.checked = !next;
            },
          });
          ev?.stopPropagation?.();
        },
      }),
    );
    const hash = location.hash.split('#')[2];
    if (hash) root.querySelector(`#arr-${cssEsc(hash)}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  wire();

  return () => {
    cancelled = true;
    unsub();
    unsubJob();
    document.getElementById('subnav')?.removeEventListener('click', onSubnav);
    parityCleanup();
    off.forEach((f) => f());
  };
}

/* ------------------------------------------------------------ operations */
async function startOp(array, action, { dry = false, disk = null }) {
  const a = store.arrayByName(array);
  const risky = action === 'fix';
  if (risky) {
    const ok = await confirmDialog({ title: 'Write corrections to parity?',
      message: `${opLabel('fix')} overwrites parity (and parity2) with what the data disks say.`,
      detail: 'If a data disk is silently corrupted this destroys the parity that could have saved you. Run a check first.' });
    if (!ok) return;
  }
  try {
    await api.parityOp(array, { action, dry, disk });
    toast(`${opLabel(action, { dry, disk })} started on ${array}`, { level: 'ok' });
  } catch (e) {
    toast('Could not start the operation', { level: 'err', detail: e?.message });
    if (e.code === 'op_active') store.forceRefresh();
  }
}

function arrayMenu(name) {
  const a = store.arrayByName(name);
  const stopped = a.state === 'stopped';
  dialog({
    title: `Array management — ${name}`,
    size: 'narrow',
    body: `<div class="stack">
      <p class="muted">Assignments and filesystem changes are only allowed while the array is stopped, exactly like Unraid.</p>
      <dl class="kv"><dt>State</dt><dd>${statePill(a.state)}</dd>
        <dt>Filesystem</dt><dd>${esc(a.fs)}</dd>
        <dt>Slots</dt><dd>${a.disks.length} data · ${(a.parity || []).filter((p) => p.disk).length} parity</dd>
        <dt>Cache</dt><dd>${esc(a.cache?.mode || 'none')}</dd></dl>
      ${stopped ? '' : `<div class="hint-box">Stop the array to change assignments, filesystem, cache, or to remove it.</div>`}
    </div>`,
    foot: `<div class="btnrow">
      <button class="btn sec" data-act="assign-config" data-array="${esc(name)}">Filesystem &amp; cache</button>
      <button class="btn sec" data-act="mover-config" data-array="${esc(name)}">Mover schedule</button>
      <button class="btn dgr" data-act="remove-array" data-array="${esc(name)}" ${stopped ? '' : 'disabled'}>Remove array</button></div>`,
    onMount: (d) =>
      wireActions(d.el, {
        'assign-config': (t) => assignmentsDialog(t.dataset.array, d),
        'mover-config': (t) => moverDialog(t.dataset.array, d),
        'remove-array': async (t) => {
          const ok = await confirmDialog({ title: `Remove ${t.dataset.array}?`,
            message: 'The array is removed from the configuration only.',
            detail: 'No disk is wiped: data stays on the member disks and the array can be re-created by assigning the same disks again.' });
          if (!ok) return;
          await api.deleteArray(t.dataset.array);
          d.close();
          toast(`${t.dataset.array} removed from configuration`, { level: 'warn' });
        },
      }),
  });
}

function assignmentsDialog(name, parent) {
  const a = store.arrayByName(name);
  const free = store.freeDevices();
  const fields = [
    { k: 'fs', l: 'Member filesystem', t: 'select', opts: ['ext4', 'xfs'], hint: 'Only affects disks formatted on the next start.' },
    { k: 'cache', l: 'Cache devices', t: 'multi', size: Math.min(6, Math.max(2, free.length)),
      opts: [...(a.cache?.devices || []).map((d) => ({ v: d.id, l: `${d.model} — ${fmtBytes(d.size_b)} (current)` })),
        ...free.map((d) => ({ v: d.id, l: `${d.model} — ${fmtBytes(d.size_b)} (free)` }))],
      hint: 'ctrl/cmd-click to select several' },
    { k: 'bootfree', l: 'Boot-drive cache', t: 'switch', box: 'use free space on the install target',
      dis: store.isUsb(), when: (v) => !store.isUsb() || !!v },
  ];
  const vals = { fs: a.fs, cache: (a.cache?.devices || []).map((d) => d.id), bootfree: !!a.cache?.bootfree?.enabled };
  dialog({
    title: `Filesystem & cache — ${name}`,
    body: formHtml(fields, vals) + (a.state !== 'stopped' ? '<div class="warn-box">The array must be stopped before this is accepted.</div>' : ''),
    okLabel: 'Apply',
    onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      await api.patchArray(name, { fs: v.fs, cache: { devices: v.cache || [], bootfree: !!v.bootfree, agedays: a.mover?.agedays ?? 7 } });
      await store.forceRefresh();
      parent?.close();
      toast('Array assignments updated', { level: 'ok' });
      return true;
    },
  });
}

function moverDialog(name, parent) {
  const a = store.arrayByName(name);
  const fields = [
    { k: 'schedule', l: 'Frequency', t: 'select', opts: [{ v: 'daily', l: 'Daily' }, { v: 'weekly', l: 'Weekly' }, { v: 'monthly', l: 'Monthly' }] },
    { k: 'agedays', l: 'Move files older than', t: 'number', min: 0, max: 3650, hint: '0 moves everything on every run' },
    { k: 'days', l: 'Days of week', t: 'list', hint: '0 = Sunday … 6 = Saturday', sep: ',' },
  ];
  const vals = { schedule: a.mover?.schedule || 'daily', agedays: a.mover?.agedays ?? 7, days: (a.mover?.days || [0, 1, 2, 3, 4, 5, 6]).join(',') };
  dialog({ title: `Mover schedule — ${name}`, size: 'narrow', body: formHtml(fields, vals), okLabel: 'Apply',
    onMount: (x) => wireForm(x.body),
    onOk: async (x) => {
      const v = readForm(x.body, fields);
      const patch = { mover: { schedule: v.schedule, agedays: Number(v.agedays), days: String(v.days).split(',').map((n) => Number(n)).filter((n) => !Number.isNaN(n)) } };
      await api.patchArray(name, patch).catch(() => {
        throw new Error('Mover schedule lives in settings/scheduler for this daemon version');
      });
      parent?.close();
      toast('Mover schedule saved', { level: 'ok' });
      return true;
    } });
}

function replaceCacheDialog(array) {
  const free = store.freeDevices();
  const fields = [
    { k: 'device_id', l: 'New cache device', t: 'select',
      opts: free.map((d) => ({ v: d.id, l: `${d.model} — ${fmtBytes(d.size_b)} (${d.dev})` })),
      hint: free.length ? 'The device is formatted and joins the pool immediately.' : 'No free device available' },
  ];
  dialog({
    title: `Replace cache disk on ${array}`,
    body: formHtml(fields, { device_id: free[0]?.id || '' }) +
      `<div class="warn-box" style="margin-top:1rem">${icon('alert')} The old cache contents are gone for good — cache is not parity-protected. Files already moved to the array are unaffected.</div>`,
    okLabel: 'Format & join pool',
    onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      if (!v.device_id) throw new Error('Pick a device');
      await api.replaceCache(array, v.device_id);
      toast(`Cache replaced on ${array}`, { level: 'ok' });
      return true;
    },
  });
}

function rebuildDialog(array, slot) {
  const a = store.arrayByName(array);
  const free = store.freeDevices();
  const slots = (a.disks || []).map((d) => ({ v: String(d.slot), l: `disk ${d.slot}${d.disk ? '' : ' (missing — emulated)'}` }));
  const fields = [
    { k: 'slot', l: 'Rebuild disk slot', t: 'select', opts: slots.length ? slots : [{ v: String(slot), l: `disk ${slot}` }] },
    { k: 'target_device_id', l: 'Onto this blank device', t: 'select',
      opts: free.map((d) => ({ v: d.id, l: `${d.model} — ${fmtBytes(d.size_b)} (${d.dev})` })),
      hint: free.length ? 'Only unassigned devices are offered; the target is formatted first.' : 'No free device available' },
  ];
  dialog({
    title: `Rebuild onto a spare disk`,
    body: formHtml(fields, { slot: String(slot), target_device_id: free[0]?.id || '' }) +
      `<div class="warn-box" style="margin-top:1rem">${icon('alert')} snapraid rebuild reads parity plus every other data disk — expect the array to be slow for hours.</div>`,
    okLabel: 'Start rebuild',
    onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      if (!v.target_device_id) throw new Error('Pick a target device');
      await api.rebuildDisk(array, { slot: Number(v.slot), target_device_id: v.target_device_id });
      toast(`Rebuild of ${array} disk ${v.slot} started`, { level: 'ok' });
      return true;
    },
  });
}

function arrayPickerForDevice(id) {
  const d = store.deviceById(id);
  const arrays = store.arrays();
  if (!arrays.length) return addArrayWizard({ presetDevices: [id] });
  dialog({
    title: `Assign ${d.model}`,
    size: 'narrow',
    body: `<p class="muted">Ubunraid only changes assignments while an array is stopped — pick one to stop first, or create a new array with this device.</p>`,
    okLabel: null,
    foot: `<div class="btnrow"><button class="btn sec" data-close>Cancel</button>
      <button class="btn" data-act="new-with" data-id="${esc(id)}">${icon('plus')} New array with this disk</button></div>`,
    onMount: (x) => wireActions(x.el, { 'new-with': (t) => {
      x.close();
      addArrayWizard({ presetDevices: [t.dataset.id] });
    } }),
  });
}

/* ---------------------------------------------------- Add Array wizard */
const WIZ = { step: 0, name: '', fs: 'ext4', parity: [], disks: [], cache: [], bootfree: false, agedays: 7 };

export function addArrayWizard({ presetDevices = [], presetArray = null, presetSlot = null } = {}) {
  Object.assign(WIZ, { step: 0, name: nextArrayName(), fs: store.arrays()[0]?.fs || 'ext4', parity: [], disks: [...presetDevices],
    cache: [], bootfree: false, agedays: 7 });
  if (presetArray) {
    WIZ.name = presetArray;
    WIZ.step = 2;
  }
  const free = () => store.freeDevices();
  const labels = ['Name', 'Parity', 'Data disks', 'Cache', 'Review'];

  const body = () => {
    const step = WIZ.step;
    const stepsHtml = `<div class="steps">${labels
      .map((l, i) => `<span class="st ${i === step ? 'on' : i < step ? 'done' : ''}"><i>${i + 1}</i>${esc(l)}</span>`)
      .join('')}</div>`;
    let inner = '';
    if (step === 0) {
      inner = `<div class="grid" style="gap:.8rem;margin-top:1rem">
        <div class="field"><label class="lbl" for="w-name">Array name</label>
          <input id="w-name" value="${esc(WIZ.name)}" maxlength="32" autofocus spellcheck="false">
          <span class="hint">Pool name; the merged view appears as <code>/mnt/${esc(WIZ.name || 'array1')}</code>. Letters, digits, dash, underscore.</span></div>
        <div class="field"><label class="lbl" for="w-fs">Filesystem for members</label>
          <select id="w-fs">${['ext4', 'xfs'].map((f) => `<option ${WIZ.fs === f ? 'selected' : ''}>${f}</option>`).join('')}</select>
          <span class="hint">Applied to every member on first start. xfs suits >16 TB disks and many files.</span></div>
        <div class="hint-box">${icon('info')} Each array is independent: its own parity, cache pool, shares, mover schedule and parity history.
          ${free().length} device(s) are unassigned.</div>
      </div>`;
    } else if (step === 1) {
      const maxData = Math.max(0, ...WIZ.disks.map((id) => store.deviceById(id)?.size_b || 0));
      inner = `<p class="muted" style="margin:.8rem 0">Choose 0, 1 or 2 parity disks. A parity disk must be at least as large as the biggest data disk.</p>
        ${deviceList('parity', maxData, 2)}`;
    } else if (step === 2) {
      const maxParity = Math.max(0, ...WIZ.parity.map((id) => store.deviceById(id)?.size_b || 0));
      const maxData = Math.max(0, ...WIZ.disks.map((id) => store.deviceById(id)?.size_b || 0));
      const limit = Math.max(maxParity, maxData);
      inner = `<p class="muted" style="margin:.8rem 0">Pick one or more data disks — any count. ${
        WIZ.parity.length ? `Parity covers up to <b>${esc(fmtBytes(limit))}</b> per disk.` : 'No parity chosen: this array has no redundancy.'}</p>
        ${deviceList('disks', 0, 0)}
        ${WIZ.parity.length ? `<p class="tiny muted" style="margin-top:.6rem">Chosen data size total: ${esc(
          fmtBytes(WIZ.disks.reduce((s, id) => s + (store.deviceById(id)?.size_b || 0), 0),
        ))} — usable pool capacity (parity overhead ${WIZ.parity.length * 100}%)</p>` : ''}`;
    } else if (step === 3) {
      const usb = store.isUsb();
      inner = `<p class="muted" style="margin:.8rem 0">Cache devices take new writes first; the mover ages them onto the array later.</p>
        ${deviceList('cache', 0, 0)}
        ${
          usb
            ? `<div class="warn-box" style="margin-top:1rem">${icon('usb')} <b>Free space on the boot drive</b> is not offered while booted from USB — the stick cannot take cache wear.</div>`
            : `<div class="field" style="grid-template-columns:1fr auto;margin-top:1rem">
                <span class="lbl">Use free space on the boot drive as cache
                  <span class="hint tiny">Grows a second partition on the install target (${esc(store.system()?.boot?.dev || 'nvme')}) and mounts it as a cache member.</span></span>
                <label class="switch"><input type="checkbox" id="w-bootfree" ${WIZ.bootfree ? 'checked' : ''}><span class="track"></span></label></div>`
        }
        <div class="field"><label class="lbl" for="w-agedays">Mover: move files older than</label>
          <input id="w-agedays" type="number" min="0" max="3650" value="${WIZ.agedays}">
          <span class="hint">Days. Runs nightly at 03:00 by default (Settings → Schedule).</span></div>`;
    } else {
      inner = reviewHtml(free());
    }
    return stepsHtml + inner;
  };

  function deviceList(bucket, minSize, maxPick) {
    const chosen = WIZ[bucket];
    const list = free();
    if (!list.length)
      return `<div class="empty"><p class="muted">No unassigned devices — every disk is already a member of an array.</p></div>`;
    return `<div class="dev-pick">${list
      .map((d) => {
        const on = chosen.includes(d.id);
        const tooSmall = bucket === 'parity' && minSize && d.size_b < minSize;
        const full = maxPick && chosen.length >= maxPick && !on;
        const dis = tooSmall || full;
        return `<label class="dev-row ${on ? 'picked' : ''} ${dis ? 'dis' : ''}" title="${
          tooSmall ? 'Smaller than the largest data disk — parity must cover it' : full ? `At most ${maxPick} parity disks` : ''
        }">
          <input type="${bucket === 'disks' || bucket === 'cache' ? 'checkbox' : 'checkbox'}" data-bucket="${bucket}" data-id="${esc(d.id)}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''}>
          <span><b>${esc(d.model)}</b> <span class="mm">${esc(d.dev)} · ${esc(d.serial)}</span>
            <span class="mm">${esc(d.transport)}${d.removable ? ' · removable' : ''}${d.fs ? ` · existing ${esc(d.fs)} will be reformatted` : ' · blank'}</span></span>
          <span class="mono">${esc(fmtBytes(d.size_b))}</span></label>`;
      })
      .join('')}</div>`;
  }

  function reviewHtml() {
    const dev = (id) => store.deviceById(id);
    const rows = (ids) => ids.map((id) => dev(id)).filter(Boolean);
    const dataTotal = rows(WIZ.disks).reduce((s, d) => s + d.size_b, 0);
    const parityCost = rows(WIZ.parity).reduce((s, d) => s + d.size_b, 0);
    const block = (title, list, extra = '') => `<div class="blk"><h4>${esc(title)}</h4>${
      list.length
        ? `<ul class="stack" style="gap:.3rem">${list.map((d) => `<li><b>${esc(d.model)}</b> <span class="mm">${esc(d.dev)}</span> — ${esc(fmtBytes(d.size_b))}</li>`).join('')}</ul>`
        : '<p class="muted tiny">none</p>'
    }${extra}</div>`;
    return `<div class="review" style="margin-top:1rem">
      <div class="blk"><h4>Array</h4><p class="mono big">${esc(WIZ.name)} · ${esc(WIZ.fs)}</p>
        <p class="tiny muted">Capacity ≈ ${esc(fmtBytes(dataTotal))} usable from ${rows(WIZ.disks).length} data disk(s)
        (${esc(fmtBytes(parityCost))} held as parity),
        ${WIZ.parity.length ? `protected by ${WIZ.parity.length} parity` : '<span class="warn">no redundancy</span>'}.</p></div>
      ${block('Parity', rows(WIZ.parity))}
      ${block('Data disks', rows(WIZ.disks))}
      ${block(
        'Cache',
        rows(WIZ.cache),
        WIZ.bootfree && !store.isUsb() ? `<p class="tiny">+ free space on the boot drive · mover after ${WIZ.agedays} days</p>` : `<p class="tiny muted">mover after ${WIZ.agedays} days</p>`,
      )}
      <div class="hint-box">${icon('alert')} Creating the array writes snapraid + mergerfs configuration and formats blank
        members on first start. Existing data on a member is kept only when it carries an Ubunraid marker.</div>
    </div>`;
  }

  function validate() {
    const s = WIZ.step;
    if (s === 0 && !slug(WIZ.name)) return 'Array name must use letters, digits, dash or underscore.';
    if (store.arrays().some((a) => a.name === slug(WIZ.name))) return `An array named ${WIZ.name} already exists.`;
    if (s === 2 && !WIZ.disks.length) return 'Pick at least one data disk.';
    if (s === 1 && WIZ.parity.length > 2) return 'At most two parity disks.';
    if (s === 4) {
      const maxData = Math.max(...WIZ.disks.map((id) => store.deviceById(id)?.size_b || 0));
      for (const id of WIZ.parity) if ((store.deviceById(id)?.size_b || 0) < maxData)
        return 'Every parity disk must be at least as large as the biggest data disk.';
    }
    return null;
  }

  const foot = () =>
    `<button class="btn lnk" data-act="w-skip" style="margin-right:auto">${WIZ.step === 1 ? 'No parity disks' : WIZ.step === 3 ? 'No cache' : ''}</button>
     ${WIZ.step > 0 ? '<button class="btn sec" data-act="w-back">Back</button>' : '<button class="btn sec" data-close>Cancel</button>'}
     ${WIZ.step < 4 ? '<button class="btn" data-act="w-next">Next</button>' : '<button class="btn" data-act="w-create">Create array</button>'}`;

  const d = dialog({
    title: presetArray ? `Assign a disk to ${presetArray}` : 'New array',
    size: 'wide',
    body: body(),
    foot: foot(),
    onMount: (x) => {
      wireActions(x.el, {
        'w-next': () => {
          grab(x);
          const err = validate();
          if (err) return toast(err, { level: 'warn' });
          WIZ.step++;
          redraw(x);
        },
        'w-back': () => {
          grab(x);
          WIZ.step = Math.max(0, WIZ.step - 1);
          redraw(x);
        },
        'w-skip': (t) => {
          grab(x);
          if (t.textContent.includes('parity')) WIZ.parity = [];
          if (t.textContent.includes('cache')) {
            WIZ.cache = [];
            WIZ.bootfree = false;
          }
          WIZ.step++;
          redraw(x);
        },
        'w-create': (t) => busy(t, async () => {
          grab(x);
          const err = validate();
          if (err) return toast(err, { level: 'warn' });
          const payload = {
            name: slug(WIZ.name), fs: WIZ.fs, parity: WIZ.parity, disks: WIZ.disks,
            cache: { devices: WIZ.cache, bootfree: store.isUsb() ? false : WIZ.bootfree, agedays: Number(WIZ.agedays) || 7 },
          };
          const created = await api.createArray(payload);
          d.close();
          ls.set('lastArray', created?.name || payload.name);
          toast(`${payload.name} created — start it when ready`, { level: 'ok', timeout: 7000,
            action: { label: `Start ${payload.name}`, run: async () => {
              try {
                await api.startArray(payload.name);
              } catch (e) {
                toast(e?.message || 'Could not start', { level: 'err' });
              }
            } } });
          await store.forceRefresh();
          navigate(`/Main#${payload.name}`);
        }),
        change: (t) => grab(x),
      });
      x.el.addEventListener('change', (e) => {
        const i = e.target.closest('[data-bucket]');
        if (!i) return;
        const bucket = i.dataset.bucket;
        const id = i.dataset.id;
        const set = new Set(WIZ[bucket]);
        if (i.checked) {
          if (bucket === 'parity' && set.size >= 2) {
            i.checked = false;
            return toast('At most two parity disks', { level: 'warn' });
          }
          set.add(id);
        } else set.delete(id);
        WIZ[bucket] = [...set];
        redraw(x, true);
      });
      x.el.addEventListener('input', (e) => {
        if (e.target.id === 'w-name') {
          WIZ.name = e.target.value;
          const hint = x.el.querySelector('#w-name + .hint');
          if (hint) hint.innerHTML = `Pool name; the merged view appears as <code>/mnt/${esc(slug(WIZ.name) || 'array1')}</code>. Letters, digits, dash, underscore.`;
        }
      });
    },
  });

  function grab(x) {
    const name = x.el.querySelector('#w-name');
    const fs = x.el.querySelector('#w-fs');
    const bf = x.el.querySelector('#w-bootfree');
    const age = x.el.querySelector('#w-agedays');
    if (name) WIZ.name = name.value;
    if (fs) WIZ.fs = fs.value;
    if (bf) WIZ.bootfree = bf.checked;
    if (age) WIZ.agedays = age.value;
  }
  function redraw(x, keepFocus = false) {
    const active = document.activeElement;
    const focusId = keepFocus && active?.dataset?.id ? active.dataset.id : null;
    x.body.innerHTML = body();
    x.foot.innerHTML = foot();
    if (focusId) x.el.querySelector(`[data-id="${CSS.escape(focusId)}"]`)?.focus();
  }
  return d;
}

function nextArrayName() {
  const taken = new Set(store.arrays().map((a) => a.name));
  for (let i = 1; i < 40; i++) if (!taken.has(`array${i}`)) return `array${i}`;
  return `array${Date.now() % 1000}`;
}

const cssEsc = (s) => (window.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
