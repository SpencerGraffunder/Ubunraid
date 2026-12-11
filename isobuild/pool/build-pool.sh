#!/usr/bin/env bash
# Build the closed, offline apt pool that gets appended to the Ubunraid ISO.
#
#   build-pool.sh [-o OUTDIR] [--deps-file FILE] [--stub-deb PATH]
#                 [--base-manifest FILE] [--keep-existing] [--no-check]
#
# What it does
#   1. builds the ubunraid stub .deb (fixtures/stub-deb) unless --stub-deb
#      points at a real one;
#   2. takes the union of deps.txt and the stub's own Depends: as the seed
#      list;
#   3. recursively resolves Depends (+Pre-Depends) with Recommends/Suggests/
#      Enhances/Replaces/Breaks/Conflicts turned OFF;
#   4. downloads every resolved package with `apt-get download` (root-free).
#      This deliberately ignores what is installed on the *build host* --
#      `apt-get install --download-only` would skip packages the host already
#      has, and those are exactly the ones that would be missing from a pool
#      installed onto a fresh target. Because the build host is the same
#      Ubuntu release as the base ISO, `apt-get download` resolves
#      same-release versions.
#   5. runs dpkg-scanpackages -> Packages / Packages.gz (+ a flat Release);
#   6. asserts the pool is CLOSED: every Depends/Pre-Depends of every .deb in
#      the pool is present in the pool (directly, or via a Provides: of a
#      package in the pool, or --base-manifest -- listed in the base image).
#
# Exit status is non-zero if the pool is not closed.
set -euo pipefail
# Deterministic collation: sort/comm/grep must agree, and package names contain
# characters (% : .) whose order is locale-dependent.
export LC_ALL=C

usage() {
	sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'
}

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_OUT="${UBUNRAID_WORK:-"$HOME/Ubunraid-lab/iso-work"}/pool"

OUT_DIR="${UBUNRAID_POOL_DIR:-$DEFAULT_OUT}"
DEPS_FILE="$HERE/../deps.txt"
STUB_DEB=""
BASE_MANIFEST=""
KEEP_EXISTING=0
DO_CHECK=1

while [ $# -gt 0 ]; do
	case "$1" in
	-o | --outdir) OUT_DIR="$2"; shift 2 ;;
	--deps-file) DEPS_FILE="$2"; shift 2 ;;
	--stub-deb) STUB_DEB="$2"; shift 2 ;;
	--base-manifest) BASE_MANIFEST="$2"; shift 2 ;;
	--keep-existing) KEEP_EXISTING=1; shift ;;
	--no-check) DO_CHECK=0; shift ;;
	-h | --help) usage; exit 0 ;;
	*)
		echo "build-pool.sh: unknown argument: $1" >&2
		exit 2
		;;
	esac
done

log() { printf 'pool: %s\n' "$*"; }
die() {
	printf 'pool: ERROR: %s\n' "$*" >&2
	exit 1
}

command -v dpkg-scanpackages >/dev/null || die "dpkg-scanpackages not found (dpkg-dev)"
command -v dpkg-deb >/dev/null || die "dpkg-deb not found"
command -v apt-get >/dev/null || die "apt-get not found"
[ -f "$DEPS_FILE" ] || die "dependency list not found: $DEPS_FILE"

APT_OPTS=(
	-o APT::Architecture=amd64
	-o APT::Architectures=amd64
	-o Apt::Get::Show-Versions=false
	-o Acquire::Languages=none
)

if [ "$KEEP_EXISTING" -eq 0 ]; then
	rm -rf "$OUT_DIR"
fi
mkdir -p "$OUT_DIR"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ubunraid-pool.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------- 1. stub deb
if [ -z "$STUB_DEB" ]; then
	STUB_DEB="$("$HERE/../fixtures/stub-deb/build-stub-deb.sh" --deps-file "$DEPS_FILE" -o "$WORK/stub" | tail -n1)"
