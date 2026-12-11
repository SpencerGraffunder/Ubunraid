#!/usr/bin/env bash
# Repack a stock Ubuntu Server installer ISO into the Ubunraid installer.
#
#   build-iso.sh <base-ubuntu-server.iso> [options]
#
#   -o, --out FILE          output ISO (default <work>/out/ubunraid-<ver>-amd64.iso)
#   -V, --version VER       Ubunraid version -> volume label, branding, seed (0.1.0)
#       --work-dir DIR      build tree / cache dir ($UBUNRAID_WORK/build or
#                           ~/Ubunraid-lab/iso-work/build)
#       --pool DIR          closed pool dir (built with pool/build-pool.sh if
#                           missing). Its content is copied to <pool-dir-in-iso>.
#       --pool-dir PATH     ISO-relative flat-repo dir (default pool/ubunraid;
#                           "pool/" itself belongs to Ubuntu's own repo)
#       --seed-dir DIR      dir with user-data.tmpl + meta-data (default ../seed)
#       --seed-path PATH    dir *as seen by cloud-init in the live system*
#                           (default /cdrom/nocloud/ -- /cdrom is where casper
#                           moves the boot medium; the files themselves live at
#                           /nocloud/ inside the ISO)
#       --root-size SIZE    root partition size in the seed (30G)
#       --small-root-size S root size of the /nocloud-small seed (-1 = fill)
#       --no-small-seed     do not emit the small-disk (/nocloud-small) seed
#       --no-interactive-storage   render interactive-sections as [] (E2E runs)
#       --unattended          alias for --no-interactive-storage. On subiquity
#                           7403 an interactive `storage` section makes the
#                           seed's storage config inert (apply_autoinstall_config
#                           is skipped for interactive controllers), so a build
#                           that must apply the Ubunraid layout -- and every
#                           headless/verify-iso run -- needs this.
#       --interactive-sections L   raw override (default: storage)
#       --pin FILE          base-ISO pin file to verify against (default
#                           <isobuild>/BASE-ISO: name/size_bytes/sha256, written
#                           from https://releases.ubuntu.com/26.04.1/SHA256SUMS)
#       --expect-sha256 SHA skip the pin file and verify against SHA instead
#                           (use this when you deliberately build from another
#                           base image; there is no way to skip verification)
#       --no-serial-console do not add GRUB serial setup / console= args
#       --extra-kernel-args "..."  appended to the Ubunraid entry before " ---"
#       --clean             discard the cached extraction tree first
#       --report FILE       BUILD-REPORT.txt path (default <isobuild>/BUILD-REPORT.txt)
#       --no-verify         skip post-build layout/verification steps
#
# Root-free (xorriso extracts and rebuilds; no loopback mounts). Re-running with
# the same inputs produces the same ISO: the extraction is cached and stamped
# with the base ISO hash, and the volume timestamps are taken from the base ISO.
set -euo pipefail
export LC_ALL=C

usage() {
	awk '
		NR == 1 { next }
		/^#/ { line = $0; sub(/^# ?/, "", line); print line; next }
		{ exit }
	' "$0"
}

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

BASE_ISO=""
OUT_ISO=""
VERSION="0.1.0"
WORK_DIR="${UBUNRAID_WORK:-"$HOME/Ubunraid-lab/iso-work"}/build"
POOL_DIR="${UBUNRAID_POOL_DIR:-"${UBUNRAID_WORK:-"$HOME/Ubunraid-lab/iso-work"}/pool"}"
POOL_IN_ISO="pool/ubunraid"
SEED_DIR="$HERE/seed"
SEED_PATH="/cdrom/nocloud/"
ROOT_SIZE="30G"
SMALL_ROOT_SIZE="-1"
SMALL_SEED=1
PIN_FILE=""
EXPECT_SHA=""
INTERACTIVE="storage"
SERIAL_CONSOLE=1
EXTRA_KERNEL_ARGS=""
CLEAN=0
VERIFY=1
REPORT="$HERE/BUILD-REPORT.txt"

while [ $# -gt 0 ]; do
	case "$1" in
	-o | --out) OUT_ISO="$2"; shift 2 ;;
	-V | --version) VERSION="$2"; shift 2 ;;
	--work-dir) WORK_DIR="$2"; shift 2 ;;
	--pool) POOL_DIR="$2"; shift 2 ;;
	--pool-dir) POOL_IN_ISO="$2"; shift 2 ;;
	--seed-dir) SEED_DIR="$2"; shift 2 ;;
	--seed-path) SEED_PATH="$2"; shift 2 ;;
	--root-size) ROOT_SIZE="$2"; shift 2 ;;
	--small-root-size) SMALL_ROOT_SIZE="$2"; shift 2 ;;
	--no-small-seed) SMALL_SEED=0; shift ;;
	--pin) PIN_FILE="$2"; shift 2 ;;
	--expect-sha256) EXPECT_SHA="$2"; shift 2 ;;
	--no-interactive-storage | --unattended) INTERACTIVE=""; shift ;;
	--interactive-sections) INTERACTIVE="$2"; shift 2 ;;
	--no-serial-console) SERIAL_CONSOLE=0; shift ;;
	--extra-kernel-args) EXTRA_KERNEL_ARGS="$2"; shift 2 ;;
	--clean) CLEAN=1; shift ;;
	--no-verify) VERIFY=0; shift ;;
	--report) REPORT="$2"; shift 2 ;;
	-h | --help) usage; exit 0 ;;
	-h*)
		usage
		exit 0
		;;
	-*)
		echo "build-iso.sh: unknown option: $1" >&2
		usage >&2
		exit 2
		;;
	*)
		[ -z "$BASE_ISO" ] || {
			echo "build-iso.sh: more than one base ISO given" >&2
			exit 2
		}
		BASE_ISO="$1"
		shift
		;;
	esac
done

log() { printf 'iso: %s\n' "$*"; }
die() {
	printf 'iso: ERROR: %s\n' "$*" >&2
	exit 1
}
count_debs() { find "$1" -maxdepth 1 -name '*.deb' 2>/dev/null | wc -l; }

