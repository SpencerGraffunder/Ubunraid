// pages/tools.js — #/Tools and #/Tools/<section>: log viewers, system info,
// parity history, share usage, search, diagnostics, and honest stubs.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, fmtDur, rel, fmtDate } from '../util.js';
import { icon, pill, Table, wireActions, toast, busy, confirmDialog } from '../ui.js';
import { TOOLS_MENU } from '../router.js';

export const title = (ctx) => (ctx.params.section ? `Tools · ${label(ctx.params.section)}` : 'Tools');

export function label(key) {
  for (const g of TOOLS_MENU) for (const it of g.items) if (it.key === key) return it.label;
  return key;
}

const LOGS = {
  syslog: { name: 'syslog', title: 'Syslog (journal)', tail: 500 },
  ubunraid: { name: 'ubunraid', title: 'Ubunraid service log', tail: 500 },
  dmesg: { name: 'dmesg', title: 'Kernel ring buffer', tail: 400 },
  smb: { name: 'smb', title: 'Samba log', tail: 300 },
  nfs: { name: 'nfs', title: 'NFS log', tail: 200 },
  dockerlogs: { name: 'docker', title: 'Docker log', tail: 300 },
  vmlogs: { name: 'vm', title: 'libvirt log', tail: 200 },
  mover: { name: null, title: 'Mover log', tail: 300 },
};

export function render(ctx) {
  const key = ctx.params.section;
  if (!key) return overviewHtml();
  const item = findItem(key);
  if (item?.stub) return stubHtml(item);
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside><div id="tool-host">${sectionHtml(key)}</div></div>`;
}

function findItem(key) {
  for (const g of TOOLS_MENU) for (const it of g.items) if (it.key === key) return it;
  return null;
}

function sectionHtml(key) {
  if (LOGS[key]) return logCardHtml(LOGS[key], key);
  if (key === 'parity') return parityCardHtml();
  if (key === 'info') return infoHtml();
  if (key === 'usage') return usageHtml();
  if (key === 'search') return searchHtml();
  if (key === 'ports') return portsHtml();
  if (key === 'diagnostics') return diagnosticsHtml();
  if (key === 'logs') return logRotateHtml();
  return `<div class="card"><div class="card-head"><h2>Unknown tool</h2></div><div class="card-body">
    <p>Nothing here for <code>${esc(key)}</code>. <a href="#/Tools">Back to tools</a>.</p></div></div>`;
}

function menuGroupsHtml(cur) {
  return TOOLS_MENU.map((g) => `<div class="menu-group"><h4>${esc(g.group)}</h4>
    <div class="menu-items">${g.items
      .map(
        (it) => `<a class="menu-item ${it.key === cur ? 'on' : ''}" href="#/Tools/${it.key}">${icon(toolIcon(it.key))}
          <span>${esc(it.label)}</span>${it.stub ? '<span class="soon">soon</span>' : ''}</a>`,
      )
      .join('')}</div></div>`).join('');
}

function menuHtml(compact = false) {
  const cur = location.hash.split('/')[2]?.split('?')[0] || '';
  return `<div class="card"${compact ? ' style="position:sticky;top:calc(var(--topbar-h) + var(--subnav-h) + 1rem)"' : ''}>
    ${compact ? `<div class="card-head"><h2>${icon('cog')} Tools</h2></div>` : `<div class="card-head"><h2>${icon('cog')} Tools</h2>
      <span class="sep"></span><span class="sub">logs, info, diagnostics</span></div>`}
    <div class="card-body${compact ? ' tight' : ''}">${menuGroupsHtml(cur)}</div></div>`;
}

/* #15: root view shares the two-pane shell — rail + section-directory pane. */
function overviewHtml() {
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside>
    <div class="card"><div class="card-head"><h2>${icon('cog')} Tools</h2>
      <span class="sep"></span><span class="sub">logs, info, diagnostics — pick a tool</span></div>
      <div class="card-body dir-grid">${menuGroupsHtml('')}</div>
    </div></div>`;
}

const ICONS = { syslog: 'doc', ubunraid: 'doc', dmesg: 'doc', parity: 'parity', mover: 'move', dockerlogs: 'docker',
  vmlogs: 'vm', logs: 'list', info: 'cpu', usage: 'chart', search: 'search', ports: 'shield', diagnostics: 'bug',
  newdev: 'hdd', updates: 'download', terminal: 'terminal', perms: 'lock' };
