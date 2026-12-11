// pages/boot.js — #/Boot: boot device identity (SSD vs USB-protected), usage,
// wear-protection measures with overrides, config backup/export/import, boot params.
import * as api from '../api.js';
import * as store from '../store.js';
import { esc, fmtBytes, fmtDur, rel, fmtDate } from '../util.js';
import { icon, pill, wireActions, toast, busy, confirmDialog, optimisticToggle, usageRow, dialog, gaugeSvg } from '../ui.js';

export const title = () => 'Boot device';

/** Boot identity comes from state.system.boot (see README: contract proposal). */
const bootInfo = () => store.system()?.boot || null;

export function render() {
  const sy = store.system();
  if (!sy) return '<div class="card"><div class="card-body"><div class="sk" style="margin:1rem 0"></div></div></div>';
  const b = bootInfo();
  const usb = sy.mode === 'usb';
  return `<div class="grid" style="gap:1.4rem">
    <div class="card"><div class="card-head"><h2>${icon('usb')} Boot device</h2>
      ${usb ? `<span class="badge-usb">${icon('usb')} USB · wear-protected</span>` : `<span class="badge-ssd">${icon('hdd')} SSD / NVMe</span>`}
      <span class="sep"></span><span class="sub">install target — resolved from the device backing <code>/</code></span></div>
      <div class="card-body">
        <div class="grid c2">
          <dl class="kv">
            <dt>Model</dt><dd>${esc(b?.model || 'unknown — daemon has not reported the boot disk')}</dd>
            <dt>Device</dt><dd class="mono">${esc(b?.dev || '—')}${b?.id ? ` <span class="tag">${esc(b.id)}</span>` : ''}</dd>
            <dt>Transport</dt><dd>${esc(b?.transport || (usb ? 'usb' : 'nvme/sata'))}${b?.removable ? ' · removable' : ''}</dd>
            <dt>Capacity</dt><dd class="mono">${esc(fmtBytes(b?.size_b))}</dd>
            <dt>Mounted</dt><dd class="mono">${esc(b?.mount || '/')} at ${esc(fmtBytes(b?.used_b))} used${b?.parts ? ` · ${b.parts} partitions` : ''}</dd>
            <dt>Uptime</dt><dd>${esc(fmtDur(sy.uptime_s))} · kernel ${esc(sy.kernel || '—')}</dd>
            <dt>Mode</dt><dd><code>system.mode = ${esc(sy.mode)}</code> — ${usb
              ? 'never offered as array cache' : 'free space may serve as array cache'}</dd>
          </dl>
          <div>
            ${b ? `${gaugeSvg({ pct: Math.min(100, ((b.used_b || 0) / (b.size_b || 1)) * 100), size: 96, label: `${Math.round(((b.used_b || 0) / (b.size_b || 1)) * 100)}%`, sub: 'root fs' })}` : ''}
            ${b ? usageRow(b.used_b, b.size_b) : ''}
            <p class="tiny muted" style="margin-top:.8rem">${usb
              ? 'Ubunraid redirects wear-prone writes away from the stick and refuses boot-drive cache for every array.'
              : 'The install target may host a second partition used as array write cache (per-array toggle).'}</p>
          </div>
        </div>
      </div>
      <div class="card-foot"><span class="tiny muted">Detected once at first boot into <code>/etc/ubunraid/install-target.json</code>.</span>
        <span class="sep"></span><button class="btn sm sec" data-act="recheck">${icon('refresh')} Re-detect</button></div></div>

    <div class="card" id="measures"><div class="card-head"><h3>${icon('shield')} Wear-protection measures</h3>
      <span class="sep"></span><span class="sub">${usb ? 'active because the system boots from USB' : 'kept off while booted from SSD'}</span>
      <button class="btn sm sec" data-act="usb-mode">${icon('cog')} Mode policy</button></div>
      <div class="card-body" id="measure-list"></div></div>

    <div class="grid c2">
      <div class="card"><div class="card-head"><h3>${icon('save')} Configuration backup</h3></div>
        <div class="card-body"><p class="muted tiny">Export packs <code>/etc/ubunraid</code> (config, snapraid configs,
          SMB share stanzas, scheduler) — never keys, password hashes or disk content.</p>
          <div id="import-box"></div></div>
        <div class="card-foot"><button class="btn sm" data-act="export">${icon('download')} Export config (zip)</button>
          <button class="btn sm sec" data-act="import">${icon('upload')} Import config</button>
          <span class="sep"></span><button class="btn sm lnk" data-act="diagnostics">${icon('bug')} Diagnostics tar.gz</button></div></div>

      <div class="card"><div class="card-head"><h3>${icon('terminal')} Kernel command line</h3></div>
        <div class="card-body"><pre class="logbox">${esc(b?.params || '(boot parameters are not reported by this daemon version)')}</pre>
          <p class="tiny muted" style="margin-top:.6rem">Editing boot parameters is not exposed in v1 — use
          <code>/etc/default/grub</code> + <code>update-grub</code> on the shell.</p></div></div>
    </div>
  </div>`;
}

export function subnav() {
  const sy = store.system();
  return `<span class="chip">${sy?.mode === 'usb' ? 'USB mode' : 'SSD mode'}</span>
    <span class="chip">${esc(sy?.boot?.dev || 'boot dev unknown')}</span>
    <span class="sep"></span><a class="chip" href="#/Settings/usb">usb mode settings</a>
    <a class="chip" href="#/Tools/info">system info</a>`;
}

