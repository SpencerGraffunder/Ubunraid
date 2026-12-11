# Ubunraid ISO pipeline

Turns a stock **Ubuntu Server 26.04.1 live-server** amd64 ISO into a bootable
**Ubunraid** installer without forking the kernel or the installer: the same
`/casper/vmlinuz` + `/casper/initrd` + subiquity snap are booted, only the GRUB
menu, a NoCloud/autoinstall seed, a branding line and an offline `.deb` pool are
added. See `../docs/ISO-PIPELINE.md` for the specification and
`../docs/ARCHITECTURE.md` for what the installed system is supposed to look
like.

```
isobuild/
  build-iso.sh              base ISO -> ubunraid-<ver>-amd64.iso  (root-free)
  verify-iso.sh             headless qemu install + first-boot API check
  BASE-ISO                  pinned base image (name/size/sha256) -- verification
  seed/user-data.tmpl       autoinstall template (@TOKEN@ substituted at build)
  seed/meta-data            NoCloud meta-data (instance-id must change per build)
  pool/build-pool.sh        closed offline .deb pool (stub + recursive deps)
  pool/check-pool.sh        asserts the pool is closed (used by build-iso too)
  deps.txt                  seed package list (snapraid, mergerfs, samba, ...)
  fixtures/stub-deb/        throwaway `ubunraid` .deb used until the real one
  BUILD-REPORT.txt          what build-iso.sh discovered about THIS base ISO
```

## Status — end-to-end proof

`verify-iso.sh` passes on llpc, in one invocation, from a fresh disk
(2026-12-10, `iso-work/verify-full.log`):

```
verify: late-commands completed (UBUNRAID-LATE: done seen on the serial console)
verify: install phase done: iso-work/verify/disk.qcow2 (7.1G on disk)
verify: API answered: {"need_password": true, "stub": true, "version": "0.0.0-stub", "hostname": "ubunraid", "firstboot_ok": true, "arrays": []}
verify: ssh forward 127.0.0.1:4522 is open

ISO-E2E-PASS
```

Headless EFI install of a 40 G qcow2 (KVM, 3 GiB RAM, 2 vCPU) took ~7 min to
power-off and seconds to serve the API on first boot. The applied layout on that
40 G disk (`fdisk -l` of a raw export of the installed image) is exactly the
spec's:

```
Disklabel type: gpt
img1    2048   2099199  2097152   1G EFI System
img2 2099200   2101247     2048   1M BIOS boot
img3 2101248  65015807  62914560  30G Linux filesystem
                                (sectors 65015808..83886079 left unallocated)
```

## Quick start

```sh
cd ~/Ubunraid-lab/Ubunraid/isobuild

# 1. closed offline package pool (needs network the first time only)
./pool/build-pool.sh -o ~/Ubunraid-lab/iso-work/pool

# 2. build the installer (verifies the base ISO, ~15 s when the tree is cached)
./build-iso.sh ~/Ubunraid-lab/ubuntu-26.04.1-live-server-amd64.iso \
    --unattended -V 0.1.0 \
    -o ~/Ubunraid-lab/iso-work/out/ubunraid-0.1.0-unattended-amd64.iso

# 3. end-to-end proof: install in qemu, boot the result, ask the API
./verify-iso.sh ~/Ubunraid-lab/iso-work/out/ubunraid-0.1.0-unattended-amd64.iso
```

Everything is `set -euo pipefail` + shellcheck-clean. `build-iso.sh`,
`build-pool.sh` and `check-pool.sh` need no root; only qemu wants `/dev/kvm`
(on llpc the user has an ACL on `/dev/kvm`, so `verify-iso.sh` runs without
sudo; it falls back to TCG with a warning if that ever changes).

## Base image verification (mandatory)

`build-iso.sh` refuses to touch an ISO it cannot account for. Before any
extraction or repack work it checks the size, then the sha256, against
`isobuild/BASE-ISO`:

```
name: ubuntu-26.04.1-live-server-amd64.iso
url: https://releases.ubuntu.com/26.04.1/ubuntu-26.04.1-live-server-amd64.iso
size_bytes: 2927861760
sha256: cc8a95cde20f6ced61a322420de00f10cc3c90ced545daa46cb9c1a117f1d927
```

(verified against <https://releases.ubuntu.com/26.04.1/SHA256SUMS> on
2026-12-10). A different file name, a different size or a different digest is a
fatal error. There is no `--no-verify` flag: to build from another base image
you must say so explicitly with `--expect-sha256 <sha>` (or `--pin <file>` for
a new pin file you verified upstream yourself). The digest also keys the
extraction cache, and it is written into `BUILD-REPORT.txt` and
`/ubunraid/branding/version.txt` inside the ISO.

## What the build does

1. **Verify** the base ISO (above) and the free space (~9 GiB needed).
2. **Discover** the boot layout from the ISO itself with
   `xorriso -indev <iso> -report_el_torito plain|as_mkisofs` and
   `-report_system_area plain`. Nothing is hardcoded about this release.
3. **Extract** the whole ISO tree with `xorriso -osirrox on:auto_chmod_on
   -extract /` (no loopback mount, no root). Cached under
   `<work>/tree`, stamped with the base ISO name + sha256, so re-running only
   pays for the repack (~15 s).
4. **Render the seeds** from `seed/user-data.tmpl` into `/nocloud/` and, unless
   `--no-small-seed`, `/nocloud-small/`, plus ISO-root copies
   `/autoinstall.yaml` (`/autoinstall-small.yaml`) — see "Seed discovery".
   The identity password is a random `openssl passwd -6` hash whose plaintext is
   written to `<work>/identity-secret.txt` (mode 600) and never shipped; the
   account is locked again by a late-command.
5. **Publish the pool** at `/pool/ubunraid/` (Ubuntu owns `/pool/main` and
   `/pool/restricted` plus `/dists/resolute`, so a nested directory keeps the
   two repositories apart) and `cp -a` the built pool into it.
6. **Brand**: `.disk/info` becomes `Ubunraid <ver> LTS (based on Ubuntu Server
   26.04.1)` and `/ubunraid/branding/version.txt` records version/base/sha256.
7. **Rewrite `boot/grub/grub.cfg`**: stock preamble minus `timeout`/`default`,
   then `set default=0`, `set timeout=5`, serial terminal setup, the Ubunraid
   entry (and the small-disk entry), then every stock entry verbatim.
8. **Refresh `md5sum.txt`** entries for the files added/changed (the base ISO
   ships one for the "check this disc" item; a stale line would be a lie).
9. **Rebuild** with the replayed boot options (below).
10. **Verify the output**: El Torito report identical to the base ISO (only
    LBAs move), volume id is ours, seed/pool/grub/branding/boot images present,
    Ubunraid entry present and its `linux` line ends with ` ---`.
11. **Write `BUILD-REPORT.txt`**: inputs, the discovered layout, the exact
    xorriso command line used, the seed decision trail, the pool, and the
    base-vs-output El Torito diff.

## The xorriso invocation

The boot sector / El Torito / GPT arrangement is replayed from the base ISO via
`xorriso -indev <base> -report_el_torito as_mkisofs`; `build-iso.sh` tokenises
that report, drops its `-V`, makes the imported-MBR path absolute, and appends
`-r -V <our volume id>`. For the pinned base ISO the resulting command is
(reported verbatim in `BUILD-REPORT.txt`):

