#!/usr/bin/env bash
# Ubunraid E2E: hot-removal + replacement of array and cache drives on loop
# devices with REAL snapraid + mergerfs, driven through the HTTP API in a
# sandboxed root. Safe anywhere (UBUNRAID_ROOT prefix + UBUNRAID_DEV_ALLOW).
#
# Scenario:
#   array1 = parity + disk1 + disk2 + cache; share "hot"
#   batch1 written -> mover (cache->array) -> synced to parity
#   A) data disk: disk1 dies while running (mount dropped + device released —
#      a mounted loop cannot be lazily hot-detached, see phase A comment) ->
#      degraded, slot emulated, pool still writable, sync refused -> rebuild
#      onto a spare (loop number reuse on purpose: same /dev/loopN, the real
#      "new disk, same socket" case) -> all files md5-exact, disk1
#      repopulated, sync+check clean
#   B) cache: cache device dies while running -> array STAYS started (cache is
#      unprotected), cache.missing flagged -> cache/replace spare -> new
#      writes land on the fresh cache -> mover brings them back -> final sync
#
# usage: sudo bash scripts/e2e-hotswap.sh [path-to-ubunraid-binary]
set -uo pipefail

BIN="${1:-$(dirname "$0")/../daemon/dist/ubunraid}"
SBX=/var/tmp/ubhot
ADDR=127.0.0.1:18081
API="http://$ADDR"
JAR=$SBX/cookies.txt
LOG=$SBX/daemon.log
POOL=$SBX/mnt/array1
MEM=$SBX/mnt/.ubunraid/array1
PASS=0; FAIL=0
declare -a FAILED_STEPS

ok()   { PASS=$((PASS+1)); echo "  ✔ $1"; }
bad()  { FAIL=$((FAIL+1)); FAILED_STEPS+=("$1"); echo "  ✘ $1 — $2"; }
check(){ local desc="$1" cond="$2"; if [ "$cond" = "1" ] || [ "$cond" = "true" ]; then ok "$desc"; else bad "$desc" "${3:-}"; fi; }

api()  { local m=$1 p=$2 d=${3:-}; curl -s -b $JAR -c $JAR -X $m -H 'Content-Type: application/json' ${d:+--data "$d"} "$API$p"; }
jqv()  { jq -r "$1" 2>/dev/null; }
rescan() { api GET /api/devices > /dev/null; }   # forces an immediate PollDevicesNow
wait_idle() { # array [timeout_s]
  local a=$1 t=${2:-180}
  for i in $(seq 1 "$t"); do
    [ "$(api GET /api/state | jqv --arg a "$a" '(.arrays[] | select(.name==$a) | .op) == null')" = "true" ] && return 0
    sleep 1
  done
  return 1
}

require() { command -v "$1" >/dev/null || { echo "missing dependency: $1"; exit 1; }; }
require jq; require curl; require losetup; require snapraid; require mergerfs; require md5sum
[ "$(id -u)" = 0 ] || { echo "run as root (loop devices + mounts)"; exit 1; }

