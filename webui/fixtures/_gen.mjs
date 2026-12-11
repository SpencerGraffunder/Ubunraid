// fixtures/_gen.mjs — regenerates every mock JSON file in fixtures/.
//   node fixtures/_gen.mjs
// Shapes follow docs/API.md contract v1 exactly ({DISK}, {DEV}, {N}).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = dirname(fileURLToPath(import.meta.url));
const TB = 1e12;
const GB = 1e9;
const now = Date.parse('2026-12-10T18:41:07Z');
const ago = (s) => new Date(now - s * 1000).toISOString();

const disk = (o) => ({
  id: o.id,
  dev: o.dev,
  transport: o.transport || 'sata',
  removable: o.removable ?? false,
  rotational: o.rotational ?? true,
  size_b: o.size_b,
  model: o.model,
  serial: o.serial,
  vendor: o.vendor || 'ATA',
  fw: o.fw || '01.01A01',
  temp_c: o.temp_c ?? 34,
  smart: o.smart || 'PASSED',
  fs: o.fs ?? 'ext4',
  mounted_on: o.mounted_on ?? null,
  used_b: o.used_b ?? 0,
  free_b: o.free_b ?? Math.max(0, o.size_b - (o.used_b ?? 0)),
  flags: o.flags || [],
  spin: o.spin || 'active',
});

/* ---------------------------------------------------------------- disks */
const P1 = disk({
  id: 'ata-WDC_WD80EFAX-68LHPN0_WN1XXXXX', dev: '/dev/sda', size_b: 8 * TB, model: 'WDC WD80EFAX-68LHPN0',
  serial: 'WN1XXXXX', temp_c: 38, used_b: 7.55 * TB, free_b: 0.4 * TB,
  mounted_on: '/mnt/.ubunraid/array1/parity', flags: ['member_of:array1'],
});
const D11 = disk({
  id: 'ata-SEAGATE_ST8000NM000A-2EJ100_ZC30AAAA', dev: '/dev/sdb', size_b: 8 * TB, model: 'SEAGATE ST8000NM000A-2EJ100',
  serial: 'ZC30AAAA', vendor: 'SEAGATE', fw: 'RE04', temp_c: 36, used_b: 3.4 * TB, free_b: 4.6 * TB,
  mounted_on: '/mnt/.ubunraid/array1/disk1', flags: ['member_of:array1'],
});
const C1 = disk({
  id: 'nvme-SAMSUNG_MZVL21T0HDLU-00B07_S6D1NA0X123456', dev: '/dev/nvme1n1', size_b: 1 * TB, model: 'SAMSUNG MZVL21T0HDLU',
  serial: 'S6D1NA0X123456', transport: 'nvme', rotational: false, temp_c: 41, fs: 'ext4',
  used_b: 120 * GB, free_b: 0.88 * TB, mounted_on: '/mnt/.ubunraid/array1/cache1', flags: ['member_of:array1'],
});
const P21 = disk({
  id: 'ata-WDC_WU180HCG-68TY9T0_W9PMYYYY', dev: '/dev/sdc', size_b: 16 * TB, model: 'WDC WU180HCG-68TY9T0',
  serial: 'W9PMYYYY', temp_c: 40, used_b: 15.1 * TB, free_b: 0.8 * TB, fw: '83.00A83',
  mounted_on: '/mnt/.ubunraid/array2/parity', flags: ['member_of:array2'],
});
const P22 = disk({
  id: 'ata-WDC_WU180HCG-68TY9T0_W9PMZZZZ', dev: '/dev/sdd', size_b: 16 * TB, model: 'WDC WU180HCG-68TY9T0',
  serial: 'W9PMZZZZ', temp_c: 39, used_b: 15.1 * TB, free_b: 0.8 * TB, fw: '83.00A83',
  mounted_on: '/mnt/.ubunraid/array2/parity2', flags: ['member_of:array2'],
});
const mkData = (id, dev, size, model, serial, slot, used, temp, extra = {}) =>
  disk({
    id, dev, size_b: size, model, serial, temp_c: temp, used_b: used, free_b: size - used,
    fs: 'xfs', mounted_on: `/mnt/.ubunraid/array2/disk${slot}`, flags: ['member_of:array2'], ...extra,
  });
