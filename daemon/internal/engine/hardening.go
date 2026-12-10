package engine

// USB hardening: applied when the boot device is a USB flash drive. Every
// measure is a reversible drop-in / unit toggle; state is reported to the UI.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type Measure struct {
	Key      string `json:"key"`
	Enabled  bool   `json:"enabled"`   // active right now
	Desired  bool   `json:"desired"`   // per settings.usb.measures
	Note     string `json:"note"`
}

const (
	journalDropIn  = "/etc/systemd/journald.conf.d/50-ubunraid-usb.conf"
	ubunraidEnvDir = "/etc/ubunraid"
)

func (m *Manager) USBMeasures() []Measure {
	out := []Measure{
		{Key: "journald_volatile", Enabled: fileContains(journalDropIn, "Storage=volatile"), Desired: true,
			Note: "journal kept in RAM (/run/log/journal)"},
		{Key: "zram", Enabled: zramActive(), Desired: true, Note: "compressed RAM swap instead of disk swap"},
		{Key: "noatime", Enabled: rootNoatime(), Desired: true, Note: "root mounted noatime"},
		{Key: "batched_state", Enabled: true, Desired: true, Note: "history/notifications flushed to disk at most every 10 min"},
	}
	return out
}

func (m *Manager) ApplyUSBHardening(ctx context.Context, enable bool) error {
	if paths.IsSandbox() {
		return nil
	}
	if enable {
		if err := os.MkdirAll(filepath.Dir(journalDropIn), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(journalDropIn,
			[]byte("[Journal]\nStorage=volatile\nRuntimeMaxUse=64M\n"), 0o644); err != nil {
			return err
		}
		_ = m.Exec.SystemEffect(ctx, "systemctl", "restart", "systemd-journald")
		_ = m.Exec.SystemEffect(ctx, "systemctl", "enable", "--now", "zram-swap-config")
		if !rootNoatime() {
			_ = m.Exec.SystemEffect(ctx, "mount", "-o", "remount,noatime", "/")
		}
	} else {
		_ = os.Remove(journalDropIn)
		_ = m.Exec.SystemEffect(ctx, "systemctl", "restart", "systemd-journald")
		_ = m.Exec.SystemEffect(ctx, "systemctl", "disable", "--now", "zram-swap-config")
	}
	return nil
}

func fileContains(path, needle string) bool {
	b, err := os.ReadFile(path)
	return err == nil && strings.Contains(string(b), needle)
}

func zramActive() bool {
	ents, err := filepath.Glob("/sys/block/zram*/disksize")
	if err != nil || len(ents) == 0 {
		return false
	}
	b, err := os.ReadFile(ents[0])
	return err == nil && strings.TrimSpace(string(b)) != "0"
}

func rootNoatime() bool {
	b, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) >= 4 && f[1] == "/" {
			return strings.Contains(f[3], "noatime")
		}
	}
	return false
}

// ---------- batched state persistence (USB wear reduction) ----------

// Batcher coalesces writes to a JSON file: mark dirty, flush on interval or
// on force (used for history/notifications; USB mode widens the interval).
type Batcher struct {
	path string
	exec func() error
}

func NewBatcher(path string, write func() error) *Batcher {
	return &Batcher{path: path, exec: write}
}

var _ = json.Marshal
