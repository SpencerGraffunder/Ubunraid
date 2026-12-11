#!/usr/bin/env bash
# Assert that an apt pool is CLOSED: every Depends/Pre-Depends of every .deb
# inside it can be satisfied from inside the pool.
#
#   check-pool.sh POOL_DIR [--base-manifest FILE] [--quiet]
#
# A dependency expression counts as satisfied when, for every ',' separated
# term, at least one of its '|'-separated alternatives is
#   * the name of a package in the pool, or
#   * a virtual name Provided by a package in the pool, or
#   * (only with --base-manifest) a package named in a base-image manifest of
#     the form used by the ISO's casper/*.manifest.full files
#     (name<TAB>version, one per line) -- i.e. already installed on the target.
#
# Exit 0 = closed, 1 = unclosed (offending expressions printed), 2 = usage.
set -euo pipefail
export LC_ALL=C

usage() {
	sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

POOL=""
BASE_MANIFEST=""
QUIET=0

while [ $# -gt 0 ]; do
	case "$1" in
	--base-manifest) BASE_MANIFEST="$2"; shift 2 ;;
	-q | --quiet) QUIET=1; shift ;;
	-h | --help) usage; exit 0 ;;
	-*)
		echo "check-pool.sh: unknown option: $1" >&2
		exit 2
		;;
	*)
		[ -z "$POOL" ] || {
			echo "check-pool.sh: more than one pool directory given" >&2
			exit 2
		}
		POOL="$1"
		shift
		;;
	esac
done

[ -n "$POOL" ] || {
	usage >&2
	exit 2
}
[ -d "$POOL" ] || {
	echo "check-pool.sh: not a directory: $POOL" >&2
	exit 2
}
command -v dpkg-deb >/dev/null || {
	echo "check-pool.sh: dpkg-deb not found" >&2
	exit 2
}

say() { [ "$QUIET" -eq 1 ] || printf 'poolcheck: %s\n' "$*"; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ubunraid-poolcheck.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

shopt -s nullglob
debs=("$POOL"/*.deb)
if [ ${#debs[@]} -eq 0 ]; then
	echo "poolcheck: ERROR: no .deb files in $POOL" >&2
	exit 1
fi

: >"$WORK/names.txt"
: >"$WORK/provides.txt"
for deb in "${debs[@]}"; do
	dpkg-deb -f "$deb" Package >>"$WORK/names.txt" 2>/dev/null ||
		{
			echo "poolcheck: ERROR: unreadable package $deb" >&2
			exit 1
		}
	dpkg-deb -f "$deb" Provides 2>/dev/null |
		tr ',' '\n' |
		sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*(.*//' -e 's/:any$//' -e 's/[[:space:]]*$//' |
		grep -v '^$' >>"$WORK/provides.txt" || true
done
sort -u "$WORK/names.txt" -o "$WORK/names.txt"
sort -u "$WORK/provides.txt" -o "$WORK/provides.txt"
sort -u "$WORK/names.txt" "$WORK/provides.txt" >"$WORK/ok.txt"

if [ -n "$BASE_MANIFEST" ]; then
	[ -f "$BASE_MANIFEST" ] || {
		echo "check-pool.sh: base manifest not found: $BASE_MANIFEST" >&2
		exit 2
	}
	cut -f1 "$BASE_MANIFEST" |
		sed -e 's/:any$//' -e 's/:amd64$//' -e 's/[[:space:]]*$//' |
		sort -u >"$WORK/base.txt"
	sort -u "$WORK/ok.txt" "$WORK/base.txt" >"$WORK/ok2.txt" && mv "$WORK/ok2.txt" "$WORK/ok.txt"
	say "accepting $(wc -l <"$WORK/base.txt") base-image packages as providers"
fi

say "packages in pool: $(wc -l <"$WORK/names.txt")"

: >"$WORK/missing.txt"
for deb in "${debs[@]}"; do
	base="$(basename -- "$deb")"
	# One field per dpkg-deb call: asking for several fields at once makes
	# dpkg-deb prefix the values with their field names.
	deps=""
	for f in Depends Pre-Depends; do
		deps="${deps}$(dpkg-deb -f "$deb" "$f" 2>/dev/null || true)
"
	done
	printf '%s' "$deps" | grep -q '[^[:space:]]' || continue
	# One line per ',' separated term; each term is a set of alternatives.
	printf '%s\n' "$deps" | tr ',' '\n' |
		sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' |
		grep -v '^$' >"$WORK/terms.txt" || true
	while IFS= read -r term; do
		printf '%s\n' "$term" | tr '|' '\n' |
			sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*(.*//' -e 's/:any$//' -e 's/[[:space:]]*$//' |
			grep -v '^$' >"$WORK/alts.txt" || true
		[ -s "$WORK/alts.txt" ] || continue
		if ! grep -qxF -f "$WORK/alts.txt" "$WORK/ok.txt"; then
			printf '%s\t%s\n' "$base" "$(paste -sd'|' "$WORK/alts.txt")" >>"$WORK/missing.txt"
		fi
	done <"$WORK/terms.txt"
done

if [ -s "$WORK/missing.txt" ]; then
	printf 'poolcheck: UNCLOSED -- %s unsatisfied dependency expression(s) in %s\n' \
		"$(wc -l <"$WORK/missing.txt")" "$POOL" >&2
	sed 's/^/poolcheck:   /' "$WORK/missing.txt" >&2
	exit 1
fi

say "CLOSED: every Depends/Pre-Depends of ${#debs[@]} packages resolves inside the pool"
exit 0