const D21 = mkData('ata-TOSHIBA_MG08ACA16TE_23G4S00GFS', '/dev/sde', 16 * TB, 'TOSHIBA MG08ACA16TE', '23G4S00GFS', 1, 6.4 * TB, 37, { vendor: 'TOSHIBA', fw: 'AGGA0A06' });
const D22 = mkData('ata-TOSHIBA_MG08ACA16TE_23G4S00H1A', '/dev/sdf', 16 * TB, 'TOSHIBA MG08ACA16TE', '23G4S00H1A', 2, 7.1 * TB, 38, { vendor: 'TOSHIBA', fw: 'AGGA0A06' });
const D23 = mkData('ata-WDC_WUH722016BLE604_V7J0ABCD', '/dev/sdg', 16 * TB, 'WDC WUH722016BLE604', 'V7J0ABCD', 3, 8.9 * TB, 42);
const D24 = mkData('ata-WDC_WUH722016BLE604_V7J0DCBA', '/dev/sdh', 16 * TB, 'WDC WUH722016BLE604', 'V7J0DCBA', 4, 9.4 * TB, 44, { flags: ['member_of:array2', 'spinning'], temp_c: 44 });
const C2 = disk({
  id: 'ata-INTEL_SSDSC2KG019T8_PHBY831000RN019D', dev: '/dev/sdi', size_b: 1.92 * TB, model: 'INTEL SSDSC2KG019T8',
  serial: 'PHBY831000RN019D', vendor: 'INTEL', rotational: false, temp_c: 33, fs: 'xfs', used_b: 0.41 * TB,
  free_b: 1.5 * TB, mounted_on: '/mnt/.ubunraid/array2/cache1', flags: ['member_of:array2'],
});

/* ---------------------------------------------------------------- free pool */
const dev = (id, o) => ({ id, dev: o.dev, transport: o.transport || 'sata', removable: o.removable ?? false,
  rotational: o.rotational ?? true, size_b: o.size_b, model: o.model, serial: o.serial, fs: o.fs ?? null, flags: o.flags || [] });
const FREE = [
  dev('ata-WDC_WUH722018BLE604_V8J1ZZZZ', { dev: '/dev/sdj', size_b: 18 * TB, model: 'WDC WUH722018BLE604', serial: 'V8J1ZZZZ' }),
  dev('ata-WDC_WUH722018BLE604_V8J1WWWW', { dev: '/dev/sdk', size_b: 18 * TB, model: 'WDC WUH722018BLE604', serial: 'V8J1WWWW' }),
  dev('ata-SEAGATE_ST12000NM0008-2J4101_ZZZ4AAAA', { dev: '/dev/sdl', size_b: 12 * TB, model: 'SEAGATE ST12000NM0008-2J4101', serial: 'ZZZ4AAAA', fs: 'ntfs', flags: ['foreign_fs'] }),
  dev('nvme-CT2000P3SSD8_2312E0A1B2C3', { dev: '/dev/nvme2n1', size_b: 2 * TB, model: 'CT2000P3SSD8', serial: '2312E0A1B2C3', transport: 'nvme', rotational: false }),
  dev('usb-JMICLK_Mass_Storage_1234567890ABCDEF', { dev: '/dev/sdm', size_b: 4 * TB, model: 'JMCLk Mass Storage', serial: '1234567890ABCDEF', transport: 'usb', removable: true }),
  dev('ata-SAMSUNG_HD103SJ_S218J1GKZ03119', { dev: '/dev/sdn', size_b: 1 * TB, model: 'SAMSUNG HD103SJ', serial: 'S218J1GKZ03119', fs: 'ext4', flags: ['spinstopped'] }),
];

/* ---------------------------------------------------------------- notifications */
const NOTIFS = [
  { id: 'n-101', at: ago(320), level: 'error', category: 'parity', subject: 'array1: parity errors found',
    description: 'Parity-Check reported 2 mismatches at 37.4% (snapraid exit 1). Run Parity-Sync with write corrections after replacing disk 2.', ack: false },
  { id: 'n-102', at: ago(5400), level: 'alert', category: 'disk', subject: 'array1 disk 2 missing',
    description: 'Device ata-WDC_WD140EDFZ-11A0VA0_V9K2XXXX is not present; disk 2 is emulated. Data is recoverable from parity.', ack: false },
  { id: 'n-103', at: ago(9100), level: 'warn', category: 'disk', subject: 'array2 disk 4 temperature 44 °C',
    description: 'Above warning threshold (40 °C). Check airflow in bay 4.', ack: false },
  { id: 'n-104', at: ago(43000), level: 'info', category: 'mover', subject: 'array1 mover finished',
    description: 'Moved 412 files (76.5 GB) from cache to array in 0:04:12.', ack: true },
  { id: 'n-105', at: ago(86000), level: 'info', category: 'update', subject: 'Ubunraid 0.2.0 is available',
    description: 'Current version 0.1.0. Update channel: stable.', ack: true },
  { id: 'n-106', at: ago(260000), level: 'warn', category: 'system', subject: 'NTP sync lost for 12 minutes',
    description: 'Server resumed; clock stepped by 4.2 s.', ack: true },
];

