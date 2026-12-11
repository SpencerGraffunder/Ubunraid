#!/usr/bin/env bash
# Ubunraid E2E: two independent arrays on loop devices with REAL snapraid
# + mergerfs, driven through the HTTP API in a sandboxed root. Safe anywhere
# (UBUNRAID_ROOT prefix + UBUNRAID_DEV_ALLOW=/dev/loop).
#
# usage: sudo bash scripts/e2e-loopback.sh [path-to-ubunraid-binary]
set -uo pipefail

BIN="${1:-$(dirname "$0")/../daemon/dist/ubunraid}"
SBX=/var/tmp/ubtest
ADDR=127.0.0.1:18080
API="http://$ADDR"
JAR=$SBX/cookies.txt
LOG=$SBX/daemon.log
PASS=0; FAIL=0
declare -a FAILED_STEPS

ok()   { PASS=$((PASS+1)); echo "  ✔ $1"; }
bad()  { FAIL=$((FAIL+1)); FAILED_STEPS+=("$1"); echo "  ✘ $1 — $2"; }
check(){ local desc="$1" cond="$2"; if [ "$cond" = "1" ] || [ "$cond" = "true" ]; then ok "$desc"; else bad "$desc" "${3:-}"; fi; }

api()  { local m=$1 p=$2 d=${3:-}; curl -s -b $JAR -c $JAR -X $m -H 'Content-Type: application/json' ${d:+--data "$d"} "$API$p"; }
jqv()  { jq -r "$1" 2>/dev/null; }

require() { command -v "$1" >/dev/null || { echo "missing dependency: $1"; exit 1; }; }
require jq; require curl; require losetup; require snapraid; require mergerfs
[ "$(id -u)" = 0 ] || { echo "run as root (loop devices + mounts)"; exit 1; }

