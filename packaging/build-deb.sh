#!/usr/bin/env bash
# build-deb.sh — assemble the real ubunraid .deb from packaging/rootfs + the
# built daemon binary. No fakeroot needed (dpkg-deb --root-owner-group).
#
#   packaging/build-deb.sh --version 0.1.0 [-o OUTDIR] [--binary PATH]
#
# Depends are generated from isobuild/deps.txt with the SAME normalisation the
# stub package used, because the ISO's offline pool closure is computed from
# this package's declared dependencies (isobuild/pool/build-pool.sh).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
VERSION="" OUTDIR="$REPO/dist" BINARY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    -o)        OUTDIR="$2"; shift 2 ;;
    --binary)  BINARY="$2"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "build-deb: unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VERSION" ] || { echo "build-deb: --version is required" >&2; exit 2; }
BINARY="${BINARY:-$REPO/daemon/dist/ubunraid}"
[ -x "$BINARY" ] || { echo "build-deb: daemon binary not found/executable: $BINARY (run 'make daemon')" >&2; exit 1; }
command -v dpkg-deb >/dev/null || { echo "build-deb: dpkg-deb not found" >&2; exit 1; }

ARCH="$(dpkg --print-architecture)"
DEPS="$(sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$REPO/isobuild/deps.txt" | grep -v '^$' | paste -sd, -)"
DEPS="$(printf '%s' "$DEPS" | sed -e 's/,/, /g')"

STAGE="$OUTDIR/pkg-ubunraid-$VERSION"
rm -rf "$STAGE"; mkdir -p "$STAGE" "$OUTDIR"
cp -a "$HERE/rootfs/." "$STAGE/"
mkdir -p "$STAGE/DEBIAN" "$STAGE/usr/bin"
install -m 0755 "$BINARY" "$STAGE/usr/bin/ubunraid"

# Enabled-at-install symlinks, so the units are enabled even when dpkg runs in
# an installer chroot without systemctl (postinst repeats them for deb-systemd-
# helper tracking; same mechanism the stub proved in the ISO E2E).
for u in ubunraid.service ubunraid-firstboot.service; do
  [ -f "$STAGE/usr/lib/systemd/system/$u" ] || { echo "build-deb: missing unit $u" >&2; exit 1; }
  mkdir -p "$STAGE/etc/systemd/system/multi-user.target.wants"
  ln -sfn "/usr/lib/systemd/system/$u" "$STAGE/etc/systemd/system/multi-user.target.wants/$u"
done
cp -a "$HERE/DEBIAN/postinst" "$STAGE/DEBIAN/postinst"
chmod 0755 "$STAGE/DEBIAN/postinst"

SIZE="$(du -sk "$STAGE" | awk '{print $1}')"
{
  echo "Package: ubunraid"
  echo "Version: $VERSION"
  echo "Section: admin"
  echo "Priority: optional"
  echo "Architecture: $ARCH"
  echo "Maintainer: Ubunraid <ubunraid@localhost>"
  echo "Homepage: https://github.com/SpencerGraffunder/Ubunraid"
  echo "Depends: $DEPS"
  echo "Installed-Size: $SIZE"
  echo "Description: Ubunraid NAS daemon (multi-array snapraid+mergerfs, web UI)"
  echo " The Ubunraid server daemon: manages multiple parity arrays (snapraid v0)"
  echo " pooled into shares (mergerfs), cache tiers with the mover, SMB/NFS"
  echo " exports, Docker, and the embedded Unraid-style web UI on :80."
} > "$STAGE/DEBIAN/control"

OUT="$OUTDIR/ubunraid_${VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group --build "$STAGE" "$OUT" >/dev/null
rm -rf "$STAGE"
dpkg-deb --info "$OUT" | sed -n '/Package:/,/Description/p' >/dev/null   # sanity parse
echo "$OUT"