/* ---------------------------------------------------------------- arrays */
const array1 = {
  name: 'array1', state: 'degraded', need_sync: true, fs: 'ext4',
  sizes: { total_b: 8 * TB, used_b: 3.4 * TB, free_b: 4.6 * TB },
  parity: [
    { slot: 'parity', disk: P1 },
    { slot: 'parity2', disk: null },
  ],
  disks: [
    { slot: 1, disk: D11, emulated: false },
    { slot: 2, disk: null, emulated: true },
  ],
  cache: {
    mode: 'devices', devices: [C1],
    bootfree: { enabled: false, offered: true, size_b: 0, used_b: 0 },
    used_b: 120 * GB, free_b: 0.88 * TB,
  },
  op: { action: 'check', pct: 37.4, mbps: 148.6, eta_s: 13210, errors: 2, repaired: 0, dry: false,
    started: '2026-12-10T12:41:07Z', run_id: 'r-9f2c1' },
  last_op: { action: 'sync', result: 'ok', duration_s: 8120, at: ago(4 * 86400), errors: 0 },
  mover: { schedule: 'daily', days: [0, 1, 2, 3, 4, 5, 6], agedays: 7,
    last: { at: ago(43000), moved_files: 412, moved_b: 76.5 * GB, result: 'ok' } },
  history: [
    { at: ago(4 * 86400), action: 'sync', result: 'ok', duration_s: 8120, errors: 0 },
    { at: ago(11 * 86400), action: 'check', result: 'error', duration_s: 7310, errors: 3 },
    { at: ago(18 * 86400), action: 'scrub', result: 'ok', duration_s: 9210, errors: 0 },
    { at: ago(32 * 86400), action: 'sync', result: 'ok', duration_s: 7980, errors: 0 },
  ],
};
const array2 = {
  name: 'array2', state: 'started', need_sync: false, fs: 'xfs',
  sizes: { total_b: 64 * TB, used_b: 31.8 * TB, free_b: 32.2 * TB },
  parity: [
    { slot: 'parity', disk: P21 },
    { slot: 'parity2', disk: P22 },
  ],
  disks: [
    { slot: 1, disk: D21, emulated: false },
    { slot: 2, disk: D22, emulated: false },
    { slot: 3, disk: D23, emulated: false },
    { slot: 4, disk: D24, emulated: false },
  ],
  cache: {
    mode: 'devices+bootfree', devices: [C2],
    bootfree: { enabled: true, offered: true, size_b: 0.48 * TB, used_b: 0.19 * TB },
    used_b: 0.6 * TB, free_b: 1.9 * TB,
  },
  op: { action: 'idle', pct: 0, mbps: 0, eta_s: 0, errors: 0, repaired: 0, dry: false, started: null, run_id: null },
  last_op: { action: 'check', result: 'ok', duration_s: 41210, at: ago(9 * 86400), errors: 0 },
  mover: { schedule: 'weekly', days: [0], agedays: 14, last: { at: ago(3 * 86400), moved_files: 88, moved_b: 12.4 * GB, result: 'ok' } },
  history: [
    { at: ago(9 * 86400), action: 'check', result: 'ok', duration_s: 41210, errors: 0 },
    { at: ago(23 * 86400), action: 'sync', result: 'ok', duration_s: 30110, errors: 0 },
    { at: ago(37 * 86400), action: 'check', result: 'ok', duration_s: 40980, errors: 0 },
  ],
};

/* ---------------------------------------------------------------- shares */
const shares = [
  { name: 'media', array: 'array1', used_b: 1.9 * TB, comments: 'Movies and TV — Plex library', export: 'enabled', security: 'public', cache: 'prefer', alerting: false },
  { name: 'photos', array: 'array1', used_b: 0.9 * TB, comments: 'Immich originals', export: 'enabled', security: 'secure', cache: 'only', alerting: false },
  { name: 'backup', array: 'array1', used_b: 0.6 * TB, comments: 'Restic repos — no network export', export: 'disabled', security: 'private', cache: 'disable', alerting: false },
  { name: 'videos', array: 'array2', used_b: 11.2 * TB, comments: '', export: 'auto', security: 'public', cache: 'prefer', alerting: false },
  { name: 'iso', array: 'array2', used_b: 0.4 * TB, comments: 'Installer images', export: 'enabled', security: 'secure', cache: 'only', alerting: false },
  { name: 'www', array: 'array2', used_b: 0.02 * TB, comments: 'nginx web root', export: 'enabled', security: 'private', cache: 'avoid', alerting: false },
  { name: 'vm-disk', array: 'array2', used_b: 18.4 * TB, comments: 'VM qcow2 images — nearly full', export: 'disabled', security: 'private', cache: 'disable', alerting: true },
];

/* ---------------------------------------------------------------- services */
const services = {
  smb: { installed: true, running: true },
  nfs: { installed: false },
  docker: { installed: true, running: true, containers: 3, running_containers: 2 },
  vm: { installed: false, domains: 0 },
  ftp: { installed: false },
};

