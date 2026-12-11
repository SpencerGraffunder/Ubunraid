// util.js — formatting, DOM and sorting helpers. No dependencies.

export const esc = (v) =>
  v === null || v === undefined
    ? ''
    : String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Create an element from an HTML string (first root element). */
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
/** Unraid-ish binary sizes: 1.5 TB, 23.4 GB, 940 MB … */
export function fmtBytes(b, dp) {
  if (b === null || b === undefined || Number.isNaN(Number(b))) return '—';
  let n = Number(b);
  const neg = n < 0;
  n = Math.abs(n);
  let i = 0;
  while (n >= 1024 && i < UNITS.length - 1) {
    n /= 1024;
    i++;
  }
  if (dp === undefined) dp = i === 0 ? 0 : n >= 100 ? 0 : n >= 10 ? 1 : 2;
  return (neg ? '-' : '') + n.toFixed(dp) + ' ' + UNITS[i];
}
/** Compact for tight columns: 1.5T, 23G */
export function fmtBytesC(b) {
  const s = fmtBytes(b, 1);
  return s === '—' ? s : s.replace(' ', '').replace(/B$/, '');
}
export const fmtRate = (mbps) =>
  mbps === null || mbps === undefined || !Number.isFinite(Number(mbps))
    ? '—'
    : Number(mbps) >= 1000
      ? (Number(mbps) / 1024).toFixed(2) + ' GB/s'
      : Number(mbps).toFixed(1) + ' MB/s';

/** seconds → 3d 04:12 / 4:12:07 / 12s */
export function fmtDur(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec)) || Number(sec) < 0) return '—';
  let s = Math.round(Number(sec));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const p2 = (v) => String(v).padStart(2, '0');
  if (d) return `${d}d ${p2(h)}:${p2(m)}:${p2(s)}`;
  if (h) return `${h}:${p2(m)}:${p2(s)}`;
  if (m) return `${m}:${p2(s)}`;
  return `${s}s`;
}

export function fmtTemp(c, unit = 'c') {
  if (c === null || c === undefined || Number.isNaN(Number(c))) return '—';
  const v = unit === 'f' ? Number(c) * 1.8 + 32 : Number(c);
  return v.toFixed(unit === 'f' ? 0 : 1) + ' °' + unit.toUpperCase();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(iso) {
  const d = parse(iso);
  if (!d) return '—';
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()},${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`;
}
export function fmtTime(iso) {
  const d = parse(iso);
  if (!d) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds(),
  ).padStart(2, '0')}`;
}
export function parse(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
export function rel(iso) {
  const d = parse(iso);
  if (!d) return '—';
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const days = Math.round(s / 86400);
  if (days < 31) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (days < 365) return `${Math.round(days / 30.4)} mo ago`;
  return `${(days / 365).toFixed(1)} y ago`;
}

export const pctOf = (used, total) =>
  !total || !Number.isFinite(Number(total)) || Number(total) <= 0 ? 0 : Math.min(100, (Number(used) / Number(total)) * 100);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const uid = (p = 'id') => `${p}-${Math.random().toString(36).slice(2, 9)}`;

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}
export function throttle(fn, ms = 250) {
  let last = 0;
  let t;
  return (...a) => {
    const now = Date.now();
    const wait = ms - (now - last);
    if (wait <= 0) {
      last = now;
      fn(...a);
    } else if (!t) {
      t = setTimeout(() => {
        last = Date.now();
        t = null;
        fn(...a);
      }, wait);
    }
  };
}

/* ---- persistence ------------------------------------------------------ */
const NS = 'ub:';
export const ls = {
  get(k, dflt = null) {
    try {
      const v = localStorage.getItem(NS + k);
      return v === null ? dflt : JSON.parse(v);
    } catch {
      return dflt;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(NS + k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
  del(k) {
    try {
      localStorage.removeItem(NS + k);
    } catch {
      /* ignore */
    }
  },
};

/* ---- sorting ---------------------------------------------------------- */
function cmpVals(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined || a === '') return 1;
  if (b === null || b === undefined || b === '') return -1;
  const na = typeof a === 'number' ? a : Number(String(a).replace(/[^\d.-]/g, ''));
  const nb = typeof b === 'number' ? b : Number(String(b).replace(/[^\d.-]/g, ''));
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== 0 && nb !== 0) return na - nb;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
export function sortRows(rows, key, dir = 'asc', access) {
  if (!key) return rows;
  const get = access || ((r) => r[key]);
  const s = [...rows].sort((x, y) => cmpVals(get(x), get(y)));
  return dir === 'desc' ? s.reverse() : s;
}

/* ---- misc ------------------------------------------------------------- */
export const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '')
    .slice(0, 40);

export const titleCase = (s) => String(s || '').replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** 0..1 → hue from green to red, used for fill/temperature meters */
export function severity(p) {
  if (p >= 97) return 'crit';
  if (p >= 90) return 'warn';
  return '';
}
