// pages/docker.js — #/Docker: containers table, logs, add form, app templates,
// and the honest "not installed → install via apt job" path.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, fmtDur, rel } from '../util.js';
import { icon, pill, Table, wireActions, dialog, confirmDialog, toast, busy, formHtml, readForm, wireForm, registerSearchProvider } from '../ui.js';

export const title = () => 'Docker';

let containers = [];
let summary = null;
let apps = [];
let failed = null;

export function render() {
  const svc = store.services().docker || {};
  if (svc.installed === false) return notInstalled();
  return `<div class="grid" style="gap:1.4rem">
    <div class="card"><div class="card-head"><h2>${icon('docker')} Docker</h2>
      ${svc.running ? pill('running', 'ok') : pill('stopped', 'warn')}
      <span class="sep"></span>
      <span class="sub" id="docker-sub">${svc.containers || 0} container(s) · ${svc.running_containers || 0} running</span>
      <button class="btn sm" data-act="add-container">${icon('plus')} Add Container</button>
      <button class="btn sm sec" data-act="show-apps">${icon('apps')} App templates</button></div>
      <div class="card-body tight"><div id="tbl-containers"></div></div>
      <div class="card-foot"><span class="tiny muted" id="docker-sum"></span>
        <span class="sep"></span>
        <a class="btn sm lnk" href="#/Settings/docker">Docker settings</a></div></div>
    <div class="card"><div class="card-head"><h3>${icon('apps')} App templates</h3>
      <span class="sep"></span><span class="sub">local template list — no Community App Store in v1</span></div>
      <div class="card-body"><div class="icon-pick" id="app-list"></div></div></div>
  </div>`;
}

function notInstalled() {
  return `<div class="card"><div class="card-head"><h2>${icon('docker')} Docker</h2></div>
    <div class="empty cta">${icon('docker', 'big-ico')}
      <h3>Docker is not installed</h3>
      <p>Ubunraid installs the stock <code>docker.io</code> package from Ubuntu — no engine fork, no
      DockerCE repository. Containers then appear here with start/stop/logs and a compose directory.</p>
      <div class="row" style="justify-content:center">
        <button class="btn" data-act="install-docker">${icon('download')} Install Docker (apt)</button>
        <a class="btn sec" href="#/Settings/docker">Settings</a></div>
      <div id="install-progress" style="width:min(46rem,90vw)"></div>
    </div></div>`;
}

export function subnav() {
  const svc = store.services().docker || {};
  return `<span class="chip">${svc.installed ? `${svc.containers || 0} containers` : 'not installed'}</span>
    <span class="chip">${summary?.version ? `engine ${esc(summary.version)}` : 'engine —'}</span>
    <span class="chip">${summary?.compose_dirs?.length ? `compose: ${summary.compose_dirs.join(', ')}` : 'no compose dirs'}</span>
    <span class="sep"></span><a class="chip" href="#/Settings/docker">Docker settings</a>`;
}

