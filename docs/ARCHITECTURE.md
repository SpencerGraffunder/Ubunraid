# Ubunraid architecture

## Goals (from product spec)

1. Built on the **stock Ubuntu Server image** (no custom kernel, no forked
   userspace): Ubunraid = Ubuntu Server LTS + `ubunraid` package + installer
   seed.
2. Unraid's disk-combination model via **snapraid** (parity) + **mergerfs**
   (pool view).
3. Web UI that mirrors **Unraid 7**'s layout and option set, but as an SPA:
   instant loads on slow links, live progress over SSE.
4. Installer ISO ≈ Ubuntu Server installer with everything pre-installed;
   **first boot = usable over the network** (DHCP, web UI, SSH).
5. Install target **internal SSD** → its free space may serve as an array's
   write cache. Install target **USB flash** → never offered as cache, and the
   system redirects wear-prone writes (logs, frequent state) off the stick.
6. **Multiple arrays**: any number of arrays, each with its own parity disks,
   data disks, cache pool, shares, mover, parity history.

## Components

| Layer | Component | Notes |
|---|---|---|
| OS | Ubuntu Server LTS | stock kernel, systemd, netplan, apt |
| Engine | `snapraid` (per array) | one config instance per array, sync/check/scrub/fix/rebuild |
| Engine | `mergerfs` (per array) | unified pool view incl. cache tier |
| Brain | `ubunraid` (Go, single binary) | config, engine orchestration, API :80, SSE, embedded SPA, SMB/NFS writers, SMART poller, mover, notifications |
| Units | `ubunraid.service`, `ubunraid-firstboot.service`, `ubunraid-mover@<array>.{service,timer}`, per-mount systemd `.mount`/`.mount` deps | |

The daemon runs as **root** (mounts, snapraid, samba). No other long-lived
Ubunraid processes: parity ops are `snapraid` children; mover is a timer unit
invoking `ubunraid mover <array>` (same binary, subcommand).

## On-disk layout

```
/etc/ubunraid/config.json          # desired state (arrays, shares, settings)  [source of truth]
/etc/ubunraid/install-target.json  # written at first boot: {dev, transport, removable}
/etc/ubunraid/passwd               # web admin credential (argon2id)
/etc/ubunraid/snapraid/<a>.conf    # generated, one per array
/etc/ubunraid/smb/<a>.shares       # generated share stanza include for samba
/etc/ubunraid/scheduler.json       # parity schedules etc.
/var/lib/ubunraid/                 # content/backup snapraid files, parity history, notifications
/run/ubunraid/                     # hot runtime state (state.json, sse) — always tmpfs, also in USB mode
/mnt/.ubunraid/<a>/diskN           # member data-disk mounts (hidden namespace)
/mnt/.ubunraid/<a>/parity[N]       # parity-disk mounts
/mnt/.ubunraid/<a>/cacheN          # cache device mounts
/mnt/<a>                           # mergerfs pool root (what users/shares live in)
/mnt/<a>/<share>                   # a share
/var/lib/ubunraid/bootcache/<a>    # bootfree cache dir when mode=ssd + bootfree (separate partition 2)
```

Bootfree cache: at first boot the installer's GPT leaves all space after root
unallocated. Enabling "use free space on the boot drive" for an array
partitions (growpart-style), formats ext4, mounts it at
`/var/lib/ubunraid/bootcache`, and prepends it to that array's cache list.
Disabled whenever `install-target.transport == usb`.

## Array model & lifecycle

`config.arrays[]`:

- `name` (pool name, `[a-z0-9_-]`, mount at `/mnt/<name>`),
- `parity`: ordered list of 0–2 device ids (by-id stable ids),
- `disks`: list of N≥1 device ids,
- `cache.devices`: ids; `cache.bootfree`: bool; `cache.agedays`; `cache.policy`
  (see below),
- `fs`: `ext4|xfs` for members.

Device ids are **stable**: `by-id/<serial-ish>` symlink name resolved via
`/dev/disk/by-id` (preferring `ata-`/`nvme-` over `usb-`), with fallback to
WWN. `lsblk` + `/sys/block/*/device/transport` refresh on a 2 s poll + udev
kernel events (we run `udevadm monitor` as a goroutine subprocess).

Lifecycle:

- **Stopped**: assignments editable. Assigning a disk with existing data (FS
  with UBUNRAID marker xattr `user.ubunraid.tag=<array>:<slot>` or
  snapraid-restorable content) is allowed ("import"); foreign FS requires the
  `format on start` flag.
