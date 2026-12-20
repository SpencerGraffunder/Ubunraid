// theme.js — browser-aware light/dark theme with a persisted manual override (#4).
// Preference lives client-side under 'ub.theme': 'auto' follows prefers-color-scheme,
// 'light'/'dark' override it. The effective theme is applied as data-theme on <html>;
// the token blocks in index.html own every colour, so a repaint is just an attribute
// flip. index.html carries a 1-line bootstrap that mirrors effective() before first
// paint (FOUC-free) — keep the two in sync if the default ever changes.

const KEY = '***';

export const PREFS = ['auto', 'light', 'dark'];

const mq = window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: light)')
  : { matches: false, addEventListener: () => {} };

/** Stored preference: 'auto' | 'light' | 'dark' (default auto). */
export function pref() {
  try {
    const v = localStorage.getItem(KEY);
    return PREFS.includes(v) ? v : 'auto';
  } catch {
    return 'auto';
  }
}

/** Which theme actually renders right now. */
export function effective(p = pref()) {
  if (p !== 'auto') return p;
  return mq.matches ? 'light' : 'dark';
}

/** Push the effective theme to <html data-theme> + the meta color-scheme hint. */
export function apply() {
  const eff = effective();
  document.documentElement.dataset.theme = eff;
  const meta = document.querySelector('meta[name=color-scheme]');
  if (meta) meta.setAttribute('content', eff === 'light' ? 'light' : 'dark');
  return eff;
}

/** Persist a preference (unknown values fall back to 'auto') and repaint. */
export function set(p) {
  try {
    localStorage.setItem(KEY, PREFS.includes(p) ? p : 'auto');
  } catch {
    /* private mode: apply still works for this session */
  }
  return apply();
}

/** Apply once and keep 'auto' in sync with the OS toggle. Call at boot. */
export function start() {
  apply();
  if (mq.addEventListener) mq.addEventListener('change', () => pref() === 'auto' && apply());
  else if (mq.addListener) mq.addListener(() => pref() === 'auto' && apply());
}