```
xorriso -as mkisofs \
  --modification-date=2026082605031200 \
  --grub2-mbr \
  --interval:local_fs:0s-15s:zero_mbrpt,zero_gpt:<base-iso> \
  --protective-msdos-label \
  -partition_cyl_align off \
  -partition_offset 16 \
  --mbr-force-bootable \
  -append_partition 2 28732ac11ff8d211ba4b00a0c93ec93b \
  --interval:local_fs:5707520d-5717815d::<base-iso> \
  -appended_part_as_gpt \
  -iso_mbr_part_type a2a0d0ebe5b9334487c068b6b72699c7 \
  -c /boot.catalog \
  -b /boot/grub/i386-pc/eltorito.img \
  -no-emul-boot -boot-load-size 4 -boot-info-table --grub2-boot-info \
  -eltorito-alt-boot \
  -e --interval:appended_partition_2_start_1426880s_size_10296d:all:: \
  -no-emul-boot -boot-load-size 10296 \
  -r -V 'UBUNRAID-0.1.0' -o <out.iso> <tree>
```

### BIOS and EFI, as discovered in this base ISO

`xorriso -report_el_torito plain` on `ubuntu-26.04.1-live-server-amd64.iso`:

```
El Torito catalog  : 798  1
El Torito cat path : /boot.catalog
El Torito boot img :   1  BIOS  y   none  0x0000  0x00      4         799
El Torito boot img :   2  UEFI  y   none  0x0000  0x00  10296     1426880
El Torito img path :   1  /boot/grub/i386-pc/eltorito.img
El Torito img opts :   1  boot-info-table grub2-boot-info
```

* **BIOS**: image 1 is grub-pc's `boot/grub/i386-pc/eltorito.img` (with
  `--grub2-boot-info`), and the MBR boot code is *imported from the base ISO*
  (`--grub2-mbr --interval:local_fs:0s-15s:...`), not a `-isohybrid-mbr` file.
  The image carries no embedded config, so it reads `/boot/grub/grub.cfg`.
* **EFI**: image 2 is the hidden GPT partition `Appended2` (type GUID
  `c12a7328-f81f-11d2-ba4b-00a0c93ec93b`, i.e. an ESP) which contains
  `EFI/boot/{bootx64.efi (shim), grubx64.efi, mmx64.efi}`. `grubx64.efi`
  (grub 2.14-2ubuntu1) has an embedded prefix and loads `/boot/grub/grub.cfg`
  from the ISO9660 side too.
* **No isolinux at all**: this release has no `isolinux/` directory, no
  `isolinux.bin` El Torito image and no `boot.cat` — the spec's syslinux branch
  does not apply, and there is no second menu file to keep in sync. The base ISO
  mounts `nojoliet`, so `-r` (Rock Ridge) is enough; lowercase-safe paths are
  preserved by Rock Ridge.

**Consequence**: one edit of `boot/grub/grub.cfg` serves BIOS *and* EFI. That
file is 394 bytes in the stock ISO — the whole menu lives there, it is not
generated at boot and there is no chainloaded embedded menu, so no `grub-mkconfig`
and no re-signing is needed (the shim/GRUB binaries are untouched, and the
`---` terminator plus `autoinstall` args are not covered by any signature).
If a future base ISO *does* carry isolinux, `build-iso.sh` reports
`ISOLINUX/SYSLINUX: present` in `BUILD-REPORT.txt` and says plainly that
`grub.cfg` alone is not enough — it will not silently ship a half-patched menu.

### Menu

```
menuentry "Install Ubunraid" {                                  <-- default, 5 s
    linux /casper/vmlinuz autoinstall "ds=nocloud;s=/cdrom/nocloud/" \
          subiquity.autoinstallpath=/cdrom/autoinstall.yaml \
          console=tty1 console=ttyS0,115200n8 ---
}
menuentry "Install Ubunraid (whole disk, for drives under 64 GB)" { ... }
menuentry "Try or Install Ubuntu Server" { ... }   <-- stock, verbatim, below
```

### Four things the real boot taught (each one reproduced in qemu)

* **`ds=nocloud;s=...` must be quoted.** GRUB's parser treats an unquoted `;`
  as a *command separator*: the entry looks fine in the menu, boots, and the
  kernel silently loses every argument after the semicolon (`console=ttyS0`
  included, which makes a headless run look like a hang). `build-iso.sh` emits
  `"ds=nocloud;s=/cdrom/nocloud/"` and its post-build check greps for that
  string in the ISO's own `grub.cfg`.