const SECTIONS = ['identification', 'display', 'access', 'web', 'smb', 'nfs', 'share', 'disk', 'syslog', 'smtp',
  'scheduler', 'network', 'users', 'notifications', 'docker', 'vm', 'usb'];

const richState = {
  server_time: '2026-12-10T18:41:07Z',
  system: {
    hostname: 'ubunraid', version: '0.1.0', mode: 'ssd', ip: ['192.168.4.50', 'fd00::1e2b'],
    kernel: '7.0.0-44-generic', uptime_s: 937542,
    cpu: { model: 'AMD Ryzen 5 5600G 6-Core Processor', cores: 12, load1: 0.42 },
    mem: { total_b: 32 * GB, used_b: 7.1 * GB }, temp_c: 41.5, parity_active: true,
    update: { available: true, current: '0.1.0', latest: '0.2.0' },
    boot: { id: 'nvme-SAMSUNG_MZVL21T0HDLU-00B07_S6D0NA0X987654', dev: '/dev/nvme0n1', model: 'SAMSUNG MZVL21T0HDLU',
      transport: 'nvme', removable: false, size_b: 1 * TB, used_b: 11 * GB, mount: '/', parts: 3,
      params: 'BOOT_IMAGE=/vmlinuz-7.0.0-44-generic root=UUID=6f0f4b94-2f0f-4c1a-9e11-3f0a1c2d3e4f ro quiet net.ifnames=0',
      mode: 'ssd', measures: {} },
  },
  arrays: [array1, array2],
  shares,
  devices: FREE,
  notifications: NOTIFS,
  services,
  settings_sections: SECTIONS,
};

/* ---------------------------------------------------------------- variants */
const minState = structuredClone(richState);
minState.system = { ...richState.system, temp_c: 38.2, parity_active: false,
  cpu: { ...richState.system.cpu, load1: 0.06 }, mem: { total_b: 16 * GB, used_b: 1.4 * GB },
  update: { available: false, current: '0.1.0', latest: null } };
minState.system.boot = { ...richState.system.boot, model: 'Samsung SSD 870 EVO 500GB', size_b: 0.5 * TB, used_b: 9 * GB };
minState.arrays = [];
minState.shares = [];
minState.devices = [
  dev('ata-WDC_WUH722018BLE604_V8J2AAAA', { dev: '/dev/sda', size_b: 18 * TB, model: 'WDC WUH722018BLE604', serial: 'V8J2AAAA' }),
  dev('ata-WDC_WUH722018BLE604_V8J2BBBB', { dev: '/dev/sdb', size_b: 18 * TB, model: 'WDC WUH722018BLE604', serial: 'V8J2BBBB' }),
  dev('ata-ST2000DM001-1CH164_Z1E0AAAA', { dev: '/dev/sdc', size_b: 2 * TB, model: 'ST2000DM001-1CH164', serial: 'Z1E0AAAA', fs: 'ntfs', flags: ['foreign_fs'] }),
];
minState.notifications = [
  { id: 'n-1', at: ago(120), level: 'info', category: 'system', subject: 'No array configured',
    description: 'Add an array to start using the disks that are present.', ack: false },
];
minState.services = { smb: { installed: true, running: false }, nfs: { installed: false },
  docker: { installed: false }, vm: { installed: false }, ftp: { installed: false } };

const usbState = structuredClone(richState);
usbState.system = { ...richState.system, mode: 'usb', hostname: 'ubunraid-mini', temp_c: 46.1, parity_active: false,
  ip: ['192.168.1.77'], uptime_s: 41222, cpu: { model: 'Intel N100', cores: 4, load1: 0.22 },
  mem: { total_b: 8 * GB, used_b: 2.3 * GB }, update: { available: false, current: '0.1.0', latest: null } };
usbState.system.boot = {
  id: 'usb-Generic_Flash_Disk_4A90B1C2', dev: '/dev/sda', model: 'Generic Flash Disk', transport: 'usb',
  removable: true, size_b: 0.064 * TB, used_b: 7.9 * GB, mount: '/', parts: 2,
  params: 'BOOT_IMAGE=/vmlinuz-7.0.0-44-generic root=UUID=9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d ro quiet usb-storage.quirks=0bda:9210:u',
  mode: 'usb',
  measures: {
    journald_volatile: { on: true, label: 'Journal in RAM (Storage=volatile)', detail: 'systemd-journald drop-in' },
    log_tmpfs: { on: true, label: '/var/log on tmpfs', detail: 'mount unit ubunraid-logtmpfs' },
    zram: { on: true, label: 'zram swap (2 G)', detail: 'zram-tools, swapfile creation blocked' },
    batched_state: { on: true, label: 'Batched state writes', detail: 'history + notifications flushed every 10 min' },
    noatime: { on: true, label: 'Root mounted noatime', detail: 'fstab drop-in' },
    skip_usb_smart: { on: true, label: 'SMART polling off for USB', detail: 'smartd ignore' },
  } };
