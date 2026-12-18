// pages/login.js — #/login: forced set-password screen (first run) and login.
// Mirrors Unraid 7.4.1: no password configured → set-password screen with an
// explicit "run unprotected" escape hatch (persistent warning chip afterwards).
import * as api from '../api.js';
import * as store from '../store.js';
import { esc } from '../util.js';
import { icon } from '../icons.js';
import { toast, dialog, formHtml, readForm, wireForm, confirmDialog } from '../ui.js';

export const title = () => 'Login';
export const bare = true;

const strength = (pw) => {
  let s = 0;
  if (pw.length >= 6) s++;
  if (pw.length >= 10) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^\w\s]/.test(pw)) s++;
  return Math.min(4, s);
};
const strengthLabel = ['too short', 'weak', 'fair', 'good', 'strong'];

function logo() {
  return `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="5" width="18" height="4" rx="1" fill="currentColor"/>
    <rect x="3" y="10.5" width="18" height="4" rx="1" fill="currentColor" opacity=".7"/>
    <rect x="3" y="16" width="18" height="4" rx="1" fill="currentColor" opacity=".45"/>
    <circle cx="24" cy="7" r="1.1" fill="currentColor"/><circle cx="24" cy="12.5" r="1.1" fill="currentColor"/></svg>`;
}

export function render(ctx) {
  const st = store.S.status || {};
  const forced = ctx.query.mode === 'setpw' || st.need_password;
  if (forced) {
    return `<div class="auth"><div class="auth-card">
      <div class="ah">${logo()}<h1>Ubunraid</h1>
        <div class="muted">${st.need_password ? 'First run — secure the web GUI' : 'Set the root password'}</div></div>
      <div class="ab">
        <p class="muted">No root password is configured yet. Until one is set, the Ubunraid web UI, and therefore
        every share and disk behind it, can be used by <b>anyone on this network</b>.</p>
        <label class="lbl" for="pw1">New root password</label>
        <input type="password" id="pw1" autocomplete="new-password" autofocus placeholder="at least 6 characters">
        <div class="row between"><span class="tiny muted" id="pw-hint">Strength: —</span>
          <span class="tiny muted" id="pw-match"></span></div>
        <label class="lbl" for="pw2">Repeat password</label>
        <input type="password" id="pw2" autocomplete="new-password" placeholder="repeat it">
        <div id="pw-err"></div>
      </div>
      <div class="af">
        <button class="btn lnk" id="unprot">Run unprotected</button>
        <button class="btn" id="setpw">Set password</button>
      </div>
    </div></div>
    <p class="auth-foot">Ubunraid ${esc(st.version || '')} · password is stored argon2id-hashed in
      <code>/etc/ubunraid/passwd</code></p>`;
  }
  return `<div class="auth"><div class="auth-card">
    <div class="ah">${logo()}<h1>Ubunraid</h1><div class="muted">Sign in as root</div></div>
    <div class="ab">
      ${store.S.sessionEnded ? `<div class="err-box">Your session is no longer valid — the password
        changed or the server was reinstalled. Sign in again.</div>` : ''}
      <label class="lbl" for="luser">Username</label>
      <input type="text" id="luser" value="root" readonly>
      <label class="lbl" for="lpass">Password</label>
      <input type="password" id="lpass" autocomplete="current-password" autofocus placeholder="root password">
      <div id="login-err"></div>
    </div>
    <div class="af"><span class="tiny muted" id="login-note">Lost it? Boot the installer USB and choose
      “rescue: reset web password”.</span>
      <button class="btn" id="login">Log in</button></div>
  </div></div>
  <p class="auth-foot">Ubunraid ${esc(st.version || '')}</p>`;
}