- **Start**: verify all ids present → (format missing with `format_missing`
  flag: `mkfs.ext4|xfs -L ubunraid-<a>-<slot>`) → mount members → render
  snapraid conf → dirty check (`snapraid diff`, exit code 2 = sync needed) →
  mount mergerfs → apply exports → arm mover/scrub timers. The parity file
  itself is created by the **first `sync`** (snapraid v0 has no `format`).
  Parity out of date → UI shows **"Sync required"** and offers the op; array
  serves but flags degraded-until-synced.
- **Degraded** (disk missing at start): serve what's there, mark array
  DEGRADED. **Rebuild to spare**: assign blank disk → start with
  `format_missing` → `POST /arrays/<a>/rebuild {slot}` → `snapraid -d diskN
  -U -E fix` restores every file recorded for that disk from parity (verified
  md5-exact by the E2E), then a sync closes the loop.
- **Stop**: SIGINT the running snapraid child (v0 keeps partial progress),
  unmount mergerfs then members (retry/`-l` last resort), stop exports for
  that array only.

Arrays are fully independent: separate mergerfs instances, snapraid configs,
mover timers, parity histories. SMB share names are global-unique across
arrays (validated on create).

## mergerfs configuration

Mount list per array: cache mounts first, then `disk1..N`, FUSE mount at
`/mnt/<name>`. Options (mergerfs **2.40 policy syntax** — the old `create=`
prefix is a fatal unknown option):

```
allow_other,use_ino,minfreespace=1G,moveonenospc=true,statfs_ignore=nc,func.create=mfs
```

- `func.create=mfs` (most free space) + cache-first list = new writes land on
  a spacious cache first, exactly like Unraid's cache behavior; when cache
  fills, array disks absorb writes.
- `minfreespace` is overridable via `UBUNRAID_MINFREESPACE` (the loopback E2E
  uses `32M`; a 1G floor would starve tiny test disks).
- Read lookup uses mergerfs defaults (first-found across branches, cache
  first ⇒ fresh files read from cache).
