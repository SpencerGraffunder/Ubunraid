package app

// State snapshot builder — output shape is frozen in docs/API.md.

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type SnapArray struct {
	Name     string `json:"name"`
	State    string `json:"state"`
	NeedSync bool   `json:"need_sync"`
	FS       string `json:"fs"`
	Sizes    Sizes  `json:"sizes"`

	Parity    []SnapParitySlot `json:"parity"`
	Disks     []SnapDiskSlot   `json:"disks"`
	Cache     SnapCache        `json:"cache"`
	Op        *SnapOp          `json:"op"`
	LastOp    *SnapRec         `json:"last_op"`
	Mover     SnapMover        `json:"mover"`
	History   []SnapRec        `json:"history"`
	LastError string           `json:"last_error,omitempty"`
}

type Sizes struct {
	TotalB int64 `json:"total_b"`
	UsedB  int64 `json:"used_b"`
	FreeB  int64 `json:"free_b"`
}

type SnapParitySlot struct {
	Slot string         `json:"slot"`
	Disk *engine.Device `json:"disk"`
}
type SnapDiskSlot struct {
	Slot     int            `json:"slot"`
	Disk     *engine.Device `json:"disk"`
	Emulated bool           `json:"emulated"`
	UsedB    int64          `json:"used_b"`
	FreeB    int64          `json:"free_b"`
}

type SnapCache struct {
	Mode     string          `json:"mode"`
	Missing  bool            `json:"missing"` // a configured cache device is absent
	Devices  []engine.Device `json:"devices"`
	Bootfree struct {
		Enabled bool  `json:"enabled"`
		Offered bool  `json:"offered"`
		SizeB   int64 `json:"size_b"`
		UsedB   int64 `json:"used_b"`
	} `json:"bootfree"`
	UsedB int64 `json:"used_b"`
	FreeB int64 `json:"free_b"`
}

type SnapOp struct {
	Action  string  `json:"action"`
	Pct     float64 `json:"pct"`
	MBps    float64 `json:"mbps"`
	ETAs    int     `json:"eta_s"`
	Errors  int     `json:"errors"`
	Dry     bool    `json:"dry"`
	Started string  `json:"started"`
}

type SnapRec struct {
	At        string `json:"at"`
	Action    string `json:"action"`
	Result    string `json:"result"`
	DurationS int64  `json:"duration_s"`
	Errors    int    `json:"errors"`
}

type SnapMover struct {
	Schedule string    `json:"schedule"`
	Days     []int     `json:"days"`
	AgeDays  int       `json:"agedays"`
	Hour     int       `json:"hour"`
	Minute   int       `json:"minute"`
	Last     *SnapRec2 `json:"last"`
}

type SnapRec2 struct {
	At         string `json:"at"`
	MovedFiles int    `json:"moved_files"`
	MovedB     int64  `json:"moved_b"`
	Result     string `json:"result"`
}