usbState.arrays = [
  { ...array1, op: { ...array1.op, action: 'idle', pct: 0, mbps: 0, eta_s: 0, errors: 0, started: null, run_id: null },
    cache: { ...array1.cache, bootfree: { enabled: false, offered: false, size_b: 0, used_b: 0 } } },
];
usbState.shares = shares.filter((s) => s.array === 'array1');
usbState.notifications = [
  { id: 'n-201', at: ago(640), level: 'warn', category: 'system', subject: 'Booting from USB — wear protection active',
    description: 'Journal in RAM, /var/log on tmpfs, zram swap, batched state writes. Boot-drive cache is not offered in USB mode.', ack: false },
  { id: 'n-202', at: ago(7200), level: 'info', category: 'parity', subject: 'array1 parity is valid', description: 'Last check finished without errors.', ack: true },
];
usbState.services = { smb: { installed: true, running: true }, nfs: { installed: false },
  docker: { installed: false }, vm: { installed: false }, ftp: { installed: false } };

/* ---------------------------------------------------------------- side files */
const dockerContainers = [
  { id: 'a1b2c3d4e5f6', name: 'immich', status: 'running', state: 'running', stats: { cpu: 4.2, mem_used_b: 0.81 * GB, mem_limit_b: 4 * GB, net_rx_b: 4.2 * GB, net_tx_b: 0.9 * GB, block_read_b: 12 * GB, block_write_b: 30 * GB },
    repo: 'ghcr.io/immich-app/immich-server:release', repo_tag: 'release', registry: 'ghcr.io', author: 'immich-app',
    port_mappings: [{ container: '3001', host: '2283', protocol: 'tcp' }], volumes: [{ host: '/mnt/array2/immich', container: '/usr/src/app/upload', mode: 'rw' }],
    env: ['DB_HOSTNAME=immich-db', 'TZ=Europe/Amsterdam'], webui: 'http://192.168.4.50:2283', project: 'immich', created: '2026-11-02T09:12:00Z', uptime_s: 3200122, restart_policy: 'unless-stopped' },
  { id: 'b2c3d4e5f6a7', name: 'immich-db', status: 'running', state: 'running', stats: { cpu: 1.1, mem_used_b: 0.22 * GB, mem_limit_b: 1 * GB, net_rx_b: 0.4 * GB, net_tx_b: 0.3 * GB, block_read_b: 2 * GB, block_write_b: 6 * GB },
    repo: 'tensorchord/pgvecto-rs:pg16-v0.2.0', repo_tag: 'pg16-v0.2.0', registry: 'docker.io', author: 'tensorchord',
    port_mappings: [], volumes: [{ host: '/mnt/array2/immich/db', container: '/var/lib/postgresql/data', mode: 'rw' }],
    env: ['POSTGRES_PASSWORD=***'], webui: '', project: 'immich', created: '2026-11-02T09:11:40Z', uptime_s: 3200140, restart_policy: 'unless-stopped' },
  { id: 'c3d4e5f6a7b8', name: 'filebrowser', status: 'exited (137)', state: 'exited', stats: { cpu: 0, mem_used_b: 0, mem_limit_b: 0, net_rx_b: 0, net_tx_b: 0, block_read_b: 0, block_write_b: 0 },
    repo: 'releases/filebrowser:latest', repo_tag: 'latest', registry: 'local', author: 'local', port_mappings: [{ container: '80', host: '8080', protocol: 'tcp' }],
    volumes: [{ host: '/mnt/array1/media', container: '/srv', mode: 'ro' }], env: [], webui: 'http://192.168.4.50:8080',
    project: '', created: '2026-10-11T18:02:00Z', uptime_s: 0, restart_policy: 'no' },
];
const dockerSummary = {
  installed: true, running: true, version: '27.3.1', containers: 3, running_containers: 2, paused: 0, unhealthy: 0,
  disk_image_path: '/var/lib/docker', disk_image_size_b: 14 * GB, disk_free_b: 1.5 * TB, driver: 'overlay2',
  compose_dirs: ['/opt/stacks'], host_access: true,
};
const dockerApps = [
  { name: 'immich', app: 'Immich', image: 'ghcr.io/immich-app/immich-server:release', overview: 'Self-hosted photos',
    category: 'Photography', website: 'https://immich.app', support: 'https://discord.gg/immich', project: 'immich', installed: true },
  { name: 'jellyfin', app: 'Jellyfin', image: ' jellyfin/jellyfin:latest', overview: 'Media server', category: 'Media Server',
    website: 'https://jellyfin.org', support: '', project: '', installed: false },
  { name: 'restic-restores', app: 'Restic', image: 'restic/restic:latest', overview: 'Backups (CLI)', category: 'Backup',
    website: 'https://restic.net', support: '', project: '', installed: false },
];
const vmDomains = { installed: false, domains: [], libvirt_version: null, qemu_version: null };

