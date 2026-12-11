// pages/activity.js — #/Activity: notification timeline, parity timeline chart,
// update-history placeholder, syslog tail.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtDur, rel, fmtDate, parse } from '../util.js';
import { icon, pill, wireActions, toast, dialog } from '../ui.js';

export const title = () => 'Activity';

const LEVELS = ['all', 'alert', 'error', 'warn', 'info'];
const CATS = ['all', 'parity', 'disk', 'mover', 'system', 'update'];
const filters = { level: 'all', cat: 'all', q: '' };

export function render(ctx) {
  if (ctx?.query?.notif) filters.q = '';
  return `<div class="grid" style="gap:1.4rem">
    <div class="card"><div class="card-head"><h2>${icon('bell')} Event timeline</h2>
      <span class="sep"></span>
      <div class="filters">
        <select data-k="level" aria-label="Severity">${LEVELS.map((l) => `<option ${filters.level === l ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <select data-k="cat" aria-label="Category">${CATS.map((l) => `<option ${filters.cat === l ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input type="search" data-k="q" placeholder="filter text" value="${esc(filters.q)}" style="max-width:16rem">
        <button class="btn sm sec" data-act="ack-all">${icon('check')} Mark all read</button>
      </div></div>
      <div class="card-body" id="timeline"></div></div>

    <div class="card"><div class="card-head"><h3>${icon('chart')} Parity history</h3>
      <span class="sep"></span>
      <span class="legend"><span><i style="background:var(--green800)"></i>ok</span>
        <span><i style="background:#8d1414"></i>error</span>
        <span><i style="background:var(--orange400)"></i>cancelled</span>
        <span class="muted">bar height = duration</span></span></div>
      <div class="card-body chart-wrap"><div id="parity-chart"></div>
        <div id="parity-tables" class="grid c2" style="margin-top:1.4rem"></div></div></div>

    <div class="grid c2">
      <div class="card"><div class="card-head"><h3>${icon('download')} Update history</h3>
        <span class="sep"></span><span class="soon">M2</span></div>
        <div class="card-body"><div class="empty">${icon('download', 'big-ico')}
          <h3>No updates applied yet</h3>
          <p>OTA updates land here once <code>/api/update*</code> ships (M2). Current version
          <b>${esc(store.system()?.version || '—')}</b>${store.system()?.update?.available ? ` — ${esc(store.system().update.latest)} available` : ''}.</p>
          <p class="tiny muted">Until then: <code>sudo apt update &amp;&amp; sudo apt upgrade ubunraid</code> on the shell.</p></div></div></div>

      <div class="card"><div class="card-head"><h3>${icon('terminal')} Syslog tail</h3>
        <span class="sep"></span><a class="btn sm lnk" href="#/Tools/syslog">full viewer</a></div>
        <div class="card-body"><pre class="logbox" id="syslog-tail">loading…</pre></div></div>
    </div>
  </div>`;
}

export function subnav() {
  const n = store.notifications();
  const unread = n.filter((x) => !x.ack).length;
  return `<span class="chip">${n.length} events</span><span class="chip">${unread} unread</span>
    <span class="sep"></span><a class="chip" href="#/Tools/parity">parity history</a>
    <a class="chip" href="#/Tools/syslog">syslog</a>`;
}

export function mount(ctx, root) {
  const paintTimeline = () => {
    const host = root.querySelector('#timeline');
    if (!host) return;
    let list = store.notifications();
    if (filters.level !== 'all') list = list.filter((n) => n.level === filters.level);
    if (filters.cat !== 'all') list = list.filter((n) => n.category === filters.cat);
    if (filters.q) {
      const q = filters.q.toLowerCase();
      list = list.filter((n) => (`${n.subject} ${n.description}`).toLowerCase().includes(q));
    }
    const focus = ctx?.query?.notif;
    host.innerHTML = list.length
      ? `<div class="timeline">${list
          .map(
            (n) => `<div class="tl-item ${n.level === 'info' ? '' : n.level === 'warn' ? 'warn' : n.level === 'error' || n.level === 'alert' ? 'err' : ''} ${n.id === focus ? 'hi' : ''}"
              data-id="${esc(n.id)}">
            <div class="row between"><div class="row" style="gap:.6rem">${pill(n.level, n.level === 'info' ? 'info' : n.level === 'warn' ? 'warn' : 'err')}
              <span class="tag">${esc(n.category)}</span><b>${esc(n.subject)}</b>${n.ack ? '<span class="tiny muted">(read)</span>' : ''}</div>
              <span class="tiny muted" title="${esc(fmtDate(n.at))}">${esc(rel(n.at))}</span></div>
            <p class="muted tiny" style="margin:.3rem 0 0">${esc(n.description || '')}</p>
            <div class="row" style="gap:.4rem;margin-top:.3rem">
              ${n.ack ? '' : `<button class="btn sm lnk" data-act="ack" data-id="${esc(n.id)}">mark read</button>`}
              <button class="btn sm lnk" data-act="detail" data-id="${esc(n.id)}">details</button>
            </div></div>`,
          )
          .join('')}</div>`
      : `<div class="empty">${icon('bell', 'big-ico')}<h3>Nothing matches</h3><p>Clear the filters, or wait for the next event.</p></div>`;
    if (focus) host.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' });
  };

  const paintParity = () => {
    const host = root.querySelector('#parity-chart');
    const runs = [];
    for (const a of store.arrays()) for (const h of a.history || []) runs.push({ ...h, array: a.name });
    runs.sort((x, y) => (parse(x.at)?.getTime() || 0) - (parse(y.at)?.getTime() || 0));
    if (!runs.length) {
      host.innerHTML = '<p class="muted tiny">No parity runs recorded yet.</p>';
    } else {
      const max = Math.max(...runs.map((r) => r.duration_s || 0), 1);
      host.innerHTML = `<div class="bar-chart">${runs
        .map((r) => {
          const h = Math.max(6, ((r.duration_s || 0) / max) * 100);
          const cls = r.result === 'ok' ? '' : r.result === 'error' ? 'err' : 'warn';
          return `<div class="b ${cls}" style="height:${h.toFixed(1)}%" title="${esc(r.array)} ${esc(r.action)} ${esc(r.result)} · ${esc(
            fmtDur(r.duration_s),
          )} · ${esc(fmtDate(r.at))}"><span>${esc(fmtDur(r.duration_s))}</span><em>${esc(r.action[0])}${esc(String(new Date(r.at).getDate()))}</em></div>`;
        })
        .join('')}</div>`;
    }
    const tables = root.querySelector('#parity-tables');
    if (tables) {
      tables.innerHTML = store.arrays()
        .map((a) => `<div><h4>${esc(a.name)}</h4>${(a.history || []).length
          ? `<table class="kvtable"><tbody>${a.history
              .map(
                (h) => `<tr><td>${esc(fmtDate(h.at))}</td><td>${pill(h.action, h.result === 'ok' ? 'ok' : h.result === 'error' ? 'err' : 'warn')}</td>
                  <td class="mono">${esc(fmtDur(h.duration_s))}</td><td class="${h.errors ? 'err' : 'muted'}">${h.errors || 0} err</td></tr>`,
              )
              .join('')}</tbody></table>`
          : '<p class="tiny muted">no history</p>'}</div>`)
        .join('');
    }
  };

  const paintSyslog = async () => {
    const pre = root.querySelector('#syslog-tail');
    try {
      const r = await api.getLogs('syslog', 120);
      pre.textContent = (r?.lines || []).slice(-90).join('\n') || '(empty)';
    } catch (e) {
      pre.textContent = `syslog unavailable: ${e.message}`;
    }
  };
  paintTimeline();
  paintParity();
  paintSyslog();

  const unsub = store.on('state', () => {
    paintTimeline();
    paintParity();
  });
  const unsubN = store.on('notify', paintTimeline);
  const unsubA = store.on('notif-ack', paintTimeline);

  const onChange = (e) => {
    const t = e.target.closest('[data-k]');
    if (!t) return;
    if (t.dataset.k === 'q') filters.q = t.value;
    else filters[t.dataset.k] = t.value;
    paintTimeline();
  };
  root.addEventListener('change', onChange);
  root.addEventListener('input', (e) => {
    if (e.target.dataset?.k === 'q') {
      filters.q = e.target.value;
      paintTimeline();
    }
  });

  const off = wireActions(root, {
    ack: async (t) => {
      store.setNotifAck(t.dataset.id, true);
      try {
        await api.ackNotification(t.dataset.id, true);
      } catch {
        toast('Ack kept locally (daemon has no ack endpoint yet)', { level: 'warn', timeout: 3500 });
      }
    },
    'ack-all': async () => {
      const unread = store.unacked();
      for (const n of unread.slice(0, 50)) {
        store.setNotifAck(n.id, true);
        api.ackNotification(n.id, true).catch(() => {});
      }
      toast(`${unread.length} marked read`, { level: 'ok' });
    },
    detail: (t) => {
      const n = store.notifications().find((x) => x.id === t.dataset.id);
      if (!n) return;
      dialog({ title: n.subject, size: 'narrow',
        body: `<dl class="kv"><dt>Level</dt><dd>${pill(n.level, n.level === 'info' ? 'info' : n.level === 'warn' ? 'warn' : 'err')}</dd>
          <dt>Category</dt><dd>${esc(n.category)}</dd><dt>At</dt><dd>${esc(fmtDate(n.at))}</dd>
          <dt>Id</dt><dd class="mono">${esc(n.id)}</dd><dt>Read</dt><dd>${n.ack ? 'yes' : 'no'}</dd></dl>
          <p style="margin-top:1rem">${esc(n.description || '')}</p>`,
        foot: '<div class="btnrow"><button class="btn sec" data-close>Close</button></div>' });
    },
  });
  return () => {
    unsub();
    unsubN();
    unsubA();
    off();
    root.removeEventListener('change', onChange);
  };
}