* **A plain YAML scalar containing `": "` is not a string.** Serial markers
  like `echo "UBUNRAID-LATE: done"` inside a plain scalar turn the list item
  into `{key: value}`, and subiquity then aborts the whole install with
  `Malformed autoinstall in 'late-commands' section`. Every late-command is
  therefore a folded block scalar (`>-`), and `build-iso.sh` asserts that all
  of them are `str` after rendering.
* **The GRUB menu does auto-boot headless** (`-display none`, OVMF, serial to a
  file) once the command line is intact; GRUB-EFI mirrors its output to the
  serial console without any `serial`/`terminal_*` lines. Those lines stay in
  the generated config because the *SeaBIOS* path (grub-pc) needs them -- with
  them removed, a legacy boot produced zero serial output.
* **`shutdown: poweroff` means no "Install complete" screen.** The guest tears
  the live system down (with cosmetic SQUASHFS/loop-device errors at unmount
  time) and prints `reboot: Power down`. `verify-iso.sh` therefore accepts the
  seed's own `UBUNRAID-LATE: done` marker (written straight to `/dev/ttyS0`) or
  `reboot: Power down` as completion evidence, and asserts the marker again
  afterwards as a late-commands check.

## Seed discovery (important, not what the spec assumed)

The spec asked for `autoinstall ds=nocloud;s=/nocloud/`. Two findings from the
pinned ISO's own code (subiquity snap `subiquity_7403.snap`, cloud-init
`26.1-0ubuntu3~26.04.1`):

1. **cloud-init rejects a plain-path `s=`.** `s=` becomes `seedfrom`, and
   `DataSourceNoCloud._load_data` only accepts a `seedfrom` starting with
   `http://`, `https://`, `ftp://` (`ftps://` in the net stage) — anything else
   logs "only uses seeds starting with …" and returns False. A local seed must
   live in `/var/lib/cloud/seed/nocloud/` (inside the live squashfs, not the
   ISO) or on a device with filesystem label `cidata`.
2. **subiquity has its own search** (`server.py:select_autoinstall`):
   `--autoinstall`, then kernel argument `subiquity.autoinstallpath=`, then
   `/autoinstall.yaml`, then the autoinstall cloud-init extracted, then
   `/cdrom/autoinstall.yaml` — the **root of the boot medium**.

So the build keeps `ds=nocloud;s=/cdrom/nocloud/` (harmless, spec-mandated, and
correct if cloud-init ever supports path seeds) **and** puts the same rendered
seed at the ISO root as `autoinstall.yaml` / `autoinstall-small.yaml`, pointed at
by `subiquity.autoinstallpath=`. Casper mounts the boot medium at `/cdrom`, so
the ISO-root files are readable as `/cdrom/…` in the live system, and
`/cdrom/nocloud/` really is the seed directory there.

The seed itself (`seed/user-data.tmpl`, with the verified schema notes in its
header):

* `version: 1` (only accepted value), `interactive-sections: [storage]`,
  `locale: en_US.UTF-8`, `refresh-installer.update: false`,
  `ubuntu-pro.client: disabled`, `snaps: []` (this release's key is `snaps`,
  `snap` would be dropped as an unknown key), `user-data: {users: []}`,
  `ssh` with `allow-pw: false`, `shutdown: poweroff`.
