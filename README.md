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
| `firstboot/` | First-boot network-ready + USB-hardening units |
| `packaging/` | `.deb` build for the `ubunraid` package (daemon + units + webui) |
| `scripts/`   | Dev lab: launch Unraid reference VM / launch Ubunraid VM |
| `docs/`      | Architecture, API contract, UI parity map, ISO pipeline |

## Quick start

```bash
# Build the daemon + embedded UI (needs Go ≥ 1.23)
cd daemon && make            # → dist/ubunraid

# Build the installer ISO from a stock Ubuntu Server ISO
./isobuild/build-iso.sh ~/isos/ubuntu-26.04.1-live-server-amd64.iso

# Lab VM (qemu): boots the Ubunraid ISO; Unraid 7.4.1 reference VM
# can run alongside it (scripts/launch-unraid-vm.sh, local study only)
./scripts/launch-ubunraid-vm.sh dist/ubunraid.iso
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
