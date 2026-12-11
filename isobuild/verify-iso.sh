#!/usr/bin/env bash
# Headless end-to-end test for a Ubunraid installer ISO.
#
#   verify-iso.sh [ISO] [options]
#
# Boots the ISO in qemu (UEFI/OVMF by default, serial console to a file, no
# display), lets the autoinstall run unattended, then boots the installed system
# and asks the Ubunraid API whether it still needs a password. Prints
# ISO-E2E-PASS on success; on failure it names the stage and shows the serial
# log tail.
#
#   ISO                     defaults to the newest ubunraid-*.iso under
#                           <work-dir>/../out
#   -d, --disk IMAGE        target disk image (default <vm-dir>/disk.qcow2)
#   --disk-size SIZE        qcow2 virtual size (40G: under 64G, so the
#                           small-disk branch of the seed layout is exercised)
#   --ram MB                guest memory, hard max 4096 on this host (3072)
#   --cpus N                guest vCPUs (2)
#   --bios                  boot with SeaBIOS instead of OVMF (legacy path)
#   --skip-install          skip phase 1, boot an existing disk image only
#   --install-timeout SEC   phase 1 budget (2700)
#   --boot-timeout SEC      phase 2 budget until the API answers (600)
#   --fresh yes|no          recreate the disk image (yes)
#   --keep                  keep monitor socket/pidfile even on success
#   --work-dir DIR          vm state ($UBUNRAID_WORK/verify or
#                           ~/Ubunraid-lab/iso-work/verify)
#   --http-port PORT        hostfwd host:PORT -> guest:80 (4580)
#   --ssh-port PORT         hostfwd host:PORT -> guest:22 (4522)
#
# Only VMs it started itself are ever killed: the pid comes from this script's
# own child and is re-checked against the monitor socket path in its cmdline.
# Ports are 45xx by convention because the other lab VMs own 31xx -- in
# particular never disturb the unraid-crack VM (hostfwd 3122/3128/3123).
#
# Exit codes: 0 = ISO-E2E-PASS, 1 = a stage failed, 2 = usage/dependency error.
set -euo pipefail
export LC_ALL=C

usage() {
	awk '
		NR == 1 { next }
		/^#/ { line = $0; sub(/^# ?/, "", line); print line; next }
		{ exit }
	' "$0"
}

ISO=""
VM_DIR=""
DISK=""
DISK_SIZE="40G"
RAM="3072"
CPUS="2"
BOOT_MODE="efi"
SKIP_INSTALL=0
INSTALL_TIMEOUT=2700
BOOT_TIMEOUT=600
FRESH=yes
KEEP=0
HTTP_PORT=4580
SSH_PORT=4522

while [ $# -gt 0 ]; do
	case "$1" in
	-d | --disk) DISK="$2"; shift 2 ;;
	--disk-size) DISK_SIZE="$2"; shift 2 ;;
	--ram) RAM="$2"; shift 2 ;;
	--cpus) CPUS="$2"; shift 2 ;;
	--bios) BOOT_MODE="bios"; shift ;;
	--efi) BOOT_MODE="efi"; shift ;;
	--skip-install) SKIP_INSTALL=1; shift ;;
	--install-timeout) INSTALL_TIMEOUT="$2"; shift 2 ;;
	--boot-timeout) BOOT_TIMEOUT="$2"; shift 2 ;;
	--fresh) FRESH="$2"; shift 2 ;;
	--keep) KEEP=1; shift ;;
	--work-dir) VM_DIR="$2"; shift 2 ;;
	--http-port) HTTP_PORT="$2"; shift 2 ;;
	--ssh-port) SSH_PORT="$2"; shift 2 ;;
	-h | --help | -h*) usage; exit 0 ;;
	-*)
		echo "verify-iso.sh: unknown option: $1" >&2
		usage >&2
		exit 2
		;;
	*)
		[ -z "$ISO" ] || {
			echo "verify-iso.sh: more than one ISO given" >&2
			exit 2
		}
		ISO="$(readlink -f -- "$1")"
		shift
		;;
	esac