const systemInfo = {
  processes: [
    { pid: 1, user: 'root', cpu: 0.0, mem: 0.4, cmd: '/sbin/init noibrs' },
    { pid: 812, user: 'root', cpu: 0.6, mem: 1.2, cmd: '/usr/bin/ubunraid serve' },
    { pid: 4211, user: 'root', cpu: 96.4, mem: 2.1, cmd: 'snapraid -c /etc/ubunraid/snapraid/array1.conf check -m' },
    { pid: 990, user: 'root', cpu: 0.2, mem: 0.9, cmd: '/usr/sbin/smbd --foreground' },
    { pid: 1450, user: 'messagebus', cpu: 0.1, mem: 0.2, cmd: '/usr/bin/dbus-daemon --system' },
    { pid: 3110, user: 'root', cpu: 1.4, mem: 3.6, cmd: 'dockerd' },
    { pid: 3221, user: 'root', cpu: 4.2, mem: 2.4, cmd: 'containerd-shim-runc-v2 -namespace moby -id a1b2c3d4e5f6' },
    { pid: 2010, user: 'root', cpu: 0.0, mem: 0.3, cmd: '/usr/sbin/fuse-mount mergerfs /mnt/array2' },
  ],
  disk_queue: { sda: 0.02, sdb: 0.14, sdc: 0.0, sdd: 0.0, sde: 0.41, sdf: 0.38, sdg: 0.9, sdh: 0.44, nvme0: 0.01, nvme1: 0.03 },
  shares_usage: shares.map((s) => ({ name: s.name, array: s.array, used_b: s.used_b,
    files: 1000 + Math.round(s.used_b / 1e9), newest: ago(3600 + s.used_b / 1e9) })),
};

const sysinfo = {
  cpu_flags: 'fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx sse sse2 ssse3 sse4_1 sse4_2 avx avx2 aes ni',
  dmidecode: {
    'System Information': { Manufacturer: 'ASRock', Product: 'B550M-ITX/ac', Version: '', Serial: 'MF6-B550-0042' },
    'Base Board Information': { Manufacturer: 'ASRock', Product: 'B550M-ITX/ac', 'BIOS Vendor': 'American Megatrends', 'BIOS Version': 'P3.20' },
    'Memory Device': [{ 'Array - Location': 'Motherboard', 'Size': '16 GB', Type: 'DDR4', Speed: '3200 MT/s', Manufacturer: 'Crucial' },
      { 'Array - Location': 'Motherboard', 'Size': '16 GB', Type: 'DDR4', Speed: '3200 MT/s', Manufacturer: 'Crucial' }],
  },
  pci: [
    { slot: '00:01.0', class: 'VGA compatible controller', vendor: 'Advanced Micro Devices', device: 'Cezanne', driver: 'amdgpu' },
    { slot: '00:01.1', class: 'Audio device', vendor: 'Advanced Micro Devices', device: 'Vangogh', driver: 'snd_hda_pci' },
    { slot: '03:00.0', class: 'Non-Volatile memory controller', vendor: 'Samsung', device: 'PM9A1 NVMe', driver: 'nvme' },
    { slot: '05:00.0', class: 'Ethernet controller', vendor: 'Intel', device: 'I225-V 2.5GbE', driver: 'igc' },
    { slot: '06:00.0', class: 'SATA controller', vendor: 'ASMedia', device: 'ASM1166', driver: 'ahci' },
  ],
  usb: [
    { bus: '001', dev: '002', id: '1d6b:0003', product: 'Linux Foundation 3.0 root hub', driver: 'hub' },
    { bus: '002', dev: '003', id: '0bda:9210', product: 'Generic Flash Disk (boot)', driver: 'usb-storage' },
  ],
  nvme: [{ dev: '/dev/nvme0', model: 'SAMSUNG MZVL21T0HDLU', fw: 'GXA7801Q', size_b: 1 * TB, temp_c: 41, smart: 'PASSED' },
    { dev: '/dev/nvme1', model: 'CT2000P3SSD8', fw: 'P9CR302', size_b: 2 * TB, temp_c: 39, smart: 'PASSED' }],
  modules: ['mergerfs 2.38.1', 'snapraid 13.0', 'smbd 4.21', 'fuse', 'veth', 'bridge', 'overlay', 'br_netfilter'],
  boot_params: richState.system.boot.params,
};

