# Ubunraid

**An Unraid-replacement NAS OS built on the stock Ubuntu Server image** —
snapraid + mergerfs doing the parity-pool "special sauce", a web UI that mirrors
Unraid 7's layout and options, but rendered as a tiny SPA with a JSON API and
SSE push so pages load instantly even over a slow link.

```
┌────────────────────────────────────────────────────────────┐
│  Browser SPA (vanilla JS, ~150 KB total, no CDN)           │
│  top nav · array tables · parity progress bars · settings  │
├────────────────────────────────────────────────────────────┤
│  ubunraid daemon (single Go binary)                        │
│  :80  /api/*  JSON + SSE      embedded SPA assets          │
│  ├─ engine: snapraid (per-array) + mergerfs (per-array)    │
│  ├─ arrays: N independent arrays, each w/ own parity       │
│  ├─ cache: any pool of disks OR free space on the boot SSD │
│  ├─ mover · SMART · SMB/NFS export · users · notifications │
│  └─ USB-install mode: RAM logging, wear-reduction          │
├────────────────────────────────────────────────────────────┤
│  Ubuntu Server LTS (stock kernel, systemd, netplan)        │
└────────────────────────────────────────────────────────────┘
```

## The look

Unraid-style layout, dark or light theme, nine tabs (incl. POOLS, issue #13) and a login gate — captured from the shipped SPA:

![Dashboard/main](docs/screenshots/main.png)

| Shares | Apps | Docker | VMs |
|---|---|---|---|
| ![shares](docs/screenshots/shares.png) | ![apps](docs/screenshots/apps.png) | ![docker](docs/screenshots/docker.png) | ![vms](docs/screenshots/vms.png) |

| Activity | Settings | Tools | Login |
|---|---|---|---|
| ![activity](docs/screenshots/activity.png) | ![settings](docs/screenshots/settings.png) | ![tools](docs/screenshots/tools.png) | ![login](docs/screenshots/login.png) |

> Screenshots re-cut after each UI layout batch lands (see issues #5–#8); dark variants live in `docs/screenshots/`.

## The headline feature Unraid doesn't have: multiple arrays

Unraid binds you to exactly one array (one or two parity drives guarding all
data disks). Ubunraid lets you create as many arrays as you like, each with its
own parity and its own cache pool:

- `array1` — 1 parity + 1 storage disk (a mirrored pair with room to grow)
- `array2` — 1 parity + 3 storage disks
- each array can be started/stopped/synced/scrubbed independently,
  each has its own shares, mover schedule, and parity history.

Under the hood every array is one mergerfs pool + one dedicated `snapraid`
config instance, so arrays are fully isolated: a failed disk in `array2` never
touches `array1`'s parity domain.

## Everything else that makes it an Unraid alternative

- **Same layout, same content, instant loads.** Unraid 7's page inventory
  (Main/Shares/Boot/Docker/VMs/Activity/Settings/Tools) mirrored page-for-page
  (`docs/UI-PARITY.md`), dark theme cloned from the stock stylesheet. No PHP,
  no page reloads: one JSON state snapshot + SSE deltas.
- **Boot-drive write cache.** Install to an internal SSD and, with one toggle,
  its free space becomes an array's cache pool — no extra drive needed.
- **Or add dedicated cache pools** per array (any number of disks, merged).
- **USB flash installs supported, with protection**: when the installer detects
  a USB target the system auto-hardens (journald to RAM, tmpfs `/var/log`,
  state writes batched, swap off the stick) and the free-space-cache option is
  never offered for the stick.
- **Parity operations with live progress** — snapraid `sync`, `check`, `scrub`,
  `fix` streamed to the UI via machine-readable output parsing; cancel/pause.
- **Ready on the network the first boot after install** — DHCP, web UI at
  `http://<host>/`, SSH on, nothing else to type at the console.
- **Docker + VM pages**: Docker fully managed if installed (containers,
  compose, logs); VMs page drives libvirt when installed. Honest "install"
  buttons when absent.

## Repo layout

| Path         | What lives there |
|--------------|------------------|
| `daemon/`    | Go single binary: engine, API, SSE, embedded SPA |
| `webui/`     | SPA source (vanilla HTML/CSS/JS, built into the daemon via `go:embed`) |
| `isobuild/`  | Scripts that turn a stock Ubuntu Server ISO into a Ubunraid installer ISO |
| `packaging/` | `.deb` build for the `ubunraid` package: daemon binary, first-boot + parity units, USB-hardening config, sshd drop-in |
| `scripts/`   | `e2e-loopback.sh` — full multi-array E2E on loop devices |
| `docs/`      | Architecture, API contract, UI parity map, ISO pipeline |

## Quick start

```bash
# Build the SPA-embedded daemon binary (Go ≥ 1.23) → daemon/dist/ubunraid
make daemon VERSION=0.1.0

# Build the installable package → dist/ubunraid_0.1.0_amd64.deb
make deb VERSION=0.1.0

# Offline pool + installer ISO from the stock Ubuntu Server ISO
# (BASE-ISO pins the verified base image; build refuses a mismatch)
isobuild/pool/build-pool.sh -o ../iso-work/pool --stub-deb dist/ubunraid_0.1.0_amd64.deb
isobuild/build-iso.sh ~/Ubunraid-lab/ubuntu-26.04.1-live-server-amd64.iso \
    --unattended -V 0.1.0 --pool ../iso-work/pool -o out/ubunraid.iso

# End-to-end proof: headless qemu install + first-boot API assertion
isobuild/verify-iso.sh out/ubunraid.iso

# Multi-array E2E on loop devices (parity sync/check/rebuild/mover, md5-verified)
sudo bash scripts/e2e-loopback.sh
```

## Status

See `docs/ARCHITECTURE.md` for the design and `docs/UI-PARITY.md` for the
Unraid feature map with per-page status. Current milestone: **M1** — daemon +
UI core with multi-array E2E parity verified, ISO pipeline producing a
bootable installer validated in a VM.

## Provenance & legal

Ubunraid is **not** based on Unraid source and contains no Unraid code. It runs
on the stock Ubuntu Server image; storage is upstream snapraid + mergerfs. The
web UI is an original implementation that imitates Unraid's look & feel for
operator familiarity; Unraid is a trademark of Lime Technology, Inc. Design
study used a local Unraid 7.4.1 evaluation VM and public documentation
(see `scripts/`). Reference tooling: [morluto/rea](https://github.com/morluto/rea)
was used during design research for reverse-engineering questions.
