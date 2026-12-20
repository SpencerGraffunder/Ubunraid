// Package model holds the persistent desired state (config.json) plus its
// validation. Runtime state is computed, never persisted (except history
// bookkeeping handled by the store package).
package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type CacheSpec struct {
	Devices  []string `json:"devices"`  // stable device ids
	Bootfree bool     `json:"bootfree"` // use free space on the boot drive
	AgeDays  int      `json:"agedays"`  // mover age threshold
	Schedule string   `json:"schedule"` // disabled|hourly|daily|weekly|custom
	Days     []int    `json:"days"`     // 0=Sun..6=Sat (for weekly)
	Hour     int      `json:"hour"`
}

type Array struct {
	Name   string    `json:"name"`
	FS     string    `json:"fs"` // ext4|xfs
	Parity []string  `json:"parity"`
	Disks  []string  `json:"disks"`
	Cache  CacheSpec `json:"cache"`
}

type Share struct {
	Name     string `json:"name"`
	Array    string `json:"array"`
	Comments string `json:"comments"`
	Export   string `json:"export"`   // auto|enabled|disabled
	Security string `json:"security"` // public|private|secure
	Cache    string `json:"cache"`    // prefer|only|avoid|disable
}

type User struct {
	Name    string   `json:"name"`
	Role    string   `json:"role"` // user|admin
	SMB     bool     `json:"smb"`
	SSHKeys []string `json:"ssh_keys"`
}

type Config struct {
	Version  int                        `json:"version"`
	Arrays   []*Array                   `json:"arrays"`
	Shares   []*Share                   `json:"shares"`
	Users    []User                     `json:"users"`
	Settings map[string]json.RawMessage `json:"settings"`
	Web      WebFlags                   `json:"web"`
}

// WebFlags persist auth bootstrap state.
type WebFlags struct {
	AllowUnprotected bool `json:"allow_unprotected"` // user clicked "run unprotected"
}

var nameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// deviceIDRe / shareNameRe mirror the API create-time guards; Validate uses
// them so an imported config cannot smuggle paths or newlines into mount,
// mkfs, exports or netplan arguments.
var deviceIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._:/@=+-]{0,127}$`)
var shareNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$`)

// Validate checks structural invariants across the whole config. Backup
// imports run it BEFORE the staged files replace the live config, so a
// hostile or corrupt archive can never take effect.
func (c *Config) Validate() error {
	seen := map[string]bool{}
	for i, a := range c.Arrays {
		if a == nil {
			return fmt.Errorf("arrays[%d]: null entry", i)
		}
		if err := c.ValidateArray(a, a.Name); err != nil {
			return fmt.Errorf("arrays[%d]: %w", i, err)
		}
		if seen[a.Name] {
			return fmt.Errorf("duplicate array %q", a.Name)
		}
		seen[a.Name] = true
		if len(a.Parity) == 0 {
			return fmt.Errorf("array %q: no parity device", a.Name)
		}
		if len(a.Disks) == 0 {
			return fmt.Errorf("array %q: no data disks", a.Name)
		}
		for _, id := range append(append(append([]string{}, a.Parity...), a.Disks...), a.Cache.Devices...) {
			if !deviceIDRe.MatchString(id) || strings.Contains(id, "..") {
				return fmt.Errorf("array %q: invalid device id %q", a.Name, id)
			}
		}
	}
	sseen := map[string]bool{}
	for i, s := range c.Shares {
		if s == nil {
			return fmt.Errorf("shares[%d]: null entry", i)
		}
		if !shareNameRe.MatchString(s.Name) {
			return fmt.Errorf("shares[%d]: invalid share name %q", i, s.Name)
		}
		if sseen[s.Name] {
			return fmt.Errorf("duplicate share %q", s.Name)
		}
		sseen[s.Name] = true
		if s.Array != "" && c.Array(s.Array) == nil {
			return fmt.Errorf("share %q: unknown array %q", s.Name, s.Array)
		}
	}
	return nil
}

func Default() *Config {
	c := &Config{
		Version:  1,
		Settings: map[string]json.RawMessage{},
	}
	c.ApplyDefaults()
	return c
}