const logs = {
  syslog: ['Dec 10 18:40:59 ubunraid kernel: sd 8:0:0:0: [sdj] 35127217152 512-byte logical blocks: (18.0 TB/16.4 TiB)',
    'Dec 10 18:40:59 ubunraid kernel: sdj: detected capacity change from 0 to 35127217152',
    'Dec 10 18:40:58 ubunraid ubunraid[812]: sse: parity array1 check pct=37.3 mbps=148.1',
    'Dec 10 18:40:52 ubunraid smartd[1102]: Device: /dev/sdh [SAT], SMART Usage Attribute: 194 Temperature_Celsius changed from 43 to 44',
    'Dec 10 18:40:31 ubunraid snapraid[4211]: Phase 1 of parity check - 37.3% complete',
    'Dec 10 18:39:58 ubunraid kernel: mergerfs[2010]: pool array2 read from cache1',
    'Dec 10 18:39:12 ubunraid systemd[1]: ubunraid-mover@array1.service: Deactivated successfully.',
    'Dec 10 18:38:44 ubunraid kernel: print_req_ready: 7 callbacks suppressed'],
  ubunraid: ['2026-12-10T18:40:58Z INFO  sse parity array1 check pct=37.3 mbps=148.1',
    '2026-12-10T18:40:12Z INFO  state dirty=parity arrays=2 shares=7 devices=6',
    '2026-12-10T18:39:02Z WARN  disk /dev/sdh temp 44C above warn threshold 40C',
    '2026-12-10T18:30:00Z INFO  poller smart=12 disks took=412ms',
    '2026-12-10T17:59:59Z ERROR parity array1 check errors=2 at 37.4% (run sync to repair)',
    '2026-12-10T12:41:07Z INFO  op array1 check started run_id=r-9f2c1'],
  dmesg: ['[    0.000000] Linux version 7.0.0-44-generic (buildd@lcy02-amd64-042)',
    '[    0.412318] ACPI: Early table checksum verification disabled',
    '[    2.109200] nvme nvme0: 16/0/0 default/read/poll queues',
    '[    4.771003] mergerfs: module loaded',
    '[   12.204115] igc 0000:05:00.0 eth0: NIC Link is Up 2500 Mbps Full Duplex',
    '[937542.112200] sd 8:0:0:0: [sdj] Write cache: enabled'],
  smb: ['18:40:12 smbd[990]: connect to [IPC$] from 192.168.4.12 (Samba 4.21.4-Ubuntu)',
    '18:39:44 smbd[990]: Denied connect to [backup] from 192.168.4.77 (guest)',
    '18:31:02 smbd[990]: Signed connection from 192.168.4.12'],
  nfs: ['nfs-kernel-server is not installed'],
  'mover:array1': ['2026-12-10T03:00:00Z start agedays=7 excludes=[backup]',
    '2026-12-10T03:04:12Z moved 412 files (76.5 GB) — ok'],
  'mover:array2': ['2026-12-07T02:00:00Z start agedays=14', '2026-12-07T02:00:44Z moved 88 files (12.4 GB) — ok'],
  'snapraid:array1': ['Phase 1 of parity check - 37.4% complete', 'Bitmap state: global_reset=0', '0% 1% 2% …'],
  'snapraid:array2': ['System verified', '0 errors found'],
  docker: ['2026-12-10T18:02:11Z info shim: container a1b2 started', '2026-12-10T17:44:02Z warn container filebrowser exited code 137'],
  vm: ['libvirt not installed'],
};