done

# ANSI-stripped view of the serial log (subiquity paints a full TUI there).
strip_ansi() {
	sed -e 's/\x1b\[[0-9;?]*[a-zA-Z]//g' -e 's/\x1b[()][A-Z0-9]//g' -e 's/\r$//' "$1" 2>/dev/null || true
}

log() { printf 'verify: %s\n' "$*"; }
die() {
	printf 'verify-iso.sh: ERROR: %s\n' "$*" >&2
	exit 2
}

STAGE="startup"
fail() {
	printf 'verify: FAIL (stage=%s): %s\n' "$STAGE" "$*" >&2
	if [ -n "${SERIAL_LOG:-}" ] && [ -f "$SERIAL_LOG" ]; then
		printf -- '--- last 40 lines of %s ---\n' "$SERIAL_LOG" >&2
		strip_ansi "$SERIAL_LOG" | tail -n 40 >&2
	fi
	printf '\nISO-E2E-FAIL at stage: %s\n' "$STAGE" >&2
	exit 1
}

VM_DIR="${VM_DIR:-"${UBUNRAID_WORK:-"$HOME/Ubunraid-lab/iso-work"}/verify"}"
if [ -z "$ISO" ]; then
	ISO="$(find "$(dirname -- "$VM_DIR")/out" -maxdepth 1 -name 'ubunraid-*.iso' -printf '%T@ %p\n' 2>/dev/null |
		sort -rn | awk 'NR == 1 { print $2 }')"
fi
if [ -z "$ISO" ] || [ ! -r "$ISO" ]; then die "no readable ISO (pass one explicitly)"; fi
[ "$RAM" -le 4096 ] || die "refusing to hand ${RAM} MiB to a VM on a model-serving host (max 4096)"

for tool in qemu-system-x86_64 qemu-img curl timeout sed awk; do
	command -v "$tool" >/dev/null || die "required tool not found: $tool"
done
HAVE_XORRISO=0
command -v xorriso >/dev/null && HAVE_XORRISO=1

mkdir -p "$VM_DIR"
VM_DIR="$(readlink -f -- "$VM_DIR")"
[ -n "$DISK" ] || DISK="$VM_DIR/disk.qcow2"
MON_SOCK="$VM_DIR/ubunraid-vm.sock"
SERIAL_LOG="$VM_DIR/serial.log"
PIDFILE="$VM_DIR/vm.pid"
QEMU_LOG="$VM_DIR/qemu.log"

# ------------------------------------------------------------- dependencies
OVMF_CODE=""
OVMF_VARS_SRC=""
if [ "$BOOT_MODE" = "efi" ]; then
	for cand in \
		/usr/share/OVMF/OVMF_CODE_4M.fd \
		/usr/share/ovmf/OVMF_CODE_4M.fd \
		/usr/share/AAVMF/OVMF_CODE_4M.fd \
		/usr/share/OVMF/OVMF_CODE.fd \
		/usr/share/qemu/OVMF_CODE.fd; do
		if [ -r "$cand" ]; then
			OVMF_CODE="$cand"
			break
		fi
	done
	[ -n "$OVMF_CODE" ] || die "no OVMF code firmware found (install ovmf, or pass --bios)"
	for v in OVMF_VARS_4M.fd OVMF_VARS.fd; do
		if [ -r "$(dirname -- "$OVMF_CODE")/$v" ]; then
			OVMF_VARS_SRC="$(dirname -- "$OVMF_CODE")/$v"
			break
		fi
	done
	[ -n "$OVMF_VARS_SRC" ] || die "found $OVMF_CODE but no matching OVMF_VARS"
fi
log "firmware: $BOOT_MODE ${OVMF_CODE:-SeaBIOS}"

KVM_ARGS=()
if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
	KVM_ARGS=(-enable-kvm -cpu host)
	log "accel: KVM"