func (c *Config) ApplyDefaults() {
	if c.Settings == nil {
		c.Settings = map[string]json.RawMessage{}
	}
	for sec, def := range map[string]string{
		"identification": `{"hostname":"","comment":"","timezone":"Etc/UTC","locale":"en_US.UTF-8","workgroup":"WORKGROUP","dns":{"mode":"auto","servers":[]}}`,
		"display":        `{"theme":"dark","date_format":"YYYY-MM-DD HH:MM","temperature_unit":"c","default_page":"Main"}`,
		"access":         `{"ssh":{"enabled":true,"root":"prohibit-password"},"web":{"port_http":80,"port_https":0,"https_enabled":false}}`,
		"smb":            `{"enabled":true,"workgroup":"WORKGROUP","min_protocol":"","max_protocol":"","guest_ok":true,"enable_homes":false,"extras":""}`,
		"nfs":            `{"enabled":false,"nfsv3":true,"nfsv4":true,"security":"sys","locked":false}`,
		"ftp":            `{"enabled":false,"port":21,"anonymous":false,"anon_write":false,"root":"/mnt/user"}`,
		"share":          `{"export":"auto","security":"public","cache":"prefer"}`,
		"disk":           `{"default_fs":"ext4","spindown_hours":0,"enable_trim":false}`,
		"syslog":         `{"retention_days":7,"rotate_size_mb":512,"remote_syslog":"","syslog_tcp":false}`,
		"smtp":           `{"enabled":false,"host":"","port":587,"user":"","password":"***"}`,
		"scheduler":      `{"parity_check":{"month":"*","day":1,"hour":0},"parity_scrub":{"month":"*","day":15,"hour":3},"history_retention_days":90}`,
		"network":        `{"interfaces":[],"hostname":""}`,
		"users":          `{"users":[]}`,
		"notifications":  `{"ack_threshold":"info","webhook_url":"","discord_webhook":"","parity_summary":true,"alerts":{"temp_warn":55,"temp_crit":65,"fill_warn":90}}`,
		"usb":            `{"mode":"auto","measures":{"journald_volatile":true,"zram":true,"batched_state":true,"noatime":true}}`,
		"docker":         `{"enabled":false,"compose_dirs":[]}`,
		"vm":             `{"enabled":false,"image_dir":"/var/lib/ubunraid/vms","iso_dir":"/var/lib/ubunraid/isos","bridge":"br0"}`,
	} {
		if _, ok := c.Settings[sec]; !ok {
			c.Settings[sec] = json.RawMessage(def)
		}
	}
}

func Load(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		c := Default()
		return c, nil
	}
	if err != nil {
		return nil, err
	}
	c := Default()
	if err := json.Unmarshal(b, c); err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	c.ApplyDefaults()
	return c, nil
}

// Save writes atomically (tmp + rename + fsync of file and dir).
func (c *Config) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	f.Close()
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	d, err := os.Open(filepath.Dir(path))
	if err == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}

func (c *Config) Array(name string) *Array {
	for _, a := range c.Arrays {
		if a.Name == name {
			return a
		}
	}
	return nil
}

func (c *Config) ValidateArray(a *Array, excludeName string) error {
	if !nameRe.MatchString(a.Name) {
		return fmt.Errorf("invalid array name %q (lowercase letters, digits, - and _, 1-32 chars)", a.Name)
	}
	if c.Array(a.Name) != nil && a.Name != excludeName {
		return fmt.Errorf("array %q already exists", a.Name)
	}
	switch a.FS {
	case "ext4", "xfs":
	case "":
		a.FS = "ext4"
	default:
		return fmt.Errorf("unsupported fs %q", a.FS)
	}
	if len(a.Parity) > 2 {
		return errors.New("at most 2 parity devices per array")
	}
	if len(a.Disks) < 1 {
		return errors.New("an array needs at least 1 data disk")
	}
	seen := map[string]bool{}
	for _, d := range append(append([]string{}, a.Parity...), a.Disks...) {
		if seen[d] {
			return fmt.Errorf("device %s assigned twice", d)
		}
		seen[d] = true
	}
	for _, d := range a.Cache.Devices {
		if seen[d] {
			return fmt.Errorf("cache device %s also in array", d)
		}
		seen[d] = true
	}
	return nil
}

// DeviceAssignments maps device id -> "array:slot" across all arrays
// (data disks, parity, cache) for conflict checks and device flags.
func (c *Config) DeviceAssignments() map[string]string {
	m := map[string]string{}
	for _, a := range c.Arrays {
		for i, d := range a.Parity {
			slot := "parity"
			if i == 1 {
				slot = "parity2"
			}
			m[d] = a.Name + ":" + slot
		}
		for i, d := range a.Disks {
			m[d] = fmt.Sprintf("%s:disk%d", a.Name, i+1)
		}
		for _, d := range a.Cache.Devices {
			m[d] = a.Name + ":cache"
		}
	}
	return m
}

func (c *Config) ShareByGlobalName(name string) *Share {
	n := strings.ToLower(name)
	for _, s := range c.Shares {
		if strings.ToLower(s.Name) == n {
			return s
		}
	}
	return nil
}
