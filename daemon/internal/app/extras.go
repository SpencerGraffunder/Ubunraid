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

func (a *App) PollDevicesNow() { a.PollDevices() }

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
