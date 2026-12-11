package engine

// Array lifecycle: start/stop, member format+mount, mergerfs pool,
// parity operation runner with machine-readable progress, per array.

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type Events func(topic string, payload any)

type OpState struct {
	Action    string    `json:"action"`
	Pct       float64   `json:"pct"`
	MBps      float64   `json:"mbps"`
	ETAs      int       `json:"eta_s"`
	Errors    int       `json:"errors"`
	Dry       bool      `json:"dry"`
	Started   time.Time `json:"started"`
	Canceling bool      `json:"-"`
}

type HistRec struct {
	Array     string    `json:"array"`
	At        time.Time `json:"at"`
	Action    string    `json:"action"`
	Result    string    `json:"result"` // ok|error|cancelled
	DurationS int64     `json:"duration_s"`
	Errors    int       `json:"errors"`
}

type MoverRec struct {
	At         time.Time `json:"at"`
	MovedFiles int       `json:"moved_files"`
	MovedB     int64     `json:"moved_b"`
	Result     string    `json:"result"`
}

type ArrayRT struct {
	mu        sync.Mutex
	State     string // stopped|starting|started|stopping|missing|degraded
	NeedSync  bool
	Members   map[string]string // slot -> /dev path (current mount backing)
	Missing   map[string]bool   // slot -> true while the member device is absent
	Op        *OpState
	LastOp    *HistRec `json:"last_op"`
	MoverLast *MoverRec
	History   []HistRec
	LastError string
	proc      *exec.Cmd // running snapraid child (cancel via SIGINT)
	opCancel  context.CancelFunc
}

