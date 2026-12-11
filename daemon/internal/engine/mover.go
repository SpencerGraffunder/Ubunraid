package engine

// Mover: aged files drift from cache tier down to the array disks,
// Unraid-style, per share policy.

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type MoverStats struct {
	MovedFiles int   `json:"moved_files"`
	MovedB     int64 `json:"moved_b"`
	Collisions int   `json:"collisions"`
	Skipped    int   `json:"skipped"`
}

func (m *Manager) RunMover(ctx context.Context, name string) (st *MoverStats, err error) {
	cfg := m.ArrayCfg(name)
	if cfg == nil {
		return nil, errNoArray
	}
	rt := m.RT(name)
	if rt.state() != "started" {
		return nil, errNotStarted
	}
	// reserve the op slot for the whole walk: parity/check/rebuild must not
	// run with files relocating underneath them (a sync racing the mover
	// computes parity against a moving tree)
	rt.mu.Lock()
	if rt.Op != nil {
		rt.mu.Unlock()
		return nil, ErrBusy
	}
	rt.Op = &OpState{Action: "mover", Started: time.Now()}
	rt.mu.Unlock()
	defer func() {
		rt.mu.Lock()
		rt.Op = nil
		if err == nil && st != nil && st.MovedFiles > 0 {
			rt.NeedSync = true // data moved after the last sync
		}
		rt.mu.Unlock()
		m.Events("state", map[string]any{"dirty": []string{"arrays"}})
	}()
	ageDays := cfg.Cache.AgeDays
	if ageDays < 0 {
		ageDays = 7 // negative = unset; 0 is meaningful ("no age limit", Unraid parity)
	}
	cutoff := time.Now().Add(-time.Duration(ageDays) * 24 * time.Hour)

	// cache mount points for this array
	var caches []string
	rt.mu.Lock()
	for slot := range rt.Members {
		if strings.HasPrefix(slot, "cache") {
			caches = append(caches, paths.MemberMount(name, slot))
		}
	}
	rt.mu.Unlock()
	if cfg.Cache.Bootfree {
		if bc := paths.CacheDir(name); isMounted(bc) {
			caches = append(caches, bc)
		}
	}
	if len(caches) == 0 {
		return nil, errNoCache
	}

	// share policy lookup; mover skips cache=="disable"
	skip := map[string]bool{}
	for _, s := range m.SharesCfg() {
		if s.Array == name && s.Cache == "disable" {
			skip[strings.ToLower(s.Name)] = true
		}
	}

	// target picker: data disk mount with most free space (mirrors create=mfs)
	diskMounts := []string{}
	rt.mu.Lock()
	for slot := range rt.Members {
		if strings.HasPrefix(slot, "disk") {
			diskMounts = append(diskMounts, paths.MemberMount(name, slot))
		}
	}
	rt.mu.Unlock()
	sort.Slice(diskMounts, func(i, j int) bool {
		_, fi, _ := Usage(diskMounts[i])
		_, fj, _ := Usage(diskMounts[j])
		return fi > fj
	})
	if len(diskMounts) == 0 {
		return nil, errNotStarted
	}

	st = &MoverStats{}
	for _, cacheRoot := range caches {
		entries, err := os.ReadDir(cacheRoot)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue // stray top-level file: leave it (share dirs only)
			}
			share := e.Name()
			if skip[strings.ToLower(share)] {
				st.Skipped++
				continue
			}
			m.moveTree(ctx, filepath.Join(cacheRoot, share), share, diskMounts, cutoff, st)
		}
	}

	rt.mu.Lock()
	rec := &MoverRec{At: time.Now(), MovedFiles: st.MovedFiles, MovedB: st.MovedB, Result: "ok"}
	if st.Collisions > 0 {
		rec.Result = "ok_with_collisions"
	}
	rt.MoverLast = rec
	rt.mu.Unlock()
	if m.moverPersist != nil {
		m.moverPersist(name, *rec)
	}
	if st.MovedFiles > 0 || st.Collisions > 0 {
		m.Events("notify", NotifyMsg(name, "info", "mover",
			"Mover: "+itoa(st.MovedFiles)+" files ("+HumanB(st.MovedB)+")",
			func() string {
				if st.Collisions > 0 {
					return itoa(st.Collisions) + " collisions left on cache"
				}
				return ""
			}()))
	}
	return st, nil
}

