// Package app wires config + engine + hub + auth + persistence and builds
// API state snapshots.
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/auth"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/hub"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type Notification struct {
	ID          string `json:"id"`
	At          string `json:"at"`
	Level       string `json:"level"`
	Category    string `json:"category"`
	Subject     string `json:"subject"`
	Description string `json:"description"`
	Ack         bool   `json:"ack"`
}

type LogEntry struct {
	At    string `json:"at"`
	Topic string `json:"topic"`
	Line  string `json:"line"`
}

type App struct {
	Version string

	mu      sync.RWMutex
	cfg     *model.Config
	cfgPath string

	Exec *engine.Exec
	Mgr  *engine.Manager
	Hub  *hub.Hub
	Auth *auth.Store

	devCache    []engine.Device
	lastScanAt  time.Time // last scan (poller-owned)
	lastScanErr string
	shareSizes  map[string]int64

	notifMu    sync.Mutex
	notifs     []Notification

	caMu      sync.Mutex // apps catalog cache state below (apps.go)
	caCat     *engine.CACatalog
	caFetched time.Time
	caErr     string
	caBusy    bool
	notifSeq   int
	notifDirty bool

	logMu  sync.Mutex
	logBuf []LogEntry

	histMu    sync.Mutex
	histDirty bool
}

func New(root, version string) (*App, error) {
	if err := paths.Init(root); err != nil {
		return nil, err
	}
	a := &App{
		Version:    version,
		cfgPath:    paths.ConfigFile(),
		shareSizes: map[string]int64{},
	}
	cfg, err := model.Load(a.cfgPath)
	if err != nil {
		return nil, err
	}
	a.cfg = cfg
	a.Exec = &engine.Exec{}
	a.Hub = hub.New()
	a.Mgr = engine.NewManager(a.Exec, a.onEvent)
	a.Mgr.ArrayCfg = func(name string) *model.Array {
		a.mu.RLock()
		defer a.mu.RUnlock()
		if c := a.cfg.Array(name); c != nil {
			cp := *c
			return &cp
		}
		return nil
	}
	a.Mgr.SharesCfg = func() []*model.Share {
		a.mu.RLock()
		defer a.mu.RUnlock()
		out := make([]*model.Share, len(a.cfg.Shares))
		copy(out, a.cfg.Shares)
		return out
	}
	a.Mgr.SetPersisters(a.appendHistory, a.recordMover)

	a.Auth, err = auth.Load(paths.PasswordFile())
	if err != nil {
		return nil, err
	}
	a.loadPersisted()
	return a, nil
}

// ---------- config ----------

func (a *App) Cfg() *model.Config { a.mu.RLock(); defer a.mu.RUnlock(); return a.cfg }

func (a *App) UpdateCfg(f func(c *model.Config) error) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := f(a.cfg); err != nil {
		return err
	}
	a.cfg.ApplyDefaults()
	return a.cfg.Save(a.cfgPath)
}

// ---------- events ----------

func (a *App) onEvent(topic string, payload any) {
	if topic == "notify" {
		m, _ := payload.(map[string]any)
		if m != nil {
			a.AddNotification(str(m["level"]), str(m["category"]), str(m["subject"]), str(m["description"]))
		}
	}
	logTopic := topic
	// per-array log channels: GET /api/logs/snapraid:array1 must see only
	// that array's parity traffic (Logs() matches by topic prefix)
	if topic == "parity" || topic == "mover" || topic == "job" {
		if m, _ := payload.(map[string]any); m != nil {
			if arr, _ := m["array"].(string); arr != "" {
				logTopic = topic + ":" + arr
			}
		}
	}
	a.Log(logTopic, fmt.Sprint(payload))
	a.Hub.Publish(topic, payload)
}

func (a *App) Setting(section string, out any) error {
	a.mu.RLock()
	raw := a.cfg.Settings[section]
	a.mu.RUnlock()
	if len(raw) == 0 {
		return fmt.Errorf("no section %q", section)
	}
	return json.Unmarshal(raw, out)
}

// ---------- notifications ----------

func (a *App) AddNotification(level, category, subject, desc string) *Notification {
	a.notifMu.Lock()
	a.notifSeq++
	n := Notification{
		ID:    fmt.Sprintf("n-%d", a.notifSeq),
		At:    time.Now().UTC().Format(time.RFC3339),
		Level: orDefault(level, "info"), Category: orDefault(category, "system"),
		Subject: subject, Description: desc,
	}
	a.notifs = append(a.notifs, n)
	if len(a.notifs) > 500 {
		a.notifs = a.notifs[len(a.notifs)-500:]
	}
	a.notifDirty = true
	cp := n
	a.notifMu.Unlock()

	go a.deliverWebhooks(cp)
	return &cp
}

