// sse.js — EventSource client for GET /api/events (contract v1).
//
// Events: hello · state · parity · op · notify · disk · job
// Reconnects with exponential backoff; resyncs with GET /api/state whenever the
// stream went silent (gap) or an op finished, per API.md ("on gap/retry does
// GET /api/state").
import * as store from './store.js';
import { toast } from './ui.js';

const ENDPOINT = '/api/events';
const GAP_RESYNC_MS = 15000;
const GAP_RECONNECT_MS = 45000;
const MAX_BACKOFF = 30000;

let factory = (url) => new EventSource(url, { withCredentials: true });
/** mock.js swaps in a fake EventSource so the same code path runs offline. */
export function setEventSourceFactory(f) {
  factory = f;
}

let es = null;
let attempts = 0;
let timer = null;
let watchdog = null;
let wantOpen = false;
let lastEventAt = 0;

const EVENT_NAMES = ['hello', 'state', 'parity', 'op', 'notify', 'disk', 'job'];

function parseData(e) {
  if (!e || !e.data) return null;
  try {
    return JSON.parse(e.data);
  } catch {
    console.warn('SSE: unparsable payload for', e.type);
    return null;
  }
}

const handlers = {
  hello() {
    attempts = 0;
    store.setConnection('on');
  },
  state(e) {
    const data = parseData(e);
    if (data) store.setSnapshot(data);
  },
  parity(e) {
    const data = parseData(e);
    if (data) store.applyParity(data);
  },
  op(e) {
    const data = parseData(e);
    if (!data) return;
    store.emit('op', data);
    const a = data.array || 'array';
    const act = data.kind === 'started' ? 'started' : data.kind === 'error' ? 'failed' : 'finished';
    const label = data.label || `${a} ${data.action || data.kind || 'operation'} ${act}`;
    if (data.kind === 'error') toast(label, { level: 'err', detail: data.message || '' });
    else toast(label, { level: data.kind === 'finished' ? 'ok' : 'info', detail: data.message || '' });
    if (data.kind !== 'started') store.forceRefresh();
  },
  notify(e) {
    const n = parseData(e);
    if (!n) return;
    store.addNotification(n);
    if (n.level === 'error' || n.level === 'alert') toast(n.subject || 'Alert', { level: 'err', detail: n.description || '' });
    else if (n.level === 'warn') toast(n.subject || 'Warning', { level: 'warn', detail: n.description || '' });
  },
  disk() {
    store.requestRefresh();
  },
  job(e) {
    const j = parseData(e);
    if (!j) return;
    store.setJob(j);
    if (j.pct >= 100 || j.step === 'done') toast(`${j.label || j.id}: done`, { level: 'ok' });
  },
};

function open() {
  clearTimeout(timer);
  try {
    es = factory(ENDPOINT);
  } catch (e) {
    scheduleReconnect(String(e?.message || e));
    return;
  }
  es.onopen = () => {
    attempts = 0;
    lastEventAt = Date.now();
    store.setConnection('on');
    if (!store.snap()) store.forceRefresh();
  };
  es.onmessage = (e) => onEvent(e);
  for (const name of EVENT_NAMES) {
    if (typeof es.addEventListener === 'function') es.addEventListener(name, (e) => onEvent(e, name));
  }
  es.onerror = (e) => {
    // EventSource reconnects by itself while CONNECTING; only take over when it gave up.
    const closed = es && es.readyState === 2;
    const note = e?.message || '';
    if (closed || !wantOpen) {
      const waiting = es && es.readyState === 0;
      if (waiting && !closed) return;
      scheduleReconnect(note || 'stream closed');
    } else {
      store.setConnection('wait', 'reconnecting');
    }
  };
  startWatchdog();
}

function onEvent(e, name) {
  lastEventAt = Date.now();
  const type = name || e.type;
  const fn = handlers[type];
  if (fn) fn(e);
  else store.emit('sse:' + type, parseData(e));
}

function scheduleReconnect(note) {
  if (!wantOpen) return;
  attempts++;
  const delay = Math.min(MAX_BACKOFF, 1000 * 2 ** Math.min(attempts, 5)) + Math.round(Math.random() * 400);
  store.setConnection('off', note);
  try {
    es?.close();
  } catch {
    /* already closed */
  }
  es = null;
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!wantOpen) return;
    store.forceRefresh().then((ok) => {
      if (!ok) store.setConnection('off', 'resync failed');
    });
    open();
  }, delay);
}

function startWatchdog() {
  clearInterval(watchdog);
  watchdog = setInterval(() => {
    if (!wantOpen) return clearInterval(watchdog);
    const silent = Date.now() - lastEventAt;
    if (silent > GAP_RECONNECT_MS) {
      lastEventAt = Date.now();
      store.setConnection('wait', 'restarting stream');
      try {
        es?.close();
      } catch {
        /* ignore */
      }
      open();
    } else if (silent > GAP_RESYNC_MS) {
      lastEventAt = Date.now() - (GAP_RESYNC_MS - 5000); // avoid hammering
      store.requestRefresh();
    }
  }, 5000);
}

export function connectSse() {
  if (wantOpen) return;
  wantOpen = true;
  attempts = 0;
  lastEventAt = Date.now();
  open();
  document.addEventListener('visibilitychange', onVisible);
}
export function closeSse() {
  wantOpen = false;
  document.removeEventListener('visibilitychange', onVisible);
  clearInterval(watchdog);
  clearTimeout(timer);
  try {
    es?.close();
  } catch {
    /* ignore */
  }
  es = null;
  store.setConnection('off', 'disconnected');
}
function onVisible() {
  if (document.visibilityState === 'visible' && Date.now() - lastEventAt > GAP_RESYNC_MS) store.forceRefresh();
}
export const sseState = () => (es ? es.readyState : 3);