func (m *Manager) moveTree(ctx context.Context, dir, share string, diskMounts []string, cutoff time.Time, st *MoverStats) {
	var files []string
	var dirs []string
	_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == dir {
			return nil
		}
		if d.IsDir() {
			dirs = append(dirs, p)
		} else {
			files = append(files, p)
		}
		return nil
	})
	for _, f := range files {
		if ctx.Err() != nil {
			return
		}
		fi, err := os.Lstat(f)
		if err != nil {
			continue
		}
		if fi.Mode()&os.ModeSymlink != 0 || !fi.ModTime().Before(cutoff) {
			continue
		}
		rel, _ := filepath.Rel(dir, f)
		target := pickTarget(diskMounts, share, rel)
		if target == "" {
			continue
		}
		if _, err := os.Stat(target); err == nil {
			st.Collisions++ // Unraid mover refuses to overwrite; so do we
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o775); err != nil {
			continue
		}
		if err := moveFile(f, target); err != nil {
			continue
		}
		st.MovedFiles++
		st.MovedB += fi.Size()
	}
	// prune empty dirs, deepest first, never the share root itself
	sort.Sort(sort.Reverse(sort.StringSlice(dirs)))
	for _, d := range dirs {
		if es, err := os.ReadDir(d); err == nil && len(es) == 0 {
			_ = os.Remove(d)
		}
	}
}

func pickTarget(diskMounts []string, share, rel string) string {
	// re-evaluate free space at move time (disk fill during mover)
	best, bestFree := "", int64(-1)
	for _, dm := range diskMounts {
		_, free, _ := Usage(dm)
		if free < moverMinFree() && bestFree >= moverMinFree() {
			continue // don't mover-fill a disk past the pool's minfreespace floor
		}
		if free > bestFree {
			best, bestFree = dm, free
		}
	}
	if best == "" {
		return ""
	}
	return filepath.Join(best, share, rel)
}

// moverMinFree mirrors mergerfs' minfreespace guard (same env override):
// the mover must not be the component that fills a data disk, or every
// subsequent pool write gets ENOSPC despite an emptier disk existing.
func moverMinFree() int64 {
	s := os.Getenv("UBUNRAID_MINFREESPACE")
	if s == "" {
		s = "1G"
	}
	var n int64
	if _, err := fmt.Sscanf(s, "%d", &n); err != nil {
		return 1 << 30
	}
	switch {
	case strings.HasSuffix(s, "T"), strings.HasSuffix(s, "t"):
		n <<= 40
	case strings.HasSuffix(s, "G"), strings.HasSuffix(s, "g"):
		n <<= 30
	case strings.HasSuffix(s, "M"), strings.HasSuffix(s, "m"):
		n <<= 20
	case strings.HasSuffix(s, "K"), strings.HasSuffix(s, "k"):
		n <<= 10
	}
	return n
}

func moveFile(src, dst string) error {
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	// cross-device: copy with attrs then remove
	sf, err := os.Open(src)
	if err != nil {
		return err
	}
	defer sf.Close()
	fi, err := sf.Stat()
	if err != nil {
		return err
	}
	tmp := dst + ".ubunraid-mover." + strconv.Itoa(os.Getpid()) + ".tmp"
	// O_EXCL + O_NOFOLLOW: a planted symlink or a racing mover with the old
	// fixed .tmp name used to be able to redirect/clobber the payload
	df, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, fi.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(df, sf); err != nil {
		df.Close()
		os.Remove(tmp)
		return err
	}
	_ = df.Chmod(fi.Mode().Perm())
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		_ = df.Chown(int(st.Uid), int(st.Gid))
	}
	if err := df.Sync(); err != nil {
		df.Close()
		os.Remove(tmp)
		return err
	}
	df.Close()
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	_ = os.Chtimes(dst, fi.ModTime(), fi.ModTime())
	return os.Remove(src)
}

func HumanB(b int64) string {
	const u = 1024
	if b < u {
		return itoa(int(b)) + " B"
	}
	f := float64(b)
	for _, un := range []string{"KiB", "MiB", "GiB", "TiB", "PiB"} {
		f /= u
		if f < u {
			return strconv.FormatFloat(f, 'f', 1, 64) + " " + un
		}
	}
	return strconv.FormatFloat(f, 'f', 1, 64) + " EiB"
}

var (
	errNoArray    = &engineErr{"no such array"}
	errNotStarted = &engineErr{"array is not started"}
	errNoCache    = &engineErr{"no cache configured for this array"}
)

type engineErr struct{ s string }

func (e *engineErr) Error() string { return e.s }

var _ = model.Share{}
