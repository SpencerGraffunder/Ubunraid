#!/usr/bin/env bash
# Build the ubunraid STUB .deb used by the ISO pipeline E2E test.
#
#   build-stub-deb.sh [-o OUTDIR] [-V VERSION] [-a ARCH] [--deps-file FILE]
#
# Prints the absolute path of the produced .deb on the last line of stdout.
# Root-free: dpkg-deb -b --root-owner-group fakes uid/gid 0.
set -euo pipefail

usage() {
	sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
}

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$HERE/build"
VERSION="0.0.0-stub"
ARCH="amd64"
DEPS_FILE="$HERE/../../deps.txt"

while [ $# -gt 0 ]; do
	case "$1" in
	-o | --outdir)
		OUT_DIR="$2"
		shift 2
		;;
	-V | --version)
		VERSION="$2"
		shift 2
		;;
	-a | --arch)
		ARCH="$2"
		shift 2
		;;
	--deps-file)
		DEPS_FILE="$2"
		shift 2
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "build-stub-deb.sh: unknown argument: $1" >&2
		exit 2
		;;
	esac
done

[ -f "$DEPS_FILE" ] || {
	echo "build-stub-deb.sh: dependency list not found: $DEPS_FILE" >&2
	exit 1
}

# Depends: list = deps.txt, comma separated, comments stripped.
DEPS="$(sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$DEPS_FILE" | grep -v '^$' | paste -sd, -)"
DEPS="$(printf '%s' "$DEPS" | sed -e 's/,/, /g')"

STAGE="$OUT_DIR/stub-$(printf '%s' "$VERSION" | tr -c 'a-zA-Z0-9._-' '_')$$"
rm -rf "$STAGE"
mkdir -p "$STAGE/DEBIAN" "$OUT_DIR"
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1735689600}"

cp -a "$HERE/rootfs/." "$STAGE/"
sed -e "s|@VERSION@|$VERSION|g" \
	-e "s|@ARCH@|$ARCH|g" \
	-e "s|@DEPS@|$DEPS|g" \
	-e "s|@INSTALLED_SIZE@|$(du -ks "$STAGE" | cut -f1)|g" \
	"$HERE/DEBIAN/control.in" >"$STAGE/DEBIAN/control"
install -m 0755 "$HERE/DEBIAN/postinst" "$STAGE/DEBIAN/postinst"

# Ship the units already enabled: a plain `ln -s` into
# multi-user.target.wants survives a chroot install where systemctl cannot
# run. postinst additionally runs deb-systemd-helper for correctness.
for unit in ubunraid.service ubunraid-firstboot.service; do
	[ -f "$STAGE/usr/lib/systemd/system/$unit" ] || {
		echo "build-stub-deb.sh: missing unit $unit" >&2
		exit 1
	}
	mkdir -p "$STAGE/etc/systemd/system/multi-user.target.wants"
	ln -sf "/usr/lib/systemd/system/$unit" \
		"$STAGE/etc/systemd/system/multi-user.target.wants/$unit"
done

chmod 0644 "$STAGE/usr/lib/ubunraid/stub-api.py" 2>/dev/null || true
find "$STAGE" -type d -exec chmod 0755 {} +
find "$STAGE/etc/ssh/sshd_config.d" -type f -exec chmod 0644 {} + 2>/dev/null || true

DEB="$OUT_DIR/ubunraid_${VERSION}_${ARCH}.deb"
rm -f "$DEB"
dpkg-deb --root-owner-group -b "$STAGE" "$DEB" >/dev/null
rm -rf "$STAGE"

# Sanity: the control metadata the pool builder relies on must be readable.
dpkg-deb -f "$DEB" Package Version Architecture Depends >/dev/null
printf '%s\n' "$DEB"
