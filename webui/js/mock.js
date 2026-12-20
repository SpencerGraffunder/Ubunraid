// mock.js — offline backend for `?mock=1` previews. Implements the API.md
// surface against fixtures/ and *emits SSE events* (parity/job/op/notify/state)
// so the UI is fully exercised without the Go daemon.
//
//   ?mock=1|rich      rich fixture (2 arrays, degraded array1 with running check)
//   ?mock=min         empty state (no arrays yet)
//   ?mock=usb         USB boot mode
//   ?mock=1&pw=1      first-run: need_password = true
//   ?mock=1&insec=1   insecure (no password) chip
//   ?mockspeed=0      freeze parity simulation (default 1)
import { setTransport, ApiError } from './api.js';
import { setEventSourceFactory } from './sse.js';

const F = (name) => `fixtures/${name}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => structuredClone(v);

let DB = null;
const streams = new Set();
let timers = [];

async function load(name) {
  const res = await fetch(F(name));
  if (!res.ok) throw new Error(`fixture ${name} missing (${res.status})`);
  return res.json();
}

/* ---------------------------------------------------------------- SSE mock */
class MockEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.listeners = new Map();
    streams.add(this);
    setTimeout(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      this.dispatch('open', {});
      this.emit('hello', { server_time: new Date().toISOString() });
      this.emit('state', DB.state);
    }, 120);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type, ev) {
    this.listeners.get(type)?.forEach((fn) => fn({ ...ev, type }));
    this.listeners.get('*')?.forEach((fn) => fn({ ...ev, type }));
  }
  emit(type, payload) {
    if (this.readyState === 2) return;
    this.dispatch(type, { data: JSON.stringify(payload) });
  }
  close() {
    this.readyState = 2;
    streams.delete(this);
  }
}
function broadcast(type, payload) {
  for (const s of [...streams]) s.emit(type, payload);
}
let dirtyTimer = null;
function pushState(delay = 350) {
  clearTimeout(dirtyTimer);
  dirtyTimer = setTimeout(() => broadcast('state', clone(DB.state)), delay);
}

/* ---------------------------------------------------------------- helpers */
const findArray = (name) => DB.state.arrays.find((a) => a.name === name);
const devById = (id) => DB.state.devices.find((d) => d.id === id);
const GB = 1e9;
const TB = 1e12;

function diskFromDevice(d, { mount, fs, used_b = 0, flags = [] }) {
  return {
    id: d.id, dev: d.dev, transport: d.transport, removable: d.removable, rotational: d.rotational,
    size_b: d.size_b, model: d.model, serial: d.serial, vendor: d.transport === 'nvme' ? 'NVMe' : 'ATA',
    fw: '01.01A01', temp_c: 33 + Math.round(Math.random() * 6), smart: 'PASSED', fs: fs || 'ext4',
    mounted_on: mount, used_b, free_b: Math.max(0, d.size_b - used_b), flags, spin: 'active',
  };
}

function notify(n) {
  const full = { id: `n-${Math.random().toString(36).slice(2, 7)}`, at: new Date().toISOString(), ack: false,
    level: 'info', category: 'system', ...n };
  DB.state.notifications.unshift(full);
  DB.state.notifications = DB.state.notifications.slice(0, 60);
  broadcast('notify', full);
  return full;
}

/* ---------------------------------------------------------------- parity sim */
const simOps = new Map();
function startSim(arrayName, { action, dry = false, disk = null, from = 0, errors = 0 }) {
  const a = findArray(arrayName);
  if (!a) return;
  const speed = DB.mockSpeed;
  a.op = { action, pct: from, mbps: 0, eta_s: 0, errors, repaired: action === 'fix' ? 0 : 0, dry,
    started: new Date().toISOString(), run_id: `r-${Math.random().toString(36).slice(2, 7)}` };
  if (action === 'rebuild' && disk != null) a.op.disk = disk;
  simOps.set(arrayName, { action, dry, disk, pct: from, errors: action === 'check' ? errors : 0, bytes: totalBytes(a) });
  broadcast('op', { array: arrayName, kind: 'started', action, run_id: a.op.run_id });
  pushState(60);
}
const totalBytes = (a) => Math.max(a.sizes?.total_b || 0, ...(a.disks || []).map((d) => d.disk?.size_b || 0)) || 8 * TB;

function tickOps() {
  for (const [name, sim] of [...simOps]) {
    const a = findArray(name);
    if (!a) {
      simOps.delete(name);
      continue;
    }
    const step = DB.mockSpeed === 0 ? 0 : (0.05 + Math.random() * 0.04) * DB.mockSpeed;
    sim.pct = Math.min(100, sim.pct + step);
    const mbps = 128 + Math.random() * 42;
    const remaining = ((100 - sim.pct) / 100) * sim.bytes;
    const payload = { array: name, action: a.op.action, pct: Number(sim.pct.toFixed(2)), mbps: Number(mbps.toFixed(1)),
      eta_s: Math.round(remaining / (mbps * 1e6)), errors: sim.errors, repaired: sim.repaired || 0, run_id: a.op.run_id };
    if (sim.cancel && sim.pct > a.op.pct + 1.5) {
      finishOp(name, 'cancelled');
      continue;
    }
    a.op = { ...a.op, pct: payload.pct, mbps: payload.mbps, eta_s: payload.eta_s, errors: payload.errors };
    if (payload.action === 'check' && sim.pct > 62 && sim.errors < 2 && Math.random() < 0.05) {
      sim.errors++;
      payload.errors = sim.errors;
      notify({ level: 'warn', category: 'parity', subject: `${name}: parity mismatch at ${sim.pct.toFixed(1)}%`,
        description: 'Read-check found a block mismatch (dry run — nothing written).' });
    }
    broadcast('parity', payload);
    if (sim.pct >= 100) finishOp(name, 'ok');
  }
}

function finishOp(name, result) {
  const a = findArray(name);
  const sim = simOps.get(name);
  simOps.delete(name);
  if (!a) return;
  const action = a.op?.action || 'sync';
  const dur = a.op?.started ? Math.round((Date.now() - new Date(a.op.started).getTime()) / 1000) : 0;
  const errors = sim?.errors || 0;
  a.op = { action: 'idle', pct: 0, mbps: 0, eta_s: 0, errors: 0, repaired: 0, dry: false, started: null, run_id: null };
  a.last_op = { action, result: result === 'cancelled' ? 'cancelled' : errors ? 'error' : 'ok', duration_s: dur,
    at: new Date().toISOString(), errors };
  a.history = [{ at: a.last_op.at, action, result: a.last_op.result, duration_s: dur, errors }, ...(a.history || [])].slice(0, 12);
  if (action === 'sync' || action === 'fix') a.need_sync = false;
  broadcast('parity', { array: name, action: 'idle', pct: 100, mbps: 0, eta_s: 0, errors, run_id: null });
  broadcast('op', { array: name, kind: result === 'cancelled' ? 'finished' : errors ? 'error' : 'finished', action,
    message: result === 'cancelled' ? `${name} ${action} cancelled after ${dur}s` : `${name} ${action} finished (${errors} errors)`,
    errors });
  if (errors && action === 'check') {
    notify({ level: 'error', category: 'parity', subject: `${name}: parity errors found`,
      description: `${action} finished with ${errors} mismatch(es). Run Parity-Sync with write corrections.` });
  } else if (result !== 'cancelled') {
    notify({ level: 'info', category: 'parity', subject: `${name}: ${action} finished`,
      description: `No errors. Duration ${Math.round(dur / 60)} min.` });
  }
  pushState(80);
}

/* ---------------------------------------------------------------- jobs */
function runJob({ id, label, steps, onDone }) {
  let i = 0;
  const tick = () => {
    i++;
    const pct = Math.min(100, Math.round((i / steps) * 100));
    broadcast('job', { id, label, step: i >= steps ? 'done' : `step ${i}/${steps}`, pct });
    if (i >= steps) onDone?.();
    else timers.push(setTimeout(tick, 420 + Math.random() * 500));
  };
  timers.push(setTimeout(tick, 350));
}

/* ---------------------------------------------------------------- router */
const routes = [
  ['GET', /^\/api\/status$/, () => DB.status],
  // With no password configured the daemon serves the UI unauthenticated.
  ['GET', /^\/api\/me$/, () => (DB.authed || DB.status.insecure || DB.status.need_password ? DB.me : err(401, 'unauthorized', 'No session'))],
  ['POST', /^\/api\/login$/, (m, b) => {
    if (!b?.password) return err(401, 'bad_credentials', 'Password is required');
    if (b.password === 'bad' || b.password === 'wrong') return err(401, 'bad_credentials', 'Invalid username or password');
    sessionStorage.removeItem('ub:mock-loggedout'); // survive the reload like a real session cookie would
    DB.authed = true;
    return { ok: true };
  }],
  ['POST', /^\/api\/logout$/, () => (DB.authed = false, sessionStorage.setItem('ub:mock-loggedout', '1'), { ok: true })],
  ['POST', /^\/api\/password$/, (m, b) => {
    if (!b?.password || b.password.length < 6) return err(400, 'weak_password', 'Choose at least 6 characters');
    DB.status = { ...DB.status, need_password: false, insecure: false };
    DB.authed = true;
    notify({ level: 'info', category: 'system', subject: 'Root password set', description: 'Web UI is now protected.' });
    return { ok: true };
  }],
  ['GET', /^\/api\/state$/, () => DB.state],
  ['GET', /^\/api\/devices$/, () => DB.state.devices],
  ['GET', /^\/api\/shares$/, () => DB.state.shares],
  ['GET', /^\/api\/system$/, () => DB.system],
  ['GET', /^\/api\/sysinfo$/, () => DB.sysinfo],
  ['GET', /^\/api\/search(?:\?q=(.*))?$/, (m) => ({ hits: DB.search.hits.filter((h) => (h.label + h.page).toLowerCase().includes(decodeURIComponent(m[1] || '').toLowerCase())) })],
  ['GET', /^\/api\/logs\/([^?]+)(?:\?tail=(\d+))?$/, (m) => DB.logs[decodeURIComponent(m[1])] || err(404, 'unknown_log', `no log ${m[1]}`)],
  ['GET', /^\/api\/disks\/([^/]+)\/smart$/, (m) => DB.smart],
  ['GET', /^\/api\/settings\/([a-z_]+)$/, (m) => DB.settings[m[1]] ?? err(404, 'unknown_section', `no section ${m[1]}`)],
  ['PUT', /^\/api\/settings\/([a-z_]+)$/, (m, b) => {
    if (!(m[1] in DB.settings)) return err(404, 'unknown_section', `no section ${m[1]}`);
    const known = Object.keys(DB.settings[m[1]]);
    const unknown = Object.keys(b || {}).filter((k) => !known.includes(k));
    if (unknown.length) return err(400, 'unknown_key', `unknown key(s): ${unknown.join(', ')}`);
    DB.settings[m[1]] = { ...DB.settings[m[1]], ...b };
    try {
      const saved = JSON.parse(sessionStorage.getItem('ub:mock-settings') || '{}');
      saved[m[1]] = DB.settings[m[1]];
      sessionStorage.setItem('ub:mock-settings', JSON.stringify(saved));
    } catch {
      /* quota or private mode — the in-memory value still stands */
    }
    if (m[1] === 'identification') DB.state.system.hostname = b.hostname || DB.state.system.hostname;
    if (m[1] === 'display' && b.temperature_unit) DB.tempUnit = b.temperature_unit;
    notify({ level: 'info', category: 'system', subject: `Saved ${m[1]} settings`, description: '' });
    pushState(); // the daemon re-reads host-derived facts after a config write
    return DB.settings[m[1]];
  }],

  /* arrays */
  ['POST', /^\/api\/arrays$/, (m, b) => {
    if (!b?.name) return err(400, 'invalid', 'Array name required');
    if (!/^[a-z0-9_-]{1,32}$/.test(b.name)) return err(400, 'invalid_name', 'Name must be [a-z0-9_-]');
    if (findArray(b.name)) return err(409, 'array_exists', `Array ${b.name} already exists`);
    if (!b.disks?.length) return err(400, 'no_data_disks', 'Pick at least one data disk');
    if ((b.parity?.length || 0) > 2) return err(400, 'too_much_parity', 'At most 2 parity disks');
    const members = [...(b.parity || []), ...b.disks, ...(b.cache?.devices || [])];
    for (const id of members) if (!devById(id)) return err(400, 'unknown_device', `Unknown device ${id}`);
    const maxSize = Math.max(...b.disks.map((id) => devById(id).size_b));
    for (const id of b.parity || []) if (devById(id).size_b < maxSize) return err(400, 'parity_too_small', 'Parity disk must be >= largest data disk');
    const fs = b.fs || 'ext4';
    const arr = {
      name: b.name, state: 'stopped', need_sync: true, fs,
      sizes: { total_b: b.disks.reduce((s, id) => s + devById(id).size_b, 0), used_b: 0,
        free_b: b.disks.reduce((s, id) => s + devById(id).size_b, 0) },
      parity: [0, 1].map((i) => ({ slot: i === 0 ? 'parity' : 'parity2', disk: b.parity?.[i] ? mkMember(devById(b.parity[i]), b.name, i === 0 ? 'parity' : 'parity2', fs) : null })),
      disks: b.disks.map((id, i) => ({ slot: i + 1, disk: mkMember(devById(id), b.name, `disk${i + 1}`, fs), emulated: false })),
      cache: {
        mode: b.cache?.devices?.length ? (b.cache?.bootfree ? 'devices+bootfree' : 'devices') : b.cache?.bootfree ? 'bootfree' : 'none',
        devices: (b.cache?.devices || []).map((id) => mkMember(devById(id), b.name, 'cache1', fs)),
        bootfree: { enabled: !!b.cache?.bootfree, offered: DB.state.system.mode !== 'usb',
          size_b: b.cache?.bootfree ? 0.48 * TB : 0, used_b: 0 },
        used_b: 0, free_b: b.cache?.bootfree ? 0.48 * TB : (b.cache?.devices || []).reduce((s, id) => s + devById(id).size_b, 0),
      },
      op: { action: 'idle', pct: 0, mbps: 0, eta_s: 0, errors: 0, repaired: 0, dry: false, started: null, run_id: null },
      last_op: null,
      mover: { schedule: 'daily', days: [0, 1, 2, 3, 4, 5, 6], agedays: b.cache?.agedays ?? 7, last: null },
      history: [],
    };
    DB.state.arrays.push(arr);
    takeDevices(members, b.name);
    notify({ level: 'info', category: 'system', subject: `Array ${b.name} created`,
      description: `${arr.disks.length} data disk(s), ${arr.parity.filter((p) => p.disk).length} parity, cache ${arr.cache.mode}. Start it when ready.` });
    pushState(60);
    return arr;
  }],
  ['PATCH', /^\/api\/arrays\/([^/]+)$/, (m, b) => {
    const a = findArray(decodeURIComponent(m[1]));
    if (!a) return err(404, 'array_not_found', 'No such array');
    if (a.state !== 'stopped') return err(409, 'array_started', 'Stop the array before changing assignments');
    if (b.fs) a.fs = b.fs;
    if (b.cache) {
      a.cache = { ...a.cache, mode: b.cache.devices?.length ? 'devices' : b.cache.bootfree ? 'bootfree' : 'none',
        bootfree: { ...a.cache.bootfree, enabled: !!b.cache.bootfree },
        devices: (b.cache.devices || []).map((id, i) => mkMember(devById(id), a.name, `cache${i + 1}`, a.fs)) };
    }
    pushState(60);
    return a;
  }],
  ['DELETE', /^\/api\/arrays\/([^/]+)(\?.*)?$/, (m) => {
    const name = decodeURIComponent(m[1]);
    const a = findArray(name);
    if (!a) return err(404, 'array_not_found', 'No such array');
    if (a.state !== 'stopped') return err(409, 'array_started', 'Stop the array first');
    DB.state.arrays = DB.state.arrays.filter((x) => x.name !== name);
    for (const d of allMembers(a)) DB.state.devices.push({ id: d.id, dev: d.dev, transport: d.transport, removable: d.removable,
      rotational: d.rotational, size_b: d.size_b, model: d.model, serial: d.serial, fs: d.fs, flags: [] });
    DB.state.shares = DB.state.shares.filter((s) => s.array !== name);
    notify({ level: 'warn', category: 'system', subject: `Array ${name} removed`, description: 'Config only — no disk was wiped.' });
    pushState(40);
    return { ok: true };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/start$/, (m, b) => {
    const a = arr(m[1]);
    if (!a) return err(404, 'array_not_found');
    if (a.disks.some((d) => d.disk?.flags?.includes('foreign_fs') && !b?.format_missing))
      return err(409, 'format_required', 'A member has a foreign filesystem: enable format-on-start');
    a.state = a.disks.some((d) => !d.disk && d.emulated) ? 'degraded' : 'started';
    notify({ level: 'info', category: 'system', subject: `${a.name} started`, description: `${a.disks.filter((d) => d.disk).length} disk(s) mounted.` });
    pushState(60);
    return { ok: true };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/stop$/, (m) => {
    const a = arr(m[1]);
    a.state = 'stopped';
    if (simOps.has(a.name)) finishOp(a.name, 'cancelled');
    notify({ level: 'info', category: 'system', subject: `${a.name} stopped`, description: 'Mergerfs pool unmounted.' });
    pushState(60);
    return { ok: true };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/parity$/, (m, b) => {
    const a = arr(m[1]);
    if (simOps.has(a.name)) return err(409, 'op_active', 'An operation is already running for this array');
    const action = ['sync', 'check', 'scrub', 'fix'].includes(b?.action) ? b.action : null;
    if (!action) return err(400, 'bad_action', 'action must be sync|check|scrub|fix');
    if (!a.parity.some((p) => p.disk)) return err(400, 'no_parity', 'This array has no parity disk');
    startSim(a.name, { action, dry: !!b.dry, disk: b.disk ?? null });
    return { ok: true, run_id: a.op.run_id };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/parity\/cancel$/, (m) => {
    const a = arr(m[1]);
    const sim = simOps.get(a.name);
    if (!sim) return err(409, 'no_op', 'Nothing to cancel');
    sim.cancel = true;
    a.op = { ...a.op, action: 'canceling' };
    pushState(40);
    return { ok: true };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/rebuild$/, (m, b) => {
    const a = arr(m[1]);
    const target = devById(b?.target_device_id);
    if (!target) return err(400, 'unknown_device', 'Target device not in free pool');
    const slot = Number(b?.slot);
    const row = a.disks.find((d) => Number(d.slot) === slot);
    if (!row) return err(404, 'no_slot', `No disk slot ${slot}`);
    row.disk = mkMember(target, a.name, `disk${slot}`, a.fs);
    row.emulated = false;
    takeDevices([target.id], a.name);
    startSim(a.name, { action: 'rebuild', disk: slot, errors: 0 });
    return { ok: true };
  }],
  ['POST', /^\/api\/arrays\/([^/]+)\/mover\/run$/, (m) => {
    const a = arr(m[1]);
    runJob({ id: `mover-${a.name}`, label: `${a.name} mover`, steps: 6, onDone: () => {
      a.mover.last = { at: new Date().toISOString(), moved_files: 42, moved_b: 4.2 * GB, result: 'ok' };
      notify({ level: 'info', category: 'mover', subject: `${a.name} mover finished`, description: 'Moved 42 files (4.2 GB).' });
      pushState(40);
    } });
    return { ok: true };
  }],

  /* shares */
  ['POST', /^\/api\/shares$/, (m, b) => {
    if (!b?.name) return err(400, 'invalid', 'Share name required');
    if (DB.state.shares.some((s) => s.name === b.name)) return err(409, 'share_name_taken', 'That share name is used by another array');
    if (!findArray(b.array)) return err(404, 'array_not_found', 'Pick an existing array');
    const s = { name: b.name, array: b.array, used_b: 0, comments: b.comments || '', export: b.export || 'auto',
      security: b.security || 'public', cache: b.cache || 'prefer', alerting: false };
    DB.state.shares.push(s);
    notify({ level: 'info', category: 'system', subject: `Share ${s.name} created`, description: `In ${s.array}, ${s.export}, ${s.security}.` });
    pushState(40);
    return s;
  }],
  ['PATCH', /^\/api\/shares\/([^/]+)\/([^/]+)$/, (m, b) => {
    const s = DB.state.shares.find((x) => x.array === decodeURIComponent(m[1]) && x.name === decodeURIComponent(m[2]));
    if (!s) return err(404, 'share_not_found', 'No such share');
    Object.assign(s, b, { name: s.name, array: s.array });
    pushState(40);
    return s;
  }],
  ['DELETE', /^\/api\/shares\/([^/]+)\/([^/]+)$/, (m, b) => {
    const name = decodeURIComponent(m[2]);
    const before = DB.state.shares.length;
    DB.state.shares = DB.state.shares.filter((s) => !(s.array === decodeURIComponent(m[1]) && s.name === name));
    if (DB.state.shares.length === before) return err(404, 'share_not_found', 'No such share');
    notify({ level: b?.purge_data ? 'warn' : 'info', category: 'system', subject: `Share ${name} removed`,
      description: b?.purge_data ? 'Share folder and data deleted.' : 'Data left on the array disks.' });
    pushState(40);
    return { ok: true };
  }],

  /* disks */
  ['POST', /^\/api\/disks\/identify$/, (m, b) => {
    const d = findDisk(b?.id);
    if (!d) return err(404, 'disk_not_found');
    notify({ level: 'info', category: 'disk', subject: `${d.model} identify LED ${b.on ? 'on' : 'off'}`, description: d.dev });
    broadcast('disk', { id: d.id, event: 'smart' });
    return { ok: true, supported: true };
  }],
  ['POST', /^\/api\/disks\/smart$/, (m, b) => {
    const d = findDisk(b?.id);
    if (!d) return err(404, 'disk_not_found');
    runJob({ id: `smart-${d.id}`, label: `${b.test} SMART test ${d.dev}`, steps: 5, onDone: () => {
      notify({ level: 'info', category: 'disk', subject: `SMART ${b.test} test finished on ${d.dev}`, description: 'Result: PASSED' });
      broadcast('disk', { id: d.id, event: 'smart' });
    } });
    return { ok: true };
  }],
  ['POST', /^\/api\/disks\/spindown$/, (m, b) => {
    const d = findDisk(b?.id);
    if (d) {
      d.spin = 'standby';
      broadcast('disk', { id: d.id, event: 'smart' });
    }
    return { ok: true };
  }],

  /* power + backup */
  ['POST', /^\/api\/system\/(reboot|shutdown|powerdown)$/, (m) => {
    notify({ level: 'warn', category: 'system', subject: `${m[1]} requested`, description: 'Stopping arrays, then ' + m[1] + '.' });
    return { ok: true };
  }],
  ['POST', /^\/api\/backup\/export$/, () =>
    rawResponse(JSON.stringify({ exported: new Date().toISOString(), arrays: DB.state.arrays.map((a) => a.name) }, null, 1), 'application/json', 'ubunraid-config.json')],
  ['POST', /^\/api\/backup\/import$/, (m, b) => {
    notify({ level: 'warn', category: 'system', subject: 'Configuration imported', description: b?.filename || 'archive.zip' });
    return { ok: true };
  }],
  ['GET', /^\/api\/diagnostics$/, () => rawResponse('ubunraid diagnostics (mock tar.gz)\n', 'application/gzip', 'ubunraid-diagnostics.tar.gz')],
  ['POST', /^\/api\/notifications\/ack$/, (m, b) => {
    const n = DB.state.notifications.find((x) => x.id === b?.id);
    if (n) n.ack = !!b.ack;
    return { ok: true };
  }],

  /* docker */
  ['GET', /^\/api\/docker\/summary$/, () => (DB.docker.installed ? DB.docker.summary : err(503, 'not_installed', 'Docker is not installed'))],
  ['GET', /^\/api\/docker\/containers$/, () => (DB.docker.installed ? DB.docker.containers : err(503, 'not_installed', 'Docker is not installed'))],
  ['GET', /^\/api\/docker\/apps$/, () => (DB.docker.installed ? DB.docker.apps : err(503, 'not_installed', 'Docker is not installed'))],

  /* apps — Community Applications catalog (issue #3/#14). Filtering mirrors
     the daemon: every q term must hit name/repo/overview/categories. */
  ['GET', /^\/api\/apps\/catalog(?:\?(.*))?$/, (m) => {
    const p = new URLSearchParams(m[1] || '');
    const q0 = (p.get('q') || '').toLowerCase();
    const cat = p.get('category') || '';
    const sort = p.get('sort') || '';
    const items = DB.apps.feed.items.filter((a) =>
      (!cat || (a.categories || []).includes(cat)) &&
      (!q0 || q0.split(/\s+/).every((t) =>
        `${a.name} ${a.repository} ${a.overview} ${(a.categories || []).join(' ')}`.toLowerCase().includes(t))));
    const sorted = [...items].sort((a, b) => sort === 'updated' ? b.updated - a.updated
      : sort === 'name' ? a.name.localeCompare(b.name) : b.downloads - a.downloads);
    return { info: DB.apps.feed.info, categories: DB.apps.feed.categories, total: items.length, items: sorted.slice(0, 50) };
  }],
  ['POST', /^\/api\/apps\/refresh$/, () => ({ ok: true, count: DB.apps.feed.items.length, info: DB.apps.feed.info })],
  ['GET', /^\/api\/apps\/template(?:\?(.*))?$/, () => clone(DB.apps.template)],
  ['POST', /^\/api\/docker\/install$/, () => {
    if (DB.docker.installed) return err(409, 'already_installed', 'Docker is already installed');
    runJob({ id: 'apt-docker', label: 'apt install docker.io', steps: 9, onDone: () => {
      DB.docker.installed = true;
      DB.docker.summary = clone(DB.fixtures.dockerSummary);
      DB.docker.containers = clone(DB.fixtures.dockerContainers);
      DB.docker.apps = clone(DB.fixtures.dockerApps);
      DB.state.services.docker = { installed: true, running: true, containers: DB.docker.containers.length, running_containers: 0 };
      notify({ level: 'info', category: 'system', subject: 'Docker installed', description: 'docker.io 27.3.1 — no containers yet.' });
      pushState(20);
    } });
    return { ok: true };
  }],
  ['POST', /^\/api\/docker\/apps$/, (m, b) => {
    const c = { id: Math.random().toString(16).slice(2, 14), name: b?.name || 'container', status: 'created', state: 'created',
      stats: { cpu: 0, mem_used_b: 0, mem_limit_b: 0, net_rx_b: 0, net_tx_b: 0, block_read_b: 0, block_write_b: 0 },
      repo: b?.image || 'image:latest', repo_tag: 'latest', registry: 'docker.io', author: '', port_mappings: parsePorts(b?.ports),
      volumes: parseLines(b?.volumes).map((v) => {
        const [host, container, mode] = v.split(':');
        return { host, container, mode: mode || 'rw' };
      }),
      env: parseLines(b?.env), webui: b?.webui || '', project: b?.project || '', created: new Date().toISOString(),
      uptime_s: 0, restart_policy: b?.restart || 'unless-stopped' };
    DB.docker.containers.push(c);
    DB.state.services.docker = { ...DB.state.services.docker, containers: DB.docker.containers.length };
    notify({ level: 'info', category: 'system', subject: `Container ${c.name} created`, description: c.repo });
    pushState(40);
    return c;
  }],
  ['POST', /^\/api\/docker\/containers\/([^/]+)\/(start|stop|restart|remove)$/, (m) => {
    const c = DB.docker.containers.find((x) => x.id === m[1] || x.name === decodeURIComponent(m[1]));
    if (!c) return err(404, 'no_container', 'No such container');
    if (m[2] === 'remove') DB.docker.containers = DB.docker.containers.filter((x) => x !== c);
    else {
      c.status = m[2] === 'stop' ? 'exited (0)' : 'running';
      c.state = m[2] === 'stop' ? 'exited' : 'running';
      c.uptime_s = m[2] === 'stop' ? 0 : 60;
    }
    DB.state.services.docker = { ...DB.state.services.docker,
      containers: DB.docker.containers.length,
      running_containers: DB.docker.containers.filter((x) => x.state === 'running').length };
    pushState(40);
    return { ok: true };
  }],
  ['GET', /^\/api\/docker\/containers\/([^/]+)\/logs.*$/, () => DB.logs.docker],

  /* vm */
  ['GET', /^\/api\/vm\/domains$/, () => DB.vm],
  ['POST', /^\/api\/vm\/install$/, () => {
    if (DB.vm.installed) return err(409, 'already_installed', 'libvirt already installed');
    runJob({ id: 'apt-libvirt', label: 'apt install libvirt-daemon-system qemu', steps: 8, onDone: () => {
      DB.vm = { installed: true, domains: [], libvirt_version: '10.0.0', qemu_version: '8.2.2' };
      DB.state.services.vm = { installed: true, domains: 0 };
      notify({ level: 'info', category: 'system', subject: 'libvirt installed', description: 'VM Manager ready — no domains defined.' });
      pushState(20);
    } });
    return { ok: true };
  }],
  ['POST', /^\/api\/vm\/domains$/, () => err(501, 'not_implemented', 'VM creation is scheduled for M3')],
  ['POST', /^\/api\/vm\/domains\/([^/]+)\/(start|stop|shutdown)$/, () => err(404, 'no_domain', 'No domains defined')],
];

const arr = (name) => findArray(decodeURIComponent(name));
const err = (status, code, message) => {
  throw new ApiError(message || code, { code, status });
};
function rawResponse(text, type, filename) {
  return new Response(text, { status: 200, headers: { 'content-type': type, 'content-disposition': `attachment; filename="${filename}"` } });
}
function parseLines(v) {
  return String(v || '')
    .split(/[\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
function parsePorts(v) {
  return parseLines(v).map((p) => {
    const [host, container, protocol] = p.split(/[:/]/);
    return { host, container: container || host, protocol: protocol || 'tcp' };
  });
}
function mkMember(d, arrayName, slot, fs) {
  const used_b = Math.round(d.size_b * (0.1 + Math.random() * 0.6));
  return diskFromDevice(d, { mount: `/mnt/.ubunraid/${arrayName}/${slot}`, fs, used_b, flags: [`member_of:${arrayName}`] });
}
function takeDevices(ids, arrayName) {
  DB.state.devices = DB.state.devices.filter((d) => !ids.includes(d.id));
  void arrayName;
}
function allMembers(a) {
  return [...(a.parity || []).map((p) => p.disk), ...(a.disks || []).map((d) => d.disk), ...(a.cache?.devices || [])].filter(Boolean);
}
function findDisk(id) {
  for (const a of DB.state.arrays) {
    const hit = allMembers(a).find((d) => d.id === id);
    if (hit) return hit;
  }
  return DB.state.devices.find((d) => d.id === id);
}

/* ---------------------------------------------------------------- install */
export async function installMock(variant = 'rich', params = new URLSearchParams()) {
  const stateFile = variant === 'min' ? 'state-min.json' : variant === 'usb' ? 'state-usb.json' : 'state-rich.json';
  const statusFile = params.get('pw') ? 'status-needpassword.json' : params.get('insec') ? 'status-insecure.json' : 'status.json';
  const [state, status, me, system, sysinfo, search, smart] = await Promise.all([
    load(stateFile), load(statusFile), load('me.json'), load('system.json'), load('sysinfo.json'), load('search.json'), load('smart.json'),
  ]);
  const logNames = ['syslog', 'dmesg', 'ubunraid', 'smb', 'nfs', 'mover-array1', 'mover-array2', 'snapraid-array1', 'snapraid-array2', 'docker', 'vm'];
  const logs = {};
  for (const n of logNames) logs[n] = await load(`logs-${n}.json`);
  // API.md names colon-scoped logs: snapraid:<array>, mover:<array>
  for (const n of logNames) if (n.includes('-')) logs[n.replace('-', ':')] = logs[n];
  const sectionNames = state.settings_sections.concat(['ftp']);
  const settings = {};
  for (const s of sectionNames) {
    try {
      settings[s] = await load(`settings-${s}.json`);
    } catch {
      settings[s] = {};
    }
  }
  // Settings writes survive a page reload, like the daemon's /etc/ubunraid would.
  try {
    const saved = JSON.parse(sessionStorage.getItem('ub:mock-settings') || '{}');
    for (const [k, v] of Object.entries(saved)) if (k in settings) settings[k] = { ...settings[k], ...v };
  } catch {
    /* ignore a corrupt stash */
  }
  const dockerSummary = await load('docker-summary.json');
  const dockerContainers = await load('docker-containers.json');
  const dockerApps = await load('docker-apps.json');
  const appsFeed = await load('apps-feed.json');
  const appsTemplate = await load('apps-template.json');
  const vm = await load('vm-domains.json');

  DB = {
    state: clone(state),
    status: clone(status),
    me: clone(me),
    authed: !status.insecure && !status.need_password && sessionStorage.getItem('ub:mock-loggedout') !== '1',
    system: clone(system),
    sysinfo: clone(sysinfo),
    search: clone(search),
    smart: clone(smart),
    logs,
    settings,
    docker: state.services.docker.installed
      ? { installed: true, summary: clone(dockerSummary), containers: clone(dockerContainers), apps: clone(dockerApps) }
      : { installed: false, summary: null, containers: [], apps: [] },
    apps: { feed: clone(appsFeed), template: clone(appsTemplate) },
    vm: state.services.vm.installed ? clone(vm) : { installed: false, domains: [] },
    fixtures: { dockerSummary, dockerContainers, dockerApps },
    tempUnit: settings.display?.temperature_unit || 'c',
    mockSpeed: params.get('mockspeed') === null ? 1 : Number(params.get('mockspeed') || 0),
  };
  if (settings.identification?.hostname) DB.state.system.hostname = settings.identification.hostname;

  setTransport(async (method, path, { body, raw }) => {
    await sleep(45 + Math.random() * 90);
    const bare = path.split('?')[0]; // routes may or may not spell out the query string
    for (const pass of [path, bare]) {
      for (const [m, re, fn] of routes) {
        if (m !== method) continue;
        const mt = re.exec(pass);
        if (!mt) continue;
        const out = fn(mt, body);
        if (raw && out instanceof Response) return out;
        return out === undefined ? null : clone(out);
      }
    }
    throw new ApiError(`mock: no route for ${method} ${path}`, { code: 'not_found', status: 404, path });
  });
  setEventSourceFactory((url) => new MockEventSource(url));

  timers.forEach(clearTimeout);
  timers = [];
  timers.push(setInterval(tickOps, 250));
  // live-ish housekeeping: temp jitter + occasional state refresh
  timers.push(setInterval(() => {
    for (const a of DB.state.arrays) {
      for (const d of allMembers(a)) d.temp_c = Math.max(28, Math.min(52, d.temp_c + (Math.random() < 0.5 ? -0.5 : 0.5)));
    }
    DB.state.system.uptime_s += 5;
    DB.state.system.cpu.load1 = Math.max(0.02, DB.state.system.cpu.load1 + (Math.random() - 0.5) * 0.08);
    broadcast('disk', { id: 'tick', event: 'temp' });
  }, 5000));
  if (variant === 'rich') {
    // one running op from the fixture drives the parity bar right after load
    const a1 = DB.state.arrays.find((x) => x.name === 'array1');
    if (a1?.op?.action && a1.op.action !== 'idle') {
      simOps.set(a1.name, { action: a1.op.action, dry: a1.op.dry, pct: a1.op.pct, errors: a1.op.errors, bytes: totalBytes(a1) });
    }
  }
  return { variant, mockSpeed: DB.mockSpeed };
}

export const mockDB = () => DB;