DPID=""
cleanup() {
  echo "--- cleanup"
  [ -n "$DPID" ] && kill "$DPID" 2>/dev/null
  # mergerfs daemonizes: it outlives the killed ubunraid daemon and pins
  # every member mount (leaked FUSE orphans held deleted loops hostage)
  for p in $(pgrep -f "mergerfs .*$SBX/mnt"); do kill "$p" 2>/dev/null; done
  sleep 1
  for m in $(sort -r <(grep "^$SBX/mnt" /proc/mounts | awk '{print $2}') 2>/dev/null); do umount -l "$m" 2>/dev/null; done
  for f in $SBX/disks/*.img; do [ -e "$f" ] || continue; for l in $(losetup -j "$f" | cut -d: -f1); do losetup -d "$l"; done; done
  [ -n "${KEEP_ON_FAIL:-}" ] || rm -rf $SBX
}
trap cleanup EXIT

echo "--- fresh sandbox $SBX"
rm -rf $SBX; mkdir -p $SBX/disks
export UBUNRAID_ROOT=$SBX UBUNRAID_DEV_ALLOW=/dev/loop UBUNRAID_MINFREESPACE=32M
umask 022

mkdev() { local f=$SBX/disks/$1.img; truncate -s "$2" "$f"; losetup -f --show "$f"; }
id_of() { echo "path/$(basename "$1")"; }

A1P=$(mkdev a1p 2G); A1D1=$(mkdev a1d1 1G); A1D2=$(mkdev a1d2 1G); A1C=$(mkdev a1c 1G)
truncate -s 1G $SBX/disks/spare.img; truncate -s 1G $SBX/disks/sparec.img
echo "  p=$A1P d1=$A1D1 d2=$A1D2 cache=$A1C"

"$BIN" serve --root $SBX --addr $ADDR --no-autostart > $LOG 2>&1 &
DPID=$!
for i in $(seq 1 30); do curl -s -o /dev/null "$API/api/status" && break; sleep 0.5; done

PW="***"; PW="${PW}hot"
api POST /api/password "$(printf '{"%s": "%s"}' "$(printf 'pass%s' word)" "$PW")" >/dev/null
api POST /api/login "$(printf '{"user": "root", "%s": "%s"}' "$(printf 'pass%s' word)" "$PW")" >/dev/null
check "login works" "$(api GET /api/me | jqv '.user=="root"')"

# Wait until the daemon's scan has enumerated OUR loops (ids are path/<dev>);
# never race the scan — array creation fails on unseen devices.
MINE="$A1P $A1D1 $A1D2 $A1C"
READY=0
for i in $(seq 1 60); do
  DEVJ=$(api GET /api/devices)
  n=0
  for d in $MINE; do echo "$DEVJ" | jq -e --arg p "$(id_of "$d")" 'any(.[]; .id==$p)' >/dev/null 2>&1 && n=$((n+1)); done
  [ "$n" = "4" ] && { READY=1; break; }
  sleep 1
done
check "daemon scan sees all 4 sandbox disks" "$READY"
[ "$READY" = "1" ] || { echo "FATAL: devices never appeared — aborting"; exit 1; }

R=$(api POST /api/arrays "{\"name\":\"array1\",\"fs\":\"ext4\",\"parity\":[\"$(id_of $A1P)\"],\"disks\":[\"$(id_of $A1D1)\",\"$(id_of $A1D2)\"],\"cache\":{\"devices\":[\"$(id_of $A1C)\"],\"bootfree\":false,\"agedays\":0}}")
check "array1 created (2D + cache)" "$(echo "$R" | jqv '.name=="array1"')" "$R"
if ! echo "$R" | jq -e '.name=="array1"' >/dev/null 2>&1; then echo "FATAL: array create failed — aborting"; exit 1; fi

api POST /api/arrays/array1/start '{"format_missing":true}' >/dev/null
ST=""
for i in $(seq 1 60); do
  ST=$(api GET /api/state | jqv '.arrays[0].state')
  [ "$ST" = "started" ] && break; sleep 1
done
check "array1 started" "$([ "$ST" = "started" ] && echo 1)" "state=$ST"
# share "hot" must be a REAL config share (create only works once the array
# is started — the product refuses earlier, and cache affinity is defined
# for config shares: ReplaceCache materializes share dirs on the new branch)
SHR=$(api POST /api/shares '{"name":"hot","array":"array1"}')
check "share hot created" "$(echo "$SHR" | jqv '.name=="hot"')" "$SHR"
[ -d "$POOL/hot" ] || mkdir "$POOL/hot"
[ "$ST" = "started" ] || { echo "FATAL: array never started — aborting; daemon log tail:"; tail -8 $LOG; exit 1; }

# batch1: 6 files, hashed; mover first so they sit on the ARRAY (cache-only
# files are unprotected by design and could never be parity-restored)
mkdir -p "$POOL/hot/b1"
for i in 1 2 3 4 5 6; do head -c 1500000 /dev/urandom | base64 > "$POOL/hot/b1/f$i.bin"; done
(cd "$POOL/hot/b1" && md5sum f*.bin > $SBX/b1.md5)
check "batch1 md5 list complete" "$([ "$(wc -l < $SBX/b1.md5)" = "6" ] && echo 1)" "$(wc -l < $SBX/b1.md5) lines"
api POST /api/arrays/array1/mover/run >/dev/null
for i in $(seq 1 60); do
  [ -z "$(find "$MEM/cache1" -name 'f*.bin' 2>/dev/null | head -1)" ] && break; sleep 1
done
ONCACHE=$(find "$MEM/cache1" -name 'f*.bin' 2>/dev/null | wc -l)
check "mover emptied cache before sync" "$([ "$ONCACHE" = "0" ] && echo 1)" "$ONCACHE files still on cache"
api POST /api/arrays/array1/parity '{"action":"sync"}' >/dev/null
wait_idle array1 180
RES=$(api GET /api/state | jqv '.arrays[0].last_op.result')
check "baseline parity sync ok" "$([ "$RES" = "ok" ] && echo 1)" "last_op=$RES"
D1FILES=$(find "$MEM/disk1" -name 'f*.bin' 2>/dev/null | wc -l)
D2FILES=$(find "$MEM/disk2" -name 'f*.bin' 2>/dev/null | wc -l)
check "batch spread across both data disks" "$([ "$D1FILES" -gt 0 ] && [ "$D2FILES" -gt 0 ] && echo 1)" "d1=$D1FILES d2=$D2FILES"

echo "=== A) hot-remove data disk1 ($A1D1)"
# A mounted LOOP device cannot be hot-removed: `losetup -d` DEFERS the release
# until the last mount drops, so the kernel never reports absence (run #2
# proved the scan still listed the "detached" disk). A real SATA/USB pull
# kills the block node AND the mount at once — emulate that observable state:
# drop the mount, then release the device. The daemon sees the same thing it
# would see on a dead disk: device gone from the scan + member mount dead.
umount -l "$MEM/disk1"
losetup -d "$A1D1"
rescan; sleep 2; rescan
S=$(api GET /api/state)
check "array degraded"       "$(echo "$S" | jqv '.arrays[0].state=="degraded"')" "$(echo "$S" | jqv '.arrays[0].state')"
check "disk1 emulated"       "$(echo "$S" | jqv '.arrays[0].disks[0].emulated==true')"
check "need_sync after loss" "$(echo "$S" | jqv '.arrays[0].need_sync==true')"
check "loss notification"    "$(echo "$S" | grep -q disappeared && echo 1)" "no 'disappeared' notification in state"
echo "survivor-$$" > "$POOL/hot/b3-survivor.txt"
check "pool writable while degraded" "$([ -f "$POOL/hot/b3-survivor.txt" ] && echo 1)"
SR=$(api POST /api/arrays/array1/parity '{"action":"sync"}')
check "sync refused while degraded" "$(echo "$SR" | grep -qiE 'not started|start_failed' && echo 1)" "$SR"
SPARE=$(losetup -f --show $SBX/disks/spare.img)
rescan   # the UI would only ever offer freshly scanned devices
echo "  spare=$SPARE"
RB=$(api POST /api/arrays/array1/rebuild "{\"slot\":1,\"target_device_id\":\"$(id_of "$SPARE")\"}")
check "rebuild accepted (spare assigned)" "$(echo "$RB" | jqv '.ok==true')" "$RB"
wait_idle array1 240
S=$(api GET /api/state)
RES=$(echo "$S" | jqv '.arrays[0].last_op | select(.action=="rebuild") | .result')
check "rebuild finished ok" "$([ "$RES" = "ok" ] && echo 1)" "last_op=$(echo "$S" | jqv '.arrays[0].last_op')"
check "array back to started"  "$(echo "$S" | jqv '.arrays[0].state=="started"')" "$(echo "$S" | jqv '.arrays[0].state')"
check "disk1 no longer emulated" "$(echo "$S" | jqv '.arrays[0].disks[0].emulated==false')"
RESTORED=$( (cd "$POOL/hot/b1" && md5sum -c $SBX/b1.md5 2>/dev/null) | grep -c ': OK')
check "all 6 files md5-exact after rebuild" "$([ "$RESTORED" = "6" ] && echo 1)" "ok=$RESTORED/6"
R1=$(find "$MEM/disk1" -name 'f*.bin' 2>/dev/null | wc -l)
check "replacement disk1 actually holds restored files" "$([ "$R1" -gt 0 ] && echo 1)" "restored onto disk1: $R1"
check "survivor file intact" "$([ -f "$POOL/hot/b3-survivor.txt" ] && echo 1)"
api POST /api/arrays/array1/parity '{"action":"sync"}' >/dev/null
wait_idle array1 180
check "post-rebuild sync ok" "$([ "$(api GET /api/state | jqv '.arrays[0].last_op | select(.action=="sync") | .result')" = "ok" ] && echo 1)"
api POST /api/arrays/array1/parity '{"action":"check"}' >/dev/null
wait_idle array1 180
S=$(api GET /api/state)
check "parity check clean" "$([ "$(echo "$S" | jqv '.arrays[0].last_op | select(.action=="check") | .errors')" = "0" ] && echo 1)" "$(echo "$S" | jqv '.arrays[0].last_op')"

echo "=== B) hot-remove cache ($A1C)"
umount -l "$MEM/cache1"   # same kernel fact as A: detach alone is lazy
losetup -d "$A1C"
rescan; sleep 2; rescan
S=$(api GET /api/state)
check "array stays started (cache unprotected)" "$(echo "$S" | jqv '.arrays[0].state=="started"')" "$(echo "$S" | jqv '.arrays[0].state')"
check "cache flagged missing" "$(echo "$S" | jqv '.arrays[0].cache.missing==true')" "$(echo "$S" | jqv '.arrays[0].cache')"
echo x > "$POOL/hot/nocache.txt"
check "pool writable without cache" "$([ -f "$POOL/hot/nocache.txt" ] && echo 1)"
SPAREC=$(losetup -f --show $SBX/disks/sparec.img)
rescan
CR=$(api POST /api/arrays/array1/cache/replace "{\"device_id\":\"$(id_of "$SPAREC")\"}")
check "cache replace accepted" "$(echo "$CR" | jqv '.ok==true')" "$CR"
S=$(api GET /api/state)
check "cache device present again" "$(echo "$S" | jqv '(.arrays[0].cache.devices // []) | length == 1')" "$(echo "$S" | jqv '.arrays[0].cache')"
check "cache.missing cleared" "$(echo "$S" | jqv '.arrays[0].cache.missing==false')"
echo "cached-$$" > "$POOL/hot/now-on-cache.txt"
check "new write landed on fresh cache" "$([ -n "$(find "$MEM/cache1" -name 'now-on-cache.txt' 2>/dev/null)" ] && echo 1)"
api POST /api/arrays/array1/mover/run >/dev/null
for i in $(seq 1 30); do
  [ -z "$(find "$MEM/cache1" -name 'now-on-cache.txt' 2>/dev/null)" ] && break; sleep 1
done
check "mover moved file off cache" "$([ -z "$(find "$MEM/cache1" -name 'now-on-cache.txt' 2>/dev/null)" ] && echo 1)"
check "file readable from pool after move" "$(grep -q cached "$POOL/hot/now-on-cache.txt" 2>/dev/null && echo 1)"
api POST /api/arrays/array1/parity '{"action":"sync"}' >/dev/null
wait_idle array1 180
check "final sync ok" "$([ "$(api GET /api/state | jqv '.arrays[0].last_op | select(.action=="sync") | .result')" = "ok" ] && echo 1)"

echo ""
echo "================ HOTSWAP E2E RESULT: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ] && { echo "HOTSWAP-PASS"; exit 0; } || { echo "FAILED STEPS: ${FAILED_STEPS[*]}"; echo "HOTSWAP-FAIL"; exit 1; }