export function mount(ctx, root) {
  let table = null;
  let cancelled = false;

  const renderAll = () => {
    const host = root.querySelector('#tbl-containers');
    if (host && !table) {
      table = new Table({ host, id: 'docker', rows: containers, empty: 'No containers yet — add one or install from a template.',
        rowId: (c) => c.id,
        expand: (c) => containerDetails(c),
        columns: [
          { k: 'name', l: 'Container', html: (c) => `<div class="row" style="gap:.5rem">
              <button class="btn sm lnk" data-act="expand" title="Details">${icon('chevron-right')}</button>
              ${icon('docker')}<span class="name">${esc(c.name)}</span></div>
            <div class="dev">${esc(c.project ? `compose: ${c.project}` : c.author || '')}</div>` },
          { k: 'status', l: 'Status', c: true, html: (c) => (c.state === 'running' ? pill('running', 'ok') : pill(c.status, c.state === 'exited' ? 'mute' : 'warn')) },
          { k: 'stats', l: 'CPU / RAM', num: true, html: (c) => `${(c.stats?.cpu ?? 0).toFixed(1)} %<div class="tiny muted">${esc(fmtBytes(c.stats?.mem_used_b))} / ${esc(fmtBytes(c.stats?.mem_limit_b || 0))}</div>`,
            sortVal: (c) => c.stats?.cpu || 0 },
          { k: 'repo', l: 'Repository', html: (c) => `<span class="dev">${esc(c.repo)}</span>${c.webui ? `<div><a class="tiny" href="${esc(c.webui)}" target="_blank" rel="noreferrer">web UI ${icon('external')}</a></div>` : ''}` },
          { k: 'ports', l: 'Ports', html: (c) => (c.port_mappings || []).map((p) => `<span class="tag">${esc(p.host)}→${esc(p.container)}/${esc(p.protocol)}</span>`).join(' ') || '<span class="muted tiny">none</span>' },
          { k: 'uptime', l: 'Uptime', num: true, html: (c) => (c.state === 'running' ? fmtDur(c.uptime_s) : `<span class="muted">${esc(rel(c.created))}</span>`), sortVal: (c) => c.uptime_s || 0 },
          { k: 'acts', l: 'Manage', c: true, sortable: false, html: (c) => `<div class="acts">
            ${c.state === 'running'
              ? `<button class="btn sm lnk" data-act="c-stop" data-id="${esc(c.id)}" title="Stop">${icon('stop')}</button>
                 <button class="btn sm lnk" data-act="c-restart" data-id="${esc(c.id)}" title="Restart">${icon('refresh')}</button>`
              : `<button class="btn sm lnk" data-act="c-start" data-id="${esc(c.id)}" title="Start">${icon('play')}</button>`}
            <button class="btn sm lnk" data-act="c-logs" data-id="${esc(c.id)}" title="Logs">${icon('doc')}</button>
            <button class="btn sm lnk" data-act="c-remove" data-id="${esc(c.id)}" title="Remove">${icon('trash')}</button></div>` },
        ] });
    }
    table?.update(containers);
    const sub = root.querySelector('#docker-sub');
    if (sub) sub.textContent = `${containers.length} container(s) · ${containers.filter((c) => c.state === 'running').length} running`;
    const sum = root.querySelector('#docker-sum');
    if (sum && summary) sum.textContent = `engine ${summary.version} · driver ${summary.driver} · image store ${fmtBytes(summary.disk_image_size_b)} at ${summary.disk_image_path} · ${fmtBytes(summary.disk_free_b)} free`;
    const appList = root.querySelector('#app-list');
    if (appList) appList.innerHTML = apps.length
      ? apps.map((a) => `<div class="app-card"><span class="app-logo">${icon('apps')}</span>
          <span><b>${esc(a.app)}</b><div class="tiny muted">${esc(a.overview)}</div>
            <div class="dev">${esc(a.image)}</div></span>
          <span class="ap">${a.installed ? pill('installed', 'ok') : `<button class="btn sm" data-act="use-app" data-name="${esc(a.name)}">${icon('plus')} Add</button>`}</span></div>`)
          .join('')
      : '<p class="muted tiny">No templates bundled. Use “Add Container” for a manual run, or drop compose files in a compose directory.</p>';
  };

  const load = async () => {
    try {
      const [c, s] = await Promise.all([api.dockerContainers(), api.dockerSummary()]);
      if (cancelled) return;
      containers = c || [];
      summary = s;
      failed = null;
      renderAll();
    } catch (e) {
      if (cancelled) return;
      if (e.isUnavailable) {
        containers = [];
        summary = null;
        root.innerHTML = notInstalled();
      } else {
        failed = e;
        toast(`Docker is not answering: ${e.message}`, { level: 'err' });
      }
    }
    try {
      const a = await api.dockerApps();
      if (!cancelled) {
        apps = a || [];
        renderAll();
      }
    } catch {
      apps = [];
    }
  };
  load();

  const jobUnsub = store.on('job', (j) => {
    const box = root.querySelector('#install-progress');
    if (box && /^apt-/.test(j.id)) {
      box.innerHTML = `<div class="pbar"><i style="width:${j.pct}%"></i></div>
        <p class="tiny muted">${esc(j.label)} — ${esc(j.step)} (${j.pct}%)</p>`;
    }
    if (j.pct >= 100 && /^apt-docker/.test(j.id)) setTimeout(load, 400);
  });
  const stateUnsub = store.on('state', () => {
    const svc = store.services().docker || {};
    if (svc.installed && !containers.length && !failed) load();
  });

  const searchUnsub = registerSearchProvider((q) =>
    containers.filter((c) => (c.name + ' ' + c.repo).toLowerCase().includes(q)).map((c) => ({ page: 'Docker', label: `${c.name} (container)`, href: '#/Docker', grp: 'Docker' })));

  const off = wireActions(root, {
    'install-docker': (t) => busy(t, async () => {
      await api.dockerInstall();
      toast('apt install docker.io started — watch the progress bar', { level: 'info' });
    }),
    'add-container': () => containerDialog(),
    'show-apps': () => root.querySelector('#app-list')?.scrollIntoView({ behavior: 'smooth' }),
    'use-app': (t) => {
      const a = apps.find((x) => x.name === t.dataset.name);
      containerDialog(a ? { image: a.image, name: a.name, webui: '', project: '' } : null);
    },
    'c-start': (t) => busy(t, async () => {
      await api.dockerContainerAction(t.dataset.id, 'start');
      await load();
    }),
    'c-stop': (t) => busy(t, async () => {
      await api.dockerContainerAction(t.dataset.id, 'stop');
      await load();
    }),
    'c-restart': (t) => busy(t, async () => {
      await api.dockerContainerAction(t.dataset.id, 'restart');
      toast('Container restarted', { level: 'ok' });
      await load();
    }),
    'c-remove': async (t) => {
      const ok = await confirmDialog({ title: 'Remove this container?', message: 'The image and its volumes stay on disk.',
        detail: 'You can re-create the container from the template or the add form afterwards.' });
      if (!ok) return;
      await busy(t, async () => {
        await api.dockerContainerAction(t.dataset.id, 'remove');
        await load();
        toast('Container removed', { level: 'warn' });
      });
    },
    'c-logs': async (t) => {
      const d = dialog({ title: `Logs — ${t.dataset.id}`, size: 'wide',
        body: '<pre class="logbox" id="clog">Loading…</pre>',
        foot: `<div class="btnrow"><button class="btn sec" data-act="clog-refresh">${icon('refresh')} Refresh</button>
          <button class="btn sec" data-close>Close</button></div>` });
      const show = async () => {
        try {
          const r = await api.dockerLogs(t.dataset.id, 200);
          d.body.querySelector('#clog').textContent = (r?.lines || []).join('\n') || '(no output)';
        } catch (e) {
          d.body.querySelector('#clog').textContent = `logs unavailable: ${e.message}`;
        }
      };
      wireActions(d.el, { 'clog-refresh': show });
      show();
    },
  });

  return () => {
    cancelled = true;
    jobUnsub();
    stateUnsub();
    searchUnsub();
    off();
  };
}