export function mount(ctx, root) {
  const st = store.S.status || {};
  const forced = ctx.query.mode === 'setpw' || st.need_password;
  const offs = [];

  if (forced) {
    const pw1 = root.querySelector('#pw1');
    const pw2 = root.querySelector('#pw2');
    const hint = root.querySelector('#pw-hint');
    const match = root.querySelector('#pw-match');
    const errBox = root.querySelector('#pw-err');
    const paint = () => {
      const s = strength(pw1.value);
      hint.innerHTML = `Strength: <b class="${s <= 1 ? 'err' : s === 2 ? 'warn' : 'ok'}">${strengthLabel[s]}</b>`;
      match.textContent = pw2.value ? (pw1.value === pw2.value ? 'passwords match' : 'passwords differ') : '';
      match.className = 'tiny ' + (!pw2.value ? 'muted' : pw1.value === pw2.value ? 'ok' : 'err');
    };
    const onIn = () => {
      paint();
      errBox.innerHTML = '';
    };
    pw1.addEventListener('input', onIn);
    pw2.addEventListener('input', onIn);
    paint();

    const fail = (msg) => {
      errBox.innerHTML = `<div class="err-box">${esc(msg)}</div>`;
    };
    const onSet = async () => {
      if (pw1.value.length < 6) return fail('Pick a password of at least 6 characters.');
      if (pw1.value !== pw2.value) return fail('The two passwords do not match.');
      const btn = root.querySelector('#setpw');
      btn.classList.add('wait');
      try {
        await api.setPassword(pw1.value);
        store.setStatus({ ...st, need_password: false, insecure: false });
        sessionStorage.removeItem('ub:bypass');
        try {
          store.setMe(await api.getMe());
        } catch {
          /* login below */
        }
        toast('Root password set — the web UI is protected', { level: 'ok' });
        dispatchEvent(new CustomEvent('ub:authed'));
      } catch (e) {
        fail(e?.message || 'Could not store the password');
      } finally {
        btn.classList.remove('wait');
      }
    };
    const onUnprot = async () => {
      const ok = await confirmDialog({
        title: 'Run without a password?',
        message: 'Anyone who can reach this address can manage the array, read every share and wipe disks.',
        detail: 'You can set a password later from the power menu (key icon, top right).',
        confirmLabel: 'Yes, run unprotected',
      });
      if (!ok) return;
      sessionStorage.setItem('ub:bypass', '1');
      try {
        store.setMe(await api.getMe());
      } catch {
        store.setMe({ user: 'root', role: 'admin' });
      }
      store.setStatus({ ...st, insecure: true });
      toast('Running unprotected — a warning stays in the top bar', { level: 'warn', timeout: 7000 });
      dispatchEvent(new CustomEvent('ub:authed'));
    };
    const onSubmit = (e) => {
      e.preventDefault();
      onSet();
    };
    const onKey = (e) => {
      if (e.key === 'Enter' && e.target === pw2) onSet();
    };
    root.querySelector('#setpw').addEventListener('click', onSet);
    root.querySelector('#unprot').addEventListener('click', onUnprot);
    root.querySelector('.ab').addEventListener('keydown', onKey);
    root.querySelector('.ab').addEventListener('submit', onSubmit);
    offs.push(() => {
      pw1.removeEventListener('input', onIn);
      pw2.removeEventListener('input', onIn);
      root.querySelector('.ab')?.removeEventListener('keydown', onKey);
    });
    return () => offs.forEach((f) => f());
  }

  const pass = root.querySelector('#lpass');
  // The session-ended banner is one-shot: it explains the redirect that just
  // happened, then a manual reload of #/login shows the plain form again.
  store.S.sessionEnded = false;
  const errBox = root.querySelector('#login-err');
  const onLogin = async () => {
    const btn = root.querySelector('#login');
    btn.classList.add('wait');
    try {
      await api.login(pass.value, root.querySelector('#luser').value || 'root');
      store.setMe(await api.getMe());
      toast('Welcome back', { level: 'ok', timeout: 2200 });
      dispatchEvent(new CustomEvent('ub:authed'));
    } catch (e) {
      // Distinct words for every failure mode (issue #19): a locked-out IP
      // sees "too many attempts, retry in Ns"; a rejected/rotated session is
      // announced by the card banner above the form; only a plain 401 reads
      // as "invalid password".
      let msg = 'Login failed';
      if (e?.code === 'try_later') msg = e.message || 'Too many attempts — wait before retrying';
      else if (e?.status === 401) msg = 'Invalid password — try again.';
      else if (e?.message) msg = e.message;
      errBox.innerHTML = `<div class="err-box">${esc(msg)}</div>`;
      pass.select();
    } finally {
      btn.classList.remove('wait');
    }
  };
  const onClick = () => onLogin();
  const onKey = (e) => {
    if (e.key === 'Enter') onLogin();
  };
  root.querySelector('#login').addEventListener('click', onClick);
  pass.addEventListener('keydown', onKey);
  offs.push(() => {
    root.querySelector('#login')?.removeEventListener('click', onClick);
    pass.removeEventListener('keydown', onKey);
  });
  return () => offs.forEach((f) => f());
}

/** Change-password dialog, used by the power menu. */
export function setPasswordDialog() {
  const fields = [
    { k: 'cur', l: 'Current password', t: 'password' },
    { k: 'pw', l: 'New password', t: 'password', hint: 'At least 6 characters. Stored argon2id-hashed. Logging out everywhere.' },
    { k: 'pw2', l: 'Repeat', t: 'password' },
  ];
  dialog({
    title: 'Change root password',
    size: 'narrow',
    body: formHtml(fields, {}) + '<div id="cp-err"></div>',
    okLabel: 'Change password',
    onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      const errBox = d.body.querySelector('#cp-err');
      if (!v.pw || v.pw.length < 6) {
        errBox.innerHTML = '<div class="err-box">Pick a password of at least 6 characters.</div>';
        return false;
      }
      if (v.pw !== v.pw2) {
        errBox.innerHTML = '<div class="err-box">The two passwords do not match.</div>';
        return false;
      }
      try {
        await api.setPassword(v.pw, v.cur);
      } catch (e) {
        errBox.innerHTML = `<div class="err-box">${esc(String(e.message || e))}</div>`;
        return false;
      }
      sessionStorage.removeItem('ub:bypass');
      store.setStatus({ ...store.S.status, need_password: false, insecure: false });
      document.getElementById('insecure-chip')?.remove();
      toast('Password changed', { level: 'ok' });
      return true;
    },
  });
}

export { icon };