* `identity`: one placeholder user `ubunraid`, password = throwaway random
  sha512-crypt, re-locked by a late-command. The real admin credential is created
  in the web UI on first boot (Unraid 7.4.1's set-password screen).
* `storage.config` is curtin `storage_version: 2` actions: GPT disk (largest,
  `grub_device: true`), 1 G ESP (`flag: boot`, `grub_device: true`, FAT32,
  mounted `/boot/efi`), 1 M `bios_grub`, then root ext4 of `size: @ROOT_SIZE@`
  (default 30 G). Everything after the root partition stays **unallocated** —
  that is the space the boot-device-mode logic partitions later. The
  `nocloud-small` variant uses `size: -1` (whole disk) for drives under 64 GB.
* `late-commands`: bind-mount `/cdrom` + `/dev`, `/proc`, `/sys` into `/target`,
  write `/etc/apt/sources.list.d/ubunraid-local.list` pointing at
  `file:/cdrom/pool/ubunraid`, `apt-get update`/`install` with an isolated
  `Dir::State::Lists` (so no network and no Ubuntu mirror is needed), enable
  `ubunraid.service`/`ubunraid-firstboot.service`/`ssh.service`, lock the
  placeholder user, then a set of `test`/`grep` assertions that abort the install
  loudly if the result is not what we expect. `in-target` is not part of the
  snap, hence `chroot /target …` everywhere.

### `--unattended` exists because subiquity ignores a storage config it must ask about

Listing `storage` in `interactive-sections` makes the filesystem controller
interactive, and `apply_autoinstall_config()` — the only caller of
`convert_autoinstall_config()` — is *skipped for interactive controllers*
(`server/controller.py:125-150`, `server.py:568`, `filesystem.py:633`). In other
words: with `[storage]` the operator picks the layout in the UI and the seed's
carefully derived partitioning is not applied.

That is the spec's intent (the operator keeps the storage screen) but it also
means the unattended/fleet path must not list it. `--unattended`
(= `--no-interactive-storage`) renders `interactive-sections: []`, which is what
`verify-iso.sh` requires — a headless test cannot answer a prompt, and the
script refuses such an ISO with an explanatory error instead of timing out.

## The offline pool

```sh
./pool/build-pool.sh -o <pool-dir> [--deps-file deps.txt] [--keep-existing]
./pool/check-pool.sh <pool-dir> [--base-manifest <manifest>]
```

`apt-get install --download-only` is deliberately **not** used: it skips
packages already installed on the build host, which are exactly the ones a fresh
target may lack. Instead `build-pool.sh` builds the stub `ubunraid` .deb, takes
its declared `Depends`/`Pre-Depends` plus `deps.txt` as the seed set, resolves
the closure recursively with `apt-cache depends --recurse --no-recommends
--no-suggests --no-conflicts --no-breaks --no-replaces --no-enhances
--no-recommends` against the *host's* apt metadata (same release as the base
ISO), downloads the missing ones with `apt-get download`, and writes a flat
repository with `dpkg-scanpackages` (`Packages`, `Packages.gz`, `Release`).
`check-pool.sh` then asserts every `Depends`/`Pre-Depends` term of every .deb
resolves inside the pool (alternatives and virtual provides count, and
`--base-manifest` may count the ISO's `casper/ubuntu-server-minimal.ubuntu-server.manifest.full`);
a non-closed pool is a build failure.

Current state: **126 debs / 47 MB**, closed. Ubuntu occupies `/pool/{main,restricted}`
on the ISO, so the pool is published at `/pool/ubunraid/`.

### Repository trust (decision)

The pool is **unsigned**: `deb [trusted=yes] file:/cdrom/pool/ubunraid ./` plus
`-o Acquire::AllowInsecureRepositories=true
-o APT::Get::AllowUnauthenticated=true`, only during the install's own
`apt-get` runs, with `Dir::Etc::sourceparts=/dev/null` so nothing else is
consulted. The content is Ubuntu-archive content plus our own package, the
medium is the installer the operator already fully controls, and an attacker who
can rewrite the ISO can skip apt entirely. The alternative — generate an
ephemeral GPG key at build time, `gpg --export` it into the tree, and
`apt-key`/`trusted.gpg.d` it in a late-command — is one extra build dependency
(gnupg) and one more failure mode, and buys nothing against the realistic threat
model. If you want it anyway, that is the place to add it; keep `--pin` honest in
either case.

## verify-iso.sh

```sh
./verify-iso.sh [iso] [--disk-size 40G] [--ram 3072] [--cpus 2]
                [--install-timeout 2700] [--boot-timeout 600] [--bios]
                [--skip-install] [--fresh yes|no] [--http-port 4580] [--ssh-port 4522]
```

1. **Static ISO assertions** via xorriso (no VM): `Install Ubunraid` present in
   the ISO's `grub.cfg`, stock entry still below it, `/nocloud/{user-data,
   meta-data}`, `/pool/ubunraid/Packages.gz`, `/ubunraid/branding/version.txt`
   present; refuses to continue if the ISO's seed keeps `storage` interactive.
2. **Phase 1 (install)**: `qemu-system-x86_64 -machine q35 -enable-kvm`, OVMF
   (`OVMF_CODE_4M.fd` read-only + a private copy of `OVMF_VARS_4M.fd`),
   `-cdrom <iso> -boot order=dc`, 40 G qcow2 on virtio, user-net with
   `hostfwd 4580->80, 4522->22`, `-serial file:…/serial.log`, `-monitor
   unix:…/ubunraid-vm.sock`, `-display none -no-reboot`. It then *polls the
   serial log* (never fixed sleeps): boot markers → autoinstall markers →
   completion markers (`Install complete`, `UBUNRAID-LATE: done`, or
   `reboot: Power down`), with `installer_error()` watching for
   `Traceback`/`subiquity crashed`/`autoinstall failed`/`Kernel panic`/
   `UBUNRAID-LATE FAIL` on every poll so a failure is reported at the stage and
   second that produced it. `shutdown: poweroff` in the seed ends the phase
   (powerdown via our own monitor socket, then our own pid, if the guest is
   stubborn). The vars file is *not* reset between phases, so the EFI entry the
   installer wrote to NVRAM is what phase 2 boots from.
3. **Phase 2 (first boot)**: same disk, no ISO, `-boot order=c`; the serial wait
   is advisory (the installed GRUB may carry no `console=`), the poll of
   `http://127.0.0.1:4580/api/status` is authoritative and asserts
   `"need_password": true`; the ssh forward on 4522 is reported too.