- Per-share `cache` policy v1 semantics: `prefer` (default above),
  `only` (mover disabled for share, plus create-hint),
  `disable` (share excluded from mover → files age out naturally; documented
  limitation that placement can't be pinned per-share in mergerfs),
  `avoid` (same as disable + mover prefers it).

## snapraid configuration (per array)

Ubuntu 26.04 ships **snapraid 13 ("v0" series)** — a rewritten CLI. All of the
below is probe-verified against 13.0-1; the classic 0.22 idioms
(`format`, `backup`, `xattr`, `-m`, `-R`, `cancel`, `rebuild`) do not exist.

`/etc/ubunraid/snapraid/<a>.conf`:

```
data disk1 /mnt/.ubunraid/<a>/disk1/        # NAME required, one per data disk
...
parity /mnt/.ubunraid/<a>/parity/snapraid.parity
2-parity /mnt/.ubunraid/<a>/parity2/snapraid.parity2   # second parity, if any
content /var/lib/ubunraid/snapraid/<a>.content          # copies: one per
content /mnt/.ubunraid/<a>/parity/snapraid.content      # parity PLUS ONE more,
content /mnt/.ubunraid/<a>/disk1/snapraid.content       # on separate disks
exclude */lost+found
```

Ops run as children: `snapraid -c CONF -l <run>/<a>.op.log [-d NAME] CMD`.
The **machine interface** is two-part:

- **Live progress**: stdout/stderr progress lines are `\r`-separated
  (`"42%, 1536 MB"`) — the daemon splits on CR **and** LF and derives MB/s from
  the cumulative-MB deltas; pct drives the ETA and SSE `parity` events.
- **Outcome**: the `-l` log ends with `summary:` lines —
  `exit:<ok|recovered|error|stop>`, `error:`, `error_recovered:`,
  `error_unrecoverable:` — the authoritative result recorded to history.

Dirty state: `snapraid diff` exit code **2** = sync needed (0 clean, 1 error).
Cancel: **SIGINT** the child — v0 keeps partial work and resumes. Disk
recovery: blank/reformatted member → `snapraid -d NAME -U -E fix` (`-U` accepts
the new fs uuid, `-E` the empty disk). `sync` self-aborts (with a
`--force-empty` hint) when a disk looks mass-rewritten — surfaced as an op
error rather than overridden. A single active op per array; ops on different
arrays run concurrently (each is a separate `-c CONF` instance).

## Mover

`ubunraid mover <array>`: walks cache mounts (depth-first), moves files with
`mtime > agedays` whose share doesn't exclude the mover, skipping files
snapraid content says exist on both? (no: simple — `mv -n`; a same-name file on
target means the cache copy wins until moved; on collision mover renames with
`.1` suffix and logs a notification). Empty dirs pruned. Runs via
`ubunraid-mover@<array>.timer` (schedule from settings: frequency +
days-of-week bitmask, Unraid-style) and `POST /api/mover/run`.

## Exports

- **SMB**: daemon writes `/etc/samba/ext/ubunraid.conf` (include line appended
  to smb.conf at package install), one stanza per share, security modes:
  public (guest), secure (valid users), private (deny, mount-only). Users CRUD
  via `useradd`/`smbpasswd`. Reload = `smbcontrol all reload-config`.
- **NFS**: `/etc/exports.d/ubunraid.exports` + `exportfs -ra` when
  nfs-kernel-server present.
- FTP/Docker/VM pages: as per UI-PARITY (vsftpd/docker.io/libvirt optional).

## Boot-device modes & USB hardening

First boot: resolve the block device backing `/` (lsblk chain), read
`/sys/block/<dev>/ removable` + `device/transport` (+ rotational). Write
`install-target.json`. Modes:

- `ssd` (default for non-removable): normal journal, persistent state in
  `/var/lib`, bootfree cache permitted.
- `usb` (removable/usb transport): apply via drop-ins (idempotent, all
  reversible from UI):
  - `journald Storage=volatile` + `Storage=auto` restore
  - tmpfs over `/var/log`, `/tmp` already fine; daemon runtime state stays in
    `/run`; `/var/lib/ubunraid` writes batched (history/notifications flushed
    every 10 min or on ops events only)
  - zram swap enabled (`zram-tools`), swapfile creation forbidden
  - `noatime` remount of root
  - smartd: skip USB device polling (SMART-unsupported noise)
  - bootfree cache **not offered**; mover timers use `noflush` semantics
    (writeback defaults kept — target is array disk, not the stick)
- The UI Boot page shows the badge (`SSD`/`USB-protected`) and per-item state
  of each hardening measure with manual override toggles.

## First boot network-ready

`ubunraid-firstboot.service` (oneshot, after network-pre):
netplan drop-in `90-ubunraid.yaml` matching all unmanaged ethernet with
`dhcp4: true` (installer already installs it; firstboot re-asserts so a disk
swapped into another box still gets DHCP); waits `network-online.target`;
enables `ssh`; writes `/etc/issue` + MOTD with `http://<ip>/`; runs
mode detection; then starts `ubunraid.service`. Console stays text-only:
tiny status screen via `ubunraid console` loop on tty1 (IP, array status) —
mirrors Unraid's console menu vibe.

## Web stack

- Go `net/http`, HTTP/1.1 keep-alive + gzip; TLS self-signed later (M3).
- `/api/state`: full snapshot; `/api/events`: SSE (`state` snapshot throttled
  to ≤2/s, plus `parity`, `notify`, `log` events).
- Auth: `POST /api/login` sets `ubunraid_session` (HMAC-signed, 30 d), argon2id
  admin password; first visit with no password configured → forced
  set-password screen (mirrors Unraid 7.4.1) with explicit "run unprotected"
  opt-out. API keys (read-only / read-write scopes) under Settings.
- Frontend: vanilla ES modules, one `<150 KB` bundle (minified, br'd at build),
  CSS cloned from stock Unraid palette, subset Bitstream Vera fonts, inline-SVG
  gauges. No external requests ever (air-gapped LAN is the norm).

## Security posture

LAN-first NAS: no inbound from WAN assumptions. SSH from installer (root login
disabled until web password set, then `prohibit-password` + user keys).
daemon binds 0.0.0.0:80/443. Password reset = boot the installer USB →
"rescue: reset web password" (chroot one-liner). Not a multi-tenant system.

## Testing strategy

- Unit: config model, snapraid/mergerfs/smb/nfs config renderers, snapraid
  `-m` parser, transport detection (fixtures of /sys trees).
- **E2E on a dev box** (`UBUNRAID_ROOT=/var/tmp/ubtest` sandbox — all mounts,
  configs, state under a prefix; safe to run on any Linux with root): loop
  disks → create array1 (1P+1D) and array2 (1P+3D) via API → format → start →
  write data → sync → kill a disk (losetup -d) → check reports → restore →
  rebuild → data verified by checksums. This is CI's `make e2e` (root, KVM not
  required).
- ISO acceptance: qemu VM installs from ISO headless (autoinstall seed) →
  first boot → API answers from the installed system over the network →
  parity sync on two virtual disks. USB-mode variant installs to a USB-emulated
  virt disk (`removable=on` + usb-bot transport) and verifies hardening units.
