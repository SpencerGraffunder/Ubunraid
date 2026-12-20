// api.js — fetch wrapper for the Ubunraid HTTP API (docs/API.md, contract v1).
//
// Error contract: `{"error":{"code":"<stable_code>","message":"human"}}` with a
// proper HTTP status. Every non-2xx here throws an ApiError carrying code + status
// so pages can branch on stable codes (not_installed, share_name_taken, 409 …).

export class ApiError extends Error {
  constructor(message, { code = 'request_failed', status = 0, path = '' } = {}) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.path = path;
  }
  get isAuth() {
    return this.status === 401 || this.status === 403;
  }
  get isUnavailable() {
    return this.code === 'not_installed' || this.status === 503;
  }
}

/**
 * A transport is `(method, path, {body, raw}) => Promise<any|Response>`.
 * mock.js installs one to serve fixtures; production uses fetch.
 */
let transport = null;
export function setTransport(fn) {
  transport = fn;
}
export const hasTransport = () => !!transport;

const BASE = '';

async function http(method, path, { body, raw = false, signal } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {}, signal };
  if (body !== undefined) opts.headers['content-type'] = 'application/json';
  if (transport) return transport(method, path, { body, raw, opts });

  if (body !== undefined) opts.body = JSON.stringify(body);
  let res;
  try {
    res = await fetch(BASE + path, opts);
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError('Cannot reach the Ubunraid service (network error)', { code: 'network', path });
  }
  if (raw) {
    if (!res.ok) throw await toError(res, path);
    return res;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`.trim(), { status: res.status, path });
      throw new ApiError('Malformed JSON from server', { code: 'bad_json', status: res.status, path });
    }
  }
  if (!res.ok) throw await toError({ status: res.status, statusText: res.statusText, data }, path);
  return data;
}

async function toError(res, path) {
  let data = res.data;
  if (data === undefined) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  const env = data && data.error;
  return new ApiError(env?.message || `${res.status} ${res.statusText}`.trim() || 'Request failed', {
    code: env?.code || (res.status === 401 ? 'unauthorized' : res.status === 404 ? 'not_found' : 'request_failed'),
    status: res.status,
    path,
  });
}

const q = (params) => {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    usp.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : v);
  }
  const s = usp.toString();
  return s ? `?${s}` : '';
};

/* ------------------------------------------------------------------ session */
export const getStatus = () => http('GET', '/api/status');
export const getMe = () => http('GET', '/api/me');
export const login = (password, user = 'root') => http('POST', '/api/login', { body: { user, password } });
export const logout = () => http('POST', '/api/logout', { body: {} });
export const setPassword = (password, current) =>
  http('POST', '/api/password', { body: current ? { password, current_password: current } : { password } });

/* -------------------------------------------------------------------- state */
export const getState = () => http('GET', '/api/state');
export const getDevices = () => http('GET', '/api/devices');

/* ------------------------------------------------------------------- arrays */
export const createArray = (payload) => http('POST', '/api/arrays', { body: payload });
export const patchArray = (name, patch) => http('PATCH', `/api/arrays/${enc(name)}`, { body: patch });
export const deleteArray = (name, { wipe = 'none' } = {}) =>
  http('DELETE', `/api/arrays/${enc(name)}${q({ wipe })}`);
export const startArray = (name, { format_missing = false, allow_missing = false } = {}) =>
  http('POST', `/api/arrays/${enc(name)}/start`, { body: { format_missing, allow_missing } });
export const stopArray = (name) => http('POST', `/api/arrays/${enc(name)}/stop`, { body: {} });
export const parityOp = (name, { action, dry = false, disk = null }) =>
  http('POST', `/api/arrays/${enc(name)}/parity`, { body: { action, dry, disk } });
export const cancelParity = (name) => http('POST', `/api/arrays/${enc(name)}/parity/cancel`, { body: {} });
export const rebuildDisk = (name, { slot, target_device_id }) =>
  http('POST', `/api/arrays/${enc(name)}/rebuild`, { body: { slot, target_device_id } });
export const replaceCache = (name, device_id) =>
  http('POST', `/api/arrays/${enc(name)}/cache/replace`, { body: { device_id } });
export const runMover = (name) => http('POST', `/api/arrays/${enc(name)}/mover/run`, { body: {} });

/* ------------------------------------------------------------------- shares */
export const getShares = () => http('GET', '/api/shares');
export const createShare = (payload) => http('POST', '/api/shares', { body: payload });
export const patchShare = (array, name, patch) =>
  http('PATCH', `/api/shares/${enc(array)}/${enc(name)}`, { body: patch });
export const deleteShare = (array, name, { purge_data = false } = {}) =>
  http('DELETE', `/api/shares/${enc(array)}/${enc(name)}`, { body: { purge_data } });

/* -------------------------------------------------------------------- disks */
export const identifyDisk = (id, on) => http('POST', '/api/disks/identify', { body: { id, on } });
export const smartTest = (id, test) => http('POST', '/api/disks/smart', { body: { id, test } });
export const smartReport = (id) => http('GET', `/api/disks/${enc(id)}/smart`);
export const spindown = (id, minutes) => http('POST', '/api/disks/spindown', { body: { id, minutes } });

/* ----------------------------------------------------------------- settings */
export const getSettings = (section) => http('GET', `/api/settings/${enc(section)}`);
export const putSettings = (section, value) => http('PUT', `/api/settings/${enc(section)}`, { body: value });

/* -------------------------------------------------------------- devices/sys */
export const getSystem = () => http('GET', '/api/system');
export const getLogs = (name, tail = 500) => http('GET', `/api/logs/${enc(name)}${q({ tail })}`);
export const getSysinfo = () => http('GET', '/api/sysinfo');
export const search = (query) => http('GET', `/api/search${q({ q: query })}`);
export const power = (action) => http('POST', `/api/system/${enc(action)}`, { body: {} }); // reboot|shutdown|powerdown
export const exportBackup = () => http('POST', '/api/backup/export', { raw: true });
export const importBackup = (file) => {
  const fd = new FormData();
  fd.append('archive', file);
  if (transport) return transport('POST', '/api/backup/import', { body: { filename: file.name } });
  return fetch('/api/backup/import', { method: 'POST', body: fd, credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw await toError(r, '/api/backup/import');
    return r.json().catch(() => ({ ok: true }));
  });
};
export const diagnosticsUrl = '/api/diagnostics';

/* ------------------------------------------------------------------ docker */
export const dockerSummary = () => http('GET', '/api/docker/summary');
export const dockerContainers = (all = true) => http('GET', `/api/docker/containers${q({ all })}`);
export const dockerContainerAction = (id, action) =>
  http('POST', `/api/docker/containers/${enc(id)}/${enc(action)}`, { body: {} });
export const dockerLogs = (id, tail = 200) =>
  http('GET', `/api/docker/containers/${enc(id)}/logs${q({ tail })}`);
export const dockerInstall = () => http('POST', '/api/docker/install', { body: {} });
export const dockerApps = () => http('GET', '/api/docker/apps');
export const createContainer = (payload) => http('POST', '/api/docker/apps', { body: payload });

/* --------------------------------------------------------------------- apps */
export const appsCatalog = (params = {}) => http('GET', `/api/apps/catalog${q(params)}`);
export const appsRefresh = () => http('POST', '/api/apps/refresh', { body: {} });
export const appTemplate = (params) => http('GET', `/api/apps/template${q(params)}`);

/* ---------------------------------------------------------------------- vm */
export const vmDomains = () => http('GET', '/api/vm/domains');
export const vmDomainAction = (name, action) =>
  http('POST', `/api/vm/domains/${enc(name)}/${enc(action)}`, { body: {} });
export const vmInstall = () => http('POST', '/api/vm/install', { body: {} });
export const createDomain = (payload) => http('POST', '/api/vm/domains', { body: payload });

/* ----------------------------------------------------------- notifications */
/**
 * CONTRACT GAP: API.md has no notification ack endpoint. We post best-effort and
 * keep the ack client-side if the daemon answers 404/501, so the bell behaves.
 */
export async function ackNotification(id, ack = true) {
  try {
    return await http('POST', '/api/notifications/ack', { body: { id, ack } });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 501 || e.code === 'not_found')) return { ok: true, local: true };
    throw e;
  }
}

const enc = (s) => encodeURIComponent(s);
export default http;