else
	log "WARNING: /dev/kvm is not writable for $(id -un): falling back to TCG."
	log "         A TCG install can take an hour or more. Either join the kvm"
	log "         group, or run: sudo -E $0 $*  (writes only inside $VM_DIR)"
fi

if command -v ss >/dev/null; then
	for p in "$HTTP_PORT" "$SSH_PORT"; do
		if ss -ltn "sport = :$p" 2>/dev/null | grep -q ":$p"; then
			die "host port $p is already in use; pass --http-port/--ssh-port (stay in 45xx)"
		fi
	done
fi

VM_PID=""
cleanup() {
	rc=$?
	if [ -n "$VM_PID" ] && kill -0 "$VM_PID" 2>/dev/null; then
		log "stopping our qemu pid $VM_PID"
		kill "$VM_PID" 2>/dev/null || true
		sleep 3
		kill -9 "$VM_PID" 2>/dev/null || true
	fi
	if [ "$KEEP" -eq 0 ] && [ "$rc" -eq 0 ]; then
		rm -f "$MON_SOCK" "$PIDFILE"
	fi
	return $rc
}
trap cleanup EXIT

# A leftover VM from an earlier run of *this* script may be killed; anything
# else (e.g. the unraid-crack lab VM) is none of our business.
if [ -f "$PIDFILE" ]; then
	old_pid="$(head -n1 "$PIDFILE" 2>/dev/null || true)"
	if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
		if grep -zaq "$(basename -- "$MON_SOCK")" "/proc/$old_pid/cmdline" 2>/dev/null; then
			log "killing leftover VM from a previous run (pid $old_pid)"
			kill "$old_pid" 2>/dev/null || true
			sleep 5
		else
			die "pid $old_pid is not our VM; refusing to touch it"
		fi
	fi
fi
rm -f "$MON_SOCK"

# ------------------------------------------------------------------ helpers
start_vm() { # $1 = qemu boot order, $2 = "cd" to attach the ISO, "disk" not
	local bootorder="$1" with_cd="$2"
	local -a args=()
	: >"$SERIAL_LOG"
	args=(qemu-system-x86_64
		-name ubunraid-e2e
		-machine q35
		"${KVM_ARGS[@]}"
		-m "$RAM" -smp "$CPUS"
		-boot "order=$bootorder,menu=off"
		-drive "if=virtio,format=qcow2,file=$DISK"
		-netdev "user,id=n0,hostfwd=tcp::${HTTP_PORT}-:80,hostfwd=tcp::${SSH_PORT}-:22"
		-device "virtio-net-pci,netdev=n0"
		-rtc "base=utc,clock=rt"
		-serial "file:$SERIAL_LOG"
		-monitor "unix:$MON_SOCK,server,nowait"
		-display none
		-no-reboot
		-pidfile "$PIDFILE")
	if [ "$BOOT_MODE" = "efi" ]; then
		# A private copy of the vars template: the system file is read-only, and
		# keeping our own copy means the EFI entry the installer wrote to NVRAM
		# in phase 1 is still there when phase 2 boots the installed disk.
		if [ "$with_cd" = "cd" ] || [ ! -f "$VM_DIR/OVMF_VARS.fd" ]; then
			cp -f "$OVMF_VARS_SRC" "$VM_DIR/OVMF_VARS.fd"
		fi
		args+=(-drive "if=pflash,format=raw,readonly=on,file=$OVMF_CODE"
			-drive "if=pflash,format=raw,file=$VM_DIR/OVMF_VARS.fd")
	fi
	if [ "$with_cd" = "cd" ]; then
		args+=(-cdrom "$ISO")
	fi
	printf 'qemu: %s\n' "${args[*]}" >>"$QEMU_LOG"
	"${args[@]}" >>"$QEMU_LOG" 2>&1 &
	VM_PID=$!
	echo "$VM_PID" >"$PIDFILE"
	log "qemu pid $VM_PID  monitor=$MON_SOCK  serial=$SERIAL_LOG  api=http://127.0.0.1:$HTTP_PORT/"
}

