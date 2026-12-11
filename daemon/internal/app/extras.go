package app

// extra app methods used by the API/main (poll trigger, config reload,
// share size sampling).

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
)

// PollDevicesNow refreshes the device cache unless a scan just ran
// (multi-tab UIs hammer GET /api/devices; a full lsblk/udev walk per request
// is pure waste — 1.5 s of staleness is invisible to the UI). Watchers/tests
// that need an immediate rescan simply call again after that window.
func (a *App) PollDevicesNow() {
	a.mu.Lock()
	fresh := time.Since(a.lastScanAt) < 1500*time.Millisecond
	a.mu.Unlock()
	if fresh {
		return
	}
	a.PollDevices()
}

// PollDevicesForce rescans regardless of the freshness window — operations
// targeting a device the operator just plugged in must not be vetoed by
// "we scanned two seconds ago".
func (a *App) PollDevicesForce() {
	a.PollDevices()
}

func (a *App) ReloadCfg() error {
	cfg, err := model.Load(a.cfgPath)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.cfg = cfg
	a.mu.Unlock()
	return nil
}

// RefreshShareSizes walks each share dir under a time budget; unknown → -1
// in the snapshot until sampled.
func (a *App) RefreshShareSizes(budget time.Duration) {
	shares := a.Mgr.SharesCfg()
	deadline := time.Now().Add(budget)
	for _, sh := range shares {
		root := SharePath(sh.Array, sh.Name)
		if _, err := os.Stat(root); err != nil {
			continue
		}
		total := int64(0)
		done := true
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if time.Now().After(deadline) {
				done = false
				return filepath.SkipAll
			}
			if err != nil || d.IsDir() {
				return nil
			}
			if fi, err := d.Info(); err == nil {
				total += fi.Size()
			}
			return nil
		})
		if !done {
			continue
		}
		a.mu.Lock()
		a.shareSizes[sh.Array+"/"+sh.Name] = total
		a.mu.Unlock()
	}
}

// SharePathList helper for diagnostics.
func (a *App) SharePaths() []string {
	var out []string
	for _, sh := range a.Mgr.SharesCfg() {
		out = append(out, strings.TrimSuffix(SharePath(sh.Array, sh.Name), "/"))
	}
	return out
}