// NotifNum extracts the monotonic number from an "n-<seq>" notification id.
// String-comparing ids breaks past n-9 (n-10 < n-2 lexically).
func NotifNum(id string) int64 {
	n, _ := strconv.ParseInt(strings.TrimPrefix(id, "n-"), 10, 0)
	return n
}

func (a *App) Notifications() []Notification {
	a.notifMu.Lock()
	defer a.notifMu.Unlock()
	out := make([]Notification, len(a.notifs))
	copy(out, a.notifs)
	sort.Slice(out, func(i, j int) bool { return NotifNum(out[i].ID) > NotifNum(out[j].ID) })
	return out
}

// AckNotification acks one notification by id; returns how many flipped.
func (a *App) AckNotification(id string) int {
	a.notifMu.Lock()
	defer a.notifMu.Unlock()
	for i := range a.notifs {
		if a.notifs[i].ID == id {
			if a.notifs[i].Ack {
				return 0
			}
			a.notifs[i].Ack = true
			a.notifDirty = true
			return 1
		}
	}
	return 0
}

func (a *App) AckNotifications() int {
	a.notifMu.Lock()
	defer a.notifMu.Unlock()
	n := 0
	for i := range a.notifs {
		if !a.notifs[i].Ack {
			a.notifs[i].Ack = true
			n++
		}
	}
	a.notifDirty = true
	return n
}