# wait_serial <timeout> <description> <regex>... ; 0 matched, 12 qemu gone,
# 13 timeout, 14 the installer reported an error (see $LAST_ERROR)
LAST_ERROR=""
CHECK_INSTALLER_ERRORS=1
wait_serial() {
	local t="$1" what="$2" rc=0
	shift 2
	local start now re line
	start="$(date +%s)"
	while :; do
		if ! kill -0 "$VM_PID" 2>/dev/null; then
			return 12
		fi
		for re in "$@"; do
			if strip_ansi "$SERIAL_LOG" | grep -Eq "$re"; then
				log "  saw /$re/ -> $what"
				return 0
			fi
		done
		# fail fast: an installer crash is never worth waiting out
		if [ "$CHECK_INSTALLER_ERRORS" -eq 1 ] && [ -z "$LAST_ERROR" ]; then
			LAST_ERROR="$(installer_error "$SERIAL_LOG")"
			[ -z "$LAST_ERROR" ] || return 14
		fi
		now="$(date +%s)"
		if [ $((now - start)) -ge "$t" ]; then
			return 13
		fi
		if [ $(((now - start) % 60)) -lt 10 ]; then
			line="$(strip_ansi "$SERIAL_LOG" | grep -v '^[[:space:]]*$' | tail -n1 | cut -c1-90)"
			log "  waiting for $what ($((now - start))s) last line: ${line:-<none>}"
		fi
		sleep 10
	done
}

# wait_or_die <timeout> <description> <regex>... -- fail()s with context
wait_or_die() {
	local t="$1" what="$2"
	shift 2
	local rc=0
	wait_serial "$t" "$what" "$@" || rc=$?
	case "$rc" in
	0) return 0 ;;
	12) fail "qemu exited while waiting for $what (see $QEMU_LOG)" ;;
	13) fail "no '$what' within ${t}s" ;;
	14) fail "installer reported an error while waiting for $what: $LAST_ERROR" ;;
	*) fail "wait for $what failed (rc=$rc)" ;;
	esac
}

installer_error() { # <file> -> prints the first crash-ish line, 0 if found
	strip_ansi "$1" | grep -Em1 \
		'Traceback \(most recent call last\)|subiquity crashed|[Aa]utoinstall failed|AutoinstallValidation|Sorry, the installer|Kernel panic|UBUNRAID-LATE FAIL|Command \[.*\] returned non-zero|curtin installer failed' |
		head -n1 || true
}

# ----------------------------------------------------------- 0. ISO contents
STAGE="iso-layout"
log "ISO: $ISO ($(stat -c %s -- "$ISO") bytes, firmware=$BOOT_MODE)"
if [ "$HAVE_XORRISO" -eq 1 ]; then
	xorriso -osirrox on -indev "$ISO" -concat overwrite - /boot/grub/grub.cfg \
		>"$VM_DIR/iso-grub.cfg" 2>/dev/null || fail "cannot read /boot/grub/grub.cfg from $ISO"
	grep -q 'Install Ubunraid' "$VM_DIR/iso-grub.cfg" ||
		fail "the ISO's grub.cfg has no 'Install Ubunraid' entry"
	grep -q 'Try or Install Ubuntu Server' "$VM_DIR/iso-grub.cfg" ||
		log "note: stock Ubuntu entry not found below the Ubunraid one"
	for f in /nocloud/user-data /nocloud/meta-data /pool/ubunraid/Packages.gz /ubunraid/branding/version.txt; do
		xorriso -indev "$ISO" -find "$f" -exec lsdl -- >/dev/null 2>&1 ||
			fail "expected $f inside $ISO"
	done
	xorriso -osirrox on -indev "$ISO" -concat overwrite - /nocloud/user-data \
		>"$VM_DIR/iso-nocloud-user-data" 2>/dev/null || true
	if grep -Eq '^[[:space:]]*interactive-sections:[[:space:]]*\[[^][[:space:]]' "$VM_DIR/iso-nocloud-user-data"; then
		die "this ISO keeps storage interactive: subiquity will wait for a human at the storage screen, which this headless test cannot satisfy. Build the test ISO with: build-iso.sh <base> --unattended"
	fi
	log "ISO layout ok: Ubunraid menu entry, NoCloud seed, /pool/ubunraid flat repo"