/* ---------------------------------------------------------------- settings */
const settings = {
  identification: { hostname: 'ubunraid', comment: 'Basement NAS — 2 arrays, do not unplug P2', dns: { mode: 'auto', servers: [] },
    timezone: 'Europe/Amsterdam', locale: 'en_US.UTF-8', workgroup: 'WORKGROUP' },
  display: { theme: 'dark', date_format: '%b %e %Y %H:%M', temperature_unit: 'c', default_page: 'Main' },
  access: { ssh: { enabled: true, root: 'prohibit-password' }, web: { port_http: 80, port_https: 0, https_enabled: false } },
  web: { port_http: 80, port_https: 0, https_enabled: false, protected: true, api_keys: 0, banner: '', session_days: 30 },
  smb: { enabled: true, workgroup: 'WORKGROUP', min_protocol: 'SMB2_10', max_protocol: 'SMB3_11', guest_ok: true,
    enable_homes: false, extras: '# vfs objects = catia fruit streams_xattr\n# fruit:metadata = stream' },
  nfs: { enabled: false, mountd_port: 20048, statd_port: 662, locked: false, nfsv3: true, nfsv4: true, security: 'sys' },
  share: { export: 'auto', security: 'public', cache: 'prefer', enabledisk: true, include_hidden: false },
  disk: { default_fs: 'ext4', spinup_groups: false, spindown_hours: 0, enable_writecache: false, enable_trim: true,
    tcpdump: false, max_open_files: 32768 },
  syslog: { retention_days: 14, rotate_size_mb: 64, remote_syslog: '', syslog_tcp: false },
  smtp: { enabled: true, host: 'smtp.internal.example', port: 587, user: 'ubunraid@example.com', password: '',
    from: 'ubunraid@example.com', tls: 'starttls' },
  scheduler: { parity_check: { month: '12', day: 1, hour: 1, priority: 'normal' },
    parity_scrub: { month: '3', day: 15, hour: 2, priority: 'low' },
    mover: { month: '*', day: '*', hour: 3, priority: 'normal' }, history_retention_days: 120 },
  network: { hostname: 'ubunraid', interfaces: [
    { name: 'eno1', dhcp: true, addr: '', gw: '', dns: ['192.168.4.1'] },
    { name: 'eno2', dhcp: false, addr: '192.168.9.50/24', gw: '192.168.9.1', dns: [] }] },
  users: { users: [
    { name: 'spec', role: 'admin', smb: true, expires: '', ssh_keys: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK00… spec@mac'] },
    { name: 'tv', role: 'user', smb: true, expires: '2027-06-30', ssh_keys: [] }] },
  notifications: { ack_threshold: 'info', webhook_url: '', discord_webhook: '', telegram: '', smtp_use: true,
    parity_summary: true, alerts: { temp_warn: 40, temp_crit: 50, fill_warn: 90 } },
  docker: { enabled: true, disk_image_path: '/var/lib/docker', host_access: true, compose_dirs: ['/opt/stacks'] },
  vm: { enabled: false, default_image_dir: '/mnt/array2/vms', default_iso_dir: '/mnt/array2/iso', bridge: 'br0' },
  usb: { mode: 'auto', measures: { journald_volatile: true, log_tmpfs: true, zram: true, batched_state: true } },
  ftp: { enabled: false, root: '/mnt', anonymous: false },
};

/* ---------------------------------------------------------------- status */
const status = { need_password: false, insecure: false, version: '0.1.0' };
const statusUnprotected = { need_password: false, insecure: true, version: '0.1.0' };
const statusNeed = { need_password: true, insecure: false, version: '0.1.0' };
const me = { user: 'root', role: 'admin' };
const searchAll = {
  hits: [
    ...richState.arrays.map((a) => ({ page: 'Main', label: `${a.name} (array)`, href: `#/Main#${a.name}` })),
    ...shares.map((s) => ({ page: 'Shares', label: `${s.name} (share)`, href: `#/Shares#${s.name}` })),
    ...dockerContainers.map((c) => ({ page: 'Docker', label: `${c.name} (container)`, href: `#/Docker#${c.name}` })),
  ],
};
const smartReport = {
  json_format_version: [{ version: 4.3 }],
  smart_status: { passed: true },
  model_name: 'WDC WUH722016BLE604',
  serial_number: 'V7J0ABCD',
  temperature: { current: 42 },
  power_on_time: { hours: { value: 18222 } },
  power_cycle_count: 41,
  logical_block_size: 512,
  user_capacity: { blocks: 31254515680, bytes: 16002048865280 },
  smart_health_poll_selftest_log: { status: { value: 'PASSED' } },
};

/* ---------------------------------------------------------------- write */
const files = {
  'state-rich.json': richState,
  'state-min.json': minState,
  'state-usb.json': usbState,
  'status.json': status,
  'status-insecure.json': statusUnprotected,
  'status-needpassword.json': statusNeed,
  'me.json': me,
  'devices.json': FREE,
  'shares.json': shares,
  'services.json': services,
  'docker-summary.json': dockerSummary,
  'docker-containers.json': dockerContainers,
  'docker-apps.json': dockerApps,
  'docker-logs.json': { lines: ['2026-12-10T18:02:11.221Z info  start', '2026-12-10T18:02:12.004Z warn  DB ping retry 1',
    '2026-12-10T18:02:13.551Z info  listening on :3001', '2026-12-10T18:12:00.001Z info  microservices: ml finished'] },
  'vm-domains.json': vmDomains,
  'system.json': systemInfo,
  'sysinfo.json': sysinfo,
  'search.json': searchAll,
  'smart.json': smartReport,
  'logs-syslog.json': { lines: logs.syslog },
  'logs-dmesg.json': { lines: logs.dmesg },
  'logs-ubunraid.json': { lines: logs.ubunraid },
  'logs-smb.json': { lines: logs.smb },
  'logs-nfs.json': { lines: logs.nfs },
  'logs-mover-array1.json': { lines: logs['mover:array1'] },
  'logs-mover-array2.json': { lines: logs['mover:array2'] },
  'logs-snapraid-array1.json': { lines: logs['snapraid:array1'] },
  'logs-snapraid-array2.json': { lines: logs['snapraid:array2'] },
  'logs-docker.json': { lines: logs.docker },
  'logs-vm.json': { lines: logs.vm },
  ...Object.fromEntries(Object.entries(settings).map(([k, v]) => [`settings-${k}.json`, v])),
};
for (const [name, data] of Object.entries(files)) {
  writeFileSync(join(OUT, name), JSON.stringify(data, null, 1) + '\n');
}
console.log(`wrote ${Object.keys(files).length} fixtures`);
