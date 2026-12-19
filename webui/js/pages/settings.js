// pages/settings.js — #/Settings and #/Settings/<section>. Unraid's two-column
// menu + a form per section (GET/PUT /api/settings/<section>, whole-section PUT).
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, titleCase, fmtBytes } from '../util.js';
import { icon, pill, Table, wireActions, dialog, toast, busy, formHtml, readForm, wireForm, confirmDialog } from '../ui.js';
import { SETTINGS_MENU } from '../router.js';

export const title = (ctx) => (ctx.params.section ? `Settings · ${sectionLabel(ctx.params.section)}` : 'Settings');

export function sectionLabel(key) {
  for (const g of SETTINGS_MENU) for (const it of g.items) if (it.key === key) return it.label;
  return titleCase(key);
}

export function subnav(ctx) {
  const cur = ctx.params.section;
  const chips = SETTINGS_MENU.flatMap((g) => g.items)
    .filter((i) => !i.stub)
    .slice(0, 12)
    .map((i) => `<a class="chip ${i.key === cur ? 'chip-on' : ''}" href="${i.href || `#/Settings/${i.key}`}">${esc(i.label)}</a>`)
    .join('');
  return `<a class="chip" href="#/Settings">all settings</a>${chips}`;
}

export function render(ctx) {
  const key = ctx.params.section;
  if (!key) return overviewHtml();
  const item = findItem(key);
  if (item?.stub) return stubHtml(item);
  if (item?.href) return `<div class="card"><div class="card-body"><p>See <a href="${item.href}">${esc(item.label)}</a>.</p></div></div>`;
  if (key === 'management') return managementHtml();
  if (!item) return unknownHtml(key);
  return `<div class="grid settings">
    <aside>${menuHtml(true)}</aside>
    <div id="section-host">${skelSection(item)}</div></div>`;
}

/* Management: relocated facts from the retired Management Access bar (#6) */
function managementHtml() {
  const sy = store.system();
  if (!sy) return `<div class="card"><div class="card-body"><div class="sk" style="margin:1rem"></div></div></div>`;
  const insecure = store.S.status?.insecure || store.S.status?.need_password;
  return `<div class="grid settings">
    <aside>${menuHtml(true)}</aside>
    <div id="section-host"><div class="card" id="mgmt-summary"><div class="card-head"><h2>${icon('cog')} Management</h2>
      <span class="sep"></span><span class="sub">this system</span></div>
    <div class="card-body"><dl class="kv cols">
      <dt>Hostname</dt><dd>${esc(sy.hostname || '—')}</dd>
      <dt>Web UI</dt><dd>Ubunraid ${esc(sy.version || '—')}</dd>
      <dt>Addresses</dt><dd class="mono">${(sy.ip || []).map((i) => esc(i)).join(', ') || '—'}</dd>
      <dt>Security</dt><dd>${insecure ? `<a class="chip-warn" href="#/login?mode=setpw">${icon('lock')} unprotected — set password</a>` : pill('password protected', 'ok')} <a class="tiny" href="#/Settings/access">manage access →</a></dd>
    </dl></div></div></div></div>`;
}

function findItem(key) {
  for (const g of SETTINGS_MENU) for (const it of g.items) if (it.key === key) return it;
  const api = store.sections().includes(key) ? { key, label: titleCase(key), api: key } : null;
  return api;
}

function menuGroupsHtml(cur) {
  return SETTINGS_MENU.map((g) => `<div class="menu-group">
    <h4>${esc(g.group)}</h4>
    <div class="menu-items">${g.items
      .map((it) => `<a class="menu-item ${it.key === cur ? 'on' : ''}" href="${it.href || `#/Settings/${it.key}`}">
        ${icon(menuIcon(it.key))}<span>${esc(it.label)}</span>${it.stub ? '<span class="soon">soon</span>' : ''}${it.note ? `<span class="tiny muted">${esc(it.note)}</span>` : ''}</a>`)
      .join('')}</div></div>`).join('');
}

function menuHtml(compact = false) {
  const cur = location.hash.split('/')[2]?.split('?')[0] || '';
  return `<div class="card"${compact ? ' style="position:sticky;top:calc(var(--topbar-h) + var(--subnav-h) + 1rem)"' : ''}>
    ${compact ? `<div class="card-head"><h2>${icon('cog')} Settings</h2></div>` : `<div class="card-head"><h2>${icon('cog')} Settings</h2>
      <span class="sep"></span><span class="sub">everything the daemon writes to disk</span></div>`}
    <div class="card-body${compact ? ' tight' : ''}">
      ${menuGroupsHtml(cur)}
    </div></div>`;
}

/* #15: root view is the two-pane shell too — rail + a section-directory pane. No more
   full-width stacked headings with no navigation affordance; a section is one rail click
   away and the subnav chips carry navigation when the rail collapses (<1000px). */
function overviewHtml() {
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside>
    <div class="card"><div class="card-head"><h2>${icon('cog')} Settings</h2>
      <span class="sep"></span><span class="sub">everything the daemon writes to disk — pick a section</span></div>
      <div class="card-body dir-grid">${menuGroupsHtml('')}</div>
    </div></div>`;
}

const MENU_ICONS = { identification: 'tag', display: 'grid', datetime: 'clock', network: 'net', usb: 'usb', boot: 'usb',
  access: 'key', smb: 'share', nfs: 'share', ftp: 'share', users: 'users', share: 'share', disk: 'hdd', scheduler: 'clock',
  docker: 'docker', vm: 'vm', cpupin: 'cpu', notifications: 'bell', smtp: 'mail', syslog: 'doc', web: 'grid',
  terminal: 'terminal', language: 'list' };
const menuIcon = (k) => MENU_ICONS[k] || 'cog';

function skelSection(item) {
  return `<div class="card"><div class="card-head"><h2>${icon(menuIcon(item.key))} ${esc(item.label)}</h2></div>
    <div class="card-body">${Array.from({ length: 5 }, () => '<div class="sk" style="margin:1rem 0"></div>').join('')}</div></div>`;
}

function stubHtml(item) {
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside><div class="card">
    <div class="card-head"><h2>${icon(menuIcon(item.key))} ${esc(item.label)}</h2><span class="soon">coming soon</span></div>
    <div class="empty">${icon(menuIcon(item.key), 'big-ico')}<h3>Not in v1</h3>
      <p>${esc(item.stub)}. The API surface is reserved (see API.md “Reserved for M2+”), so this page will fill in
      without a redesign.</p>
      <a class="btn sec" href="#/Settings">Back to settings</a></div></div></div>`;
}

function unknownHtml(key) {
  return `<div class="grid settings"><aside>${menuHtml(true)}</aside><div class="card">
    <div class="card-head"><h2>Unknown section</h2></div>
    <div class="card-body"><p>The daemon does not list <code>${esc(key)}</code> in <code>settings_sections</code>.</p>
      <a class="btn sec" href="#/Settings">Back to settings</a></div></div></div>`;
}

/* ------------------------------------------------------------ field specs */
const S = {
  identification: (v) => [
    { k: 'hostname', l: 'Host name', hint: 'mDNS/Bonjour name too; netplan + hostnamectl' },
    { k: 'comment', l: 'Comment', t: 'textarea', rows: 2, hint: 'Shown under the logo in the top bar' },
    { k: 'workgroup', l: 'Workgroup / domain' },
    { k: 'timezone', l: 'Time zone', hint: 'IANA name, e.g. Europe/Amsterdam' },
    { k: 'locale', l: 'Locale' },
    { k: 'dns_mode', l: 'DNS mode', t: 'select', opts: [{ v: 'auto', l: 'Auto (from DHCP)' }, { v: 'manual', l: 'Manual' }], get: (x) => x.dns?.mode, set: (x, val) => ({ ...x, dns: { ...x.dns, mode: val } }) },
    { k: 'dns_servers', l: 'DNS servers', t: 'list', hint: 'space or comma separated', get: (x) => (x.dns?.servers || []).join(', '),
      set: (x, arr) => ({ ...x, dns: { ...x.dns, servers: arr } }) },
  ],
  display: () => [
    { k: 'theme', l: 'Theme', t: 'select', opts: [{ v: 'dark', l: 'Dark (only theme shipped)' }, { v: 'light', l: 'Light — coming soon' }, { v: 'azure', l: 'Azure — coming soon' }, { v: 'gray', l: 'Gray — coming soon' }] },
    { k: 'date_format', l: 'Date format', hint: 'strftime, e.g. %b %e %Y %H:%M' },
    { k: 'temperature_unit', l: 'Temperature unit', t: 'seg', opts: [{ v: 'c', l: '°C' }, { v: 'f', l: '°F' }] },
    { k: 'default_page', l: 'Default page', t: 'select', opts: ['Main', 'Shares', 'Docker', 'Activity'].map((p) => ({ v: p, l: p })) },
  ],
  access: (v) => [
    { k: 'ssh_enabled', l: 'SSH', t: 'switch', box: 'sshd enabled', get: (x) => x.ssh?.enabled, set: (x, val) => ({ ...x, ssh: { ...x.ssh, enabled: val } }) },
    { k: 'ssh_root', l: 'Root SSH login', t: 'select', opts: [{ v: 'no', l: 'no — passwordless key only for users' }, { v: 'prohibit-password', l: 'prohibit-password (default)' }, { v: 'yes', l: 'yes — password allowed (not advised)' }],
      get: (x) => x.ssh?.root, set: (x, val) => ({ ...x, ssh: { ...x.ssh, root: val } }) },
    { k: 'port_http', l: 'Web HTTP port', t: 'number', min: 1, max: 65535, get: (x) => x.web?.port_http, set: (x, val) => ({ ...x, web: { ...x.web, port_http: val } }) },
    { k: 'https_enabled', l: 'HTTPS', t: 'switch', box: 'serve TLS on the HTTPS port', get: (x) => !!x.web?.https_enabled,
      set: (x, val) => ({ ...x, web: { ...x.web, https_enabled: val } }) },
    { k: 'port_https', l: 'Web HTTPS port', t: 'number', min: 1, max: 65535, when: (x) => !!x.web?.https_enabled,
      get: (x) => x.web?.port_https, set: (x, val) => ({ ...x, web: { ...x.web, port_https: val } }) },
  ],
  web: () => [
    { k: 'port_http', l: 'HTTP port', t: 'number' },
    { k: 'https_enabled', l: 'HTTPS enabled', t: 'switch' },
    { k: 'port_https', l: 'HTTPS port', t: 'number' },
    { k: 'session_days', l: 'Session length (days)', t: 'number', hint: 'HMAC-signed cookie, default 30' },
    { k: 'banner', l: 'Login banner', t: 'textarea', rows: 2 },
    { k: 'api_keys', l: 'API keys', t: 'info', html: '<span class="soon">M2</span> <span class="tiny muted">apikey CRUD is reserved in API.md</span>' },
  ],
  smb: () => [
    { k: 'enabled', l: 'SMB', t: 'switch', box: 'smbd enabled' },
    { k: 'workgroup', l: 'Workgroup' },
    { k: 'min_protocol', l: 'Minimum protocol', t: 'select', opts: ['SMB1', 'SMB2_02', 'SMB2_10', 'SMB3_00', 'SMB3_11'] },
    { k: 'max_protocol', l: 'Maximum protocol', t: 'select', opts: ['SMB2_10', 'SMB3_00', 'SMB3_11', 'SMB3_11'] },
    { k: 'guest_ok', l: 'Guest access', t: 'switch', box: 'allow guest (maps to share security = public)' },
    { k: 'enable_homes', l: 'Homes share', t: 'switch', box: 'export each user home' },
    { k: 'extras', l: 'Extra smb.conf', t: 'textarea', mono: true, rows: 5, hint: 'Raw snippet inserted into the Ubunraid include' },
  ],
  nfs: () => [
    { k: 'enabled', l: 'NFS', t: 'switch', box: 'nfs-kernel-server enabled' },
    { k: 'nfsv3', l: 'NFSv3', t: 'switch' },
    { k: 'nfsv4', l: 'NFSv4', t: 'switch' },
    { k: 'mountd_port', l: 'mountd port', t: 'number' },
    { k: 'statd_port', l: 'statd port', t: 'number' },
    { k: 'locked', l: 'Lockd', t: 'switch', box: 'enable nlm lock manager' },
    { k: 'security', l: 'Security flavour', t: 'select', opts: ['sys', 'kerb5'] },
  ],
  share: () => [
    { k: 'export', l: 'Default export', t: 'select', opts: ['auto', 'enabled', 'disabled'] },
    { k: 'security', l: 'Default security', t: 'select', opts: ['public', 'secure', 'private'] },
    { k: 'cache', l: 'Default cache policy', t: 'select', opts: ['prefer', 'only', 'avoid', 'disable'] },
    { k: 'enabledisk', l: 'Show disk column', t: 'switch', box: 'show the physical disk a file lives on' },
    { k: 'include_hidden', l: 'Include hidden shares', t: 'switch', box: 'shares starting with a dot' },
  ],
  disk: () => [
    { k: 'default_fs', l: 'Default member filesystem', t: 'select', opts: ['ext4', 'xfs'] },
    { k: 'spinup_groups', l: 'Spin-up groups', t: 'switch', box: 'stagger disk spin-up on boot' },
    { k: 'spindown_hours', l: 'Auto spindown (hours)', t: 'number', min: 0, max: 720, hint: '0 keeps disks spinning' },
    { k: 'enable_writecache', l: 'Write cache', t: 'switch', box: 'enable drive write cache (hdparm -W1)' },
    { k: 'enable_trim', l: 'TRIM on SSDs', t: 'switch', box: 'fstrim weekly' },
    { k: 'max_open_files', l: 'max open files', t: 'number' },
    { k: 'tcpdump', l: 'Packet capture', t: 'switch', box: 'enable tcpdump helper (debugging)' },
  ],
  syslog: () => [
    { k: 'retention_days', l: 'Retain days', t: 'number', min: 1, max: 365 },
    { k: 'rotate_size_mb', l: 'Rotate at (MB)', t: 'number' },
    { k: 'remote_syslog', l: 'Remote syslog', ph: 'host:514', hint: 'empty disables forwarding' },
    { k: 'syslog_tcp', l: 'Forward over TCP', t: 'switch' },
  ],
  smtp: () => [
    { k: 'enabled', l: 'SMTP', t: 'switch', box: 'send mail notifications' },
    { k: 'host', l: 'Server' },
    { k: 'port', l: 'Port', t: 'number' },
    { k: 'tls', l: 'STARTTLS', t: 'switch' },
    { k: 'user', l: 'User' },
    { k: 'password', l: 'Password', t: 'password', hint: 'Stored 0600 in /etc/ubunraid — never echoed back' },
    { k: 'from', l: 'From address' },
  ],
  scheduler: (v) => [
    { k: 'pc_month', l: 'Parity check — month', get: (x) => x.parity_check?.month, set: (x, val) => ({ ...x, parity_check: { ...x.parity_check, month: val } }) },
    { k: 'pc_day', l: 'Parity check — day', t: 'number', get: (x) => x.parity_check?.day, set: (x, val) => ({ ...x, parity_check: { ...x.parity_check, day: val } }) },
    { k: 'pc_hour', l: 'Parity check — hour', t: 'number', min: 0, max: 23, get: (x) => x.parity_check?.hour, set: (x, val) => ({ ...x, parity_check: { ...x.parity_check, hour: val } }) },
    { k: 'ps_month', l: 'Parity scrub — month', get: (x) => x.parity_scrub?.month, set: (x, val) => ({ ...x, parity_scrub: { ...x.parity_scrub, month: val } }) },
    { k: 'ps_day', l: 'Parity scrub — day', t: 'number', get: (x) => x.parity_scrub?.day, set: (x, val) => ({ ...x, parity_scrub: { ...x.parity_scrub, day: val } }) },
    { k: 'ps_hour', l: 'Parity scrub — hour', t: 'number', min: 0, max: 23, get: (x) => x.parity_scrub?.hour, set: (x, val) => ({ ...x, parity_scrub: { ...x.parity_scrub, hour: val } }) },
    { k: 'mover_hour', l: 'Mover hour', t: 'number', min: 0, max: 23, get: (x) => x.mover?.hour, set: (x, val) => ({ ...x, mover: { ...x.mover, hour: val } }) },
    { k: 'history_retention_days', l: 'History retention (days)', t: 'number' },
  ],
  network: (v) => [
    { k: 'hostname', l: 'Hostname' },
    { k: 'ifaces', l: 'Interfaces', t: 'info', html: ifaceSummaryHtml(v.interfaces || []) },
    { k: 'apply_note', l: '', t: 'info', html: '<div class="hint-box">Writing this section generates a netplan drop-in and runs <code>netplan apply</code>. A wrong static address can cut your session — the daemon rolls back after 30 s unless you confirm.</div>' },
    { k: 'edit_ifaces', l: ' ', t: 'info', html: '<button class="btn sm sec" data-act="edit-ifaces">Edit interfaces…</button>' },
  ],
  notifications: (v) => [
    { k: 'ack_threshold', l: 'Log level threshold', t: 'select', opts: ['info', 'warn', 'error'] },
    { k: 'parity_summary', l: 'Parity summary mail', t: 'switch' },
    { k: 'smtp_use', l: 'Use SMTP', t: 'switch' },
    { k: 'webhook_url', l: 'Webhook URL', t: 'url' },
    { k: 'discord_webhook', l: 'Discord webhook', t: 'url' },
    { k: 'telegram', l: 'Telegram', ph: 'bot token + chat id' },
    { k: 'temp_warn', l: 'Disk temp warning (°C)', t: 'number', get: (x) => x.alerts?.temp_warn, set: (x, val) => ({ ...x, alerts: { ...x.alerts, temp_warn: val } }) },
    { k: 'temp_crit', l: 'Disk temp critical (°C)', t: 'number', get: (x) => x.alerts?.temp_crit, set: (x, val) => ({ ...x, alerts: { ...x.alerts, temp_crit: val } }) },
    { k: 'fill_warn', l: 'Fill warning (%)', t: 'number', get: (x) => x.alerts?.fill_warn, set: (x, val) => ({ ...x, alerts: { ...x.alerts, fill_warn: val } }) },
  ],
  docker: () => [
    { k: 'enabled', l: 'Docker', t: 'switch', box: 'docker.service enabled' },
    { k: 'disk_image_path', l: 'Image store path', hint: '/var/lib/docker by default; keep it off array disks' },
    { k: 'host_access', l: 'Host networking', t: 'switch', box: 'containers may use host network' },
    { k: 'compose_dirs', l: 'Compose directories', t: 'list', hint: 'each directory is scanned for compose.yaml' },
  ],
  vm: () => [
    { k: 'enabled', l: 'libvirt', t: 'switch', box: 'libvirtd enabled' },
    { k: 'default_image_dir', l: 'Image directory' },
    { k: 'default_iso_dir', l: 'ISO directory' },
    { k: 'bridge', l: 'Bridge', hint: 'br0 created by netplan when VMs are enabled' },
  ],
  usb: (v) => [
    { k: 'mode', l: 'Mode policy', t: 'seg', opts: [{ v: 'auto', l: 'auto' }, { v: 'usb', l: 'usb' }, { v: 'ssd', l: 'ssd' }],
      hint: store.isUsb() ? 'currently running USB measures' : 'auto detects from the install target' },
    { k: 'journald_volatile', l: 'Journal in RAM', t: 'switch', get: (x) => !!x.measures?.journald_volatile, set: (x, val) => ({ ...x, measures: { ...x.measures, journald_volatile: val } }) },
    { k: 'log_tmpfs', l: '/var/log on tmpfs', t: 'switch', get: (x) => !!x.measures?.log_tmpfs, set: (x, val) => ({ ...x, measures: { ...x.measures, log_tmpfs: val } }) },
    { k: 'zram', l: 'zram swap', t: 'switch', get: (x) => !!x.measures?.zram, set: (x, val) => ({ ...x, measures: { ...x.measures, zram: val } }) },
    { k: 'batched_state', l: 'Batched state writes', t: 'switch', get: (x) => !!x.measures?.batched_state, set: (x, val) => ({ ...x, measures: { ...x.measures, batched_state: val } }) },
  ],
  users: () => [
    { k: 'users', l: 'Users', t: 'info', html: '<div id="users-host"></div><button class="btn sm sec" data-act="add-user" style="margin-top:.8rem">Add user</button>' },
  ],
};

function ifaceSummaryHtml(ifaces) {
  return `<table class="tbl stack"><thead><tr><th>Interface</th><th>Mode</th><th>Address</th><th>Gateway</th><th>DNS</th></tr></thead>
    <tbody>${ifaces
      .map(
        (i) => `<tr><td class="mono">${esc(i.name)}</td><td>${i.dhcp ? pill('dhcp', 'ok') : pill('static', 'info')}</td>
        <td class="mono">${esc(i.addr || '—')}</td><td class="mono">${esc(i.gw || '—')}</td><td class="mono tiny">${(i.dns || []).map(esc).join(', ') || '—'}</td></tr>`,
      )
      .join('')}</tbody></table>`;
}

/* --------------------------------------------------------------- mount */
export async function mount(ctx, root) {
  const key = ctx.params.section;
  if (!key) {
    return null;
  }
  const item = findItem(key);
  if (!item || item.stub || item.href) return null;
  const host = root.querySelector('#section-host');
  let value = null;
  let original = '';
  try {
    value = await api.getSettings(item.api);
  } catch (e) {
    host.innerHTML = `<div class="card"><div class="card-head"><h2>${esc(item.label)}</h2></div>
      <div class="card-body"><div class="err-box">${icon('alert')} ${esc(e.message)} <span class="tiny muted">(code ${esc(e.code)})</span></div>
      <p class="tiny muted">GET /api/settings/${esc(item.api)}</p></div></div>`;
    return null;
  }
  original = JSON.stringify(value);

  const fields = (S[key] || (() => Object.keys(value).map((k) => ({ k, l: titleCase(k) }))))(value);

  const paint = () => {
    host.innerHTML = `<div class="card"><div class="card-head">
        <h2>${icon(menuIcon(key))} ${esc(item.label)}</h2>
        <span class="sep"></span>
        <span class="sub" id="dirty-note">PUT /api/settings/${esc(item.api)}</span>
        <button class="btn sm" data-act="apply" disabled>Apply</button>
        <button class="btn sm sec" data-act="revert" disabled>Revert</button></div>
      <div class="card-body">${formHtml(fields, value)}</div>
      <div class="card-foot"><span class="tiny muted">Unknown keys are rejected by the daemon; the whole section is replaced on Apply.</span>
        <span class="sep"></span>
        <button class="btn sm lnk" data-act="raw">Raw JSON</button>
        <button class="btn" data-act="apply" disabled>Apply</button></div></div>`;
    if (key === 'users') paintUsers();
    checkDirty();
  };

  const checkDirty = () => {
    const cur = JSON.stringify(assemble(readForm(host, fields)));
    const dirty = cur !== JSON.stringify(assemble(value));
    host.querySelectorAll('[data-act="apply"]').forEach((b) => (b.disabled = !dirty));
    host.querySelectorAll('[data-act="revert"]').forEach((b) => (b.disabled = !dirty));
    const note = host.querySelector('#dirty-note');
    if (note) note.textContent = dirty ? 'unsaved changes' : `PUT /api/settings/${item.api}`;
  };

  /** Merge form values back into nested section objects via field get/set. */
  const assemble = (vals) => {
    let out = { ...value };
    for (const f of fields) {
      if (!(f.k in vals)) continue;
      if (f.set) out = f.set(out, vals[f.k]);
      else out[f.k] = vals[f.k];
    }
    return out;
  };

  const paintUsers = () => {
    const uHost = host.querySelector('#users-host');
    if (!uHost) return;
    const users = value.users || [];
    new Table({ host: uHost, id: 'users', rows: users, empty: 'No users yet', rowId: (u) => u.name,
      columns: [
        { k: 'name', l: 'User name', html: (u) => `<b>${esc(u.name)}</b>` },
        { k: 'role', l: 'Role', c: true, html: (u) => pill(u.role, u.role === 'admin' ? 'warn' : 'info') },
        { k: 'smb', l: 'SMB user', c: true, html: (u) => (u.smb ? pill('yes', 'ok') : pill('no', 'mute')) },
        { k: 'expires', l: 'Expires', html: (u) => esc(u.expires || 'never') },
        { k: 'ssh_keys', l: 'SSH keys', num: true, html: (u) => String((u.ssh_keys || []).length) },
        { k: 'acts', l: '', c: true, sortable: false, html: (u) => `<div class="acts">
            <button class="btn sm lnk" data-act="edit-user" data-name="${esc(u.name)}">${icon('pencil')}</button>
            <button class="btn sm lnk" data-act="del-user" data-name="${esc(u.name)}">${icon('trash')}</button></div>` },
      ] });
  };

  const off = wireActions(host, {
    apply: async (t) => {
      const payload = assemble(readForm(host, fields));
      if (key === 'smtp' && payload.password === '') payload.password = value.password || '';
      await busy(t, async () => {
        try {
          const res = await api.putSettings(item.api, payload);
          if (res && typeof res === 'object') value = res;
          original = JSON.stringify(value);
          toast(`${item.label} saved`, { level: 'ok' });
          if (key === 'identification') store.patchSnapshot((s) => {
            s.system.hostname = payload.hostname || s.system.hostname;
          });
          if (key === 'display' && payload.temperature_unit) {
            store.S.prefs.tempUnit = payload.temperature_unit;
            store.emit('state', { snapshot: store.snap(), hint: 'prefs' });
          }
          paint();
        } catch (e) {
          toast(`Could not save ${item.label}`, { level: 'err', detail: `${e.message} (${e.code})` });
          throw e;
        }
      });
      checkDirty();
    },
    revert: () => {
      value = JSON.parse(original);
      paint();
      toast('Reverted to the saved values', { level: 'info', timeout: 2200 });
    },
    raw: () => dialog({ title: `settings/${item.api}`, size: 'wide',
      body: `<pre class="logbox">${esc(JSON.stringify(assemble(readForm(host, fields)), null, 1))}</pre>`,
      foot: '<div class="btnrow"><button class="btn sec" data-close>Close</button></div>' }),
    'edit-ifaces': () => ifaceDialog(value, (next) => {
      value = next;
      paint();
    }),
    'add-user': () => userDialog(null, (next) => {
      value = { ...value, users: next };
      paintUsers();
      checkDirty();
    }, value.users || []),
    'edit-user': (t) => userDialog((value.users || []).find((u) => u.name === t.dataset.name), (next) => {
      value = { ...value, users: next };
      paintUsers();
      checkDirty();
    }, value.users || []),
    'del-user': async (t) => {
      const ok = await confirmDialog({ title: `Remove user ${t.dataset.name}?`,
        message: 'The Linux account and its SMB user are removed.', detail: 'Home directory and files are kept.',
        confirmLabel: 'Remove user' });
      if (!ok) return;
      value = { ...value, users: (value.users || []).filter((u) => u.name !== t.dataset.name) };
      paintUsers();
      checkDirty();
      toast('Remember to press Apply', { level: 'warn', timeout: 3500 });
    },
  });

  const onFormChange = () => checkDirty();
  host.addEventListener('input', onFormChange);
  host.addEventListener('change', onFormChange);
  const offSeg = wireForm(host);

  paint();

  return () => {
    off();
    offSeg();
    host.removeEventListener('input', onFormChange);
    host.removeEventListener('change', onFormChange);
  };
}

function ifaceDialog(value, done) {
  const ifaces = value.interfaces || [];
  const bodyHtml = () => ifaces
    .map((i, idx) => `<div class="blk" style="border:1px solid var(--border-soft);border-radius:4px;padding:.8rem;margin-bottom:.8rem" data-idx="${idx}">
      <div class="grid c2" style="gap:.6rem">
        <label class="lbl">Name <input data-f="name" value="${esc(i.name)}"></label>
        <label class="lbl">Mode <select data-f="dhcp"><option value="1"${i.dhcp ? ' selected' : ''}>DHCP</option><option value="0"${!i.dhcp ? ' selected' : ''}>static</option></select></label>
        <label class="lbl">Address (CIDR) <input data-f="addr" value="${esc(i.addr || '')}" placeholder="192.168.1.50/24"></label>
        <label class="lbl">Gateway <input data-f="gw" value="${esc(i.gw || '')}"></label>
        <label class="lbl">DNS <input data-f="dns" value="${esc((i.dns || []).join(', '))}"></label>
        <label class="lbl" style="align-self:end"><button class="btn sm dgr" data-act="rm-if">Remove</button></label>
      </div></div>`)
    .join('');
  const d = dialog({ title: 'Network interfaces', size: 'wide',
    body: `<div id="if-list">${bodyHtml()}</div>
      <button class="btn sm sec" data-act="add-if">${icon('plus')} Add interface</button>
      <div class="warn-box" style="margin-top:1rem">${icon('alert')} Applying writes netplan and runs <code>netplan apply</code>.</div>`,
    okLabel: 'Apply network',
    onMount: (x) => {
      const list = x.body.querySelector('#if-list');
      wireActions(x.el, {
        'add-if': () => {
          ifaces.push({ name: 'eno' + (ifaces.length + 1), dhcp: true, addr: '', gw: '', dns: [] });
          list.innerHTML = bodyHtml();
        },
        'rm-if': (t) => {
          ifaces.splice(Number(t.closest('[data-idx]').dataset.idx), 1);
          list.innerHTML = bodyHtml();
        },
      });
    },
    onOk: async (x) => {
      const rows = [...x.body.querySelectorAll('[data-idx]')].map((row) => {
        const g = (f) => row.querySelector(`[data-f="${f}"]`)?.value ?? '';
        return { name: g('name').trim(), dhcp: g('dhcp') === '1', addr: g('addr').trim(), gw: g('gw').trim(),
          dns: g('dns').split(/[,\s]+/).filter(Boolean) };
      });
      const next = { ...value, interfaces: rows };
      await api.putSettings('network', next).catch((e) => {
        toast(`Network rejected: ${e.message}`, { level: 'err' });
        throw e;
      });
      done(next);
      toast('Network configuration applied (netplan)', { level: 'ok', timeout: 7000 });
      return true;
    } });
  return d;
}

function userDialog(user, done, currentUsers) {
  const isNew = !user;
  const fields = [
    { k: 'name', l: 'User name', t: 'text', dis: !isNew },
    { k: 'role', l: 'Role', t: 'select', opts: ['user', 'admin'] },
    { k: 'smb', l: 'SMB user', t: 'switch', box: 'added to samba with its own password' },
    { k: 'expires', l: 'Expires', t: 'date', hint: 'blank = never' },
    { k: 'ssh_keys', l: 'SSH authorized keys', t: 'textarea', rows: 4, mono: true, hint: 'one key per line' },
  ];
  const vals = user ? { ...user, ssh_keys: (user.ssh_keys || []).join('\n') } : { role: 'user', smb: true };
  dialog({ title: isNew ? 'Add user' : `User — ${user.name}`, body: formHtml(fields, vals),
    okLabel: isNew ? 'Add user' : 'Apply',
    onMount: (d) => wireForm(d.body),
    onOk: (d) => {
      const raw = d.body.querySelector('[data-k="ssh_keys"]')?.value || '';
      const v = readForm(d.body, fields.filter((f) => f.k !== 'ssh_keys'));
      const rec = { name: String(v.name || '').trim(), role: v.role || 'user', smb: !!v.smb, expires: v.expires || '',
        ssh_keys: raw.split('\n').map((s) => s.trim()).filter(Boolean) };
      if (!rec.name) throw new Error('User name is required');
      const users = (currentUsers || []).filter((u) => u.name !== rec.name).concat([rec]);
      done(users);
      toast(isNew ? `User ${rec.name} added — press Apply to write` : `User ${rec.name} updated — press Apply`, { level: 'info' });
      return true;
    } });
}