else
	log "note: xorriso not installed, skipping the static ISO checks"
fi

# -------------------------------------------------------------- 1. installation
STAGE="install-prepare"
if [ "$SKIP_INSTALL" -eq 0 ]; then
	if [ "$FRESH" = "yes" ] || [ ! -f "$DISK" ]; then
		rm -f "$DISK"
		log "creating target disk $DISK (virtual $DISK_SIZE)"
		qemu-img create -f qcow2 "$DISK" "$DISK_SIZE" >/dev/null
	else
		log "reusing existing target disk $DISK"
	fi
	mv -f "$SERIAL_LOG" "$VM_DIR/phase1-serial.log" 2>/dev/null || true

	STAGE="install-boot"
	start_vm dc cd
	wait_or_die 480 "kernel/casper boot" \
		'ubuntu-server login:|Welcome to Ubuntu|systemd\[1\]|Reached target|Begin: Running|Linux version'

	STAGE="install-autoinstall"
	wait_or_die 420 "the autoinstall to start" \
		'[Aa]utoinstall|Installing system|Install complete|cloud-init'
	if ! strip_ansi "$SERIAL_LOG" | grep -Eq '[Aa]utoinstall'; then
		fail "subiquity came up interactive: the autoinstall seed was not read (grep $SERIAL_LOG for autoinstall)"
	fi

	STAGE="install-run"
	log "installing; budget ${INSTALL_TIMEOUT}s; tail -f $SERIAL_LOG"
	rc=0
	# With `shutdown: poweroff` the installer often powers off before it ever
	# paints a "Install complete" screen, so a clean power down and the seed's
	# own success marker count as completion evidence too.
	wait_serial "$INSTALL_TIMEOUT" "the install to finish" \
		'Install complete|install is complete|Reboot/Shutdown|Powering off|powering off|reboot: Power down|^[[:space:]]*UBUNRAID-LATE: done' || rc=$?
	if [ "$rc" -eq 14 ]; then
		fail "installer error during the install: $LAST_ERROR"
	fi
	err="$(installer_error "$SERIAL_LOG")"
	[ -z "$err" ] || fail "installer error during the install: $err"
	if [ "$rc" -ne 0 ] && [ "$rc" -ne 12 ]; then
		fail "the install did not reach a completion marker within ${INSTALL_TIMEOUT}s"
	fi
	cp -f "$SERIAL_LOG" "$VM_DIR/phase1-install.log" 2>/dev/null || true
	strip_ansi "$SERIAL_LOG" >"$VM_DIR/phase1-install-clean.log" 2>/dev/null || true
	strip_ansi "$SERIAL_LOG" | grep -Eq 'Install complete|Reboot/Shutdown|reboot: Power down|^[[:space:]]*UBUNRAID-LATE: done' ||
		fail "qemu exited but no completion marker was printed"
	# The seed's late-commands announce themselves on the serial console; their
	# absence means our pool install / service policy / assertions did not run.
	# Match the marker written by `echo > /dev/ttyS0`, not the command echo
	# (subiquity prints every late-command's text, FAIL strings included).
	if ! strip_ansi "$SERIAL_LOG" | grep -Eq '^[[:space:]]*UBUNRAID-LATE: done'; then
		fail "the late-commands never completed (no 'UBUNRAID-LATE: done' marker; see $VM_DIR/phase1-install-clean.log)"
	fi
	log "late-commands completed (UBUNRAID-LATE: done seen on the serial console)"

	STAGE="install-shutdown"
	# The seed says shutdown: poweroff. If the guest is stubborn, shut it down
	# through our own monitor socket, then as a last resort kill our own pid.
	for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
		kill -0 "$VM_PID" 2>/dev/null || break
		if command -v socat >/dev/null && [ -S "$MON_SOCK" ]; then
			printf 'system_powerdown\n' | timeout 10 socat - "UNIX-CONNECT:$MON_SOCK" >/dev/null 2>&1 || true
		fi
		sleep 10
	done
	if kill -0 "$VM_PID" 2>/dev/null; then
		log "guest did not power off; terminating our qemu pid $VM_PID"
		kill "$VM_PID" 2>/dev/null || true
		sleep 5
		kill -9 "$VM_PID" 2>/dev/null || true
	fi
	wait "$VM_PID" 2>/dev/null || true
	VM_PID=""
	log "install phase done: $DISK ($(du -h -- "$DISK" | cut -f1) on disk)"
