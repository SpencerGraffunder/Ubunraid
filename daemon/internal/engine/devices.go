package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Device is a whole block device with stable identity.
type Device struct {
	ID           string   `json:"id"`
	Dev          string   `json:"dev"`
	Transport    string   `json:"transport"`
	Removable    bool     `json:"removable"`
	Rotational   bool     `json:"rotational"`
	SizeB        int64    `json:"size_b"`
	Model        string   `json:"model"`
	Serial       string   `json:"serial"`
	Vendor       string   `json:"vendor"`
	FW           string   `json:"fw"`
	FSType       string   `json:"fs"`
	Mountpoint   string   `json:"mounted_on"`
	Label        string   `json:"label"`
	UsedB        int64    `json:"used_b"`
	Flags        []string `json:"flags,omitempty"`
	TempC        *float64 `json:"temp_c,omitempty"`
	SMART        string   `json:"smart"`
	SMARTChecked string   `json:"smart_checked,omitempty"`
}

type lsblkDevice struct {
	Name       string        `json:"name"`
	Path       string        `json:"path"`
	Type       string        `json:"type"`
	Size       int64         `json:"size"`
	Model      string        `json:"model"`
	Serial     string        `json:"serial"`
	Vendor     string        `json:"vendor"`
	Rev        string        `json:"rev"`
	Transport  string        `json:"tran"`
	Rota       bool          `json:"rota"`
	Mountpoint string        `json:"mountpoint"`
	FSType     string        `json:"fstype"`
	Label      string        `json:"label"`
	Children   []lsblkDevice `json:"children"`
}

// Scan enumerates whole disks via lsblk plus /sys attributes.
func (e *Exec) Scan(ctx context.Context) ([]Device, error) {
	out, err := e.Run(ctx, "lsblk", "-J", "-b", "-o",
		"NAME,PATH,TYPE,SIZE,MODEL,SERIAL,VENDOR,REV,TRAN,ROTA,MOUNTPOINT,FSTYPE,LABEL")
	if err != nil {
		return nil, err
	}
	var root struct {
		BlockDevices []lsblkDevice `json:"blockdevices"`
	}
	if err := json.Unmarshal([]byte(out), &root); err != nil {
		return nil, fmt.Errorf("lsblk parse: %w", err)
	}
	ids := byIDSymbols()
	var devs []Device
	for _, b := range root.BlockDevices {
		if b.Type != "disk" && b.Type != "loop" { // loop = dev/E2E members
			continue
		}
		if !e.DeviceAllowed(b.Path) {
			continue
		}
		d := Device{
			ID: pickID(ids, b.Path, b.Name, b.Serial), Dev: b.Path,
			SizeB: b.Size, Model: strings.TrimSpace(b.Model),
			Serial: strings.TrimSpace(b.Serial), Vendor: strings.TrimSpace(b.Vendor),
			FW: strings.TrimSpace(b.Rev), FSType: b.FSType, Mountpoint: b.Mountpoint,
			Label:     strings.TrimSpace(b.Label),
			Transport: b.Transport, Rotational: b.Rota,
			Removable: sysBool(filepath.Join("/sys/block", b.Name, "removable")),
		}
		if d.Transport == "" {
			d.Transport = sysString(filepath.Join("/sys/block", b.Name, "device", "transport"))
		}
		if d.Transport == "" && strings.HasPrefix(b.Name, "nvme") {
			d.Transport = "nvme"
		}
		if d.Transport == "" {
			d.Transport = "unknown"
		}
		if d.Transport == "usb" {
			d.Removable = true // treat USB sticks/enclosures as removable for mode logic
		}
		devs = append(devs, d)
	}
	sort.Slice(devs, func(i, j int) bool { return devs[i].ID < devs[j].ID })
	return devs, nil
}

// devAllow restricts the visible/operable device set (E2E safety rail):
// UBUNRAID_DEV_ALLOW=comma-list of path prefixes, empty means all.
func (e *Exec) DeviceAllowed(path string) bool {
	allow := os.Getenv("UBUNRAID_DEV_ALLOW")
	if allow == "" {
		return true
	}
	for _, p := range strings.Split(allow, ",") {
		p = strings.TrimSpace(p)
		if p != "" && strings.HasPrefix(path, p) {
			return true
		}
	}
	return false
}

func byIDSymbols() map[string][]string { // devpath -> candidate ids
	m := map[string][]string{}
	entries, err := os.ReadDir("/dev/disk/by-id")
	if err != nil {
		return m
	}
	for _, ent := range entries {
		target, err := filepath.EvalSymlinks(filepath.Join("/dev/disk/by-id", ent.Name()))
		if err != nil {
			continue
		}
		if real, err := filepath.EvalSymlinks(filepath.Join("/dev", filepath.Base(target))); err == nil {
			target = real
		}
		m[target] = append(m[target], ent.Name())
	}
	return m
}

func pickID(ids map[string][]string, path, name, serial string) string {
	cands := ids[path]
	if len(cands) > 0 {
		sorted := append([]string{}, cands...)
		sort.Slice(sorted, func(i, j int) bool { return idRank(sorted[i]) < idRank(sorted[j]) })
		return "by-id/" + sorted[0]
	}
	if serial != "" {
		return "serial/" + strings.TrimSpace(serial)
	}
	return "path/" + name
}

func idRank(id string) int {
	switch {
	case strings.HasPrefix(id, "nvme-"), strings.HasPrefix(id, "ata-"):
		return 0
	case strings.HasPrefix(id, "wwn-"), strings.HasPrefix(id, "eui-"):
		return 1
	case strings.HasPrefix(id, "scsi-"):
		return 2
	default:
		return 3 // usb- and others: last resort
	}
}

// Resolve maps a stored id back to a current Device.
func Resolve(devs []Device, id string) *Device {
	for i := range devs {
		if devs[i].ID == id {
			return &devs[i]
		}
	}
	return nil
}

func sysString(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func sysBool(p string) bool { return sysString(p) == "1" }

// Usage returns total/free bytes on the fs at path (0,0 if not mounted).
func Usage(path string) (total, free, used int64) {
	st := newStatfs(path)
	if st == nil {
		return 0, 0, 0
	}
	bs := int64(st.Bsize)
	total = st.Blocks * bs
	free = st.Bavail * bs
	used = (st.Blocks - st.Bfree) * bs
	return
}

// TempPoller fills device temps via smartctl every interval (best effort).
func (e *Exec) SmartSnapshot(ctx context.Context, dev string) (temp *float64, verdict string) {
	if !HasBinary("smartctl") {
		return nil, "UNKNOWN"
	}
	out, err := e.Run(ctx, "smartctl", "-j", "-H", "-A", dev)
	_ = err // smartctl exits nonzero for many valid-but-old devices; parse anyway
	_ = out
	return nil, "UNKNOWN"
}

var _ = time.Now // keep time import for future polling stamps

func itoa(i int) string { return strconv.Itoa(i) }
