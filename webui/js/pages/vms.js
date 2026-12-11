// pages/vms.js — #/VMs: honest capability page. libvirt install job, domains when
// present, add-VM form disabled with roadmap note (M3 per API.md 501).
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes } from '../util.js';
import { icon, pill, Table, wireActions, toast, busy, confirmDialog, dialog } from '../ui.js';

export const title = () => 'VMs';

let domains = null;
let info = null;

export function render() {
  const svc = store.services().vm || {};
  const installed = svc.installed || info?.installed;
  return `<div class="grid" style="gap:1.4rem">
    <div class="card"><div class="card-head"><h2>${icon('vm')} Virtual machines</h2>
      ${installed ? pill('libvirt installed', 'ok') : pill('not installed', 'mute')}
      <span class="sep"></span>
      <span class="sub">${info?.libvirt_version ? `libvirt ${esc(info.libvirt_version)} · qemu ${esc(info.qemu_version || '?')}` : 'libvirt + qemu from the Ubuntu archive'}</span>
      ${installed ? `<button class="btn sm" data-act="add-vm" disabled>${icon('plus')} Add VM</button>`
        : `<button class="btn sm" data-act="install-vm">${icon('download')} Install libvirt</button>`}</div>
      <div class="card-body tight">${installed
        ? '<div id="tbl-domains"></div>'
        : emptyInstall()}</div>
      <div class="card-foot"><span class="tiny muted">Ubunraid does not ship a QEMU fork: guests are stock qemu/kvm
        managed by libvirt. Networking uses bridge <code>br0</code> (Settings → VM Manager).</span>
        <span class="sep"></span><a class="btn sm lnk" href="#/Settings/vm">VM Manager settings</a></div></div>
    <div class="card"><div class="card-head"><h3>Roadmap</h3></div>
      <div class="card-body"><div class="grid c2">
        <div><h4>v1 (now)</h4><ul class="tiny">
          <li>Capability truth: what is installed, what is not</li>
          <li>apt job that installs libvirt-daemon-system + qemu</li>
          <li>Domain list with start / shutdown / stop when domains exist</li></ul></div>
        <div><h4>M3</h4><ul class="tiny">
          <li>Create-VM form (XML-lite → <code>POST /api/vm/domains</code>, 501 today)</li>
          <li>VNC/noVNC console, GPU passthrough, CPU pinning UI</li>
          <li>qcow2 image management on a chosen array</li></ul></div>
      </div></div></div>
  </div>`;
}

function emptyInstall() {
  return `<div class="empty cta">${icon('vm', 'big-ico')}
    <h3>No hypervisor installed</h3>
    <p>Installing adds <code>libvirt-daemon-system</code> and <code>qemu-system-x86</code> from Ubuntu's own
    archive and enables <code>libvirtd</code>. Nothing is downloaded from third-party repositories.</p>
    <div class="row" style="justify-content:center"><button class="btn" data-act="install-vm">${icon('download')} Install libvirt + qemu</button></div>
    <div id="vm-install-progress" style="width:min(46rem,90vw)"></div></div>`;
}

export function subnav() {
  const svc = store.services().vm || {};
  return `<span class="chip">${svc.installed ? `${svc.domains || 0} domains` : 'libvirt not installed'}</span>
    <span class="sep"></span><a class="chip" href="#/Settings/vm">VM Manager</a>
    <a class="chip" href="#/Tools/vmlogs">VM logs</a>`;
}

export function mount(ctx, root) {
  let table = null;
  let cancelled = false;
  const load = async () => {
    try {
      const d = await api.vmDomains();
      if (cancelled) return;
      info = d;
      domains = d?.domains || [];
      if (d?.installed) {
        root.innerHTML = render();
        paint();
      }
    } catch (e) {
      if (!e.isUnavailable) toast(`VM service: ${e.message}`, { level: 'err' });
    }
  };
  const paint = () => {
    const host = root.querySelector('#tbl-domains');
    if (!host) return;
    if (!domains || !domains.length) {
      host.innerHTML = `<div class="empty">${icon('vm', 'big-ico')}<h3>No domains defined</h3>
        <p>libvirt is ready. Guest creation is scheduled for M3 — until then define guests with
        <code>virt-install</code> on the shell and they will show up here.</p></div>`;
      return;
    }
    if (!table) {
      table = new Table({ host, id: 'vm-domains', rows: domains, empty: 'no domains', rowId: (d) => d.name,
        columns: [
          { k: 'name', l: 'Domain', html: (d) => `<span class="name">${esc(d.name)}</span>` },
          { k: 'state', l: 'State', c: true, html: (d) => pill(d.state, d.state === 'running' ? 'ok' : 'mute') },
          { k: 'mem', l: 'Memory', num: true, html: (d) => fmtBytes(d.mem_b) },
          { k: 'vcpu', l: 'vCPU', num: true },
          { k: 'acts', l: '', c: true, sortable: false, html: (d) => `<div class="acts">
            ${d.state === 'running'
              ? `<button class="btn sm lnk" data-act="d-shutdown" data-name="${esc(d.name)}">${icon('power')} shutdown</button>
                 <button class="btn sm lnk" data-act="d-stop" data-name="${esc(d.name)}">${icon('stop')}</button>`
              : `<button class="btn sm lnk" data-act="d-start" data-name="${esc(d.name)}">${icon('play')}</button>`}</div>` },
        ] });
    }
    table.update(domains);
  };
  paint();
  load();

  const jobUnsub = store.on('job', (j) => {
    const box = root.querySelector('#vm-install-progress');
    if (box && j.id === 'apt-libvirt') {
      box.innerHTML = `<div class="pbar"><i style="width:${j.pct}%"></i></div><p class="tiny muted">${esc(j.label)} — ${esc(j.step)}</p>`;
    }
    if (j.pct >= 100 && j.id === 'apt-libvirt') setTimeout(() => {
      root.innerHTML = render();
      paint();
      load();
    }, 300);
  });

  const off = wireActions(root, {
    'install-vm': async (t) => {
      const ok = await confirmDialog({ title: 'Install libvirt + qemu?', message: 'About 250 MB of Ubuntu packages.',
        detail: 'Adds libvirtd, enables the default NAT network and the br0 bridge hook. No third-party repos.',
        confirmLabel: 'Install', danger: false });
      if (!ok) return;
      await busy(t, async () => {
        await api.vmInstall();
        toast('apt install started', { level: 'info' });
      });
    },
    'add-vm': () => dialog({ title: 'Add VM — M3', size: 'narrow',
      body: `<p>The create-VM form is not wired yet: <code>POST /api/vm/domains</code> answers
        <code>501 not_implemented</code> in v1 by design.</p>
        <p class="muted">Until M3: define guests with <code>virt-install</code> (they appear in this list), or use
        images from a share.</p>`,
      foot: '<div class="btnrow"><button class="btn sec" data-close>Close</button></div>' }),
    'd-start': (t) => busy(t, async () => {
      await api.vmDomainAction(t.dataset.name, 'start');
      toast(`Domain ${t.dataset.name} started`, { level: 'ok' });
      load();
    }),
    'd-shutdown': (t) => busy(t, async () => {
      await api.vmDomainAction(t.dataset.name, 'shutdown');
      toast(`Domain ${t.dataset.name} asked to shut down`, { level: 'info' });
      load();
    }),
    'd-stop': (t) => busy(t, async () => {
      await api.vmDomainAction(t.dataset.name, 'stop');
      toast(`Domain ${t.dataset.name} stopped`, { level: 'warn' });
      load();
    }),
  });
  return () => {
    cancelled = true;
    jobUnsub();
    off();
  };
}