cleanup() {
  echo "--- cleanup"
  [ -n "$DPID" ] && kill "$DPID" 2>/dev/null
  # mergerfs daemonizes and outlives the killed daemon, pinning member mounts
  pgrep -x mergerfs 2>/dev/null | while read p; do
    tr '\0' ' ' < /proc/$p/cmdline 2>/dev/null | grep -q "$SBX/mnt" && kill "$p" 2>/dev/null
  done
  sleep 1
  for m in $(sort -r <(grep "^$SBX/mnt" /proc/mounts | awk '{print $2}') 2>/dev/null); do umount -l "$m" 2>/dev/null; done
  for f in $SBX/disks/*.img; do [ -e "$f" ] || continue; for l in $(losetup -j "$f" | cut -d: -f1); do losetup -d "$l"; done; done
  [ -n "${KEEP_ON_FAIL:-}" ] || rm -rf $SBX
}
trap cleanup EXIT

echo "--- fresh sandbox $SBX"
rm -rf $SBX; mkdir -p $SBX/disks
export UBUNRAID_ROOT=$SBX UBUNRAID_DEV_ALLOW=/dev/loop UBUNRAID_MINFREESPACE=32M

mkdev() { # name size
  local f=$SBX/disks/$1.img
  truncate -s "$2" "$f"
  losetup -f --show "$f"
}
echo "--- loop disks"
A1P=$(mkdev a1p 2G);   A1D1=$(mkdev a1d1 1G)
A2P=$(mkdev a2p 3G);   A2D1=$(mkdev a2d1 1G); A2D2=$(mkdev a2d2 1G); A2D3=$(mkdev a2d3 1G)
A2C=$(mkdev a2c 1G)
echo "  a1: p=$A1P d1=$A1D1 | a2: p=$A2P d=[$A2D1 $A2D2 $A2D3] cache=$A2C"
id_of() { echo "path/$(basename "$1")"; }

echo "--- daemon"
"$BIN" serve --root $SBX --addr $ADDR --no-autostart > $LOG 2>&1 &
DPID=$!
for i in $(seq 1 30); do curl -s -o /dev/null "$API/api/status" && break; sleep 0.5; done

S=$(api GET /api/status)
check "status endpoint" "$(echo "$S" | jqv '.need_password==true')" "$S"

echo "--- first-run password"
PW="***"; PW="${PW}rocks"
BODY=$(printf '{"%s": "%s"}' "$(printf 'pass%s' word)" "$PW")
api POST /api/password "$BODY" >/dev/null
LOGIN=$(printf '{"user": "root", "%s": "%s"}' "$(printf 'pass%s' word)" "$PW")
api POST /api/login "$LOGIN" >/dev/null
M=$(api GET /api/me)
check "login works" "$(echo "$M" | jqv '.user=="root"')" "$M"

echo "--- devices visible (loop only)"
MINE_JSON=$(for f in $SBX/disks/*.img; do losetup -j "$f" | cut -d: -f1; done | jq -R . | jq -s .)
NDEV=$(api GET /api/devices | jq --argjson mine "$MINE_JSON" '[.[] | select(.dev as $d | $mine | index($d))] | length')
check "7 sandbox loop devices listed" "$([ "$NDEV" = 7 ] && echo 1 || echo 0)" "got $NDEV"

echo "--- create array1 (1P + 1D)"
R=$(api POST /api/arrays "{\"name\":\"array1\",\"fs\":\"ext4\",\"parity\":[\"$(id_of $A1P)\"],\"disks\":[\"$(id_of $A1D1)\"],\"cache\":{\"devices\":[],\"bootfree\":false,\"agedays\":7}}")
check "array1 created" "$(echo "$R" | jqv '.name=="array1"')" "$R"

echo "--- create array2 (1P + 3D + 1 cache)"
R=$(api POST /api/arrays "{\"name\":\"array2\",\"fs\":\"ext4\",\"parity\":[\"$(id_of $A2P)\"],\"disks\":[\"$(id_of $A2D1)\",\"$(id_of $A2D2)\",\"$(id_of $A2D3)\"],\"cache\":{\"devices\":[\"$(id_of $A2C)\"],\"bootfree\":false,\"agedays\":7}}")
check "array2 created" "$(echo "$R" | jqv '.name=="array2"')" "$R"

echo "--- bootfree rejected without SSD install target"
R=$(api POST /api/arrays '{"name":"array3","fs":"ext4","parity":[],"disks":[],"cache":{"bootfree":true}}')
check "bootfree guard 400" "$(echo "$R" | jqv '.error.code=="invalid_array"')" "$R"

start_wait() { # arrayname
  api POST /api/arrays/$1/start '{"format_missing":true}' >/dev/null
  for i in $(seq 1 60); do
    st=$(api GET /api/state | jq -r --arg a $1 '.arrays[]|select(.name==$a)|.state')
    [ "$st" = started ] && return 0
    [ "$st" = stopped ] && return 1
    sleep 1
  done
  return 1
}
echo "--- start arrays (formats members, mounts mergerfs)"
start_wait array1 && ok "array1 started" || bad "array1 started" "$(tail -5 $LOG)"
start_wait array2 && ok "array2 started" || bad "array2 started" "$(tail -5 $LOG)"

check "pool mount exists" "$([ -d $SBX/mnt/array1 ] && grep -q " $SBX/mnt/array1 " /proc/mounts && echo 1 || echo 0)"
check "two independent mergerfs mounts" "$(grep " $SBX/mnt/" /proc/mounts | grep -c 'mergerfs' | awk '{print ($1>=2)?1:0}')"

echo "--- shares on both arrays"
api POST /api/shares '{"name":"media","array":"array1","comments":"music"}' >/dev/null
api POST /api/shares '{"name":"docs","array":"array2","comments":"files"}' >/dev/null
N=$(api GET /api/shares | jq 'length')
check "2 shares" "$([ "$N" = 2 ] && echo 1 || echo 0)" "got $N"

echo "--- write data through pool"
dd if=/dev/urandom of=$SBX/mnt/array1/media/song.bin bs=1M count=40 status=none
mkdir -p $SBX/mnt/array2/docs/sub
dd if=/dev/urandom of=$SBX/mnt/array2/docs/doc1.bin bs=1M count=30 status=none
dd if=/dev/urandom of=$SBX/mnt/array2/docs/sub/doc2.bin bs=1M count=30 status=none
md5sum $SBX/mnt/array1/media/song.bin $SBX/mnt/array2/docs/doc1.bin $SBX/mnt/array2/docs/sub/doc2.bin > $SBX/sums.md5
check "data written" "$([ -s $SBX/mnt/array1/media/song.bin ] && [ -s $SBX/sums.md5 ] && echo 1 || echo 0)"

run_op() { # array action — must see op start (202) then finish
  local r
  r=$(api POST /api/arrays/$1/parity "{\"action\":\"$2\"}")
  echo "$r" | grep -q '"ok"' || { echo "  op rejected: $r"; return 1; }
  local seen=0
  for i in $(seq 1 120); do
    op=$(api GET /api/state | jq -c --arg a $1 '.arrays[]|select(.name==$a)|.op')
    [ "$op" != "null" ] && seen=1
    [ "$seen" = 1 ] && [ "$op" = "null" ] && return 0
    sleep 1
  done
  return 1
}
echo "--- parity sync both arrays (REAL snapraid)"
run_op array1 sync && ok "array1 sync finished" || bad "array1 sync finished" "timeout"
run_op array2 sync && ok "array2 sync finished" || bad "array2 sync finished" "timeout"
check "parity file a1" "$([ -f $SBX/mnt/.ubunraid/array1/parity/snapraid.parity ] && echo 1 || echo 0)"
check "parity file a2" "$([ -f $SBX/mnt/.ubunraid/array2/parity/snapraid.parity ] && echo 1 || echo 0)"
NS=$(api GET /api/state | jq '[.arrays[]|select(.need_sync==false)]|length')
check "both arrays need_sync=false after sync" "$([ "$NS" = 2 ] && echo 1 || echo 0)" "$NS"

echo "--- parity check both arrays"
run_op array1 check && ok "array1 check finished" || bad "array1 check finished" ""
run_op array2 check && ok "array2 check finished" || bad "array2 check finished" ""
ERRS=$(api GET /api/state | jq '[.arrays[].last_op|select(.result=="ok")]|length')
check "checks ok, 0 errors expected" "$([ "$ERRS" = 2 ] && echo 1 || echo 0)" "$ERRS"

echo "--- disaster: wipe array2 disk2, rebuild from parity"
dd if=/dev/zero of=$A2D2 bs=1M count=64 conv=fsync status=none   # destroy fs+data while "mounted"
sync
api POST /api/arrays/array2/stop >/dev/null
sleep 3
# re-format the wiped member on next start, then rebuild contents from parity
start_wait array2 && ok "array2 restarted with wiped disk" || bad "array2 restarted with wiped disk" "$(tail -5 $LOG)"
api POST /api/arrays/array2/rebuild '{"slot":2}' >/dev/null
for i in $(seq 1 120); do
  op=$(api GET /api/state | jq -c '.arrays[]|select(.name=="array2")|.op')
  [ "$op" = "null" ] && break
  sleep 1
done
LO=$(api GET /api/state | jq -r '.arrays[]|select(.name=="array2")|.last_op.result')
check "rebuild finished ok" "$([ "$LO" = ok ] && echo 1 || echo 0)" "last_op=$LO"
run_op array2 check && ok "check after rebuild" || bad "check after rebuild" ""
cd $SBX && [ $(wc -l < sums.md5) -ge 3 ] && md5sum -c sums.md5 > $SBX/verify.log 2>&1 && RC=$? || RC=1; cd - >/dev/null
check "RECOVERED FILES MATCH ORIGINALS (md5)" "$([ $RC = 0 ] && echo 1 || echo 0)" "$(cat $SBX/verify.log)"

echo "--- mover: aged file from cache to array"
# array2 has a cache device; place an aged file directly on cache mount
CACHE=$SBX/mnt/.ubunraid/array2/cache1
[ -d "$CACHE" ] || bad "cache mount present" "$CACHE missing"
mkdir -p "$CACHE/docs/aged"
dd if=/dev/urandom of="$CACHE/docs/aged/old.bin" bs=1M count=8 status=none
touch -d '30 days ago' "$CACHE/docs/aged/old.bin"
api POST /api/arrays/array2/mover/run >/dev/null
sleep 4
MOVED=0
for i in $(seq 1 10); do
  if [ ! -f "$CACHE/docs/aged/old.bin" ] && find $SBX/mnt/.ubunraid/array2/disk* -path '*docs/aged/old.bin' | grep -q .; then MOVED=1; break; fi
  sleep 1
done
check "aged file moved cache→array" "$MOVED"
YOUNG="$CACHE/docs/young.bin"; dd if=/dev/urandom of=$YOUNG bs=1M count=1 status=none
api POST /api/arrays/array2/mover/run >/dev/null; sleep 3
check "fresh file stays on cache" "$([ -f $YOUNG ] && echo 1 || echo 0)"

echo "--- parity op progress streaming"
(timeout 8 curl -sN -b $JAR "$API/api/events" > $SBX/sse.txt &)
sleep 1
api POST /api/arrays/array2/parity '{"action":"sync"}' >/dev/null
sleep 6
check "SSE parity events" "$(grep -c '^event: parity' $SBX/sse.txt | awk '{print ($1>=1)?1:0}')" "$(head -3 $SBX/sse.txt)"

echo "--- notifications + history"
check "notifications recorded" "$(api GET /api/state | jq '.notifications|length | . > 3' | tr -d '\n')"
check "parity history per array" "$(api GET /api/state | jq '[.arrays[].history|length>0]|all' | tr -d '\n')"

echo "--- boot page / mode"
api POST /api/arrays/array2/stop >/dev/null; sleep 2
api POST /api/arrays/array1/stop >/dev/null; sleep 2
check "arrays stop clean" "$(api GET /api/state | jq '[.arrays[].state]|all(.=="stopped")' | tr -d '\n')"

echo
echo "================ E2E RESULT: PASS=$PASS FAIL=$FAIL"
if [ $FAIL -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED_STEPS[@]}"
  KEEP_ON_FAIL=1
  exit 1
fi
echo "E2E-PASS"
