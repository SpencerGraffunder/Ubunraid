// pages/shares.js — #/Shares: share table + edit dialog with every Unraid field.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, rel, slug } from '../util.js';
import { icon, pill, Table, wireActions, dialog, confirmDialog, toast, busy, formHtml, readForm, wireForm, usageBar } from '../ui.js';

export const title = () => 'Shares';

const EXPORTS = [
  { v: 'auto', l: 'Auto — follows SMB setting' },
  { v: 'enabled', l: 'Enabled — exported over SMB/NFS' },
  { v: 'disabled', l: 'Disabled — local only' },
];
const SECURITY = [
  { v: 'public', l: 'Public — guest access, read/write' },
  { v: 'secure', l: 'Secure — user list required, read/write' },
  { v: 'private', l: 'Private — no network access' },
];
const CACHE = [
  { v: 'prefer', l: 'Prefer — new files land on cache first' },
  { v: 'only', l: 'Only — stay on cache, mover skips this share' },
  { v: 'avoid', l: 'Avoid — mover prefers to move this share off cache' },
  { v: 'disable', l: 'Disable — ignore cache completely' },
];
const secPill = (s) => pill(s, s === 'public' ? 'info' : s === 'secure' ? 'warn' : 'mute');
let shareDefaults = { export: 'auto', security: 'public', cache: 'prefer' };

export function render() {
  if (!store.snap()) return skel();
  return `<div class="card"><div class="card-head">
      <h2>${icon('share')} Shares</h2><span class="sep"></span>
      <span class="sub">${store.shares().length} share(s) across ${store.arrays().length} array(s)</span>
      <button class="btn sm" data-act="add-share">${icon('plus')} Add Share</button></div>
    <div class="card-body tight"><div id="tbl-shares"></div></div>
    <div class="card-foot"><span class="tiny muted">Shares are mergerfs views under <code>/mnt/&lt;array&gt;/&lt;share&gt;</code>;
      SMB names are unique across all arrays.</span></div>
  </div>`;
}
const skel = () => `<div class="card"><div class="card-body">${Array.from({ length: 5 }, () => '<div class="sk" style="margin:1rem 0"></div>').join('')}</div></div>`;

export function subnav() {
  const byArray = {};
  for (const s of store.shares()) (byArray[s.array] ||= []).push(s.name);
  return Object.entries(byArray)
    .map(([a, names]) => `<span class="chip">${a}: ${names.length}</span>`)
    .join('') || '<span class="chip">no shares yet</span>';
}