else
	log "skipping the install phase (--skip-install); disk must already exist"
	[ -f "$DISK" ] || die "no disk image at $DISK"
fi

# ------------------------------------------------------------- 2. first boot
STAGE="first-boot"
[ -f "$DISK" ] || fail "no installed disk at $DISK"
mv -f "$SERIAL_LOG" "$VM_DIR/phase2-serial.log" 2>/dev/null || true
start_vm c none
STAGE="first-boot-booting"
# The installed system's own grub.cfg may not carry a console= argument, so the
# serial log can legitimately stay empty here. The API poll below is the
# authoritative check; this wait only exists to report a dead qemu early.
CHECK_INSTALLER_ERRORS=0
rc=0
wait_serial 120 "the installed system to say something" \
	'login:|Reached target|cloud-init|systemd\[1\]' || rc=$?
if [ "$rc" -eq 12 ]; then
	fail "qemu exited while booting the installed system (see $QEMU_LOG)"
fi
log "serial wait returned rc=$rc (0 = saw boot output; anything else is fine, the API decides)"

STAGE="first-boot-api"
log "polling http://127.0.0.1:$HTTP_PORT/api/status (budget ${BOOT_TIMEOUT}s)"
api_json=""
start="$(date +%s)"
while :; do
	if ! kill -0 "$VM_PID" 2>/dev/null; then
		fail "qemu exited before the Ubunraid API answered"
	fi
	api_json="$(curl -s --noproxy '*' --max-time 5 "http://127.0.0.1:$HTTP_PORT/api/status" 2>/dev/null || true)"
	[ -z "$api_json" ] || break
	now="$(date +%s)"
	if [ $((now - start)) -ge "$BOOT_TIMEOUT" ]; then
		fail "no answer from the Ubunraid API on port $HTTP_PORT within ${BOOT_TIMEOUT}s"
	fi
	if [ $(((now - start) % 60)) -lt 10 ]; then
		log "  still waiting for the API ($((now - start))s)"
	fi
	sleep 5
done
log "API answered: $api_json"
printf '%s\n' "$api_json" >"$VM_DIR/api-status.json"

STAGE="api-assert"
printf '%s' "$api_json" | grep -Eq '"need_password"[[:space:]]*:[[:space:]]*true' ||
	fail "expected \"need_password\": true in /api/status, got: $api_json"
if timeout 5 bash -c "echo >/dev/tcp/127.0.0.1/$SSH_PORT" 2>/dev/null; then
	log "ssh forward 127.0.0.1:$SSH_PORT is open"
else
	log "note: ssh port $SSH_PORT is not reachable (not required to pass)"
fi

STAGE="done"
log "install log:    $VM_DIR/phase1-install-clean.log"
log "first-boot log: $VM_DIR/phase2-serial.log"
log "API status:     $VM_DIR/api-status.json"
printf '\nISO-E2E-PASS\n'
printf '  ISO:          %s\n' "$ISO"
printf '  installed on: %s (virtual %s, %s on disk)\n' "$DISK" "$DISK_SIZE" "$(du -h -- "$DISK" | cut -f1)"
printf '  api/status:   %s\n' "$api_json"
