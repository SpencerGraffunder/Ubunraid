// store.js — tiny pub/sub state store. The SSE client writes into it, pages read it.
import * as api from './api.js';
import { throttle } from './util.js';

export const S = {
  /** GET /api/status */
  status: null,
  /** GET /api/me */
  me: null,
  /** last GET /api/state snapshot (or SSE `state`) */
  snapshot: null,
  /** live parity progress by array name: {action,pct,mbps,eta_s,errors,run_id,at} */
  parity: new Map(),
  /** SSE `job` payloads by job id */
  jobs: new Map(),
  /** 'on' | 'wait' | 'off' */
  conn: 'wait',
  connNote: '',
  /** true right after a live session was rejected (401) — the login card
   *  shows this distinctly from a bad-password failure (issue #19). */
  sessionEnded: false,
  rev: 0,
  prefs: { tempUnit: 'c' },
};

const subs = new Map();

export function on(topic, fn) {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic).add(fn);
  return () => subs.get(topic)?.delete(fn);
}
export function onAny(fn) {
  return on('*', fn);
}
export function emit(topic, payload) {
  subs.get(topic)?.forEach((fn) => {
    try {
      fn(payload, topic);
    } catch (e) {
      console.error(`store[${topic}] subscriber failed`, e);
    }
  });
  if (topic !== '*') subs.get('*')?.forEach((fn) => {
    try {
      fn(payload, topic);
    } catch (e) {
      console.error('store[*] subscriber failed', e);
    }
  });
}

/* ------------------------------------------------------------- mutations */
export function setStatus(status) {
  S.status = status;
  emit('status', status);
}
export function setMe(me) {
  S.me = me;
  emit('me', me);
}
export function setConnection(conn, note = '') {
  if (S.conn === conn && S.connNote === note) return;
  S.conn = conn;
  S.connNote = note;
  emit('conn', { conn, note });
}
export function setSnapshot(snap, { silent = false } = {}) {
  if (!snap || typeof snap !== 'object') return;
  const prev = S.snapshot;
  S.snapshot = snap;
  S.rev++;
  for (const a of snap.arrays || []) {
    if (a.op?.action === 'idle' && S.parity.has(a.name)) S.parity.delete(a.name);
  }
  if (!silent) emit('state', { snapshot: snap, prev });
}
/** Local, optimistic mutation of the snapshot (assignments, acks, new objects). */
export function patchSnapshot(mutator, hint = 'local') {
  if (!S.snapshot) return;
  const prev = structuredClone(S.snapshot);
  try {
    mutator(S.snapshot);
  } catch (e) {
    console.error('patchSnapshot rolled back', e);
    Object.assign(S.snapshot, prev);
    return prev;
  }
  S.rev++;
  emit('state', { snapshot: S.snapshot, prev, hint });
  return prev;
}
export function restoreSnapshot(prev) {
  if (!prev) return;
  S.snapshot = prev;
  S.rev++;
  emit('state', { snapshot: S.snapshot, rev: S.rev, hint: 'rollback' });
}

export function applyParity(ev) {
  if (!ev?.array) return;
  S.parity.set(ev.array, { ...S.parity.get(ev.array), ...ev, at: Date.now() });
  emit('parity', ev);
}
export function parityOf(arrayName) {
  return S.parity.get(arrayName) || null;
}
export function clearParity(arrayName) {
  if (S.parity.delete(arrayName)) emit('parity', { array: arrayName, action: 'idle', pct: 0 });
}

export function addNotification(n) {
  if (!n || !S.snapshot) return;
  const list = S.snapshot.notifications || (S.snapshot.notifications = []);
  if (list.some((x) => x.id === n.id)) return;
  list.unshift(n);
  emit('notify', n);
}
export function setNotifAck(id, ack = true) {
  const list = S.snapshot?.notifications || [];
  const n = list.find((x) => x.id === id);
  if (!n) return;
  n.ack = ack;
  emit('notify', n);
  emit('notif-ack', n);
}
export function setJob(job) {
  if (!job?.id) return;
  const prev = S.jobs.get(job.id) || {};
  S.jobs.set(job.id, { ...prev, ...job });
  emit('job', S.jobs.get(job.id));
}

/* ----------------------------------------------------------------- getters */
export const snap = () => S.snapshot;
export const system = () => S.snapshot?.system || null;
export const arrays = () => S.snapshot?.arrays || [];
export const arrayByName = (name) => arrays().find((a) => a.name === name) || null;
export const shares = () => S.snapshot?.shares || [];
export const devices = () => S.snapshot?.devices || [];
export const notifications = () => S.snapshot?.notifications || [];
export const unacked = () => notifications().filter((n) => !n.ack);
export const services = () => S.snapshot?.services || {};
export const mode = () => S.snapshot?.system?.mode || 'ssd';
export const isUsb = () => mode() === 'usb';
export const sections = () => S.snapshot?.settings_sections || [];
/** Devices not assigned to any array (free pool). */
export const freeDevices = () =>
  devices()
    .filter((d) => !(d.flags || []).some((f) => String(f).startsWith('member_of:')))
    .sort((a, b) => (b.size_b || 0) - (a.size_b || 0));
export const deviceById = (id) => devices().find((d) => d.id === id) || null;
/** Every disk object known to the snapshot (assigned members + free devices). */
export function allDisks() {
  const out = [];
  for (const a of arrays()) {
    for (const p of a.parity || []) if (p.disk) out.push({ ...p.disk, _slot: p.slot, _array: a.name });
    for (const d of a.disks || []) if (d.disk) out.push({ ...d.disk, _slot: d.slot, _array: a.name });
    for (const c of a.cache?.devices || []) out.push({ ...c, _slot: 'cache', _array: a.name });
  }
  return out;
}
export const tempUnit = () => S.prefs.tempUnit || 'c';

/* ------------------------------------------------------------ refresh/resync */
export const requestRefresh = throttle(async () => {
  try {
    setSnapshot(await api.getState());
    setConnection(S.conn === 'off' ? 'off' : 'on');
  } catch (e) {
    if (e?.status === 401) emit('unauthorized', e);
  }
}, 1200, { leading: false });

export async function forceRefresh() {
  try {
    setSnapshot(await api.getState());
    return true;
  } catch (e) {
    if (e?.status === 401) emit('unauthorized', e);
    else S.connNote = e?.message || 'resync failed';
    return false;
  }
}