4. Prints **`ISO-E2E-PASS`** with the ISO, disk and API line, or
   `ISO-E2E-FAIL at stage: <stage>` plus the last 40 serial lines. Artifacts:
   `phase1-install-clean.log`, `phase2-serial.log`, `api-status.json`,
   `qemu.log` under `<work>/verify/`.

Observed on llpc (KVM, 3 GiB / 2 vCPU, 40 G qcow2, headless EFI): power-on to
`UBUNRAID-LATE: start 0.1.0` in ~4 min (base install incl. curtin + unattended
upgrades over user-net), `UBUNRAID-LATE: done` and `reboot: Power down` at
~7 min, installed disk 6.5 G, and the API answering seconds after phase 2
starts:

```
verify: API answered: {"need_password": true, "stub": true, "version": "0.0.0-stub", "hostname": "ubunraid", "firstboot_ok": true, "arrays": []}
verify: ssh forward 127.0.0.1:4522 is open

ISO-E2E-PASS
```

Host hygiene: RAM is capped at 4096 MiB by the script (default 3072), only one
VM at a time, ports 45xx only, and the pid it may kill is its own child re-checked
against its monitor socket path — the other lab's VM (`unraid-vm`, hostfwd
3122/3128/3123, files under `~/unraid-crack`) is never touched. `/dev/kvm` on
llpc is ACL-writable for `graffunder`, so no sudo is needed; without it the
script warns about TCG (an hour-plus install) rather than failing.

## Replacing the stub with the real `ubunraid` package

The E2E currently installs `ubunraid_0.0.0-stub_amd64.deb` from
`fixtures/stub-deb/`: `postinst` enables + starts `ubunraid.service`, whose
`ExecStart` is a `python3 -m http.server` on :80 serving
`{"need_password":true,...}` at `/api/status`, and it ships
`/etc/ubunraid/config.json`, `/etc/ssh/sshd_config.d/50-ubunraid.conf`,
`/usr/share/ubunraid/STUB` and a sample netplan drop-in under
`/usr/share/ubunraid/netplan/` (not `/etc/netplan/`: the seed already writes a
match-all DHCP config there and two `dhcp4: true` sections would contend).