fi
[ -f "$STUB_DEB" ] || die "stub/root deb not found: $STUB_DEB"
STUB_DEB="$(readlink -f -- "$STUB_DEB")"
STUB_PKG="$(dpkg-deb -f "$STUB_DEB" Package)"
STUB_VER="$(dpkg-deb -f "$STUB_DEB" Version)"
STUB_ARCH="$(dpkg-deb -f "$STUB_DEB" Architecture)"
case "$STUB_ARCH" in
amd64 | all) ;;
*) die "unexpected architecture for $STUB_DEB: $STUB_ARCH" ;;
esac
log "headline package: ${STUB_PKG} ${STUB_VER} (${STUB_ARCH}) from $STUB_DEB"
cp -f -- "$STUB_DEB" "$OUT_DIR/"

# --------------------------------------------------- 2. seed list (declared)
seed_list="$WORK/seed.txt"
{
	sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$DEPS_FILE" | grep -v '^$' || true
	# One field per dpkg-deb call: asking for several fields at once makes
	# dpkg-deb prefix the values with the field names.
	for f in Depends Pre-Depends; do
		dpkg-deb -f "$STUB_DEB" "$f" 2>/dev/null || true
	done | tr ',' '\n' |
		sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/[[:space:]]*(.*//' -e 's/:any$//' |
		grep -E '^[a-z0-9][a-z0-9+.-]*$' || true
} | sort -u >"$seed_list"
log "seed list: $(tr '\n' ' ' <"$seed_list")"

# -------------------------------------------------- 3. recursive dep closure
# apt-cache depends --recurse walks the graph; column-0 lines are the package
# names it visited (this is Debian's documented closure recipe).
RAW="$WORK/closure-raw.txt"
# shellcheck disable=SC2046
apt-cache depends "${APT_OPTS[@]}" \
	--recurse --no-recommends --no-suggests --no-conflicts \
	--no-breaks --no-replaces --no-enhances \
	$(sed -e 's/$/:amd64/' "$seed_list" | tr '\n' ' ') \
	>"$RAW" 2>"$WORK/apt-cache.err" ||
	die "apt-cache depends failed: $(tail -n3 "$WORK/apt-cache.err")"

CANDIDATES="$WORK/closure.txt"
grep -E '^[a-zA-Z0-9][a-zA-Z0-9+.-]*$' "$RAW" |
	sed -e 's/:any$//' -e 's/:amd64$//' | sort -u >"$CANDIDATES"

REAL="$WORK/real.txt"
: >"$REAL"
VIRTUAL=""
while read -r pkg; do
	# awk consumes everything on purpose: `| awk '...exit'` would SIGPIPE
	# apt-cache and pipefail would turn that into a build failure.
	cand="$(apt-cache policy "${APT_OPTS[@]}" -- "$pkg" 2>/dev/null |
		awk '/^[[:space:]]*Candidate:/{v=$2} END{print v}')"
	case "$cand" in
	"" | "(none)") VIRTUAL="${VIRTUAL:+$VIRTUAL }$pkg" ;;
	*) printf '%s\n' "$pkg" >>"$REAL" ;;
	esac
done <"$CANDIDATES"
log "closure: $(wc -l <"$REAL") packages ($(printf '%s' "${VIRTUAL:-none}" | wc -w) virtual names skipped)"
[ -s "$REAL" ] || die "empty dependency closure"

# A typo in deps.txt must not silently land in the virtual-name bucket.
while read -r pkg; do
	grep -qxF -- "$pkg" "$REAL" ||
		die "declared seed package has no installable candidate: $pkg (check deps.txt against this Ubuntu release)"
done <"$seed_list"