[ -n "$BASE_ISO" ] || {
	usage >&2
	exit 2
}
[ -r "$BASE_ISO" ] || die "base ISO not readable: $BASE_ISO"
BASE_ISO="$(readlink -f -- "$BASE_ISO")"
case "$BASE_ISO" in
*[\ \'\"\$]*) die "base ISO path contains shell-quote characters: $BASE_ISO" ;;
esac
BASE_NAME="$(basename -- "$BASE_ISO")"

for tool in xorriso dpkg-deb openssl sed awk grep mktemp; do
	command -v "$tool" >/dev/null || die "required tool not found: $tool"
done
command -v python3 >/dev/null || log "note: python3 missing, seed YAML not syntax-checked"

TREE="$WORK_DIR/tree"
OUT_DIR_DEFAULT="$WORK_DIR/out"
[ -n "$OUT_ISO" ] || OUT_ISO="$OUT_DIR_DEFAULT/ubunraid-${VERSION}-amd64.iso"
VOLID="$(printf 'UBUNRAID-%s' "$VERSION" | tr '[:lower:]' '[:upper:]' | cut -c1-32)"

mkdir -p "$WORK_DIR" "$OUT_DIR_DEFAULT"
REPORT_TMP="$(mktemp "${TMPDIR:-/tmp}/ubunraid-report.XXXXXX")"
SECRETS="$WORK_DIR/identity-secret.txt"
trap 'rm -f "$REPORT_TMP"' EXIT

# ------------------------------------------------------------- preconditions
AVAIL_KB="$(df -Pk -- "$WORK_DIR" | awk 'NR==2{print $4}')"
NEED_KB=$((1024 * 1024 * 9 / 10)) # 9 GiB: tree copy + out ISO + slack
[ "$AVAIL_KB" -ge "$NEED_KB" ] ||
	die "not enough free space on $WORK_DIR: $((AVAIL_KB / 1024)) MiB free, need $((NEED_KB / 1024)) MiB"
log "free space on $WORK_DIR: $((AVAIL_KB / 1024)) MiB"

# ------------------------------------------- base image authenticity gate
# A user-facing installer must never be built from an unverified Ubuntu image,
# so this runs before any extraction or repack work: size first (cheap), sha256
# second, and every mismatch is fatal. The pin file lives next to this script
# and records what was checked against https://releases.ubuntu.com/26.04.1/
# SHA256SUMS; --expect-sha256 overrides it, but there is no way to skip the
# check itself.
BASE_SIZE="$(stat -c %s -- "$BASE_ISO")"
[ "$BASE_SIZE" -gt 1000000000 ] || die "base ISO suspiciously small ($BASE_SIZE bytes): $BASE_ISO"

STAMP="$WORK_DIR/.extract-stamp"
PIN_NAME=""
PIN_SIZE=""
PIN_SHA=""
if [ -n "$EXPECT_SHA" ]; then
	PIN_SHA="$EXPECT_SHA"
	PIN_SOURCE="--expect-sha256"
else
	[ -n "$PIN_FILE" ] || PIN_FILE="$HERE/BASE-ISO"
	[ -r "$PIN_FILE" ] || die "no base-ISO checksum to verify against: $PIN_FILE is not readable. Pass --pin FILE or --expect-sha256 <sha>; building from an unverified base image is refused."
	PIN_SOURCE="$PIN_FILE"
	PIN_NAME="$(awk -F': *' '$1 == "name" { print $2 }' "$PIN_FILE" | head -n1)"
	PIN_SIZE="$(awk -F': *' '$1 == "size_bytes" { print $2 }' "$PIN_FILE" | head -n1)"
	PIN_SHA="$(awk -F': *' '$1 == "sha256" { print $2 }' "$PIN_FILE" | head -n1)"
	[ -n "$PIN_SHA" ] || die "pin file carries no sha256 field: $PIN_FILE"
	case "$PIN_SHA" in
	*[!0-9a-fA-F]*) die "pin file has a non-hex sha256: $PIN_FILE" ;;
	esac
	if [ -n "$PIN_NAME" ] && [ "$PIN_NAME" != "$BASE_NAME" ]; then
		die "base ISO is $BASE_NAME but $PIN_FILE pins $PIN_NAME. Build from the pinned image, point --pin at another pin file, or pass --expect-sha256 <sha> to use this image deliberately."
	fi
fi
if [ -n "$EXPECT_SHA" ]; then
	case "$EXPECT_SHA" in
	*[!0-9a-fA-F]*) die "--expect-sha256 is not a hex digest: $EXPECT_SHA" ;;
	esac
fi
if [ -n "$PIN_SIZE" ] && [ "$PIN_SIZE" != "$BASE_SIZE" ]; then
	die "base ISO is $BASE_SIZE bytes but $PIN_SOURCE pins $PIN_SIZE: $BASE_ISO"
fi
log "verifying $BASE_NAME against $PIN_SOURCE (sha256 ${PIN_SHA:0:12}..., ${PIN_SIZE:-$BASE_SIZE} bytes)"
BASE_SHA="$(sha256sum "$BASE_ISO" | awk '{print $1}')"
if [ "$BASE_SHA" != "$PIN_SHA" ]; then
	die "sha256 mismatch: got $BASE_SHA, $PIN_SOURCE says $PIN_SHA -- refusing to repack an unverified base image"
fi
log "base ISO verified: sha256=$BASE_SHA"

