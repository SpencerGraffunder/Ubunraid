#!/usr/bin/env bash
# launch-ubunraid-vm.sh — boot an INSTALLED Ubunraid disk in qemu (no ISO),
# next to the Unraid 7.4.1 reference VM (which uses hostfwd 3122/3128/3123
# and lives in ~/unraid-crack). Web UI on http://127.0.0.1:3180, ssh on 3124.
#
#   scripts/launch-ubunraid-vm.sh [disk.qcow2] [--ram 3072] [--cpus 2] [--lan]
#
# First run this after isobuild/verify-iso.sh, which leaves the installed
# disk at <lab>/iso-work/verify/disk.qcow2. The disk is copied first, so the
# verified artifact stays pristine. OVMF (EFI) like the installer; if the
# host lost /dev/kvm access it warns (TCG would crawl).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LAB="${UBUNRAID_LAB:-$HERE/../..}"
# $1 is the disk only when it is not a flag — `launch.sh --ram 2048` (no disk
# arg) must not swallow "--ram" as the image path.
DISK_IN=""
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then DISK_IN="$1"; shift; fi
[ -n "$DISK_IN" ] || DISK_IN="$LAB/iso-work/verify/disk.qcow2"
RUNDIR="${UBUNRAID_VM_RUN:-$LAB/iso-work/live-vm}"
RAM=3072 CPUS=2 BIND=127.0.0.1
while [ $# -gt 0 ]; do case "$1" in
  --ram) RAM="$2"; shift 2 ;; --cpus) CPUS="$2"; shift 2 ;;
  --lan) BIND="0.0.0.0"; shift ;;
  *) echo "unknown arg: $1" >&2; exit 2 ;;
esac; done

[ -f "$DISK_IN" ] || { echo "no installed disk at $DISK_IN (run isobuild/verify-iso.sh first)" >&2; exit 1; }
OVMF_CODE=/usr/share/OVMF/OVMF_CODE_4M.fd
OVMF_VARS_SRC=/usr/share/OVMF/OVMF_VARS_4M.fd
# An installed disk brings its own firmware vars next to it (verify-iso
# leaves OVMF_VARS.fd beside disk.qcow2) holding the EFI boot entry for
# that disk; booting such a disk with pristine vars makes OVMF fall back
# to a cold ESP probe, which crawls for minutes on this host.
DISK_DIR="$(cd "$(dirname "$DISK_IN")" && pwd)"
if [ -f "$DISK_DIR/OVMF_VARS.fd" ]; then OVMF_VARS_SRC="$DISK_DIR/OVMF_VARS.fd"; fi
[ -r "$OVMF_CODE" ] || { echo "missing $OVMF_CODE (apt install ovmf)" >&2; exit 1; }

mkdir -p "$RUNDIR"
cp -n "$DISK_IN" "$RUNDIR/disk.qcow2"
[ -f "$RUNDIR/vars.fd" ] || cp "$OVMF_VARS_SRC" "$RUNDIR/vars.fd"

[ -e /dev/kvm ] || echo "WARN: no /dev/kvm — TCG will be very slow" >&2

exec qemu-system-x86_64 \
  -machine q35 -enable-kvm -cpu host \
  -m "$RAM" -smp "$CPUS" \
  -drive file="$RUNDIR/disk.qcow2",if=virtio,format=qcow2 \
  -drive file="$RUNDIR/vars.fd",if=pflash,format=raw \
  -drive file="$OVMF_CODE",if=pflash,format=raw,readonly=on \
  -netdev "user,id=n0,hostfwd=tcp:$BIND:3180-:80,hostfwd=tcp:$BIND:3124-:22" \
  -device virtio-net-pci,netdev=n0 \
  -serial "file:$RUNDIR/serial.log" \
  -monitor "unix:$RUNDIR/monitor.sock,server=on,wait=off" \
  -display none -no-reboot