# ------------------------------------------------------------- 4. downloads
# Only packages not already sitting in the pool are fetched.
TO_FETCH="$WORK/fetch.txt"
if [ "$KEEP_EXISTING" -eq 1 ] && [ -n "$(ls -A "$OUT_DIR" 2>/dev/null)" ]; then
	: >"$WORK/inpool.txt"
	for deb in "$OUT_DIR"/*.deb; do
		[ -e "$deb" ] || continue
		dpkg-deb -f "$deb" Package 2>/dev/null >>"$WORK/inpool.txt" || true
	done
	sort -u "$WORK/inpool.txt" -o "$WORK/inpool.txt"
	comm -23 "$REAL" "$WORK/inpool.txt" >"$TO_FETCH"
else
	cp "$REAL" "$TO_FETCH"
fi

fails=""
# apt-get download writes into the working directory.
(
	cd "$OUT_DIR" || exit 1
	while read -r pkg; do
		if ! apt-get download "${APT_OPTS[@]}" -q "$pkg" >"$WORK/dl-$pkg.log" 2>&1; then
			printf '%s\n' "$pkg" >>"$WORK/failed.txt"
		fi
	done <"$TO_FETCH"
)
if [ -f "$WORK/failed.txt" ]; then
	fails="$(tr '\n' ' ' <"$WORK/failed.txt")"
	die "apt-get download failed for:${fails}"
fi
log "downloaded $(wc -l <"$TO_FETCH") package(s) into $OUT_DIR"

# ------------------------------------------------------ 5. repository metadata
(
	cd "$OUT_DIR" || exit 1
	dpkg-scanpackages --arch amd64 . >Packages 2>"$WORK/scanpackages.err" ||
		die "dpkg-scanpackages failed: $(tail -n5 "$WORK/scanpackages.err")"
	if [ -s "$WORK/scanpackages.err" ]; then
		log "dpkg-scanpackages warnings: $(tail -n3 "$WORK/scanpackages.err")"
	fi
	gzip -9cn Packages >Packages.gz
	{
		printf 'Origin: Ubunraid\n'
		printf 'Label: Ubunraid\n'
		printf 'Suite: local\n'
		printf 'Codename: ubunraid\n'
		printf 'Date: %s\n' "$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S UTC')"
		printf 'Architectures: amd64\n'
		printf 'Description: Ubunraid offline package pool (built by isobuild/pool/build-pool.sh)\n'
	} >Release
)
log "repository metadata written ($(grep -c '^Package:' "$OUT_DIR/Packages") entries)"

# ---------------------------------------------------------- 6. closedness test
if [ "$DO_CHECK" -eq 1 ]; then
	check_args=("$OUT_DIR")
	[ -n "$BASE_MANIFEST" ] && check_args+=(--base-manifest "$BASE_MANIFEST")
	"$HERE/check-pool.sh" "${check_args[@]}" ||
		die "pool is not closed -- refusing to publish it"
fi

# ---------------------------------------------------------------- 7. summary
COUNT="$(find "$OUT_DIR" -maxdepth 1 -name '*.deb' | wc -l)"
SIZE="$(du -sh "$OUT_DIR" | cut -f1)"
{
	printf 'pool built: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
	# shellcheck disable=SC1091
	printf 'host release: %s\n' "$( . /etc/os-release && echo "$PRETTY_NAME")"
	printf 'headline: %s %s\n' "$STUB_PKG" "$STUB_VER"
	printf 'debs: %s\n' "$COUNT"
	printf 'size: %s\n' "$SIZE"
	printf 'seed: %s\n' "$(tr '\n' ' ' <"$seed_list")"
	printf '\n'
	for deb in "$OUT_DIR"/*.deb; do
		[ -e "$deb" ] || continue
		printf '%s\t%s\t%s\n' \
			"$(dpkg-deb -f "$deb" Package)" \
			"$(dpkg-deb -f "$deb" Version)" \
			"$(basename -- "$deb")"
	done | sort
} >"$OUT_DIR/POOL-INFO.txt"

log "packages: $COUNT, size: $SIZE -> $OUT_DIR"
printf '%s\n' "$OUT_DIR"