func (a *App) deliverWebhooks(n Notification) {
	var s struct {
		WebhookURL     string `json:"webhook_url"`
		DiscordWebhook string `json:"discord_webhook"`
	}
	if err := a.Setting("notifications", &s); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	httph := &http.Client{Timeout: 8 * time.Second}
	// scheme allowlist: the daemon is root — file:// (and kin) URLs would
	// turn an admin-configured webhook into a local file reader
	okURL := func(s string) bool {
		u, err := url.Parse(s)
		return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != ""
	}
	if s.WebhookURL != "" && okURL(s.WebhookURL) {
		b, _ := json.Marshal(n)
		req, err := http.NewRequestWithContext(ctx, "POST", s.WebhookURL, strings.NewReader(string(b)))
		if err == nil {
			req.Header.Set("Content-Type", "application/json")
			if resp, err := httph.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	}
	if s.DiscordWebhook != "" && okURL(s.DiscordWebhook) {
		b, _ := json.Marshal(map[string]string{"content": fmt.Sprintf("**ubunraid** — %s\n%s", n.Subject, n.Description)})
		req, err := http.NewRequestWithContext(ctx, "POST", s.DiscordWebhook, strings.NewReader(string(b)))
		if err == nil {
			req.Header.Set("Content-Type", "application/json")
			if resp, err := httph.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	}
}

// ---------- logs (in-memory ring) ----------

func (a *App) Log(topic, line string) {
	a.logMu.Lock()
	defer a.logMu.Unlock()
	a.logBuf = append(a.logBuf, LogEntry{At: time.Now().UTC().Format(time.RFC3339), Topic: topic, Line: line})
	if len(a.logBuf) > 4000 {
		a.logBuf = append([]LogEntry(nil), a.logBuf[len(a.logBuf)-2000:]...)
	}
}

func (a *App) Logs(topic string, tailN int) []string {
	a.logMu.Lock()
	defer a.logMu.Unlock()
	var out []string
	for _, e := range a.logBuf {
		if topic == "" || e.Topic == topic || strings.HasPrefix(e.Topic, topic) {
			out = append(out, e.At+" "+e.Line)
		}
	}
	if tailN > 0 && len(out) > tailN {
		out = out[len(out)-tailN:]
	}
	return out
}

// ---------- persistence ----------

func (a *App) appendHistory(rec engine.HistRec) {
	a.histMu.Lock()
	defer a.histMu.Unlock()
	f, err := os.OpenFile(paths.HistoryFile(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(rec)
	_, _ = f.Write(append(b, '\n'))
}

func (a *App) recordMover(array string, rec engine.MoverRec) {
	a.AddNotification("info", "mover", "Mover finished on "+array, fmt.Sprintf("%d files", rec.MovedFiles))
}

func (a *App) loadPersisted() {
	if b, err := os.ReadFile(paths.HistoryFile()); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var rec engine.HistRec
			if json.Unmarshal([]byte(line), &rec) == nil {
				rt := a.Mgr.RT(rec.Array)
				rt.HistAppend(rec)
			}
		}
	}
	if b, err := os.ReadFile(paths.NotifyFile()); err == nil {
		var ns []Notification
		if json.Unmarshal(b, &ns) == nil {
			a.notifMu.Lock()
			a.notifs = ns
			if len(ns) > 0 {
				fmt.Sscanf(ns[len(ns)-1].ID, "n-%d", &a.notifSeq)
			}
			a.notifMu.Unlock()
		}
	}
}

// FlushPeriodic debounced persistence (USB-friendly).
func (a *App) FlushPeriodic() {
	t := time.NewTicker(60 * time.Second)
	defer t.Stop()
	for range t.C {
		a.notifMu.Lock()
		dirty := a.notifDirty
		b, _ := json.Marshal(a.notifs)
		a.notifDirty = false
		a.notifMu.Unlock()
		if dirty {
			tmp := paths.NotifyFile() + ".tmp"
			if os.WriteFile(tmp, b, 0o600) == nil {
				_ = os.Rename(tmp, paths.NotifyFile()) // atomic: a crash can't truncate the ledger
			}
		}
	}
}

// ---------- device poller ----------

func (a *App) PollDevices() {
	a.mu.Lock()
	a.lastScanAt = time.Now()
	a.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	devs, err := a.Exec.Scan(ctx)
	if err != nil {
		a.mu.Lock()
		if es := err.Error(); es != a.lastScanErr {
			a.lastScanErr = es
			log.Printf("device scan failed: %v", err)
		}
		a.mu.Unlock()
		return
	}
	a.mu.Lock()
	if a.lastScanErr != "" {
		log.Printf("device scan recovered after: %s", a.lastScanErr)
		a.lastScanErr = ""
	}
	a.devCache = devs
	a.mu.Unlock()

	// degraded detection for started (or already degraded) arrays. Loss of a
	// cache member is a warning (cache is unprotected by design); loss of a
	// data/parity member degrades the array. Notifications fire once per
	// slot transition, not every scan tick.
	for name, rt := range a.Mgr.States() {
		state, _, members, _, _, _, _, _ := rt.Snapshot()
		if state != "started" && state != "degraded" {
			continue
		}
		for slot, devPath := range members {
			mp := paths.MemberMount(name, slot)
			found := false
			a.mu.RLock()
			for _, d := range a.devCache {
				if d.Dev == devPath {
					found = true
					break
				}
			}
			a.mu.RUnlock()
			// A detached device keeps its mount alive but EIO — statfs
			// probes through it; device paths also get recycled, so path
			// presence alone proves nothing.
			alive := found && engine.IsMountedAny(mp) && engine.MountHealthy(mp)
			if alive {
				rt.ClearMissing(slot) // recovered before the operator acted
				continue
			}
			if rt.MarkMissing(slot) { // true = first transition
				if strings.HasPrefix(slot, "cache") {
					a.AddNotification("warn", "disk",
						fmt.Sprintf("%s %s disappeared (%s)", name, slot, devPath),
						"Cache contents are not parity-protected. The pool continues without this tier; assign a replacement cache to re-enable caching.")
				} else {
					rt.Degrade(slot)
					a.AddNotification("alert", "disk",
						fmt.Sprintf("%s %s disappeared (%s)", name, slot, devPath),
						"Array continues in degraded mode; assign a replacement and rebuild.")
				}
				a.Hub.Publish("state", map[string]any{"dirty": []string{"arrays"}})
			}
		}
	}
}

func (a *App) DevCache() []engine.Device {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]engine.Device, len(a.devCache))
	copy(out, a.devCache)
	return out
}

// ---------- system ----------

type System struct {
	Hostname string   `json:"hostname"`
	Version  string   `json:"version"`
	Mode     string   `json:"mode"`
	IP       []string `json:"ip"`
	Kernel   string   `json:"kernel"`
	UptimeS  int64    `json:"uptime_s"`
	CPU      struct {
		Model string  `json:"model"`
		Cores int     `json:"cores"`
		Load1 float64 `json:"load1"`
	} `json:"cpu"`
	Mem struct {
		TotalB int64 `json:"total_b"`
		UsedB  int64 `json:"used_b"`
	} `json:"mem"`
	TempC        *float64 `json:"temp_c"`
	ParityActive bool     `json:"parity_active"`
	Update       struct {
		Available bool    `json:"available"`
		Current   string  `json:"current"`
		Latest    *string `json:"latest"`
	} `json:"update"`
}