// MissingSlots returns the data/parity/cache slots currently absent.
func (rt *ArrayRT) MissingSlots() []string {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	out := make([]string, 0, len(rt.Missing))
	for k := range rt.Missing {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// MarkMissing records a lost slot; reports whether this is the first
// transition (so callers notify exactly once).
func (rt *ArrayRT) MarkMissing(slot string) bool {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.Missing == nil {
		rt.Missing = map[string]bool{}
	}
	if rt.Missing[slot] {
		return false
	}
	rt.Missing[slot] = true
	return true
}

// ClearMissing forgets a lost slot (member came back or was replaced); an
// otherwise-complete array leaves degraded state.
func (rt *ArrayRT) ClearMissing(slot string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.Missing == nil || !rt.Missing[slot] {
		return
	}
	delete(rt.Missing, slot)
	any := false
	for range rt.Missing {
		any = true
	}
	if !any && rt.State == "degraded" {
		rt.State = "started"
	}
}

func (rt *ArrayRT) Snapshot() (state string, needSync bool, members map[string]string, op *OpState, lastOp *HistRec, moverLast *MoverRec, history []HistRec, lastErr string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	m := map[string]string{}
	for k, v := range rt.Members {
		m[k] = v
	}
	var opCopy *OpState
	if rt.Op != nil {
		c := *rt.Op
		opCopy = &c
	}
	h := append([]HistRec{}, rt.History...)
	return rt.State, rt.NeedSync, m, opCopy, rt.LastOp, rt.MoverLast, h, rt.LastError
}

type Manager struct {
	Exec   *Exec
	Events Events
	// Config accessor (App supplies lock-protected read)
	ArrayCfg  func(name string) *model.Array
	SharesCfg func() []*model.Share

	mu           sync.Mutex
	rt           map[string]*ArrayRT // keyed by array name, created lazily
	histPersist  func(HistRec)
	moverPersist func(array string, rec MoverRec)
}

func NewManager(e *Exec, ev Events) *Manager {
	if ev == nil {
		ev = func(string, any) {}
	}
	return &Manager{Exec: e, Events: ev, rt: map[string]*ArrayRT{}}
}

func (m *Manager) SetPersisters(h func(HistRec), mv func(string, MoverRec)) {
	m.histPersist, m.moverPersist = h, mv
}

func (m *Manager) RT(name string) *ArrayRT {
	m.mu.Lock()
	defer m.mu.Unlock()
	rt, ok := m.rt[name]
	if !ok {
		rt = &ArrayRT{State: "stopped", Members: map[string]string{}}
		m.rt[name] = rt
	}
	return rt
}

func (m *Manager) States() map[string]*ArrayRT {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]*ArrayRT{}
	for k, v := range m.rt {
		out[k] = v
	}
	return out
}

func (rt *ArrayRT) set(state, lastErr string) {
	rt.mu.Lock()
	rt.State = state
	rt.LastError = lastErr
	rt.mu.Unlock()
}

// state reads the runtime state under the lock — rt.State is written by
// flow goroutines, unlocked reads are races (Go memory model, not just
// aesthetics: stale reads could double-start flows).
func (rt *ArrayRT) state() string {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	return rt.State
}

var ErrBusy = errors.New("array is busy with another operation")

// ---------- Start ----------

func (m *Manager) StartArray(name string, formatMissing bool, missingOK bool) error {
	cfg := m.ArrayCfg(name)
	if cfg == nil {
		return fmt.Errorf("no such array %q", name)
	}
	rt := m.RT(name)
	rt.mu.Lock()
	switch rt.State {
	case "starting", "stopping":
		rt.mu.Unlock()
		return ErrBusy
	case "started":
		rt.mu.Unlock()
		return nil
	}
	// check-and-set under one lock: two racing StartArray calls used to
	// both pass the switch and fork two startFlows (double mkfs/mount)
	rt.State = "starting"
	rt.LastError = ""
	rt.mu.Unlock()
	go m.startFlow(name, *cfg, formatMissing, missingOK)
	return nil
}

func memberSlots(a *model.Array) (parity []string, disks []string, cache []string) {
	for i := range a.Parity {
		parity = append(parity, parityName(i))
	}
	for i := range a.Disks {
		disks = append(disks, fmt.Sprintf("disk%d", i+1))
	}
	for i := range a.Cache.Devices {
		cache = append(cache, fmt.Sprintf("cache%d", i+1))
	}
	return
}

func (m *Manager) startFlow(name string, cfg model.Array, formatMissing bool, missingOK bool) {
	ctx := context.Background()
	var mountedMPs []string // slots we mounted this attempt; rolled back on failure
	fail := func(msg string) {
		rt := m.RT(name)
		rt.mu.Lock()
		rt.State = "stopped"
		rt.LastError = msg
		rt.mu.Unlock()
		// roll back our own mounts: a half-started array used to leave
		// member mounts live with state=stopped (next start then fought
		// the zombie mount; worse, the pool was invisible)
		for i := len(mountedMPs) - 1; i >= 0; i-- {
			mpx := mountedMPs[i]
			if isMounted(mpx) {
				if _, err := m.Exec.Run(ctx, "umount", mpx); err != nil {
					_, _ = m.Exec.Run(ctx, "umount", "-l", mpx)
				}
			}
		}
		m.Events("op", map[string]any{"array": name, "kind": "error", "message": msg})
		m.Events("notify", NotifyMsg(name, "error", "array", "Array "+name+" failed to start", msg))
	}
	devs, err := m.Exec.Scan(ctx)
	if err != nil {
		fail("device scan: " + err.Error())
		return
	}

	var plan []planMember
	for i, id := range cfg.Parity {
		plan = append(plan, planMember{slot: parityName(i), id: id, parity: true})
	}
	for i, id := range cfg.Disks {
		plan = append(plan, planMember{slot: fmt.Sprintf("disk%d", i+1), id: id})
	}
	for i, id := range cfg.Cache.Devices {
		plan = append(plan, planMember{slot: fmt.Sprintf("cache%d", i+1), id: id, cache: true})
	}

	if err := os.MkdirAll(paths.ArrayMembers(name), 0o755); err != nil {
		fail(err.Error())
		return
	}
	if err := os.MkdirAll(paths.ContentDir(), 0o755); err != nil {
		fail(err.Error())
		return
	}

	rt := m.RT(name)
	rt.mu.Lock()
	rt.Missing = map[string]bool{}
	rt.mu.Unlock()
	members := map[string]string{}
	var diskMounts, cacheMounts []string
	var parityCount int

	for _, pm := range plan {
		d := Resolve(devs, pm.id)
		if d == nil {
			// Unraid semantics: a missing CACHE is a warning — the array runs
			// without that tier. A missing data/parity member needs an
			// explicit allow_missing (boot degraded, slot emulated).
			if pm.cache {
				m.Events("notify", NotifyMsg(name, "warn", "array",
					"Cache "+pm.slot+" missing",
					"Device "+pm.id+" not present — array starts without this cache tier."))
				continue
			}
			if !missingOK {
				fail(fmt.Sprintf("device %s (%s) not present — start with allow_missing to boot degraded", pm.slot, pm.id))
				return
			}
			rt.mu.Lock()
			rt.Missing[pm.slot] = true
			rt.mu.Unlock()
			m.Events("notify", NotifyMsg(name, "alert", "array",
				"Array "+name+" booted degraded: "+pm.slot+" missing",
				"Slot "+pm.slot+" is emulated. Assign a replacement (rebuild onto a spare) to restore redundancy."))
			continue
		}
		mp := paths.MemberMount(name, pm.slot)
		if err := os.MkdirAll(mp, 0o755); err != nil {
			fail(err.Error())
			return
		}
		if d.Mountpoint != "" && d.Mountpoint != mp {
			fail(fmt.Sprintf("%s is mounted at %s, not usable", d.Dev, d.Mountpoint))
			return
		}
		if d.Mountpoint == "" {
			// A crash-restarted daemon can find the mountpoint still held
			// by a zombie mount of the SAME slot (device died, /proc/mounts
			// entry survived) — the scan no longer reports it, so `mount`
			// would fail with "already mounted/busy". Clear, then mount.
			if isMounted(mp) {
				if _, err := m.Exec.Run(ctx, "umount", mp); err != nil {
					_, _ = m.Exec.Run(ctx, "umount", "-l", mp)
				}
			}
			if d.FSType == "" {
				if !formatMissing && !pm.cache {
					fail(fmt.Sprintf("%s (%s) has no filesystem — enable format-on-start", d.Dev, d.Model))
					return
				}
				if err := m.refuseSystemDisk(devs, d.Dev); err != nil {
					fail(err.Error())
					return
				}
				fs := cfg.FS
				if pm.cache {
					fs = "ext4"
				}
				m.Events("job", map[string]any{"label": "format " + d.Dev + " (" + pm.slot + ")", "pct": -1})
				if err := m.formatDev(ctx, d.Dev, fs, fmt.Sprintf("ubunraid-%s-%s", name, pm.slot)); err != nil {
					fail(err.Error())
					return
				}
			}
			if _, err := m.Exec.Run(ctx, "mount", d.Dev, mp); err != nil {
				fail(err.Error())
				return
			}
			mountedMPs = append(mountedMPs, mp)
			// member tag (best effort)
			_, _ = m.Exec.Run(ctx, "setfattr", "-n", "user.ubunraid.tag",
				"-v", name+":"+pm.slot, mp)
		}
		members[pm.slot] = d.Dev
		switch {
		case pm.parity:
			parityCount++
		case pm.cache:
			cacheMounts = append(cacheMounts, mp)
		default:
			diskMounts = append(diskMounts, mp)
		}
	}

	// bootfree cache (real systems only; boot disk partitioning)
	if cfg.Cache.Bootfree {
		if err := m.ensureBootcache(ctx, name); err != nil {
			m.Events("notify", NotifyMsg(name, "warn", "system", "Boot-drive cache unavailable", err.Error()))
		} else if bc := paths.CacheDir(name); isMounted(bc) {
			cacheMounts = append(cacheMounts, bc)
		}
	}

	// snapraid: conf (v0 syntax); sync creates the parity file on first run
	if parityCount > 0 {
		conf := RenderConf(name, parityCount, diskSlotsFor(&cfg), nil)
		if err := os.MkdirAll(paths.SnapraidDir(), 0o755); err != nil {
			fail(err.Error())
			return
		}
		if err := os.WriteFile(paths.SnapraidConf(name), []byte(conf), 0o600); err != nil {
			fail(err.Error())
			return
		}
		pf := filepath.Join(paths.MemberMount(name, "parity"), "snapraid.parity")
		needSync := true
		if _, err := os.Stat(pf); err == nil {
			if ns, derr := m.Exec.NeedSync(ctx, paths.SnapraidConf(name)); derr == nil {
				needSync = ns
			}
		}
		rt.mu.Lock()
		rt.NeedSync = needSync
		rt.mu.Unlock()
	}

	// Share directories must exist on every cache branch: with
	// func.create=epff the first branch holding the parent dir takes new
	// files, so a share dir missing from a (fresh) cache would send its
	// writes straight to the array, silently skipping the cache tier.
	for _, cm := range cacheMounts {
		for _, s := range m.SharesCfg() {
			if s.Array == name {
				_ = os.MkdirAll(filepath.Join(cm, s.Name), 0o775)
			}
		}
	}

	// mergerfs pool: cache first (writes prefer cache while it has space)
	srcs := append(append([]string{}, cacheMounts...), diskMounts...)
	pool := paths.ArrayPool(name)
	if err := os.MkdirAll(pool, 0o755); err != nil {
		fail(err.Error())
		return
	}
	if !isMounted(pool) {
		if _, err := m.Exec.Run(ctx, "mergerfs", "-o", mergerfsOpts(), strings.Join(srcs, ":"), pool); err != nil {
			fail(err.Error())
			return
		}
		mountedMPs = append(mountedMPs, pool)
	}

	rt.mu.Lock()
	rt.Members = members
	if len(rt.Missing) > 0 {
		rt.State = "degraded"
		rt.NeedSync = true // parity no longer reflects the data while emulated
	} else {
		rt.State = "started"
	}
	rt.LastError = ""
	rt.mu.Unlock()

	if err := m.ApplyExports(ctx); err != nil {
		m.Events("notify", NotifyMsg(name, "warn", "system", "Exports update failed", err.Error()))
	}
	m.Events("state", map[string]any{"dirty": []string{"arrays"}})
	m.Events("notify", NotifyMsg(name, "info", "array", "Array "+name+" started", ""))
}

func diskSlotsFor(a *model.Array) []string {
	var s []string
	for i := range a.Disks {
		s = append(s, fmt.Sprintf("disk%d", i+1))
	}
	return s
}

func mergerfsOpts() string {
	// mergerfs 2.40 policy syntax (func.*). func.create=epff — new files are
	// created on the FIRST branch whose directory path exists, so the
	// cache-first source order actually wins: writes land on cache while it
	// has space (probe-verified: file appears on the first branch only), and
	// moveonenospc migrates a file off a full cache. lloc is NOT a valid
	// create policy in this build (mergerfs: "invalid value"). The old mfs
	// ranked ALL branches by free space and spread writes across the array,
	// silently bypassing the cache tier (proven by e2e-hotswap: mover found
	// 4 of 6 files already on the data disks). mkdir=epall keeps every
	// branch holding every directory so epff stays deterministic.
	mfs := os.Getenv("UBUNRAID_MINFREESPACE")
	if mfs == "" {
		mfs = "1G" // production default; tests with tiny disks override
	}
	return "allow_other,use_ino,minfreespace=" + mfs + ",moveonenospc=true,statfs_ignore=nc,func.create=epff,func.mkdir=epall"
}

type planMember struct {
	slot, id      string
	parity, cache bool
}

func (m *Manager) formatDev(ctx context.Context, dev, fs, label string) error {
	switch fs {
	case "xfs":
		_, err := m.Exec.Run(ctx, "mkfs.xfs", "-f", "-q", "-L", label, dev)
		return err
	default:
		if _, err := m.Exec.Run(ctx, "mkfs.ext4", "-q", "-F", "-m", "0", "-L", label, dev); err != nil {
			return err
		}
		return nil
	}
}

// refuseSystemDisk blocks formatting a disk that hosts the install target or
// any mounted partition outside Ubunraid's namespace. lsblk reports the WHOLE
// disk with an empty MOUNTPOINT, so "no mountpoint" never proves a disk is
// free — the boot disk's partitions are what carry the mounts, and the old
// check mkfs'd the OS disk on a format-on-start click.
func (m *Manager) refuseSystemDisk(devs []Device, dev string) error {
	if t, err := LoadInstallTarget(); err == nil && t != nil && t.Dev != "" {
		if dev == t.Dev || strings.HasPrefix(dev, t.Dev) || strings.HasPrefix(t.Dev, dev) {
			return fmt.Errorf("%s is the system/install disk — refusing to format", dev)
		}
	}
	managed := paths.Root
	for _, x := range devs {
		if x.Dev == dev || !strings.HasPrefix(x.Dev, dev) {
			continue // only partitions/children of dev
		}
		if x.Mountpoint != "" && !strings.HasPrefix(x.Mountpoint, managed) {
			return fmt.Errorf("%s has a mounted partition (%s at %s) — refusing to format", dev, x.Dev, x.Mountpoint)
		}
	}
	return nil
}

// ---------- Stop ----------

func (m *Manager) StopArray(name string) error {
	rt := m.RT(name)
	rt.mu.Lock()
	switch rt.State {
	case "stopping":
		rt.mu.Unlock()
		return ErrBusy
	case "stopped", "missing":
		rt.mu.Unlock()
		return nil
	}
	rt.State = "stopping"
	rt.LastError = ""
	rt.mu.Unlock()
	go m.stopFlow(name)
	return nil
}

func (m *Manager) stopFlow(name string) {
	ctx := context.Background()
	rt := m.RT(name)
	rt.mu.Lock()
	proc := rt.proc
	rt.mu.Unlock()
	if proc != nil {
		rt.mu.Lock()
		if rt.Op != nil {
			rt.Op.Canceling = true
		}
		rt.mu.Unlock()
		_ = proc.Process.Signal(syscall.SIGINT) // v0 stop: partial work kept
		deadline := time.Now().Add(2 * time.Minute)
		for time.Now().Before(deadline) {
			rt.mu.Lock()
			done := rt.Op == nil
			rt.mu.Unlock()
			if done {
				break
			}
			time.Sleep(time.Second)
		}
		rt.mu.Lock()
		stillOpen := rt.Op != nil
		rt.mu.Unlock()
		if stillOpen {
			// SIGINT ignored or the child is wedged in IO: escalate —
			// previously the daemon umounted under a live snapraid and
			// reported "stopped" while the job kept writing.
			m.Events("notify", NotifyMsg(name, "warn", "array",
				"Operation did not stop, forcing kill", proc.Path+" ignored SIGINT; sending SIGKILL"))
			_ = proc.Process.Kill()
			for i := 0; i < 15 && stillOpen; i++ {
				time.Sleep(time.Second)
				rt.mu.Lock()
				stillOpen = rt.Op != nil
				rt.mu.Unlock()
			}
			if stillOpen {
				rt.mu.Lock()
				if rt.Op != nil {
					rt.LastOp = &HistRec{Array: name, At: rt.Op.Started, Action: rt.Op.Action, Result: "cancelled", DurationS: int64(time.Since(rt.Op.Started).Seconds()), Errors: rt.Op.Errors}
					rt.Op = nil
				}
				rt.mu.Unlock()
			}
		}
		rt.mu.Lock()
		childAlive := rt.proc != nil
		rt.mu.Unlock()
		if childAlive {
			// last-resort: never tear down mounts under a process we could
			// not reap; an operator decision, not a silent data-risk race
			rt.set("stopped", "operation process still alive — mounts left mounted, restart daemon after resolving")
			return
		}
	}
	pool := paths.ArrayPool(name)
	for try := 0; try < 3 && isMounted(pool); try++ {
		if _, err := m.Exec.Run(ctx, "umount", pool); err != nil {
			time.Sleep(2 * time.Second)
			_, _ = m.Exec.Run(ctx, "umount", "-l", pool)
		}
	}
	slots := []string{}
	rt.mu.Lock()
	for k := range rt.Members {
		slots = append(slots, k)
	}
	rt.mu.Unlock()
	// cache + parity last-ish order doesn't matter much; disks first
	for _, slot := range slots {
		mp := paths.MemberMount(name, slot)
		for try := 0; try < 3 && isMounted(mp); try++ {
			if _, err := m.Exec.Run(ctx, "umount", mp); err != nil {
				time.Sleep(time.Second)
				_, _ = m.Exec.Run(ctx, "umount", "-l", mp)
			}
		}
	}
	_ = m.ApplyExports(ctx)
	rt.mu.Lock()
	rt.Members = map[string]string{}
	rt.Missing = map[string]bool{}
	rt.State = "stopped"
	rt.mu.Unlock()
	m.Events("state", map[string]any{"dirty": []string{"arrays"}})
	m.Events("notify", NotifyMsg(name, "info", "array", "Array "+name+" stopped", ""))
}

// ---------- Parity ops ----------

func (m *Manager) RunParity(name, action string, dry bool, targetDir string) error {
	rt := m.RT(name)
	rt.mu.Lock()
	state := rt.State
	missParity := rt.Missing["parity"] || rt.Missing["parity2"]
	rt.mu.Unlock()
	if state != "started" {
		// A degraded array may ONLY rebuild: sync/check/scrub against a
		// missing member would corrupt parity.
		if !(state == "degraded" && action == "rebuild") {
			return fmt.Errorf("array %q is not started", name)
		}
		if missParity {
			return fmt.Errorf("rebuild requires the parity disk; it is missing")
		}
	}
	rt.mu.Lock()
	if rt.Op != nil {
		rt.mu.Unlock()
		return ErrBusy
	}
	opCtx, cancel := context.WithCancel(context.Background())
	rt.Op = &OpState{Action: action, Started: time.Now(), Dry: dry}
	rt.opCancel = cancel
	rt.mu.Unlock()
	go m.parityFlow(opCtx, cancel, name, action, dry, targetDir)
	return nil
}

func (m *Manager) CancelParity(name string) error {
	rt := m.RT(name)
	rt.mu.Lock()
	proc := rt.proc
	if proc != nil && rt.Op != nil {
		rt.Op.Canceling = true
	}
	rt.mu.Unlock()
	if proc == nil {
		// op reserved but the child not exec'd yet: cancel the context so
		// exec.CommandContext kills it the instant it starts (previously a
		// cancel during the prepare window was silently refused)
		rt.mu.Lock()
		cancelFn := rt.opCancel
		rt.mu.Unlock()
		if cancelFn != nil {
			cancelFn()
			return nil
		}
		return errors.New("no operation running")
	}
	_ = proc.Process.Signal(syscall.SIGINT) // v0: Ctrl+C semantics, partial work kept
	return nil
}

// PrepareAndRebuild assigns the (already config-swapped) replacement disk of
// slot, wipes+formats+mounts it, then starts `snapraid fix` (-U -E) to restore
// the disk contents from parity. Allowed while started OR degraded; the op
// slot is reserved before the destructive prepare so concurrent rebuilds
// cannot double-format the target.
func (m *Manager) PrepareAndRebuild(name string, slot int) error {
	cfg := m.ArrayCfg(name)
	if cfg == nil {
		return fmt.Errorf("no such array %q", name)
	}
	if slot < 1 || slot > len(cfg.Disks) {
		return fmt.Errorf("no disk slot %d in array %q", slot, name)
	}
	rt := m.RT(name)
	rt.mu.Lock()
	if rt.State != "started" && rt.State != "degraded" {
		st := rt.State
		rt.mu.Unlock()
		return fmt.Errorf("array %q is %s — start it before rebuilding", name, st)
	}
	if rt.Op != nil {
		rt.mu.Unlock()
		return ErrBusy
	}
	if cfg.FS == "" {
		cfg.FS = "ext4"
	}
	rt.Op = &OpState{Action: "rebuild", Started: time.Now()}
	rt.mu.Unlock()

	if err := m.prepareSlot(name, *cfg, slot); err != nil {
		rt.mu.Lock()
		rt.Op = nil
		rt.mu.Unlock()
		m.Events("state", map[string]any{"dirty": []string{"arrays"}})
		return err
	}
	opCtx, cancel := context.WithCancel(context.Background())
	rt.mu.Lock()
	rt.opCancel = cancel
	rt.mu.Unlock()
	go m.parityFlow(opCtx, cancel, name, "rebuild", false, fmt.Sprintf("disk%d", slot))
	return nil
}

func (m *Manager) prepareSlot(name string, cfg model.Array, slot int) error {
	ctx := context.Background()
	id := cfg.Disks[slot-1]
	devs, err := m.Exec.Scan(ctx)
	if err != nil {
		return fmt.Errorf("device scan: %w", err)
	}
	d := Resolve(devs, id)
	if d == nil {
		return fmt.Errorf("replacement device %s not present", id)
	}
	slotName := fmt.Sprintf("disk%d", slot)
	mp := paths.MemberMount(name, slotName)
	if err := os.MkdirAll(mp, 0o755); err != nil {
		return err
	}
	// Drop any stale mount of the dead member (device paths get recycled;
	// an EIO mount of a detached device must not shadow the replacement).
	if isMounted(mp) {
		if _, err := m.Exec.Run(ctx, "umount", mp); err != nil {
			_, _ = m.Exec.Run(ctx, "umount", "-l", mp)
		}
	}
	// The rebuild target is always formatted first (contract of the
	// rebuild-with-target flow: "the target is formatted first").
	if err := m.refuseSystemDisk(devs, d.Dev); err != nil {
		return err
	}
	if err := m.formatDev(ctx, d.Dev, cfg.FS, fmt.Sprintf("ubunraid-%s-%s", name, slotName)); err != nil {
		return err
	}
	if _, err := m.Exec.Run(ctx, "mount", d.Dev, mp); err != nil {
		return err
	}
	_, _ = m.Exec.Run(ctx, "setfattr", "-n", "user.ubunraid.tag", "-v", name+":"+slotName, mp)

	rt := m.RT(name)
	rt.mu.Lock()
	rt.Members[slotName] = d.Dev
	delete(rt.Missing, slotName)
	anyMissing := false
	for range rt.Missing {
		anyMissing = true
	}
	if !anyMissing && rt.State == "degraded" {
		rt.State = "started"
	}
	rt.mu.Unlock()
	m.Events("notify", NotifyMsg(name, "info", "array",
		"Rebuilding "+slotName+" onto "+d.Dev, "Target formatted and mounted; restoring file set from parity."))
	m.Events("state", map[string]any{"dirty": []string{"arrays"}})
	return nil
}

// ReplaceCache mounts replacement cache devices for every cache slot that is
// configured, resolvable, but not currently healthily mounted. The mergerfs
// pool sources mount PATHS, so a branch that comes back at the same path
// rejoins the pool without a remount. Caller (handler) has validated the
// spare and swapped the config id already.
func (m *Manager) ReplaceCache(name string) error {
	cfg := m.ArrayCfg(name)
	if cfg == nil {
		return fmt.Errorf("no such array %q", name)
	}
	ctx := context.Background()
	devs, err := m.Exec.Scan(ctx)
	if err != nil {
		return fmt.Errorf("device scan: %w", err)
	}
	rt := m.RT(name)
	rt.mu.Lock()
	state := rt.State
	rt.mu.Unlock()
	if state != "started" && state != "degraded" {
		return fmt.Errorf("array %q is %s — start it before replacing cache", name, state)
	}
	replaced := 0
	for i, id := range cfg.Cache.Devices {
		slotName := fmt.Sprintf("cache%d", i+1)
		mp := paths.MemberMount(name, slotName)
		rt.mu.Lock()
		cur, had := rt.Members[slotName]
		rt.mu.Unlock()
		if had && cur != "" && isMounted(mp) && MountHealthy(mp) {
			continue // this slot is fine
		}
		d := Resolve(devs, id)
		if d == nil {
			return fmt.Errorf("replacement cache device %s not present", id)
		}
		if err := os.MkdirAll(mp, 0o755); err != nil {
			return err
		}
		if isMounted(mp) {
			if _, err := m.Exec.Run(ctx, "umount", mp); err != nil {
				_, _ = m.Exec.Run(ctx, "umount", "-l", mp)
			}
		}
		if err := m.formatDev(ctx, d.Dev, "ext4", fmt.Sprintf("ubunraid-%s-%s", name, slotName)); err != nil {
			return err
		}
		if _, err := m.Exec.Run(ctx, "mount", d.Dev, mp); err != nil {
			return err
		}
		_, _ = m.Exec.Run(ctx, "setfattr", "-n", "user.ubunraid.tag", "-v", name+":"+slotName, mp)
		for _, s := range m.SharesCfg() { // epff needs the dirs on this branch
			if s.Array == name {
				_ = os.MkdirAll(filepath.Join(mp, s.Name), 0o775)
			}
		}
		rt.mu.Lock()
		rt.Members[slotName] = d.Dev
		delete(rt.Missing, slotName)
		rt.mu.Unlock()
		replaced++
	}
	if replaced == 0 {
		return fmt.Errorf("no cache slot needs replacing")
	}
	// mergerfs identifies branches by inode/dev: a fresh filesystem behind
	// the SAME mountpoint (and a cache that was absent when the pool was
	// first mounted) is never adopted by the live pool. The pool must be
	// remounted with the rebuilt branch list, or epff keeps routing around
	// the new cache (proven by the hot-swap E2E: post-replace writes still
	// landed on the data disks).
	if err := m.rebuildPool(ctx, name); err != nil {
		m.Events("notify", NotifyMsg(name, "error", "array",
			"Cache replaced but pool remount failed",
			err.Error()+" — restart the array to rebuild the pool"))
		return err
	}
	m.Events("notify", NotifyMsg(name, "info", "array",
		fmt.Sprintf("Cache replaced (%d slot)", replaced),
		"New cache formatted, mounted, and rejoined the pool."))
	m.Events("state", map[string]any{"dirty": []string{"arrays"}})
	return nil
}

// rebuildPool re-mounts the mergerfs pool from the array's current live
// members (cache branches first so epff keeps the cache-write preference;
// missing/emulated slots stay out of the branch list).
func (m *Manager) rebuildPool(ctx context.Context, name string) error {
	cfg := m.ArrayCfg(name)
	if cfg == nil {
		return errNoArray
	}
	rt := m.RT(name)
	rt.mu.Lock()
	members := map[string]string{}
	for k, v := range rt.Members {
		members[k] = v
	}
	rt.mu.Unlock()
	var cacheSrcs, diskSrcs []string
	for i := range cfg.Cache.Devices {
		mp := paths.MemberMount(name, fmt.Sprintf("cache%d", i+1))
		if _, ok := members[fmt.Sprintf("cache%d", i+1)]; ok && isMounted(mp) {
			cacheSrcs = append(cacheSrcs, mp)
		}
	}
	for i := range cfg.Disks {
		slot := fmt.Sprintf("disk%d", i+1)
		mp := paths.MemberMount(name, slot)
		if _, ok := members[slot]; ok && isMounted(mp) {
			diskSrcs = append(diskSrcs, mp)
		}
	}
	srcs := append(append([]string{}, cacheSrcs...), diskSrcs...)
	if len(diskSrcs) == 0 {
		return fmt.Errorf("no live data branches to pool")
	}
	pool := paths.ArrayPool(name)
	for try := 0; try < 3 && isMounted(pool); try++ {
		if _, err := m.Exec.Run(ctx, "umount", pool); err != nil {
			_, _ = m.Exec.Run(ctx, "umount", "-l", pool)
			time.Sleep(time.Second)
		}
	}
	out, err := m.Exec.Run(ctx, "mergerfs", "-o", mergerfsOpts(), strings.Join(srcs, ":"), pool)
	if err != nil {
		return fmt.Errorf("mergerfs remount: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

func (m *Manager) parityFlow(ctx context.Context, cancel context.CancelFunc, name, action string, dry bool, diskName string) {
	rt := m.RT(name)
	defer func() {
		cancel()
		rt.mu.Lock()
		rt.opCancel = nil
		rt.proc = nil
		rt.mu.Unlock()
	}()

	logPath := filepath.Join(paths.Run(), name+".op.log")
	_ = os.Remove(logPath)
	args := SnapArgs(paths.SnapraidConf(name), logPath, action, diskName)
	cmd := exec.CommandContext(ctx, "snapraid", args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		m.finishOp(name, action, dry, "error", 0, "pipe: "+err.Error())
		return
	}
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		m.finishOp(name, action, dry, "error", 0, "start: "+err.Error())
		return
	}
	rt.mu.Lock()
	rt.proc = cmd
	rt.mu.Unlock()

	lines := make(chan string, 64)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); scanCRorLF(stdout, lines) }()
	if stderr != nil {
		wg.Add(1)
		go func() { defer wg.Done(); scanCRorLF(stderr, lines) }()
	}
	go func() { wg.Wait(); close(lines) }()

	var tailBuf []string
	var totalErrs int
	var lastEmit time.Time
	var prevMB float64
	var prevT time.Time
	for line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		tailBuf = append(tailBuf, line)
		if len(tailBuf) > 40 {
			tailBuf = tailBuf[1:]
		}
		if pct, mb, errs, ok := ParseProgressLine(line); ok {
			// v0 reports cumulative accessed MB; derive throughput
			mbps := 0.0
			now := time.Now()
			if !prevT.IsZero() {
				if dt := now.Sub(prevT).Seconds(); dt > 0.2 && mb >= prevMB {
					mbps = (mb - prevMB) / dt
				} else if mb < prevMB {
					mbps = rt.curMBps() // phase restarted
				} else {
					mbps = rt.curMBps()
				}
			}
			prevMB, prevT = mb, now
			rt.mu.Lock()
			if rt.Op != nil {
				rt.Op.Pct = pct
				if mbps > 0 {
					rt.Op.MBps = mbps
				}
				if errs > rt.Op.Errors {
					// max, not sum: snapraid re-enumerates the same bad
					// blocks on every progress pass, so summing inflated
					// one error into hundreds in the history record
					rt.Op.Errors = errs
				}
				totalErrs = rt.Op.Errors
				if pct > 0.5 {
					rt.Op.ETAs = int(time.Since(rt.Op.Started).Seconds() * (100 - pct) / pct)
				}
			}
			rt.mu.Unlock()
			if time.Since(lastEmit) > 300*time.Millisecond {
				lastEmit = time.Now()
				m.Events("parity", OpEvent{Array: name, Action: action, Pct: pct, MBps: mbps, Errors: totalErrs})
			}
		}
	}
	waitErr := cmd.Wait()

	rt.mu.Lock()
	canceling := rt.Op != nil && rt.Op.Canceling
	errs := 0
	if rt.Op != nil {
		errs = rt.Op.Errors
	}
	rt.mu.Unlock()

	// v0 machine log is the structured source of truth for the outcome
	sum, sumErr := ParseSumLog(logPath)
	if sumErr == nil {
		if sum.Errors+sum.ErrorsRecovered > errs {
			errs = sum.Errors + sum.ErrorsRecovered
		}
	}

	result := "ok"
	switch {
	case canceling || sum.Exit == "stop":
		result = "cancelled"
	case waitErr != nil || sum.Exit == "error":
		result = "error"
	}
	if result == "error" {
		m.Events("notify", NotifyMsg(name, "error", "parity",
			fmt.Sprintf("%s %s failed", name, action), tail(strings.Join(tailBuf, "\n"), 600)))
	} else if result == "ok" && errs > 0 && (action == "check" || action == "fix" || action == "rebuild") {
		lvl := "warn"
		verb := "found"
		if action != "check" {
			lvl, verb = "info", "repaired"
		}
		m.Events("notify", NotifyMsg(name, lvl, "parity",
			fmt.Sprintf("%s %s: %d errors %s", name, action, errs, verb),
			tail(strings.Join(tailBuf, "\n"), 600)))
	}
	m.finishOp(name, action, dry, result, errs, "")
	if action == "sync" && result == "ok" {
		rt.mu.Lock()
		rt.NeedSync = false
		rt.mu.Unlock()
	} else if action == "sync" && result != "ok" {
		// a cancelled/failed sync leaves parity partially updated — the
		// "parity is up to date" badge must not survive it
		rt.mu.Lock()
		rt.NeedSync = true
		rt.mu.Unlock()
	}
	m.Events("state", map[string]any{"dirty": []string{"arrays"}})
}