function containerDetails(c) {
  return `<div class="grid c2">
    <dl class="kv"><dt>Image</dt><dd class="mono">${esc(c.repo)}</dd>
      <dt>Restart</dt><dd>${esc(c.restart_policy || '—')}</dd>
      <dt>Created</dt><dd>${esc(rel(c.created))}</dd>
      <dt>Net rx / tx</dt><dd class="mono">${esc(fmtBytes(c.stats?.net_rx_b))} / ${esc(fmtBytes(c.stats?.net_tx_b))}</dd>
      <dt>Block r / w</dt><dd class="mono">${esc(fmtBytes(c.stats?.block_read_b))} / ${esc(fmtBytes(c.stats?.block_write_b))}</dd></dl>
    <div><h4>volumes</h4><ul class="tiny mono">${(c.volumes || []).map((v) => `<li>${esc(v.host)} → ${esc(v.container)} (${esc(v.mode)})</li>`).join('') || '<li class="muted">none</li>'}</ul>
      <h4>environment</h4><ul class="tiny mono">${(c.env || []).map((e) => `<li>${esc(e)}</li>`).join('') || '<li class="muted">none</li>'}</ul></div>
  </div>`;
}

export function containerDialog(preset) {
  const fields = [
    { k: 'name', l: 'Container name', t: 'text', ph: 'my-app' },
    { k: 'image', l: 'Image', t: 'text', ph: 'jellyfin/jellyfin:latest' },
    { k: 'ports', l: 'Port mappings', t: 'textarea', rows: 3, mono: true, ph: '8080:80/tcp\n192.168.4.50:9000:9000/tcp', hint: 'host:container/proto, one per line' },
    { k: 'volumes', l: 'Volume mappings', t: 'textarea', rows: 3, mono: true, ph: '/mnt/array1/media:/srv:ro', hint: 'host:container[:ro], one per line' },
    { k: 'env', l: 'Environment', t: 'textarea', rows: 3, mono: true, ph: 'TZ=Europe/Amsterdam', hint: 'VAR=value, one per line' },
    { k: 'restart', l: 'Restart policy', t: 'select', opts: ['unless-stopped', 'always', 'on-failure', 'no'] },
    { k: 'project', l: 'Compose project', t: 'text', ph: 'optional' },
    { k: 'webui', l: 'Web UI URL', t: 'url', ph: 'http://<host>:<port>' },
  ];
  dialog({ title: 'Add Container', size: 'wide', body: formHtml(fields, preset || { restart: 'unless-stopped' }),
    okLabel: 'Create container', onMount: (d) => wireForm(d.body),
    onOk: async (d) => {
      const v = readForm(d.body, fields);
      if (!v.image) throw new Error('Image is required');
      if (!v.name) throw new Error('Container name is required');
      await api.createContainer(v);
      toast(`Container ${v.name} created`, { level: 'ok' });
      return true;
    } });
}
