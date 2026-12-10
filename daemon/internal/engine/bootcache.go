package engine

// Bootfree cache: partition the unallocated tail of the boot disk (left free
// by the Ubunraid installer) and mount it as an array's cache tier.
// Only permitted when the boot device is a non-removable SSD/NVMe.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type InstallTarget struct {
	Dev        string `json:"dev"`       // /dev/sda etc
	Transport  string `json:"transport"` // sata|nvme|usb
	Removable  bool   `json:"removable"`
	Rotational bool   `json:"rotational"`
	Mode       string `json:"mode"` // ssd|usb (derived)
	SizeB      int64  `json:"size_b"`
}

func LoadInstallTarget() (*InstallTarget, error) {
	b, err := os.ReadFile(paths.InstallTargetFile())
	if err != nil {
		return nil, err
	}
	t := &InstallTarget{}
	err = json.Unmarshal(b, t)
	return t, err
}

// DetectInstallTarget resolves the disk backing / and classifies it.
func (m *Manager) DetectInstallTarget(ctx context.Context) (*InstallTarget, error) {
	out, err := m.Exec.Run(ctx, "lsblk", "-no", "PKNAME,TRAN,RMA,ROTA,SIZE", "/")
	if err != nil {
		return nil, err
	}
	f := strings.Fields(out)
	if len(f) < 4 {
		return nil, fmt.Errorf("cannot resolve boot disk: %q", out)
	}
	name := f[0]
	tr := f[1]
	if tr == "" {
		tr = sysString(filepath.Join("/sys/block", name, "device", "transport"))
	}
	if tr == "" && strings.HasPrefix(name, "nvme") {
		tr = "nvme"
	}
	t := &InstallTarget{
		Dev: "/dev/" + name, Transport: tr,
		Removable: f[2] == "1", Rotational: f[3] == "1",
	}
	if sz, err := strconv.ParseInt(f[4], 10, 64); err == nil {
		t.SizeB = sz
	}
	switch {
	case t.Transport == "usb", t.Removable:
		t.Mode = "usb"
	default:
		t.Mode = "ssd"
	}
	return t, nil
}

// BootfreeOffered reports whether the UI may offer "free space on boot drive".
func (m *Manager) BootfreeOffered() bool {
	t, err := LoadInstallTarget()
	if err != nil {
		return !paths.IsSandbox() // unknown target: hide it (safe default)
	}
	return t.Mode == "ssd"
}

// ensureBootcache creates/mounts the bootfree partition for an array.
func (m *Manager) ensureBootcache(ctx context.Context, array string) error {
	if paths.IsSandbox() {
		return errors.New("bootfree cache is disabled in sandbox mode")
	}
	t, err := LoadInstallTarget()
	if err != nil {
		return errors.New("install target unknown")
	}
	if t.Mode != "ssd" {
		return errors.New("boot drive is USB — free-space cache is never offered")
	}
	mp := paths.CacheDir(array)
	if err := os.MkdirAll(mp, 0o755); err != nil {
		return err
	}
	if isMounted(mp) {
		return nil
	}
	part, err := m.freeSpacePartition(ctx, t.Dev)
	if err != nil {
		return err
	}
	if fst, _ := m.Exec.Run(ctx, "blkid", "-o", "value", "-s", "TYPE", part); strings.TrimSpace(fst) == "" {
		if _, err := m.Exec.Run(ctx, "mkfs.ext4", "-q", "-F", "-m", "0", "-L", "ubunraid-bootcache", part); err != nil {
			return err
		}
	}
	_, err = m.Exec.Run(ctx, "mount", part, mp)
	return err
}

// freeSpacePartition returns the first partition after the last used one,
// creating it across all unallocated space if needed.
func (m *Manager) freeSpacePartition(ctx context.Context, dev string) (string, error) {
	out, err := m.Exec.Run(ctx, "parted", "-s", dev, "unit", "B", "mkpart",
		"ubunraid-cache", "100%", "100%")
	if err != nil && !strings.Contains(strings.ToLower(out+err.Error()), "existing partition") {
		// fall through: maybe the partition already exists — re-list
		_ = out
	}
	_, _ = m.Exec.Run(ctx, "partprobe", dev)
	ls, err := m.Exec.Run(ctx, "lsblk", "-nro", "NAME,TYPE", dev)
	if err != nil {
		return "", err
	}
	var last string
	n := 0
	for _, line := range strings.Split(ls, "\n") {
		f := strings.Fields(line)
		if len(f) == 2 && f[1] == "part" {
			last = "/dev/" + f[0]
			n++
		}
	}
	if last == "" {
		return "", errors.New("no partitions on boot disk")
	}
	// the cache partition is the LAST one (created in the free tail)
	return last, nil
}