func (a *App) SystemInfo() System {
	s := System{Version: a.Version, Mode: "ssd"}
	s.Hostname, _ = os.Hostname()
	if t, err := engine.LoadInstallTarget(); err == nil {
		s.Mode = t.Mode
	}
	if b, err := os.ReadFile("/proc/uptime"); err == nil {
		fmt.Sscanf(string(b), "%d", &s.UptimeS)
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		var l float64
		fmt.Sscanf(string(b), "%f", &l)
		s.CPU.Load1 = l
	}
	s.CPU.Cores = numCPU()
	s.CPU.Model = cpuModel()
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		var total, avail int64
		for _, line := range strings.Split(string(b), "\n") {
			var kb int64
			if strings.HasPrefix(line, "MemTotal:") {
				fmt.Sscanf(line, "MemTotal: %d kB", &kb)
				total = kb * 1024
			}
			if strings.HasPrefix(line, "MemAvailable:") {
				fmt.Sscanf(line, "MemAvailable: %d kB", &kb)
				avail = kb * 1024
			}
		}
		s.Mem.TotalB = total
		s.Mem.UsedB = total - avail
	}
	ifs, _ := net.Interfaces()
	for _, ifc := range ifs {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, ad := range addrs {
			if ipn, ok := ad.(*net.IPNet); ok && ipn.IP.To4() != nil {
				s.IP = append(s.IP, ipn.IP.String())
			}
		}
	}
	for _, rt := range a.Mgr.States() {
		_, _, _, op, _, _, _, _ := rt.Snapshot()
		if op != nil {
			s.ParityActive = true
		}
	}
	s.Kernel = kernelRelease()
	return s
}

// ---------- services ----------

func (a *App) Services() map[string]map[string]any {
	type svc struct {
		bin      string
		unit     string
		extraRun bool
	}
	svcs := map[string]svc{
		"smb":    {"smbd", "smbd", false},
		"nfs":    {"exportfs", "nfs-server", false},
		"docker": {"docker", "docker", false},
		"vm":     {"virsh", "libvirtd", false},
		"ftp":    {"vsftpd", "vsftpd", false},
	}
	out := map[string]map[string]any{}
	for name, s := range svcs {
		installed := engine.HasBinary(s.bin)
		running := false
		if installed {
			if name == "docker" {
				if _, err := os.Stat("/run/docker.sock"); err == nil {
					running = true
				}
				if _, err := os.Stat("/run/containerd/containerd.sock"); err == nil {
					running = true
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			if out2, err := a.Exec.Run(ctx, "systemctl", "is-active", s.unit); err == nil && strings.TrimSpace(out2) == "active" {
				running = true
			}
			cancel()
		}
		m := map[string]any{"installed": installed, "running": running}
		out[name] = m
	}
	if d, ok := out["docker"]; ok && d["installed"] != nil && d["installed"].(bool) {
		total, run := a.dockerCounts()
		d["containers"] = total
		d["running_containers"] = run
	}
	if v, ok := out["vm"]; ok {
		v["domains"] = 0
	}
	return out
}

func (a *App) dockerCounts() (int, int) {
	body, err := a.DockerGet("/containers/json?all=true", 3*time.Second)
	if err != nil {
		return 0, 0
	}
	var cs []struct {
		State string `json:"state"`
	}
	if json.Unmarshal(body, &cs) != nil {
		return 0, 0
	}
	run := 0
	for _, c := range cs {
		if c.State == "running" {
			run++
		}
	}
	return len(cs), run
}

// ---------- boot-time array autostart ----------

func (a *App) AutoStartArrays() {
	for _, arr := range a.Cfg().Arrays {
		name := arr.Name
		go func() {
			// stagger to let USB disks enumerate
			time.Sleep(2 * time.Second)
			if err := a.Mgr.StartArray(name, false, false); err != nil && err != engine.ErrBusy {
				a.Log("array", "autostart "+name+": "+err.Error())
			}
		}()
	}
}

// ---------- helpers ----------

func (a *App) SettingsSections() []string {
	keys := make([]string, 0, len(a.Cfg().Settings))
	for k := range a.Cfg().Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func SharePath(array, share string) string {
	return filepath.Join(paths.ArrayPool(array), share)
}

func str(s any) string {
	x, _ := s.(string)
	return x
}

func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

var _ = json.Valid