To swap it for the real package:

* Point `build-pool.sh --stub-deb <real .deb>` (default: build the stub) at the
  real `ubunraid` .deb. Keep the *name* `ubunraid` — the seed installs the
  package by name (`@UBUNRAID_PACKAGES@`) and `deps.txt` documents the runtime
  closure it must declare.
* The real package must declare the `Depends` in `fixtures/stub-deb/control`
  (`snapraid, mergerfs, smartmontools, samba, smbclient, samba-common-bin,
  zram-tools, msmtp, adduser`) — the pool's closure is computed from them, so
  new dependencies mean rebuilding the pool (`check-pool.sh` catches a stale
  pool, and `build-iso.sh` refuses to publish an unclosed one).
* It must ship `ubunraid.service`, `ubunraid-firstboot.service` and
  `/etc/ubunraid/config.json`, because the seed's late-commands `systemctl
  enable` those units and then `test` for their unit files; keep
  `/etc/ssh/sshd_config.d/50-ubunraid.conf` or drop that assertion.
* `/api/status` must keep returning `need_password: true` before an admin
  exists — that is the contract `verify-iso.sh` asserts, mirroring Unraid's
  first-boot set-password screen.
* The stub's `http.server` unit is the only thing that answers on :80 during the
  E2E. The real daemon binds 0.0.0.0:80/443 per ARCHITECTURE.md; if it needs the
  bootfree cache or an array to exist first, make sure `/api/status` answers
  early, otherwise phase 2 of `verify-iso.sh` will time out. Consider adding a
  `--api-path`/`--expect` option pair instead of hardcoding, if the JSON shape
  grows.

## Caveats

* `verify-iso.sh` needs the `--unattended` ISO; the shippable default ISO stops
  at the storage screen on purpose (and the verifier refuses the other kind with
  an explanatory error instead of timing out).
* The **`<64 GB` branch** is covered statically (second menu entry,
  `/nocloud-small/`, `size: -1` asserted in the rendered YAML) but the E2E
  installs the 30 G-root seed on a 40 G disk. To boot-test the small variant,
  build with `--root-size -1` (or select entry 2 over the monitor socket).
* The **legacy/SeaBIOS path** is reproduced byte-for-byte (El Torito report is
  diffed against the base ISO) and `verify-iso.sh --bios` exists, but the E2E
  evidence above is the EFI path. The grub `serial`/`terminal_*` lines matter
  only there: a SeaBIOS boot without them produced no serial output at all.
* The **pool install is genuinely offline** (`file:/cdrom/pool/ubunraid`,
  isolated `Dir::State::Lists`) and was proven inside the installer. The
  installer's own `run_unattended_upgrades` step is not ours: it uses whatever
  mirror the seeded netplan brought up, so it is slow with network and a
  harmless no-op without it. Set `apt: sources: []`/disable unattended upgrades
  in a later revision if a fully-offline install must be guaranteed fast.
* `shutdown: poweroff` produces cosmetic `SQUASHFS error: Failed to read block`
  and `Could not detach loopback` lines while the live system unmounts, right
  before `reboot: Power down`. They are not install failures.
* `md5sum.txt` is refreshed for files we add/change only; nothing verifies it
  automatically.
* Rebuilds reuse `<work>/tree` keyed by base-ISO sha256; `--clean` forces a
  fresh extraction (needed if you edit the tree by hand).
* `--modification-date` is replayed from the base ISO, so the output is
  byte-stable for identical inputs except for the ISO's own timestamping of the
  new files.
* The stock ISO's `grub.cfg` contains a stray bare `grub_platform` line, so
  every boot (stock or Ubunraid) prints `error: can't find command
  'grub_platform'.` before the menu. It is upstream's, harmless, and kept as-is.