const toolIcon = (k) => ICONS[k] || 'cog';

function stubHtml(item) {
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside><div class="card">
    <div class="card-head"><h2>${icon(toolIcon(item.key))} ${esc(item.label)}</h2><span class="soon">coming soon</span></div>
    <div class="empty">${icon(toolIcon(item.key), 'big-ico')}<h3>Not wired in v1</h3><p>${esc(item.stub)}.
      The daemon API for this is reserved in API.md, so the page can be filled in without a redesign.</p>
      <a class="btn sec" href="#/Tools">Back to tools</a></div></div></div>`;
}

/* ------------------------------------------------------------- log viewer */
function logCardHtml(cfg, key) {
  const arrays = store.arrays();
  const perArray = cfg.name === null;
  return `<div class="card"><div class="card-head">
      <h2>${icon('doc')} ${esc(cfg.title)}</h2>
      <span class="sep"></span>
      ${perArray
        ? `<select data-k="arr">${arrays.map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('')}</select>`
        : ''}
      <select data-k="tail">${[100, 250, 500, 1000, 5000].map((n) => `<option ${n === cfg.tail ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <label class="switch"><input type="checkbox" data-k="follow"><span class="track"></span></label>
      <button class="btn sm sec" data-act="log-refresh">${icon('refresh')} Refresh</button></div>
    <div class="card-body"><pre class="logbox" id="logbox" style="max-height:70vh">loading…</pre></div>
    <div class="card-foot"><span class="tiny muted" id="log-meta"></span><span class="sep"></span>
      <button class="btn sm lnk" data-act="log-copy">${icon('doc')} Copy to clipboard</button>
      ${perArray ? '' : `<button class="btn sm lnk" data-act="log-clear">${icon('trash')} Rotate</button>`}</div></div>`;
}

/* ----------------------------------------------------------- parity table */
function parityCardHtml() {
  const runs = [];
  for (const a of store.arrays()) for (const h of a.history || []) runs.push({ ...h, array: a.name });
  return `<div class="card"><div class="card-head"><h2>${icon('parity')} Parity history</h2>
      <span class="sep"></span><span class="sub">${runs.length} recorded run(s)</span></div>
    <div class="card-body tight"><div id="tbl-parity"></div></div></div>`;
}

function usageHtml() {
  return `<div class="card"><div class="card-head"><h2>${icon('chart')} Share usage</h2>
      <span class="sep"></span><span class="sub">from GET /api/system shares_usage + mergerfs statfs</span></div>
    <div class="card-body tight"><div id="tbl-usage"></div></div></div>`;
}

function infoHtml() {
  return `<div class="grid" style="gap:1.4rem">
    <div class="card"><div class="card-head"><h2>${icon('cpu')} System information</h2>
      <span class="sep"></span><span class="sub">GET /api/sysinfo + /api/system</span></div>
      <div class="card-body" id="sysinfo">loading…</div></div>
    <div class="card"><div class="card-head"><h3>Processes</h3><span class="sep"></span>
      <span class="sub" id="proc-sub"></span><button class="btn sm sec" data-act="proc-refresh">${icon('refresh')}</button></div>
      <div class="card-body tight"><div id="tbl-procs"></div></div></div>
    <div class="card"><div class="card-head"><h3>PCI / USB / NVMe</h3></div>
      <div class="card-body" id="buses">loading…</div></div>
  </div>`;
}

function searchHtml() {
  return `<div class="card"><div class="card-head"><h2>${icon('search')} Search</h2></div>
    <div class="card-body">
      <input type="search" id="q" placeholder="arrays, shares, containers, settings pages…" autofocus style="max-width:36rem">
      <div id="hits" style="margin-top:1rem"></div></div></div>`;
}

function portsHtml() {
  const acc = null;
  return `<div class="card"><div class="card-head"><h2>${icon('shield')} Prohibited ports</h2>
      <span class="sep"></span><span class="sub">ports Ubunraid will not let a container or export bind</span></div>
    <div class="card-body">
      <table class="tbl"><thead><tr><th>Port</th><th>Service</th><th>Why blocked</th></tr></thead><tbody>
        ${[[22, 'SSH', 'management access'], [53, 'DNS', 'may collide with a local resolver'],
          [80, 'Ubunraid web UI (http)', 'the daemon listens here'], [443, 'Ubunraid web UI (https)', 'when TLS is enabled'],
          [445, 'SMB', 'smbd listens here when SMB is enabled'], [111, 'portmapper', 'NFS when enabled'],
          [2049, 'NFS', 'NFS when enabled']].map(([p, s, w]) => `<tr><td class="mono">${p}</td><td>${esc(s)}</td><td class="tiny muted">${esc(w)}</td></tr>`).join('')}
      </tbody></table>
      <p class="tiny muted" style="margin-top:.8rem">The list is compiled by the daemon (settings <code>access</code>/<code>web</code>/<code>smb</code>/<code>nfs</code>);
      editing it is not part of API v1${acc ? '' : ''}.</p></div></div>`;
}

function diagnosticsHtml() {
  return `<div class="card"><div class="card-head"><h2>${icon('bug')} Diagnostics</h2></div>
    <div class="empty">${icon('bug', 'big-ico')}<h3>Collect everything for a bug report</h3>
      <p>A streamed <code>tar.gz</code> with logs, rendered configs and hardware dumps. Secrets are stripped:
      password hashes, SMTP credentials and SSH keys never leave the machine.</p>
      <div class="row" style="justify-content:center">
        <button class="btn" data-act="diag">${icon('download')} Download diagnostics</button>
        <a class="btn sec" href="#/Tools/syslog">Syslog first</a></div></div></div>`;
}

function logRotateHtml() {
  return `<div class="card"><div class="card-head"><h2>${icon('list')} Logs</h2>
      <span class="sep"></span><span class="sub">rotate / delete</span></div>
    <div class="card-body">
      <table class="tbl"><thead><tr><th>Log</th><th class="num">Size</th><th>Action</th></tr></thead><tbody>
        ${[['journal (journald)', 'journalctl --rotate && journalctl --vacuum-time=1s'],
          ['smb', 'logrotate -f /etc/logrotate.d/samba'],
          ['ubunraid', 'systemctl kill -s USR1 ubunraid (reopen logs)'],
          ['snapraid output', 'kept in array history — nothing to rotate']].map(([n, cmd]) => `<tr>
          <td>${esc(n)}</td><td class="num muted tiny">reported by /api/system</td>
          <td><button class="btn sm lnk" data-act="rotate" data-name="${esc(n)}">${icon('refresh')} Rotate</button>
            <span class="tiny mono muted">${esc(cmd)}</span></td></tr>`).join('')}
      </tbody></table>
      <div class="warn-box" style="margin-top:1rem">${icon('alert')} No delete endpoint exists in API v1 — rotation runs through the units above, retention is set in Settings → Syslog.</div>
    </div></div>`;
}

/* ------------------------------------------------------------------ mount */
export async function mount(ctx, root) {
  const key = ctx.params.section;
  if (!key) return null;
  const cleanups = [];
  const host = root.querySelector('#tool-host');
  if (!host) return null;
  let off = null;

  const logName = () => {
    const sel = host.querySelector('[data-k="arr"]');
    if (!sel) return LOGS[key]?.name;
    return `${key}:${sel.value}`; // mover:<array>
  };
  const loadLog = async () => {
    const box = host.querySelector('#logbox');
    const meta = host.querySelector('#log-meta');
    if (!box) return;
    const tail = Number(host.querySelector('[data-k="tail"]')?.value || LOGS[key]?.tail || 500);
    const name = logName();
    try {
      const r = await api.getLogs(name, tail);
      const lines = r?.lines || [];
      box.textContent = lines.join('\n') || '(empty)';
      box.scrollTop = box.scrollHeight;
      if (meta) meta.textContent = `${lines.length} line(s) · ${name} · tail=${tail} · ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      box.textContent = `could not read ${name}: ${e.message}`;
      if (meta) meta.textContent = '';
    }
  };

  /* log viewers */
  if (LOGS[key]) {
    let timer = null;
    const onFollow = (e) => {
      if (e.target?.dataset?.k !== 'follow') return;
      clearInterval(timer);
      if (e.target.checked) timer = setInterval(loadLog, 3000);
    };
    host.addEventListener('change', onFollow);
    cleanups.push(() => {
      clearInterval(timer);
      host.removeEventListener('change', onFollow);
    });
    loadLog();
  }

  if (key === 'parity') {
    const runs = [];
    for (const a of store.arrays()) for (const h of a.history || []) runs.push({ ...h, array: a.name });
    new Table({ host: host.querySelector('#tbl-parity'), id: 'parity-history', rows: runs, empty: 'No parity runs yet',
      columns: [
        { k: 'at', l: 'When', html: (r) => `${esc(fmtDate(r.at))}<div class="tiny muted">${esc(rel(r.at))}</div>`, sortVal: (r) => r.at },
        { k: 'array', l: 'Array', html: (r) => `<span class="tag arr">${esc(r.array)}</span>` },
        { k: 'action', l: 'Operation', html: (r) => esc(r.action) },
        { k: 'result', l: 'Result', c: true, html: (r) => pill(r.result, r.result === 'ok' ? 'ok' : r.result === 'error' ? 'err' : 'warn') },
        { k: 'duration_s', l: 'Duration', num: true, html: (r) => fmtDur(r.duration_s) },
        { k: 'errors', l: 'Errors', num: true, html: (r) => (r.errors ? `<span class="err">${r.errors}</span>` : '0') },
      ] });
  }

  if (key === 'usage') {
    try {
      const sys = await api.getSystem();
      const rows = sys?.shares_usage || store.shares().map((s) => ({ ...s, files: null }));
      new Table({ host: host.querySelector('#tbl-usage'), id: 'share-usage', rows, empty: 'No shares',
        columns: [
          { k: 'name', l: 'Share', html: (r) => `<b>${esc(r.name)}</b>` },
          { k: 'array', l: 'Array', html: (r) => `<span class="tag arr">${esc(r.array)}</span>` },
          { k: 'used_b', l: 'Used', num: true, html: (r) => fmtBytes(r.used_b) },
          { k: 'files', l: 'Files', num: true, html: (r) => (r.files == null ? '—' : String(r.files)) },
          { k: 'newest', l: 'Newest file', html: (r) => (r.newest ? esc(rel(r.newest)) : '—') },
        ] });
    } catch (e) {
      host.querySelector('#tbl-usage').innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    }
  }

  if (key === 'info') infoMount(host);

  if (key === 'search') {
    const input = host.querySelector('#q');
    const hits = host.querySelector('#hits');
    const run = async (q) => {
      if (!q) {
        hits.innerHTML = '<p class="muted tiny">Type to search arrays, shares, containers and every page.</p>';
        return;
      }
      try {
        const r = await api.search(q);
        const list = r?.hits || [];
        hits.innerHTML = list.length
          ? `<table class="tbl stack"><tbody>${list
              .map((h) => `<tr><td><a href="${esc(h.href)}">${esc(h.label)}</a></td><td class="num tiny muted">${esc(h.page)}</td></tr>`)
              .join('')}</tbody></table>`
          : `<p class="muted tiny">No server hits for “${esc(q)}”.</p>`;
      } catch (e) {
        hits.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
      }
    };
    const onQ = (e) => run(e.target.value.trim());
    input.addEventListener('input', onQ);
    cleanups.push(() => input.removeEventListener('input', onQ));
    const q0 = ctx.query.q || '';
    if (q0) input.value = q0;
    run(q0);
  }

  const actions = {
    'log-refresh': (t) => busy(t, loadLog),
    'log-copy': async () => {
      try {
        await navigator.clipboard.writeText(host.querySelector('#logbox').textContent || '');
        toast('Log copied to clipboard', { level: 'ok', timeout: 2200 });
      } catch {
        toast('Clipboard needs a secure context (https or localhost)', { level: 'warn' });
      }
    },
    'log-clear': async () => {
      const ok = await confirmDialog({ title: 'Rotate this log?', message: 'The current file is closed and a new one started.',
        detail: 'Old copies stay until the retention policy in Settings → Syslog prunes them.', confirmLabel: 'Rotate', danger: false });
      if (ok) toast('No delete endpoint in API v1 — rotation is owned by systemd/logrotate', { level: 'warn', timeout: 5000 });
    },
    'proc-refresh': () => infoMount(host),
    diag: (t) => busy(t, async () => {
      try {
        const res = await fetch(api.diagnosticsUrl, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ubunraid-diagnostics-${new Date().toISOString().slice(0, 10)}.tar.gz`;
        a.click();
        URL.revokeObjectURL(a.href);
        toast('Diagnostics downloaded', { level: 'ok' });
      } catch (e) {
        toast(`Diagnostics unavailable: ${e.message}`, { level: 'err', detail: 'GET /api/diagnostics is streamed by the daemon.' });
      }
    }),
    rotate: (t) => toast(`${t.dataset.name}: rotation is owned by systemd/logrotate`, { level: 'info' }),
  };
  off = wireActions(host, actions);

  return () => {
    off?.();
    cleanups.forEach((f) => typeof f === 'function' && f());
  };
}