export function mount(ctx, root) {
  api.getSettings('share').then((d) => {
    shareDefaults = d || shareDefaults;
  }).catch(() => {});
  const host = root.querySelector('#tbl-shares');
  const table = new Table({
    host,
    id: 'shares',
    rows: store.shares(),
    empty: `No shares yet — ${store.arrays().length ? 'add one to expose an array over SMB.' : 'create an array first.'}`,
    rowId: (r) => `${r.array}/${r.name}`,
    rowClass: (r) => (r.alerting ? 'hi' : ''),
    columns: [
      { k: 'name', l: 'Share name', html: (r) => `<span class="name">${esc(r.name)}</span>${r.alerting ? ' ' + icon('alert') : ''}
        <div class="dev">${esc(r.comments || '')}</div>` },
      { k: 'array', l: 'Array', html: (r) => `<span class="tag arr">${esc(r.array)}</span>` },
      { k: 'usage', l: 'Used', num: true, html: (r) => `<div>${esc(fmtBytes(r.used_b))}</div>
        <div>${usageBar(r.used_b, store.arrayByName(r.array)?.sizes?.total_b || 0)}</div>`,
        sortVal: (r) => r.used_b },
      { k: 'security', l: 'Security', c: true, html: (r) => secPill(r.security) },
      { k: 'cache', l: 'Cache', c: true, html: (r) => pill(r.cache, r.cache === 'only' ? 'info' : r.cache === 'disable' ? 'mute' : 'ok') },
      { k: 'export', l: 'Export', c: true, html: (r) => (r.export === 'disabled' ? pill('off', 'mute') : r.export === 'enabled' ? pill('smb', 'ok') : pill('auto', 'info')) },
      { k: 'acts', l: '', c: true, sortable: false, html: (r) => `<div class="acts">
          <button class="btn sm lnk" data-act="open-share" data-array="${esc(r.array)}" data-name="${esc(r.name)}" title="Browse (Tools → Browse is M2)">${icon('folder')}</button>
          <button class="btn sm lnk" data-act="move-share" data-array="${esc(r.array)}" title="Run mover now">${icon('move')}</button>
          <button class="btn sm lnk" data-act="edit-share" data-array="${esc(r.array)}" data-name="${esc(r.name)}" title="Edit">${icon('pencil')}</button>
          <button class="btn sm lnk" data-act="del-share" data-array="${esc(r.array)}" data-name="${esc(r.name)}" title="Delete">${icon('trash')}</button>
        </div>` },
    ],
  });

  const unsub = store.on('state', () => {
    table.update(store.shares());
    const head = root.querySelector('.card-head .sub');
    if (head) head.textContent = `${store.shares().length} share(s) across ${store.arrays().length} array(s)`;
  });

  const off = wireActions(root, {
    'add-share': () => shareDialog(null),
    'edit-share': (t) => shareDialog(store.shares().find((s) => s.array === t.dataset.array && s.name === t.dataset.name)),
    'del-share': async (t) => {
      const s = store.shares().find((x) => x.array === t.dataset.array && x.name === t.dataset.name);
      let purge = false;
      const ok = await confirmDialog({ title: `Delete share ${s.name}?`,
        message: 'The share is removed from SMB/NFS and from the configuration.',
        detail: `Data stays on ${s.array} unless you tick “delete the data too” in the next step.`,
        confirmLabel: 'Delete share' });
      if (!ok) return;
      purge = await confirmDialog({ title: 'Also delete the data?',
        message: `Delete /mnt/${s.array}/${s.name} and every file inside it?`,
        detail: `${fmtBytes(s.used_b)} would be removed. This cannot be undone.`, confirmLabel: 'Yes, delete the data' });
      await busy(t, async () => {
        await api.deleteShare(s.array, s.name, { purge_data: purge });
        toast(purge ? `Share ${s.name} and its data deleted` : `Share ${s.name} removed (data kept)`, { level: 'warn' });
      });
    },
    'move-share': (t) => busy(t, async () => {
      await api.runMover(t.dataset.array);
      toast(`Mover invoked for ${t.dataset.array}`, { level: 'info' });
    }),
    'open-share': (t) => toast('Browse needs the M2 file browser', { level: 'warn', detail: `${t.dataset.array}/${t.dataset.name}` }),
  });
  return () => {
    unsub();
    off();
  };
}

function shareDialog(s) {
  const isNew = !s;
  const arrays = store.arrays();
  if (!arrays.length) return toast('Create an array before adding shares', { level: 'warn' });
  const defaults = shareDefaults;
  const fields = [
    { k: 'name', l: 'Share name', t: 'text', dis: !isNew, hint: 'Visible as the SMB share; folder under /mnt/<array>/' },
    { k: 'array', l: 'Array', t: 'select', opts: arrays.map((a) => ({ v: a.name, l: `${a.name} — ${fmtBytes(a.sizes?.free_b)} free` })),
      hint: 'Which pool the share lives in' },
    { k: 'export', l: 'SMB export', t: 'select', opts: EXPORTS },
    { k: 'security', l: 'Security', t: 'select', opts: SECURITY, hint: 'public = guest, secure = user list, private = local only' },
    { k: 'cache', l: 'Cache policy', t: 'select', opts: CACHE },
    { k: 'comments', l: 'Comments', t: 'text', ph: 'Anything you want shown in the share list' },
  ];
  const vals = s ? { ...s } : { name: '', array: arrays[0].name, export: defaults.export || 'auto',
    security: defaults.security || 'public', cache: defaults.cache || 'prefer', comments: '' };
  dialog({
    title: isNew ? 'Add Share' : `Edit share — ${s.name}`,
    body: formHtml(fields, vals),
    okLabel: isNew ? 'Add Share' : 'Apply',
    onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      if (isNew) {
        v.name = slug(v.name);
        if (!v.name) throw new Error('Share name is required');
        await api.createShare({ name: v.name, array: v.array, comments: v.comments, export: v.export, security: v.security, cache: v.cache });
        toast(`Share ${v.name} created in ${v.array}`, { level: 'ok' });
      } else {
        await api.patchShare(s.array, s.name, { comments: v.comments, export: v.export, security: v.security, cache: v.cache });
        toast(`Share ${s.name} updated`, { level: 'ok' });
      }
      await store.forceRefresh();
      return true;
    },
  });
}