// scanCRorLF streams snapraid output splitting on both \n and \r — v0 writes
// live progress as carriage-return-separated lines on a non-tty stdout too.
func scanCRorLF(r io.Reader, out chan<- string) {
	buf := make([]byte, 64*1024)
	var acc []byte
	flush := func() {
		if len(acc) > 0 {
			out <- string(acc)
			acc = acc[:0]
		}
	}
	for {
		n, err := r.Read(buf)
		if n > 0 {
			for _, c := range buf[:n] {
				if c == '\r' || c == '\n' {
					flush()
				} else {
					acc = append(acc, c)
					if len(acc) > 512*1024 {
						flush()
					}
				}
			}
		}
		if err != nil {
			break
		}
	}
	flush()
}

func (rt *ArrayRT) curMBps() float64 {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.Op != nil {
		return rt.Op.MBps
	}
	return 0
}

func (m *Manager) finishOp(name, action string, dry bool, result string, errs int, note string) {
	rt := m.RT(name)
	rt.mu.Lock()
	dur := int64(0)
	if rt.Op != nil {
		dur = int64(time.Since(rt.Op.Started).Seconds())
	}
	rt.Op = nil
	rec := HistRec{Array: name, At: time.Now(), Action: action, Result: result, DurationS: dur, Errors: errs}
	if dry {
		rec.Action = action + "-dry"
	}
	rt.LastOp = &rec
	rt.History = append(rt.History, rec)
	if len(rt.History) > 50 {
		rt.History = rt.History[len(rt.History)-50:]
	}
	rt.mu.Unlock()
	if m.histPersist != nil {
		m.histPersist(rec)
	}
	m.Events("op", map[string]any{"array": name, "kind": "finished", "action": action, "result": result, "errors": errs, "note": note})
}