export function mount(ctx, root) {
  let usbSettings = null;
  const paintMeasures = () => {
    const host = root.querySelector('#measure-list');
    if (!host) return;
    const b = bootInfo();
    const measures = b?.measures || usbSettings?.measures || {};
    const known = [
      ['journald_volatile', 'Journal in RAM', 'systemd-journald Storage=volatile drop-in; journal survives nothing, the stick survives everything'],
      ['log_tmpfs', '/var/log on tmpfs', 'mount unit over /var/log; rsyslog/journald writes never hit the stick'],
      ['zram', 'zram swap', 'zram-tools compressed swap; swapfile creation on the stick is refused'],
      ['batched_state', 'Batched state writes', 'notifications + parity history flushed every 10 min or on op events only'],
      ['noatime', 'Root mounted noatime', 'drop-in removes atime updates on the install target'],
      ['skip_usb_smart', 'SMART polling off for USB', 'smartd ignores USB devices (SMART-over-USB noise)'],
    ];
    host.innerHTML = `<table class="tbl stack"><thead><tr><th>Measure</th><th>How</th><th class="c">State</th><th class="c">Override</th></tr></thead><tbody>${known
      .map(([k, label, how]) => {
        const m = measures[k];
        const on = typeof m === 'object' ? m.on : !!m;
        const detail = typeof m === 'object' && m.detail ? m.detail : how;
        return `<tr><td><b>${esc(label)}</b><div class="tiny muted">${esc(detail)}</div></td>
          <td class="tiny muted">${esc(how)}</td>
          <td class="c">${on ? pill('on', 'ok') : pill('off', 'mute')}</td>
          <td class="c"><label class="switch"><input type="checkbox" data-act="measure" data-k="${k}" ${on ? 'checked' : ''}>
            <span class="track"></span></label></td></tr>`;
      })
      .join('')}</tbody></table>
      ${store.isUsb() ? '<p class="tiny muted" style="margin-top:.8rem">Overrides are reversible: turning everything off restores stock Ubuntu behaviour (persistent journal on the stick).</p>' : ''}`;
  };

  api.getSettings('usb').then((s) => {
    usbSettings = s;
    paintMeasures();
  }).catch(() => paintMeasures());

  const unsub = store.on('state', () => {
    root.innerHTML = render();
    paintMeasures();
    wire();
  });

  const download = async (fn, name) => {
    try {
      const res = await fn();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`${name} downloaded`, { level: 'ok' });
    } catch (e) {
      toast(`Download failed: ${e.message}`, { level: 'err' });
    }
  };

  let off = null;
  function wire() {
    off?.();
    off = wireActions(root, {
      recheck: (t) => busy(t, async () => {
        await store.forceRefresh();
        toast('Boot device re-read from /sys', { level: 'ok' });
      }),
      'usb-mode': () => dialog({
        title: 'Boot mode policy',
        size: 'narrow',
        body: `<p class="muted">Mode is auto-detected (removable + usb transport → <code>usb</code>). You can force one;
          “auto” follows the hardware again.</p>
          <div class="seg" data-k="mode" style="margin:.8rem 0">${['auto', 'usb', 'ssd'].map((m) => `<button type="button" data-v="${m}" class="${(usbSettings?.mode || 'auto') === m ? 'on' : ''}">${m}</button>`).join('')}</div>
          ${store.isUsb() ? '<div class="hint-box">Switching a live USB system to “ssd” re-enables the persistent journal on the stick — only do that if the stick is genuinely replaceable.</div>' : ''}`,
        okLabel: 'Apply',
        onMount: (d) => {
          d.body.addEventListener('click', (e) => {
            const b = e.target.closest('.seg button');
            if (b) d.body.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
          });
        },
        onOk: async (d) => {
          const mode = d.body.querySelector('.seg button.on')?.dataset.v || 'auto';
          await api.putSettings('usb', { ...(usbSettings || {}), mode });
          usbSettings = { ...usbSettings, mode };
          toast(`Boot mode policy set to ${mode}`, { level: 'ok' });
          return true;
        },
      }),
      measure: (t, ev) => {
        const k = t.dataset.k;
        const next = t.checked;
        optimisticToggle({
          el: t,
          label: `Wear measure ${k}`,
          apply: async () => {
            const measures = { ...(usbSettings?.measures || {}), [k]: next };
            await api.putSettings('usb', { ...(usbSettings || {}), measures });
            usbSettings = { ...usbSettings, measures };
            store.patchSnapshot((s) => {
              if (s.system?.boot?.measures?.[k]) s.system.boot.measures[k].on = next;
            });
          },
          revert: () => {
            t.checked = !next;
          },
        });
        ev?.stopPropagation?.();
      },
      export: (t) => busy(t, () => download(api.exportBackup, `ubunraid-config-${new Date().toISOString().slice(0, 10)}.zip`)),
      diagnostics: (t) => busy(t, () => download(() => api.exportBackup(), 'ubunraid-diagnostics.gz')),
      import: () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zip,application/zip';
        input.onchange = async () => {
          const f = input.files?.[0];
          if (!f) return;
          const ok = await confirmDialog({ title: 'Import configuration?',
            message: `Replace the current configuration with ${f.name}?`,
            detail: 'Arrays are re-described from the archive; disks and data are untouched. The service reloads SMB and scheduler units.' });
          if (!ok) return;
          try {
            await api.importBackup(f);
            toast('Configuration imported', { level: 'ok' });
            await store.forceRefresh();
          } catch (e) {
            toast(`Import failed: ${e.message}`, { level: 'err' });
          }
        };
        input.click();
      },
    });
  }
  wire();

  return () => {
    unsub();
    off?.();
  };
}