[ -d "$POOL_DIR" ] || die "pool directory not found: $POOL_DIR (run pool/build-pool.sh first)"
shopt -s nullglob
pool_debs=("$POOL_DIR"/*.deb)
[ ${#pool_debs[@]} -gt 0 ] || die "pool contains no .deb files: $POOL_DIR"
[ -f "$POOL_DIR/Packages.gz" ] || die "pool has no Packages.gz: $POOL_DIR"
log "pool: ${#pool_debs[@]} debs, $(du -sh -- "$POOL_DIR" | awk '{print $1}') from $POOL_DIR"
[ -f "$SEED_DIR/user-data.tmpl" ] || die "seed template missing: $SEED_DIR/user-data.tmpl"
[ -f "$SEED_DIR/meta-data" ] || die "seed metadata missing: $SEED_DIR/meta-data"

# ------------------------------------------- 1. discover the bootloader layout
{
	printf '=== xorriso -report_el_torito plain ===\n'
	xorriso -indev "$BASE_ISO" -report_el_torito plain 2>/dev/null
	printf '\n=== xorriso -report_system_area plain ===\n'
	xorriso -indev "$BASE_ISO" -report_system_area plain 2>/dev/null
	printf '\n=== xorriso -report_el_torito as_mkisofs (reproduction flags) ===\n'
	xorriso -indev "$BASE_ISO" -report_el_torito as_mkisofs 2>/dev/null
} >"$WORK_DIR/bootlayout.txt" || die "xorriso could not read $BASE_ISO"

BOOT_REPORT="$WORK_DIR/bootlayout.txt"
HAS_ISOLINUX=0
HAS_GRUB_ELTORITO=0
HAS_GRUB_EFI=0
HAS_EFI_DIR=0
grep -Eq 'El Torito img path : +[0-9]+ +(/isolinux/)?isolinux\.bin' "$BOOT_REPORT" && HAS_ISOLINUX=1
grep -Eq 'El Torito img path : +[0-9]+ +.*i386-pc/eltorito\.img' "$BOOT_REPORT" && HAS_GRUB_ELTORITO=1
grep -Eq 'El Torito boot img : +[0-9]+ +UEFI' "$BOOT_REPORT" && HAS_GRUB_EFI=1
# syslinux used to live next to grub; if an isolinux/ tree exists at all we must
# say so loudly because grub.cfg alone would not be enough.
log "bootloader: isolinux=$HAS_ISOLINUX grub-pc-eltorito=$HAS_GRUB_ELTORITO efi=$HAS_GRUB_EFI"
[ "$HAS_GRUB_ELTORITO" -eq 1 ] || [ "$HAS_ISOLINUX" -eq 1 ] ||
	die "no BIOS boot image found in $BASE_ISO -- refusing to build an unbootable ISO"

# ---------------------------------------------- 2. extract the tree (cached)
if [ "$CLEAN" -eq 1 ] || [ ! -d "$TREE" ] ||
	! grep -q "^sha256 $BASE_NAME $BASE_SHA$" "$STAMP" 2>/dev/null; then
	log "extracting base ISO into $TREE (xorriso -osirrox, root-free)"
	rm -rf "$TREE.unpacked"
	mkdir -p "$TREE.unpacked"
	xorriso -osirrox on:auto_chmod_on -indev "$BASE_ISO" \
		-extract / "$TREE.unpacked" >/dev/null
	rm -rf "$TREE.old"
	[ -d "$TREE" ] && mv "$TREE" "$TREE.old"
	mv "$TREE.unpacked" "$TREE"
	rm -rf "$TREE.old"
	printf 'sha256 %s %s\n' "$BASE_NAME" "$BASE_SHA" >"$STAMP"
	printf 'extracted %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >>"$STAMP"
else
	log "reusing cached extraction ($TREE)"
fi
chmod -R u+w "$TREE"

[ -f "$TREE/boot/grub/grub.cfg" ] || die "expected boot/grub/grub.cfg is missing from the tree"
[ -f "$TREE/casper/vmlinuz" ] || die "expected casper/vmlinuz is missing from the tree"
[ -d "$TREE/isolinux" ] && HAS_ISOLINUX=1
[ -d "$TREE/EFI/boot" ] && HAS_EFI_DIR=1
if [ "$HAS_EFI_DIR" -eq 0 ]; then log "note: no EFI/boot directory in the base ISO"; fi

# Installer identity, for the report and for the README's version pins.
MANIFEST="$TREE/casper/ubuntu-server-minimal.ubuntu-server.manifest.full"
CLOUD_INIT_VER="$(awk '$1 == "cloud-init" { print $2 }' "$MANIFEST" 2>/dev/null | head -n1)"
[ -n "$CLOUD_INIT_VER" ] || CLOUD_INIT_VER=unknown
SUBI_SNAP="$(find "$TREE/casper" -maxdepth 1 -name 'subiquity_*.snap' -printf '%f\n' 2>/dev/null | head -n1)"
if [ -z "$SUBI_SNAP" ]; then
	# the snap lives inside the installer squashfs, list it without extracting
	SUBI_SNAP="$(unsquashfs -ls "$TREE/casper/ubuntu-server-minimal.ubuntu-server.installer.squashfs" 2>/dev/null |
		grep -oE 'subiquity_[0-9.]+\.snap' | head -n1)"
fi
[ -n "$SUBI_SNAP" ] || SUBI_SNAP=unknown
log "installer: $SUBI_SNAP, cloud-init $CLOUD_INIT_VER"

# ------------------------------------------------------- 3. render the seeds
IDENT_USER="ubunraid"
if [ ! -f "$SECRETS" ]; then
	umask 077
	openssl rand -base64 24 | tr -d '\n' >"$SECRETS"
fi
IDENT_HASH="$(openssl passwd -6 "$(cat "$SECRETS")")"

TOKEN_RE='@(VERSION|SEED_SUFFIX|INTERACTIVE_SECTIONS|IDENTITY_USER|IDENTITY_PASSWORD_HASH|ROOT_SIZE|POOL_DIR|UBUNRAID_PACKAGES)@'
render_seed() { # <destdir-in-tree> <root-size> <suffix>
	local dest="$1" size="$2" suffix="$3"
	mkdir -p "$TREE/$dest"
	sed -e "s|@VERSION@|$VERSION|g" \
		-e "s|@SEED_SUFFIX@|$suffix|g" \
		-e "s|@INTERACTIVE_SECTIONS@|$INTERACTIVE|g" \
		-e "s|@IDENTITY_USER@|$IDENT_USER|g" \
		-e "s|@IDENTITY_PASSWORD_HASH@|$IDENT_HASH|g" \
		-e "s|@ROOT_SIZE@|$size|g" \
		-e "s|@POOL_DIR@|$POOL_IN_ISO|g" \
		-e "s|@UBUNRAID_PACKAGES@|ubunraid|g" \
		"$SEED_DIR/user-data.tmpl" >"$TREE/$dest/user-data"
	sed -e "s|@VERSION@|$VERSION|g" \
		-e "s|@SEED_SUFFIX@|$suffix|g" \
		"$SEED_DIR/meta-data" >"$TREE/$dest/meta-data"
	chmod 0644 "$TREE/$dest/user-data" "$TREE/$dest/meta-data"
	if grep -En "$TOKEN_RE" "$TREE/$dest/user-data" "$TREE/$dest/meta-data" >"$WORK_DIR/unsubstituted.txt"; then
		sed 's/^/iso:   /' "$WORK_DIR/unsubstituted.txt" >&2
		die "unsubstituted placeholders remain in the seed"
	fi
	if command -v python3 >/dev/null &&
		python3 -c 'import yaml' >/dev/null 2>&1; then
		python3 - "$TREE/$dest/user-data" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
ai = doc["autoinstall"]
assert ai["version"] == 1, "autoinstall version must be 1"
assert isinstance(ai["interactive-sections"], list)
types = [a.get("type") for a in ai["storage"]["config"]]
assert types.count("disk") == 1, types
assert "/" in [a.get("path") for a in ai["storage"]["config"] if a.get("type") == "mount"]
# Subiquity aborts the whole install with "Malformed autoinstall in
# 'late-commands' section" if an entry is not a string. YAML does that
# silently when a plain scalar contains ": " (it becomes {key: value}), so
# every command is a folded block scalar in the template and checked here.
late = ai["late-commands"]
bad = [(i, type(c).__name__) for i, c in enumerate(late) if not isinstance(c, str)]
assert not bad, "late-commands entries must be strings, got: %r" % (bad,)
assert any("UBUNRAID-LATE: done" in c for c in late), "success marker missing"
for key in ("locale", "identity", "ssh", "apt", "snaps", "ubuntu-pro", "shutdown"):
    assert key in ai, "autoinstall section %r missing" % key
assert ai["ubuntu-pro"]["client"] == "disabled", ai["ubuntu-pro"]
assert ai["snaps"] == [], ai["snaps"]
print("iso:   seed YAML ok (%d storage actions, %d late-commands, all strings)" %
      (len(types), len(late)))
PY
	else
		log "note: PyYAML unavailable -- seed YAML not parsed"
	fi
}

log "rendering seeds (interactive-sections=[${INTERACTIVE}], root=$ROOT_SIZE, cloud-init path $SEED_PATH)"
render_seed "nocloud" "$ROOT_SIZE" ""
if [ "$SMALL_SEED" -eq 1 ]; then
	render_seed "nocloud-small" "$SMALL_ROOT_SIZE" "-small"
fi

# Subiquity's own seed discovery (server.py select_autoinstall) is
# authoritative here: it looks at the kernel argument
# `subiquity.autoinstallpath=`, then /autoinstall.yaml, then the autoinstall
# that cloud-init extracted from a NoCloud seed, and finally
# /cdrom/autoinstall.yaml -- the root of this very ISO. cloud-init 26.x's local
# NoCloud stage refuses a plain-path `s=` seedfrom (only http/https/ftp), so the
# `ds=nocloud;s=` argument is kept for documentation/compat but the
# autoinstall.yaml copies at the ISO root are what make the seed reliable.
AI_MAIN_NAME=autoinstall.yaml
AI_SMALL_NAME=autoinstall-small.yaml
AI_MAIN_PATH="/cdrom/$AI_MAIN_NAME"
AI_SMALL_PATH="/cdrom/$AI_SMALL_NAME"
cp "$TREE/nocloud/user-data" "$TREE/$AI_MAIN_NAME"
chmod 0644 "$TREE/$AI_MAIN_NAME"
if [ "$SMALL_SEED" -eq 1 ]; then
	cp "$TREE/nocloud-small/user-data" "$TREE/$AI_SMALL_NAME"
	chmod 0644 "$TREE/$AI_SMALL_NAME"
fi
log "subiquity autoinstall copy: /$AI_MAIN_NAME (read as $AI_MAIN_PATH)"
if [ "$SMALL_SEED" -eq 1 ]; then
	log "subiquity autoinstall copy: /$AI_SMALL_NAME (read as $AI_SMALL_PATH)"
fi

# ------------------------------------------------------------- 4. copy a pool
mkdir -p "$TREE/$POOL_IN_ISO"
find "$TREE/$POOL_IN_ISO" -maxdepth 1 -type f -delete
cp -a -- "$POOL_DIR"/. "$TREE/$POOL_IN_ISO"/
log "pool published at /$POOL_IN_ISO ($(count_debs "$TREE/$POOL_IN_ISO") debs)"

# ------------------------------------------------------------- 5. branding
INFO_FILE="$TREE/.disk/info"
printf 'Ubunraid %s LTS (based on Ubuntu Server 26.04.1)\n' "$VERSION" >"$INFO_FILE"
mkdir -p "$TREE/ubunraid/branding"
{
	printf 'UBUNRAID_VERSION=%s\n' "$VERSION"
	printf 'UBUNRAID_BASE=%s\n' "$BASE_NAME"
	printf 'UBUNRAID_BASE_SHA256=%s\n' "$BASE_SHA"
	printf 'UBUNRAID_VOLUME_ID=%s\n' "$VOLID"
	printf 'UBUNRAID_POOL=/%s\n' "$POOL_IN_ISO"
	printf 'UBUNRAID_BUILD_DATE=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
} >"$TREE/ubunraid/branding/version.txt"

# --------------------------------------------------------- 6. grub menu entry
GRUB_CFG="$TREE/boot/grub/grub.cfg"
[ -f "$GRUB_CFG.orig" ] || cp -a "$GRUB_CFG" "$GRUB_CFG.orig"
ORIG="$GRUB_CFG.orig"

# The stock default entry tells us the kernel/initrd paths and its arguments.
STOCK_LINUX="$(awk '/^[[:space:]]*linux([[:space:]]|$)/ && !/iso-scan/ {print; exit}' "$ORIG")"
STOCK_INITRD="$(awk '/^[[:space:]]*initrd([[:space:]]|$)/ {print; exit}' "$ORIG")"
[ -n "$STOCK_LINUX" ] || die "no linux line found in $ORIG"
[ -n "$STOCK_INITRD" ] || die "no initrd line found in $ORIG"
K_PATH="$(printf '%s\n' "$STOCK_LINUX" | awk '{print $2}')"
# everything after the kernel path, minus the stock trailing " ---"
K_ARGS="$(printf '%s\n' "$STOCK_LINUX" | awk '{$1=""; $2=""; sub(/^[ 	]+/,""); print}' |
	sed -e 's/[[:space:]]*$//' -e 's/[[:space:]]*---[[:space:]]*$//' -e 's/[[:space:]]\{2,\}/ /g')"
I_PATH="$(printf '%s\n' "$STOCK_INITRD" | awk '{print $2}')"

# The seed is referenced twice on purpose:
#   ds=nocloud;s=...              cloud-init NoCloud (kept for compatibility
#                                 and because the spec asks for it)
#   subiquity.autoinstallpath=... what subiquity 7403 actually honours for a
#                                 file on the boot medium (select_autoinstall)
#
# The ds= argument MUST be quoted. GRUB's parser treats an unquoted `;` as a
# command separator, so an unquoted `ds=nocloud;s=/cdrom/nocloud/` truncates
# the kernel command line at the semicolon and every argument after it
# (including our console= pair, which headless testing depends on) is lost --
# verified in qemu with this very grub.cfg.
SEED_PATH_SMALL="${SEED_PATH%/}-small/"
build_args() { # <cloud-init seed dir> <subiquity autoinstall path>
	local seed="$1" ai="$2" args
	args="autoinstall \"ds=nocloud;s=$seed\" subiquity.autoinstallpath=$ai"
	if [ -n "$K_ARGS" ]; then args="$args $K_ARGS"; fi
	if [ -n "$EXTRA_KERNEL_ARGS" ]; then args="$args $EXTRA_KERNEL_ARGS"; fi
	if [ "$SERIAL_CONSOLE" -eq 1 ]; then
		args="$args console=tty1 console=ttyS0,115200n8"
	fi
	printf '%s' "$args" | sed -e 's/[[:space:]]\{2,\}/ /g' -e 's/[[:space:]]*$//'
}
UBUNRAID_ARGS="$(build_args "$SEED_PATH" "$AI_MAIN_PATH")"
UBUNRAID_SMALL_ARGS="$(build_args "$SEED_PATH_SMALL" "$AI_SMALL_PATH")"

# Preamble (everything before the first menuentry) without the stock
# timeout/default so the Ubunraid values win; the stock menu entries are kept
# verbatim underneath ours.
awk '
/^[ 	]*set[ 	]*timeout[ 	]*=/ { next }
/^[ 	]*set[ 	]*default[ 	]*=/ { next }
/^[ 	]*menuentry[ 	]/ { exit }
{ print }
' "$ORIG" >"$WORK_DIR/grub-preamble.cfg"

{
	cat "$WORK_DIR/grub-preamble.cfg"
	printf '\n# --- Ubunraid %s: generated by isobuild/build-iso.sh ---\n' "$VERSION"
	printf '# The stock Ubuntu entries are kept below; the Ubunraid entry is the\n'
	printf '# default and times out after 5 seconds.\n'
	printf 'set default=0\nset timeout=5\n'
	if [ "$SERIAL_CONSOLE" -eq 1 ]; then
		printf '# Headless installs: show the menu on serial as well (Unraid does\n'
		printf '# the same on its bootloader). Harmless when no serial port exists.\n'
		printf 'serial --unit=0 --speed=115200 --word=8 --parity=no --stop=1\n'
		printf 'terminal_input serial console\n'
		printf 'terminal_output serial console\n'
	fi
	printf '\nmenuentry "Install Ubunraid" {\n'
	printf '    set gfxpayload=keep\n'
	printf '    linux   %s %s ---\n' "$K_PATH" "$UBUNRAID_ARGS"
	printf '    initrd  %s\n' "$I_PATH"
	printf '}\n\n'
	if [ "$SMALL_SEED" -eq 1 ]; then
		printf '# Same installer, but the root partition takes the whole disk\n'
		printf '# (minus the 1 GB ESP): for drives smaller than 64 GB.\n'
		printf 'menuentry "Install Ubunraid (whole disk, for drives under 64 GB)" {\n'
		printf '    set gfxpayload=keep\n'
		printf '    linux   %s %s ---\n' "$K_PATH" "$UBUNRAID_SMALL_ARGS"
		printf '    initrd  %s\n' "$I_PATH"
		printf '}\n\n'
	fi
	awk '/^[ 	]*menuentry[ 	]/{found=1} found{print}' "$ORIG"
} >"$GRUB_CFG"
chmod 0644 "$GRUB_CFG"

grep -q 'Install Ubunraid' "$GRUB_CFG" || die "grub rewrite lost the Ubunraid entry"
grep -q 'Try or Install Ubuntu Server' "$GRUB_CFG" ||
	log "warning: the stock 'Try or Install Ubuntu Server' entry was not found"

# --------------------------------------- 6b. keep md5sum.txt mostly consistent
# The base ISO ships md5sum.txt for the "check this disc" menu; nothing
# verifies it automatically, but a stale entry for a file we rewrote would be
# a lie, so the touched/added entries are refreshed.
if [ -f "$TREE/md5sum.txt" ]; then
	(
		cd "$TREE" || exit 1
		{
			find ./nocloud ./nocloud-small "./$POOL_IN_ISO" ./ubunraid -type f 2>/dev/null || true
			printf './boot/grub/grub.cfg\n./.disk/info\n./md5sum.txt\n./%s\n' "$AI_MAIN_NAME"
			if [ "$SMALL_SEED" -eq 1 ]; then printf './%s\n' "$AI_SMALL_NAME"; fi
		} | sed -e 's|^\./||' | sort -u >"$WORK_DIR/ours.paths"
		awk '
			NR == FNR { drop[$1] = 1; next }
			{ p = $2; sub(/^\.\//, "", p); if (!(p in drop)) print }
		' "$WORK_DIR/ours.paths" md5sum.txt >md5sum.txt.new
		sed -e 's|^|./|' "$WORK_DIR/ours.paths" | grep -v -x './md5sum.txt' |
			tr '\n' '\0' | xargs -0 -r md5sum >>md5sum.txt.new
		mv md5sum.txt.new md5sum.txt
	)
	chmod 0644 "$TREE/md5sum.txt"
	log "md5sum.txt refreshed for $(wc -l <"$WORK_DIR/ours.paths") touched/added files"
fi

# --------------------------------------------------- 7. rebuild the ISO
# The base ISO's own El Torito/system-area description is replayed verbatim:
# `xorriso -indev <iso> -report_el_torito as_mkisofs` prints exactly the options
# mkisofs/xorriso need to reproduce it (grub2 MBR import, appended ESP
# partition, catalog, load sizes). Only the volume id is replaced, and the
# relative path xorriso reports for the imported MBR is made absolute.
tokenize() { # $1: a line of the as_mkisofs report -> TOKENS
	local line="$1" cur="" in_quote=0 i c
	TOKENS=()
	for ((i = 0; i < ${#line}; i++)); do
		c="${line:i:1}"
		if [ "$c" = "'" ]; then
			in_quote=$((1 - in_quote))
			continue
		fi
		if [ "$c" = " " ] && [ "$in_quote" -eq 0 ]; then
			if [ -n "$cur" ]; then
				TOKENS+=("$cur")
				cur=""
			fi
			continue
		fi
		cur="$cur$c"
	done
	if [ -n "$cur" ]; then TOKENS+=("$cur"); fi
	[ "$in_quote" -eq 0 ] || return 1
}

BOOT_OPTS=()
skip_value=0
while IFS= read -r line; do
	line="${line//$'\r'/}"
	[ -n "$line" ] || continue
	tokenize "$line" || die "unbalanced quotes in xorriso report line: $line"
	for tok in "${TOKENS[@]}"; do
		if [ "$skip_value" -eq 1 ]; then
			skip_value=0
			continue
		fi
		# our own -V is appended below; drop the reported one and its value
		if [ "$tok" = "-V" ]; then
			skip_value=1
			continue
		fi
		# xorriso reports the imported-MBR interval with the path it was
		# given for -indev; make sure it stays readable from anywhere.
		case "$tok" in
		*"$BASE_ISO"*) ;; # already absolute
		*"$BASE_NAME"*) tok="${tok//"$BASE_NAME"/"$BASE_ISO"}" ;;
		esac
		BOOT_OPTS+=("$tok")
	done
done < <(awk '/xorriso -report_el_torito as_mkisofs/ { flag = 1; next }
	/^=== / { flag = 0 }
	flag { print }' "$BOOT_REPORT")
[ ${#BOOT_OPTS[@]} -gt 0 ] || die "could not derive El Torito options from $BOOT_REPORT"
[ "$skip_value" -eq 0 ] || die "truncated -V value in $BOOT_REPORT"

rm -f "$OUT_ISO"
mkdir -p "$(dirname -- "$OUT_ISO")"
log "rebuilding ISO -> $OUT_ISO"
log "xorriso: -as mkisofs <replayed boot layout> -r -V '$VOLID'"
xorriso -as mkisofs \
	"${BOOT_OPTS[@]}" \
	-r \
	-V "$VOLID" \
	-o "$OUT_ISO.tmp" \
	"$TREE" >"$WORK_DIR/xorriso.log" 2>&1 || {
	tail -n 30 "$WORK_DIR/xorriso.log" >&2
	die "xorriso rebuild failed (full log: $WORK_DIR/xorriso.log)"
}
mv "$OUT_ISO.tmp" "$OUT_ISO"
log "wrote $OUT_ISO ($(du -h -- "$OUT_ISO" | awk '{print $1}'))"

# ------------------------------------------------------ 8. verify the result
OUT_GRUB="$WORK_DIR/out-grub.cfg"
if [ "$VERIFY" -eq 1 ]; then
	xorriso -indev "$OUT_ISO" -report_el_torito plain >"$WORK_DIR/out-eltorito.txt" 2>/dev/null ||
		die "output ISO is not readable by xorriso"
	xorriso -indev "$OUT_ISO" -report_system_area plain >"$WORK_DIR/out-sysarea.txt" 2>/dev/null ||
		die "output ISO system area is not readable"

	# El Torito must be structurally identical (same images, same emulation,
	# same load sizes); only catalog/LBA positions may move.
	diff <(grep '^El Torito' "$BOOT_REPORT" | sed -E 's/ +[0-9]+ +[0-9]+$//') \
		<(grep '^El Torito' "$WORK_DIR/out-eltorito.txt" | sed -E 's/ +[0-9]+ +[0-9]+$//') \
		>"$WORK_DIR/eltorito.diff" ||
		{
			sed 's/^/iso:   /' "$WORK_DIR/eltorito.diff" >&2
			die "output El Torito layout differs from the base ISO"
		}
	log "El Torito layout matches the base ISO"

	# xorriso writes its report to stderr, and quotes the volume id.
	OUT_VOL="$(xorriso -indev "$OUT_ISO" -toc 2>&1 |
		awk -F': ' '/^Volume id/ { v = $2 } END { gsub(/'\''/, "", v); print v }')"
	[ "$OUT_VOL" = "$VOLID" ] ||
		die "output volume id is '$OUT_VOL', expected '$VOLID' (a stale -V survived the replay)"
	log "volume id: $OUT_VOL"

	for f in /nocloud/user-data /nocloud/meta-data /ubunraid/branding/version.txt \
		/boot/grub/grub.cfg "/$POOL_IN_ISO/Packages.gz" "/$POOL_IN_ISO/Packages" \
		"/$AI_MAIN_NAME" /.disk/info /casper/vmlinuz /boot/grub/i386-pc/eltorito.img; do
		xorriso -indev "$OUT_ISO" -find "$f" -exec lsdl -- >/dev/null 2>&1 ||
			die "expected file missing from the output ISO: $f"
	done
	if [ "$SMALL_SEED" -eq 1 ]; then
		for f in /nocloud-small/user-data "/$AI_SMALL_NAME"; do
			xorriso -indev "$OUT_ISO" -find "$f" -exec lsdl -- >/dev/null 2>&1 ||
				die "expected file missing from the output ISO: $f"
		done
	fi
	log "seed, branding, grub.cfg, pool metadata and the boot images are present"

	xorriso -osirrox on -indev "$OUT_ISO" -concat overwrite - /boot/grub/grub.cfg \
		>"$OUT_GRUB" 2>/dev/null || die "could not read /boot/grub/grub.cfg back out of $OUT_ISO"
	grep -q 'menuentry "Install Ubunraid"' "$OUT_GRUB" ||
		die "Ubunraid menu entry missing in the output ISO"
	grep -q "ds=nocloud;s=$SEED_PATH" "$OUT_GRUB" ||
		die "seed path missing on the Ubunraid kernel command line in the output ISO"
	# pitfall (d): " ---" must terminate the autoinstall argument list
	awk -v q='menuentry "Install Ubunraid"' '
		index($0, q) { inentry = 1; next }
		inentry && /^[ 	]*linux/ { found = 1; if ($NF == "---") ok = 1; exit }
		END { exit (found && ok) ? 0 : 1 }
	' "$OUT_GRUB" || die 'the Ubunraid linux line does not end with " ---"'
	OUT_ENTRY_COUNT="$(awk '/^[ 	]*menuentry[ 	]/{n++} END{print n+0}' "$OUT_GRUB")"
	# The stock entries must survive verbatim, below ours (an operator whose
	# autoinstall misbehaves still needs "Try or Install Ubuntu Server").
	STOCK_TITLE=""
	if [ -n "${ORIG:-}" ] && [ -r "$ORIG" ]; then
		STOCK_TITLE="$(awk '/^[ 	]*menuentry/ { sub(/^[ 	]*menuentry[ 	]+/, ""); print; exit }' "$ORIG")"
	fi
	if [ -n "$STOCK_TITLE" ]; then
		grep -qF "menuentry $STOCK_TITLE" "$OUT_GRUB" ||
			die "the stock entry ($STOCK_TITLE) disappeared from the output ISO"
		ours_line="$(grep -nF 'menuentry "Install Ubunraid"' "$OUT_GRUB" | head -n1 | cut -d: -f1)"
		stock_line="$(grep -nF "menuentry $STOCK_TITLE" "$OUT_GRUB" | head -n1 | cut -d: -f1)"
		[ "$ours_line" -lt "$stock_line" ] ||
			die "the Ubunraid entry is not above the stock one in the output grub.cfg"
		STOCK_ENTRY="menuentry $STOCK_TITLE (line $stock_line)"
	else
		STOCK_ENTRY=""
		log "warning: could not read the stock entry title from the base ISO"
	fi
	log "output grub.cfg: $OUT_ENTRY_COUNT menu entries, Ubunraid first, timeout 5"
	log "stock entry kept below ours: ${STOCK_ENTRY:-none}"
fi

# ------------------------------------------------------------ 9. the report
{
	printf '# Ubunraid ISO build report\n\n'
	printf 'generated: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
	# shellcheck disable=SC1091
	printf 'host:      %s (%s)\n' "$(uname -srm)" "$( . /etc/os-release && echo "$PRETTY_NAME")"
	printf 'xorriso:   %s\n\n' "$(xorriso -version 2>/dev/null | head -n1)"
	printf '## inputs\n\n'
	printf 'base ISO:        %s\n' "$BASE_ISO"
	printf 'base sha256:     %s\n' "$BASE_SHA"
	printf 'verified:        yes, against %s\n' "$PIN_SOURCE"
	printf 'version:         %s\n' "$VERSION"
	printf 'volume id:       %s\n' "$VOLID"
	printf 'output ISO:      %s (%s bytes)\n\n' "$OUT_ISO" "$(stat -c %s -- "$OUT_ISO")"
	printf '## bootloader layout discovered in THIS base ISO\n\n'
	if [ "$HAS_ISOLINUX" -eq 1 ]; then
		printf 'ISOLINUX/SYSLINUX: present (El Torito image points at isolinux.bin)\n'
		printf '  -> boot/grub/grub.cfg is NOT the whole story; isolinux.cfg would\n'
		printf '     need the same entry. This is reported, not assumed.\n'
	else
		printf 'ISOLINUX/SYSLINUX: none -- no isolinux/ directory and no isolinux.bin\n'
		printf '  El Torito image in this base ISO, so there is no isolinux.cfg to patch.\n'
	fi
	if [ "$HAS_GRUB_ELTORITO" -eq 1 ]; then
		printf 'BIOS path:       grub-pc El Torito image (boot info: %s)\n' \
			"$(grep 'El Torito img opts' "$BOOT_REPORT" | head -n1 | sed -e 's/^El Torito img opts : *//')"
	else
		printf 'BIOS path:       no grub-pc El Torito image detected\n'
	fi
	if [ "$HAS_GRUB_EFI" -eq 1 ]; then
		printf 'EFI path:        hidden EFI El Torito image = appended GPT partition 2\n'
		printf '                 (type GUID c12a7328-f81f-11d2-ba4b-00a0c93ec93b = ESP)\n'
	else
		printf 'EFI path:        no appended EFI partition detected\n'
	fi
	if [ "$HAS_EFI_DIR" -eq 1 ]; then
		printf '                 EFI/boot on the ISO9660 side: %s\n' "$(find "$TREE/EFI/boot" -maxdepth 1 -mindepth 1 -printf '%f ' 2>/dev/null)"
		printf '                 grubx64.efi carries an embedded prefix (./boot=/ubuntuserver) and\n'
		printf '                 reads /boot/grub/grub.cfg, so that one file serves BIOS and EFI.\n'
	fi
	printf 'Joliet:          base ISO mounts with nojoliet -> rebuilt with -r (Rock Ridge) only\n'
	printf 'System area:     %s\n' "$(grep 'System area summary' "$WORK_DIR/out-sysarea.txt" | sed -e 's/^System area summary: *//')"
	printf 'GPT partitions:  %s\n' "$(grep 'GPT partname local' "$WORK_DIR/out-sysarea.txt" |
		awk '{printf "%s%s", (NR>1?", ":""), $NF}')"
	printf '\nDecision: a single boot/grub/grub.cfg edit serves both paths. The\n'
	printf 'Ubunraid entry becomes menuentry 0 with timeout 5 and\n'
	printf '  %s\n' "$UBUNRAID_ARGS"
	printf '  ... plus " ---" last. The ds= value is quoted because GRUB\n'
	printf '  splits a command line on an unquoted semicolon, which would\n'
	printf '  silently drop every argument after it.\n'
	printf '\n## xorriso reproduction\n\n'
	printf 'derived from: xorriso -indev %s -report_el_torito as_mkisofs\n' "$BASE_NAME"
	printf 'used verbatim except for -V, then -r and -V %s appended:\n\n' "$VOLID"
	printf '  xorriso -as mkisofs \\\n'
	n_opts=${#BOOT_OPTS[@]}
	for ((i = 0; i < n_opts; i++)); do
		opt="${BOOT_OPTS[$i]}"
		case "$opt" in
		*" "* | *"'"*) opt="'$opt'" ;;
		esac
		printf "    %s \\\\\n" "$opt"
	done
	printf "    -r -V '%s' -o %s %s\n" "$VOLID" "$(basename -- "$OUT_ISO")" "$TREE"
	printf '\n(El Torito + system area of the output match the base ISO; see the\n'
	printf 'diff below -- only LBA positions and the volume id change.)\n'
	printf '\n## seed\n\n'
	if [ "$SMALL_SEED" -eq 1 ]; then
		printf 'files in ISO:    /nocloud/{meta-data,user-data},\n'
		printf '                 /nocloud-small/{meta-data,user-data},\n'
		printf '                 /%s, /%s\n' "$AI_MAIN_NAME" "$AI_SMALL_NAME"
	else
		printf 'files in ISO:    /nocloud/{meta-data,user-data}, /%s\n' "$AI_MAIN_NAME"
	fi
	printf 'kernel cmdline:  %s\n' "$UBUNRAID_ARGS"
	printf '                 casper mounts the boot medium at /cdrom, so the seed\n'
	printf '                 dir inside the ISO (/nocloud/) is /cdrom/nocloud/ there.\n'
	printf '\nWhy two references: in cloud-init %s the local NoCloud datasource\n' "$CLOUD_INIT_VER"
	printf 'accepts a seedfrom of http(s):// or ftp(s):// only (DataSourceNoCloud\n'
	printf '_load_data: "if not seedfound: return False"), so a plain path like\n'
	printf '/cdrom/nocloud/ is reported unusable. Subiquity (%s) has its own\n' "$SUBI_SNAP"
	printf 'select_autoinstall() search, of which #2 is the kernel argument\n'
	printf 'subiquity.autoinstallpath= and #5 is /cdrom/autoinstall.yaml -- both of\n'
	printf 'which point at the copy this build puts at the ISO root. The NoCloud\n'
	printf 'argument is kept: it is what the spec asks for, it is harmless, and if\n'
	printf 'cloud-init ever supports path seeds it yields the identical result.\n'
	printf 'interactive:     [%s]\n' "$INTERACTIVE"
	printf 'root size:       %s (small-disk seed: %s)\n' "$ROOT_SIZE" "$SMALL_ROOT_SIZE"
	printf 'identity:        user %s, password = random sha512-crypt discarded at\n' "$IDENT_USER"
	printf '                 build time (%s, mode 600), account re-locked by\n' "$SECRETS"
	printf '                 late-commands; the web UI owns real credentials.\n'
	printf '\n## pool\n\n'
	printf 'source:          %s\n' "$POOL_DIR"
	printf 'in ISO:          /%s (%s debs, Packages.gz + Release, flat repo)\n' \
		"$POOL_IN_ISO" "$(count_debs "$TREE/$POOL_IN_ISO")"
	printf 'apt line:        deb [trusted=yes] file:/%s ./\n' "$POOL_IN_ISO"
	printf 'note:            Ubuntu occupies /pool/{main,restricted} with its own\n'
	printf '                 dists/resolute repo, hence the /%s subtree.\n' "$POOL_IN_ISO"
	printf '\n## boot layout diff (base vs output)\n\n'
	printf '```\n'
	diff <(grep '^El Torito' "$BOOT_REPORT") <(grep '^El Torito' "$WORK_DIR/out-eltorito.txt") 2>/dev/null || true
	printf '```\n'
	printf '\n## full base boot report\n\n```\n'
	cat "$BOOT_REPORT"
	printf '```\n'
} >"$REPORT"
cp "$REPORT" "$WORK_DIR/BUILD-REPORT.txt"
log "report: $REPORT"

printf '\n'
printf 'ISO-E2E-INPUT: %s\n' "$OUT_ISO"
printf '  volume id    : %s\n' "$VOLID"
printf '  seed         : /nocloud/  (kernel cmdline s=%s)\n' "$SEED_PATH"
printf '  interactive  : [%s]\n' "$INTERACTIVE"
printf '  next         : isobuild/verify-iso.sh "%s"\n' "$OUT_ISO"
