# Ubunraid ISO pipeline — specification

Goal: `isobuild/build-iso.sh <base-ubuntu-server.iso> [-o out.iso]` produces a
bootable amd64 installer ISO that *is* the stock Ubuntu Server (subiquity)
installer, visually near-identical, but:

1. Boot menu gets a new default first entry **"Install Ubunraid"** (5 s
   timeout, original "Try or Install Ubuntu Server" kept below it). The
   Ubunraid entry boots the same kernel/initrd with
   `autoinstall ds=nocloud;s=/nocloud/ ---` appended.
2. Autoinstall seed at ISO path `/nocloud/{meta-data,user-data}` (NoCloud
   datasource served from the boot media): fully unattended **except**
   `interactive-sections: [storage]` so the operator still picks the target
   disk (internal SSD or USB stick) in the normal storage UI. Identity section
   is automated (single disabled placeholder user; real admin credentials are
   set in the web UI on first boot — mirrors Unraid 7.4.1's set-password
   screen).
3. Layout (automated): GPT — 1 GB ESP (`/boot/efi`, vfat), 30 GB ext4 `/`,
   **remaining space left unallocated** (that free space is what the
   `bootfree` array cache feature later partitions on demand — see
   ARCHITECTURE.md). If the chosen disk is < 64 GB fall back to `/` = whole
   disk minus 1 GB ESP (no room for bootfree; fine).
4. Ubunraid packages are installed **offline from the ISO itself**: base ISO
   copied to build tree, `.deb` pool appended at `pool/` (debs +
   `Packages.gz` via `dpkg-scanpackages`), and autoinstall late-commands add
   `deb [trusted=yes] file:/cdrom/pool ./` + `apt-get update -o
   Acquire::AllowInsecureRepositories=true` + install list:
   `ubunraid snapraid mergerfs smartmontools samba smbclient
   samba-common-bin zram-tools msmtp` (ubunraid .deb depends pull the rest;
   the pool must be closed: build-iso.sh resolves and downloads every
   dependency recursively with `apt-get download` against the SAME release as
   the base ISO, inside a matching container/chroot or via
   `apt-get install --download-only` on a same-release host).
5. late-commands (target chroot via `in-target` from subiquity's
   `curtin/commands/curthooks.py` helpers — use `chroot /target ...` form
   which works with `late-commands`):
   - `apt-get -y install` the list above (from file:/cdrom/pool)
   - `systemctl enable ubunraid.service ubunraid-firstboot.service ssh.service`
   - `printf 'auto\n' > /etc/ubunraid/state/mode` placeholder? NO — mode is
     decided at first boot; ensure `/etc/ubunraid/` exists with default
     config.json shipped by the package instead.
   - netplan: package ships `/etc/netplan/90-ubunraid.yaml` (match-all
     dhcp4) — nothing for installer to do; do NOT delete installer's netplan.
   - SSH: `sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/'`
     etc. via package drop-in `/etc/ssh/sshd_config.d/50-ubunraid.conf`
     (package-provided; late-commands only enable service).
   - remove cloud-init's default user creation noise: `users: []` in seed.
6. GRUB/syslinux surgery (must survive both EFI and legacy BIOS boot paths):
   - unpack base ISO (preserve Rock Ridge/joliet? copy with `cp -a` after
     loop-mount `-o ro,exec,loop`).
   - EFI: edit `boot/grub/grub.cfg` — duplicate the default menu entry, title
     `Install Ubunraid`, append args `autoinstall ds=nocloud;s=/nocloud/`, set
     it entry 0, keep timeout 5 with the Ubuntu entry after.
   - Legacy BIOS path: inspect which bootloader image the ISO ships
     (syslinux `boot.cat`/`isolinux/` or grub-pc). Patch whichever exists
     (add same entry to `isolinux.cfg` `append` line or grub-standalone
     config). If the release is EFI-only, skip with a loud note in
     `isobuild/BUILD-REPORT.txt`.
   - Rebuild with exact el-torito reproduction:
     `xorriso -as mkisofs -r -V UBUNRAID_$(date +%Y%m%d) -J -o $OUT \
        -isohybrid-mbr $tree/boot/grub/i386-pc/protective or mbr.bin \
        -c boot.cat -b boot/grub/i386-pc/eltorito.img -no-emul-boot \
        -boot-load-size 4 -boot-info-table --grub2-boot-info \
        -eltorito-alt-boot -e boot/grub/efi.img -no-emul-boot \
        -isohybrid-gpt-basboot $tree`
     (verify by `xorriso -indev` diffing boot info vs original; adjust to the
     actual ISO's layout — inspect first, don't assume).
7. Branding (light-touch, same installer look): change volume label to
   `UBUNRAID-<ver>`, add `/ubunraid/branding/{version.txt}`, set
   `.disk/info` text to `Ubunraid 0.1.0 LTS (based on Ubuntu Server 26.04.1)`.
   Do not restyle subiquity screens in v1.
8. `isobuild/verify-iso.sh <out.iso>`: boots the ISO in qemu (q35, EFI via
   `-bios /usr/share/OVMF/OVMF_CODE.fd` matching host, 4 G RAM, one 20 G test
   target disk) **headless with serial console**, asserts GRUB menu shows
   `Install Ubunraid`, then selects it via `-monitor sendkey` or grub
   default-timeout auto-boot and waits for subiquity network + autoinstall
   progress lines on serial (`cloud-init/subiquity` markers), then a full
   unattended install to the target disk, poweroff, then boots the installed
   disk and curls `http://<guest>:/api/status` via hostfwd expecting JSON
   `need_password:true` → prints `ISO-E2E-PASS`.

Deliverables: `isobuild/build-iso.sh`, `isobuild/verify-iso.sh`,
`isobuild/seed/{user-data,meta-data}` template (variables: pool path, version),
`isobuild/README.md` with the exact xorriso invocation discovered for the
pinned base ISO + notes on both BIOS paths. Everything shellcheck-clean,
`set -euo pipefail`, root-free build (only verify-iso needs sudo/qemu).

Environment facts (llpc build lab): qemu 8.x with /usr/bin/qemu-system-x86_64,
OVMF at /usr/share/OVMF/, base ISO
`~/Ubunraid-lab/ubuntu-26.04.1-live-server-amd64.iso`, host is Ubuntu 26.04
(matches base release → dependency download resolution can run on host with
`apt-get download` + universe enabled). Do NOT touch anything under
`~/unraid-crack/` except read-only. No writes outside `~/Ubunraid-lab/`.