func isMounted(path string) bool {
	return IsMountedAny(path)
}

// IsMountedAny reports whether path appears in /proc/mounts.
func IsMountedAny(path string) bool {
	f, err := os.Open("/proc/mounts")
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	clean := filepath.Clean(path)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) >= 2 && filepath.Clean(f[1]) == clean {
			return true
		}
	}
	return false
}

func NotifyMsg(array, level, category, subject, desc string) map[string]any {
	return map[string]any{
		"at": time.Now().UTC().Format(time.RFC3339), "level": level,
		"category": category, "subject": subject, "description": desc,
	}
}

// Degrade marks a started array degraded (member vanished). Losing a member
// also invalidates parity for subsequent writes: the array will need a sync
// once the disk is rebuilt.
func (rt *ArrayRT) Degrade(slot string) {
	rt.mu.Lock()
	if rt.State == "started" {
		rt.State = "degraded"
		rt.LastError = "member " + slot + " is no longer present"
	}
	if rt.Missing == nil {
		rt.Missing = map[string]bool{}
	}
	rt.Missing[slot] = true
	rt.NeedSync = true
	rt.mu.Unlock()
}

// HistAppend seeds persisted history at boot (newest kept last).
func (rt *ArrayRT) HistAppend(rec HistRec) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.History = append(rt.History, rec)
	if len(rt.History) > 50 {
		rt.History = rt.History[len(rt.History)-50:]
	}
	cp := rec
	rt.LastOp = &cp
}