func (a *App) Snapshot() map[string]any {
	cfg := a.Cfg()
	devs := a.DevCache()
	assignments := cfg.DeviceAssignments()

	arrays := []SnapArray{}
	for _, arr := range cfg.Arrays {
		rt := a.Mgr.RT(arr.Name)
		state, needSync, members, op, lastOp, moverLast, history, lastErr := rt.Snapshot()

		sa := SnapArray{Name: arr.Name, State: state, NeedSync: needSync, FS: arr.FS, LastError: lastErr}
		if t, f, u := engine.Usage(paths.ArrayPool(arr.Name)); true {
			sa.Sizes = Sizes{TotalB: t, UsedB: u, FreeB: f}
		}
		for i, id := range arr.Parity {
			slot := "parity"
			if i == 1 {
				slot = "parity2"
			}
			d := engine.Resolve(devs, id)
			if d == nil && members[slot] != "" {
				dc := engine.Device{ID: id, Dev: members[slot]}
				d = &dc
			}
			if d != nil {
				fillDevice(d, paths.MemberMount(arr.Name, slot))
			}
			sa.Parity = append(sa.Parity, SnapParitySlot{Slot: slot, Disk: d})
		}
		for i, id := range arr.Disks {
			slot := fmt.Sprintf("disk%d", i+1)
			d := engine.Resolve(devs, id)
			emul := false
			if d == nil {
				emul = true
				if members[slot] != "" {
					dc := engine.Device{ID: id, Dev: members[slot]}
					d = &dc
				}
			}
			var used, free int64
			if d != nil {
				fillDevice(d, paths.MemberMount(arr.Name, slot))
				_, free, used = engine.Usage(paths.MemberMount(arr.Name, slot))
			}
			sa.Disks = append(sa.Disks, SnapDiskSlot{Slot: i + 1, Disk: d, Emulated: emul, UsedB: used, FreeB: free})
		}

		// cache
		modeParts := []string{}
		cacheMissing := false
		for i, id := range arr.Cache.Devices {
			if d := engine.Resolve(devs, id); d != nil {
				fillDevice(d, "")
				sa.Cache.Devices = append(sa.Cache.Devices, *d)
				// device present is not enough: a detached backing store
				// can leave the path resolved but the mount returning EIO
				mp := paths.MemberMount(arr.Name, "cache"+fmt.Sprint(i+1))
				if !engine.IsMountedAny(mp) || !engine.MountHealthy(mp) {
					cacheMissing = true
				}
			} else {
				cacheMissing = true
			}
		}
		sa.Cache.Missing = cacheMissing
		if len(sa.Cache.Devices) > 0 {
			modeParts = append(modeParts, "devices")
		}
		if arr.Cache.Bootfree {
			modeParts = append(modeParts, "bootfree")
		}
		if len(modeParts) == 0 {
			modeParts = append(modeParts, "none")
		}
		sa.Cache.Mode = strings.Join(modeParts, "+")
		sa.Cache.Bootfree.Enabled = arr.Cache.Bootfree
		sa.Cache.Bootfree.Offered = a.Mgr.BootfreeOffered()
		if arr.Cache.Bootfree {
			if t, _, u := engine.Usage(paths.CacheDir(arr.Name)); t > 0 {
				sa.Cache.Bootfree.SizeB = t
				sa.Cache.Bootfree.UsedB = u
			}
		}
		// aggregate cache usage (device caches + bootfree)
		var cUsed, cFree int64
		for i := range arr.Cache.Devices {
			_, f, u := engine.Usage(paths.MemberMount(arr.Name, fmt.Sprintf("cache%d", i+1)))
			cUsed += u
			cFree += f
		}
		cUsed += sa.Cache.Bootfree.UsedB
		sa.Cache.UsedB = cUsed
		sa.Cache.FreeB = cFree

		if op != nil {
			action := op.Action
			if op.Canceling {
				action = "canceling"
			}
			sa.Op = &SnapOp{Action: action, Pct: op.Pct, MBps: op.MBps, ETAs: op.ETAs,
				Errors: op.Errors, Dry: op.Dry, Started: op.Started.UTC().Format("2006-01-02T15:04:05Z07:00")}
		}
		if lastOp != nil {
			sa.LastOp = toSnapRec(lastOp)
		}
		var sched struct {
			AgeDays int `json:"agedays"`
		}
		sa.Mover.AgeDays = arr.Cache.AgeDays
		sa.Mover.Schedule = arr.Cache.Schedule
		sa.Mover.Days = arr.Cache.Days
		sa.Mover.Hour = arr.Cache.Hour
		sa.Mover.Minute = arr.Cache.Minute
		if moverLast != nil {
			sa.Mover.Last = &SnapRec2{
				At:         moverLast.At.UTC().Format("2006-01-02T15:04:05Z07:00"),
				MovedFiles: moverLast.MovedFiles, MovedB: moverLast.MovedB, Result: moverLast.Result,
			}
		}
		_ = sched
		sa.History = []SnapRec{}
		for i := len(history) - 1; i >= 0 && len(sa.History) < 20; i-- {
			sa.History = append(sa.History, *toSnapRec(&history[i]))
		}
		arrays = append(arrays, sa)
	}

	// shares with cached sizes
	type ShareOut struct {
		Name     string `json:"name"`
		Array    string `json:"array"`
		UsedB    int64  `json:"used_b"`
		Comments string `json:"comments"`
		Export   string `json:"export"`
		Security string `json:"security"`
		Cache    string `json:"cache"`
	}
	shares := []ShareOut{}
	a.mu.RLock()
	sizes := map[string]int64{}
	for k, v := range a.shareSizes {
		sizes[k] = v
	}
	a.mu.RUnlock()
	for _, s := range cfg.Shares {
		used, ok := sizes[s.Array+"/"+s.Name]
		if !ok {
			used = -1
		}
		shares = append(shares, ShareOut{s.Name, s.Array, used, s.Comments, s.Export, s.Security, s.Cache})
	}

	// free devices
	free := []engine.Device{}
	for _, d := range devs {
		if _, assigned := assignments[d.ID]; assigned {
			continue
		}
		flags := []string{}
		if isSystemDevice(d) {
			flags = append(flags, "system")
		}
		if d.Mountpoint != "" {
			flags = append(flags, "mounted:"+d.Mountpoint)
		}
		if d.FSType != "" {
			flags = append(flags, "foreign_fs")
		}
		if d.Transport == "usb" {
			flags = append(flags, "usb")
		}
		d.Flags = flags
		free = append(free, d)
	}

	// boot device info for Boot page
	boot := map[string]any{}
	if t, err := engine.LoadInstallTarget(); err == nil {
		boot = map[string]any{
			"dev": t.Dev, "transport": t.Transport, "mode": t.Mode,
			"size_b": t.SizeB, "measures": a.Mgr.USBMeasures(),
		}
		if t, f, u := engine.Usage("/"); t > 0 {
			boot["used_b"], boot["free_b"] = u, f
		}
	}

	state := map[string]any{
		"server_time":       nowRFC(),
		"system":            a.SystemInfo(),
		"arrays":            arrays,
		"shares":            shares,
		"devices":           free,
		"notifications":     tailNotifications(a.Notifications(), 50),
		"services":          a.Services(),
		"settings_sections": a.SettingsSections(),
		"boot":              boot,
	}
	return state
}