/** System Info page body: sysinfo + processes + buses (re-run by Refresh). */
function infoMount(host) {
  (async () => {
    const el = host.querySelector('#sysinfo');
    if (!el) return;
    const [info, sys] = await Promise.all([
      api.getSysinfo().catch((e) => ({ error: e.message })),
      api.getSystem().catch(() => null),
    ]);
    if (!host.querySelector('#sysinfo')) return;
    if (info.error) {
      el.innerHTML = `<div class="err-box">${esc(info.error)}</div>`;
    } else {
      const sysm = store.system() || {};
      const flat = (v) => (typeof v === 'string'
        ? esc(v)
        : Array.isArray(v)
          ? v.map((x) => Object.values(x || {}).map(esc).join(' · ')).join('<br>')
          : Object.entries(v || {}).map(([a, b]) => `${esc(a)}: ${esc(String(b))}`).join(' · '));
      el.innerHTML = `<dl class="kv cols">
        <dt>Host</dt><dd class="mono">${esc(sysm.hostname || '')} · ${(sysm.ip || []).map(esc).join(', ')}</dd>
        <dt>Kernel</dt><dd class="mono">${esc(sysm.kernel || '')}</dd>
        <dt>CPU</dt><dd>${esc(info?.cpu?.model || sysm.cpu?.model || '')} (${esc(sysm.cpu?.cores ?? '?')} cores)</dd>
        <dt>Memory</dt><dd class="mono">${esc(fmtBytes(sysm.mem?.used_b))} / ${esc(fmtBytes(sysm.mem?.total_b))}</dd>
        <dt>Uptime</dt><dd>${esc(fmtDur(sysm.uptime_s))}</dd>
        <dt>Modules</dt><dd class="tiny mono break">${(info.modules || []).map(esc).join(', ')}</dd>
        <dt>CPU flags</dt><dd class="tiny mono break">${esc(info.cpu_flags || '')}</dd></dl>
        <h4 style="margin-top:1rem">DMI</h4>
        <table class="kvtable"><tbody>${Object.entries(info.dmidecode || {})
          .map(([k, v]) => `<tr><td>${esc(k)}</td><td class="tiny mono">${flat(v)}</td></tr>`)
          .join('')}</tbody></table>`;
    }
    const buses = host.querySelector('#buses');
    if (buses) {
      buses.innerHTML = ['pci', 'usb', 'nvme']
        .map((k) => `<h4>${k.toUpperCase()}</h4>
          <table class="tbl stack"><tbody>${(info[k] || [])
            .map((row) => `<tr>${Object.entries(row).map(([a, b]) => `<td><span class="tiny muted">${esc(a)}</span><div class="mono">${esc(String(b))}</div></td>`).join('')}</tr>`)
            .join('') || '<tr><td class="muted tiny">none reported</td></tr>'}</tbody></table>`)
        .join('');
    }
    const pHost = host.querySelector('#tbl-procs');
    if (pHost) {
      const rows = sys?.processes || [];
      pHost.innerHTML = '';
      new Table({ host: pHost, id: 'procs', rows, empty: 'no process table reported', dense: true, rowId: (p) => p.pid,
        rowClass: (p) => (p.cpu > 50 ? 'hi' : ''),
        columns: [
          { k: 'pid', l: 'PID', num: true },
          { k: 'user', l: 'User' },
          { k: 'cpu', l: 'CPU %', num: true, html: (p) => `<span class="${p.cpu > 50 ? 'proc-hi' : ''}">${p.cpu.toFixed(1)}</span>` },
          { k: 'mem', l: 'MEM %', num: true, html: (p) => p.mem.toFixed(1) },
          { k: 'cmd', l: 'Command', html: (p) => `<span class="mono tiny break">${esc(p.cmd)}</span>` },
        ] });
      const sub = host.querySelector('#proc-sub');
      if (sub) sub.textContent = `${rows.length} processes`;
    }
  })();
}

export function subnav(ctx) {
  const cur = ctx.params.section;
  return TOOLS_MENU.flatMap((g) => g.items)
    .slice(0, 10)
    .map((i) => `<a class="chip ${i.key === cur ? 'chip-on' : ''}" href="#/Tools/${i.key}">${esc(i.label)}</a>`)
    .join('');
}