func toSnapRec(h *engine.HistRec) *SnapRec {
	return &SnapRec{
		At:     h.At.UTC().Format("2006-01-02T15:04:05Z07:00"),
		Action: h.Action, Result: h.Result, DurationS: h.DurationS, Errors: h.Errors,
	}
}

func tailNotifications(n []Notification, k int) []Notification {
	out := make([]Notification, len(n))
	copy(out, n)
	// newest first (numeric: ids are "n-<seq>", lexical order breaks past 9)
	sort.Slice(out, func(i, j int) bool { return NotifNum(out[i].ID) > NotifNum(out[j].ID) })
	if len(out) > k {
		out = out[:k] // the k NEWEST — taking the tail of a desc-sorted list served the oldest
	}
	return out
}

// fillDevice overlays live mount usage onto a device copy.
func fillDevice(d *engine.Device, mount string) {
	if mount == "" {
		return
	}
	if engine.IsMountedAny(mount) {
		d.Mountpoint = mount
		_, _, u := engine.Usage(mount)
		d.UsedB = u
	}
}

func isSystemDevice(d engine.Device) bool {
	if d.Mountpoint == "" {
		// check children via partitions: a disk with mounted partition under / (not our namespace)
		ents, _ := os.ReadDir("/proc/mounts")
		_ = ents
		b, err := os.ReadFile("/proc/mounts")
		if err != nil {
			return false
		}
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if len(f) < 2 {
				continue
			}
			if !strings.HasPrefix(f[0], d.Dev) {
				continue
			}
			mp := filepath.Clean(f[1])
			if mp == "/" || strings.HasPrefix(mp, "/boot") || mp == "/var" || mp == "/usr" || mp == "/etc" {
				return true
			}
		}
		return false
	}
	mp := filepath.Clean(d.Mountpoint)
	return mp == "/" || strings.HasPrefix(mp, "/boot")
}

var _ = strings.HasPrefix
