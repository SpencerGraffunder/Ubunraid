package api

// Resource + mutation handlers. See docs/API.md — this file is its mirror.

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/app"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

var shareNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$`)

func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v); err != nil {
		writeErr(w, 400, "bad_json", err.Error())
		return false
	}
	return true
}

// ---------- devices ----------

func (s *Server) hDevices(w http.ResponseWriter, r *http.Request) {
	s.App.PollDevicesNow()
	out := []engine.Device{}
	assignments := s.App.Cfg().DeviceAssignments()
	for _, d := range s.App.DevCache() {
		if at, taken := assignments[d.ID]; taken {
			d.Flags = append(d.Flags, "member_of:"+at)
		}
		out = append(out, d)
	}
	writeJSON(w, 200, out)
}

// findDeviceFresh resolves a device, forcing one rescan if it is not in the
// cache. Rebuilds and cache replacements target a drive the operator just
// plugged in, and PollDevicesNow coalesces repeat scans — without the forced
// scan a replacement inserted a moment ago is refused as "not present".
func (s *Server) findDeviceFresh(id string) *engine.Device {
	if d := s.findDevice(id); d != nil {
		return d
	}
	s.App.PollDevicesForce()
	return s.findDevice(id)
}

func (s *Server) findDevice(id string) *engine.Device {
	for _, d := range s.App.DevCache() {
		if d.ID == id {
			c := d
			return &c
		}
	}
	return nil
}

// ---------- arrays ----------

type arrayBody struct {
	Name   string   `json:"name"`
	FS     string   `json:"fs"`
	Parity []string `json:"parity"`
	Disks  []string `json:"disks"`
	Cache  struct {
		Devices  []string `json:"devices"`
		Bootfree bool     `json:"bootfree"`
		AgeDays  int      `json:"agedays"`
	} `json:"cache"`
}

func (b arrayBody) toModel() *model.Array {
	a := &model.Array{Name: b.Name, FS: b.FS, Parity: b.Parity, Disks: b.Disks}
	a.Cache.Devices = b.Cache.Devices
	a.Cache.Bootfree = b.Cache.Bootfree
	a.Cache.AgeDays = b.Cache.AgeDays // 0 is a valid age ("move everything"); negative = unset (mover defaults)
	a.Cache.Schedule = "daily"
	return a
}

func (s *Server) validateNewArray(a *model.Array, exclude string) error {
	if err := s.App.Cfg().ValidateArray(a, exclude); err != nil {
		return err
	}
	assignments := s.App.Cfg().DeviceAssignments()
	ids := append(append(append([]string{}, a.Parity...), a.Disks...), a.Cache.Devices...)
	var maxSize int64
	var maxData int64
	for _, id := range ids {
		d := s.findDevice(id)
		if d == nil {
			return fmt.Errorf("device %s not present", id)
		}
		if at, taken := assignments[id]; taken && !(exclude != "" && strings.HasPrefix(at, exclude+":")) {
			return fmt.Errorf("device %s already in %s", id, at)
		}
	}
	for _, id := range a.Disks {
		if d := s.findDevice(id); d != nil && d.SizeB > maxData {
			maxData = d.SizeB
		}
	}
	for _, id := range a.Parity {
		if d := s.findDevice(id); d != nil && d.SizeB > maxSize {
			maxSize = d.SizeB
		}
	}
	if len(a.Parity) > 0 && maxSize < maxData {
		return fmt.Errorf("parity must be at least as large as the biggest data disk")
	}
	if a.Cache.Bootfree && !s.App.Mgr.BootfreeOffered() {
		return fmt.Errorf("free-space cache is not offered on this boot device")
	}
	return nil
}

func (s *Server) hArrayCreate(w http.ResponseWriter, r *http.Request) {
	var body arrayBody
	if !decodeJSON(w, r, &body) {
		return
	}
	a := body.toModel()
	if err := s.validateNewArray(a, ""); err != nil {
		writeErr(w, 400, "invalid_array", err.Error())
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		c.Arrays = append(c.Arrays, a)
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	s.App.AddNotification("info", "array", "Array "+a.Name+" created",
		"Assignments saved. Start the array, then run the initial parity sync.")
	writeJSON(w, 201, a)
}

func (s *Server) hArrayPatch(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	rt := s.App.Mgr.RT(name)
	if state, _, _, _, _, _, _, _ := rt.Snapshot(); state != "stopped" && state != "missing" {
		writeErr(w, 409, "array_started", "stop the array before changing devices")
		return
	}
	var body arrayBody
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Name != "" && body.Name != name {
		writeErr(w, 400, "rename_unsupported", "array rename is not supported yet")
		return
	}
	if body.FS == "" {
		body.FS = "ext4"
	}
	a := body.toModel()
	a.Name = name
	// Validate BEFORE UpdateCfg: validateNewArray reads config/device cache
	// under a.mu.RLock, and UpdateCfg holds a.mu as a writer — calling it
	// inside the closure self-deadlocks the entire daemon.
	vErr := s.validateNewArray(a, name)
	if vErr != nil {
		writeErr(w, 400, "invalid_array", vErr.Error())
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		for i, x := range c.Arrays {
			if x.Name == name {
				c.Arrays[i] = a
				return nil
			}
		}
		return fmt.Errorf("no such array")
	})
	if err != nil {
		writeErr(w, 404, "not_found", err.Error())
		return
	}
	writeJSON(w, 200, a)
}

func (s *Server) hArrayDelete(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	rt := s.App.Mgr.RT(name)
	if state, _, _, _, _, _, _, _ := rt.Snapshot(); state != "stopped" && state != "missing" {
		writeErr(w, 409, "array_started", "stop the array first")
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		out := c.Arrays[:0]
		for _, a := range c.Arrays {
			if a.Name != name {
				out = append(out, a)
			}
		}
		c.Arrays = out
		sh := c.Shares[:0]
		for _, shx := range c.Shares {
			if shx.Array != name {
				sh = append(sh, shx)
			}
		}
		c.Shares = sh
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	_ = os.Remove(paths.SnapraidConf(name))
	writeJSON(w, 200, map[string]any{"ok": true, "note": "data disks were NOT wiped"})
}

func (s *Server) hArrayStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		FormatMissing bool `json:"format_missing"`
		AllowMissing  bool `json:"allow_missing"`
	}
	if b, err := io.ReadAll(io.LimitReader(r.Body, 4096)); err == nil && len(b) > 0 {
		_ = json.Unmarshal(b, &body) // body optional
	}
	name := r.PathValue("name")
	if s.App.Cfg().Array(name) == nil {
		writeErr(w, 404, "not_found", "no such array")
		return
	}
	if err := s.App.Mgr.StartArray(name, body.FormatMissing, body.AllowMissing); err != nil {
		writeErr(w, 409, "start_failed", err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true})
}

func (s *Server) hArrayStop(w http.ResponseWriter, r *http.Request) {
	if err := s.App.Mgr.StopArray(r.PathValue("name")); err != nil {
		writeErr(w, 409, "stop_failed", err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true})
}

func (s *Server) hParity(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action string `json:"action"`
		Dry    bool   `json:"dry"`
		Disk   *int   `json:"disk"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	name := r.PathValue("name")
	switch body.Action {
	case "sync", "check", "scrub", "fix":
	default:
		writeErr(w, 400, "bad_action", "sync|check|scrub|fix")
		return
	}
	dir := ""
	if body.Disk != nil {
		dir = fmt.Sprintf("disk%d", *body.Disk) // v0 -d takes the data-disk NAME
	}
	if err := s.App.Mgr.RunParity(name, body.Action, body.Dry, dir); err != nil {
		code := "op_failed"
		if err == engine.ErrBusy {
			code = "op_active"
		}
		writeErr(w, 409, code, err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true})
}

func (s *Server) hParityCancel(w http.ResponseWriter, r *http.Request) {
	if err := s.App.Mgr.CancelParity(r.PathValue("name")); err != nil {
		writeErr(w, 409, "cancel_failed", err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true})
}

func (s *Server) hRebuild(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Slot           int    `json:"slot"`
		TargetDeviceID string `json:"target_device_id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	name := r.PathValue("name")
	if body.Slot < 1 {
		writeErr(w, 400, "invalid_slot", "slot must be a disk number >= 1")
		return
	}
	// With a target device: assign the spare to the slot first (this is the
	// Unraid "rebuild onto a spare" flow — the target is wiped and restored
	// from parity). The slot must currently be emulated.
	if body.TargetDeviceID != "" {
		a := s.App.Cfg().Array(name)
		if a == nil {
			writeErr(w, 404, "not_found", "no such array")
			return
		}
		if body.Slot > len(a.Disks) {
			writeErr(w, 400, "invalid_slot", "array has no disk slot "+fmt.Sprint(body.Slot))
			return
		}
		// A slot is replaceable when it is missing OR its mount is dead.
		// Device paths get recycled (loop and /dev/sdX alike), so path
		// presence alone cannot prove the member is alive — statfs can.
		slotName := fmt.Sprintf("disk%d", body.Slot)
		rt := s.App.Mgr.RT(name)
		mslotMissing := false
		for _, ms := range rt.MissingSlots() {
			if ms == slotName {
				mslotMissing = true
			}
		}
		if a.Disks[body.Slot-1] != "" && engine.Resolve(s.App.DevCache(), a.Disks[body.Slot-1]) != nil &&
			!mslotMissing && engine.MountHealthy(paths.MemberMount(name, slotName)) {
			writeErr(w, 409, "slot_present",
				fmt.Sprintf("disk%d is present and healthy — rebuild-with-target is only for missing disks", body.Slot))
			return
		}
		if s.findDeviceFresh(body.TargetDeviceID) == nil {
			writeErr(w, 404, "device_not_found", "replacement device not present")
			return
		}
		slotKey := name + ":disk" + fmt.Sprint(body.Slot)
		assignments := s.App.Cfg().DeviceAssignments()
		if at, taken := assignments[body.TargetDeviceID]; taken && at != slotKey {
			writeErr(w, 409, "device_assigned", "device is already assigned to "+at)
			return
		}
		err := s.App.UpdateCfg(func(c *model.Config) error {
			for _, x := range c.Arrays {
				if x.Name == name {
					x.Disks[body.Slot-1] = body.TargetDeviceID
					return nil
				}
			}
			return fmt.Errorf("no such array")
		})
		if err != nil {
			writeErr(w, 400, "assign_failed", err.Error())
			return
		}
	}
	if err := s.App.Mgr.PrepareAndRebuild(name, body.Slot); err != nil {
		code, st := "rebuild_failed", 409
		if strings.Contains(err.Error(), "no such array") || strings.Contains(err.Error(), "no disk slot") {
			code, st = "invalid_slot", 400
		}
		writeErr(w, st, code, err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true,
		"note": "rebuilding disk" + fmt.Sprint(body.Slot) + " from parity"})
}

// hCacheReplace assigns a spare device to the array's missing cache slot,
// formats it and joins it back to the pool (Unraid: cache is unprotected;
// replacing it only restores the caching tier).
func (s *Server) hCacheReplace(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DeviceID string `json:"device_id"`
	}
	if !decodeJSON(w, r, &body) || body.DeviceID == "" {
		if body.DeviceID == "" {
			writeErr(w, 400, "device_required", "device_id is required")
		}
		return
	}
	name := r.PathValue("name")
	a := s.App.Cfg().Array(name)
	if a == nil {
		writeErr(w, 404, "not_found", "no such array")
		return
	}
	devs := s.App.DevCache()
	missing := -1
	for i, id := range a.Cache.Devices {
		slotName := fmt.Sprintf("cache%d", i+1)
		dead := engine.Resolve(devs, id) == nil
		if !dead && !engine.MountHealthy(paths.MemberMount(name, slotName)) {
			dead = true // detached device: path recycled or mount EIO
		}
		if dead {
			missing = i
			break
		}
	}
	if missing < 0 {
		writeErr(w, 409, "cache_present", "no cache device is missing on "+name)
		return
	}
	if s.findDeviceFresh(body.DeviceID) == nil {
		writeErr(w, 404, "device_not_found", "replacement device not present")
		return
	}
	slotKey := name + ":cache" + fmt.Sprint(missing+1)
	assignments := s.App.Cfg().DeviceAssignments()
	// DeviceAssignments keys cache slots without an index; accept both forms
	// so an idempotent retry after a failed mount is not falsely rejected.
	if at, taken := assignments[body.DeviceID]; taken && at != slotKey && at != name+":cache" {
		writeErr(w, 409, "device_assigned", "device is already assigned to "+at)
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		for _, x := range c.Arrays {
			if x.Name == name {
				x.Cache.Devices[missing] = body.DeviceID
				return nil
			}
		}
		return fmt.Errorf("no such array")
	})
	if err != nil {
		writeErr(w, 400, "assign_failed", err.Error())
		return
	}
	if err := s.App.Mgr.ReplaceCache(name); err != nil {
		writeErr(w, 409, "replace_failed", err.Error())
		return
	}
	writeJSON(w, 202, map[string]any{"ok": true, "slot": fmt.Sprintf("cache%d", missing+1)})
}

func (s *Server) hMoverRun(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	go func() {
		st, err := s.App.Mgr.RunMover(context.Background(), name)
		if err != nil {
			s.App.Hub.Publish("op", map[string]any{"array": name, "kind": "error", "message": "mover: " + err.Error()})
			return
		}
		s.App.Hub.Publish("op", map[string]any{"array": name, "kind": "mover", "moved_files": st.MovedFiles, "moved_b": st.MovedB, "collisions": st.Collisions})
	}()
	writeJSON(w, 202, map[string]any{"ok": true})
}

// ---------- shares ----------

func (s *Server) hShares(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.App.Cfg().Shares)
}

func (s *Server) hShareCreate(w http.ResponseWriter, r *http.Request) {
	var sh model.Share
	if !decodeJSON(w, r, &sh) {
		return
	}
	if !shareNameRe.MatchString(sh.Name) {
		writeErr(w, 400, "bad_name", "invalid share name")
		return
	}
	if s.App.Cfg().ShareByGlobalName(sh.Name) != nil {
		writeErr(w, 409, "share_name_taken", "share names are unique across all arrays")
		return
	}
	arr := s.App.Cfg().Array(sh.Array)
	if arr == nil {
		writeErr(w, 400, "bad_array", "unknown array")
		return
	}
	rt := s.App.Mgr.RT(sh.Array)
	if state, _, _, _, _, _, _, _ := rt.Snapshot(); state != "started" {
		writeErr(w, 409, "array_stopped", "start "+sh.Array+" before creating shares")
		return
	}
	sh.Export = orDef(sh.Export, "auto")
	sh.Security = orDef(sh.Security, "public")
	sh.Cache = orDef(sh.Cache, "prefer")
	dir := app.SharePath(sh.Array, sh.Name)
	if err := os.MkdirAll(dir, 0o775); err != nil {
		writeErr(w, 500, "mkdir", err.Error())
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		c.Shares = append(c.Shares, &sh)
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	_ = s.App.Mgr.ApplyExports(r.Context())
	writeJSON(w, 201, &sh)
}

func orDef(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

func (s *Server) findShare(w http.ResponseWriter, r *http.Request) *model.Share {
	arr, name := r.PathValue("array"), r.PathValue("name")
	for _, sh := range s.App.Cfg().Shares {
		if sh.Array == arr && sh.Name == name {
			return sh
		}
	}
	writeErr(w, 404, "not_found", "no such share")
	return nil
}

func (s *Server) hSharePatch(w http.ResponseWriter, r *http.Request) {
	sh := s.findShare(w, r)
	if sh == nil {
		return
	}
	var body map[string]any
	if !decodeJSON(w, r, &body) {
		return
	}
	err := s.App.UpdateCfg(func(c *model.Config) error {
		for _, x := range c.Shares {
			if x.Array == sh.Array && x.Name == sh.Name {
				if v, ok := body["comments"].(string); ok {
					x.Comments = v
				}
				if v, ok := body["export"].(string); ok {
					x.Export = v
				}
				if v, ok := body["security"].(string); ok {
					x.Security = v
				}
				if v, ok := body["cache"].(string); ok {
					x.Cache = v
				}
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	_ = s.App.Mgr.ApplyExports(r.Context())
	writeJSON(w, 200, sh)
}

func (s *Server) hShareDelete(w http.ResponseWriter, r *http.Request) {
	sh := s.findShare(w, r)
	if sh == nil {
		return
	}
	var body struct {
		PurgeData bool `json:"purge_data"`
	}
	_, _ = io.Copy(io.Discard, r.Body)
	err := s.App.UpdateCfg(func(c *model.Config) error {
		out := c.Shares[:0]
		for _, x := range c.Shares {
			if !(x.Array == sh.Array && x.Name == sh.Name) {
				out = append(out, x)
			}
		}
		c.Shares = out
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	note := "data kept on disk (remove manually or re-create the share)"
	if body.PurgeData {
		_ = os.RemoveAll(app.SharePath(sh.Array, sh.Name))
		note = "share data purged"
	}
	_ = s.App.Mgr.ApplyExports(r.Context())
	writeJSON(w, 200, map[string]any{"ok": true, "note": note})
}

// ---------- disks ----------

func (s *Server) hIdentify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
		On bool   `json:"on"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	d := s.findDevice(body.ID)
	if d == nil {
		writeErr(w, 404, "not_found", "no such device")
		return
	}
	if !engine.HasBinary("ledctl") {
		writeErr(w, 501, "unsupported", "drive-LED control needs a supported HBA (ledctl not present)")
		return
	}
	mode := "locate=off"
	if body.On {
		mode = "locate=" + d.Dev
	}
	if err := s.App.Exec.SystemEffect(r.Context(), "ledctl", mode); err != nil {
		writeErr(w, 500, "led", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) hSpindown(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID      string `json:"id"`
		Minutes int    `json:"minutes"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	d := s.findDevice(body.ID)
	if d == nil {
		writeErr(w, 404, "not_found", "no such device")
		return
	}
	if !s.App.Exec.DeviceAllowed(d.Dev) {
		writeErr(w, 403, "not_allowed", "device outside allow-list")
		return
	}
	var err error
	if body.Minutes <= 0 {
		_, err = s.App.Exec.Run(r.Context(), "hdparm", "-y", d.Dev)
	} else {
		// hdparm -S units are 5-SECOND steps (value×5 s) up to 240, then
		// values 241-252 mean (value-240)×30 minutes. The old minutes/5
		// math spun disks down 60× sooner than asked.
		v := 0
		switch m := body.Minutes; {
		case m <= 20:
			v = m * 12
		case m <= 360:
			v = 240 + (m+29)/30
		default:
			writeErr(w, 400, "bad_minutes", "spindown window is 1-360 minutes")
			return
		}
		if v < 1 {
			v = 1
		}
		_, err = s.App.Exec.Run(r.Context(), "hdparm", "-S"+fmt.Sprint(v), d.Dev)
	}
	if err != nil {
		writeErr(w, 500, "hdparm", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) hSmartTest(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID   string `json:"id"`
		Test string `json:"test"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	d := s.findDevice(body.ID)
	if d == nil || (body.Test != "short" && body.Test != "long") {
		writeErr(w, 400, "bad_request", "unknown device or test")
		return
	}
	if !s.App.Exec.DeviceAllowed(d.Dev) {
		writeErr(w, 403, "not_allowed", "device outside allow-list")
		return
	}
	if out, err := s.App.Exec.Run(r.Context(), "smartctl", "-t", body.Test, d.Dev); err != nil {
		writeErr(w, 500, "smartctl", err.Error()+" "+out)
		return
	}
	s.App.AddNotification("info", "disk", "SMART "+body.Test+" test started on "+d.Dev, "")
	writeJSON(w, 202, map[string]any{"ok": true})
}

// ---------- settings ----------

func (s *Server) hSettingsGet(w http.ResponseWriter, r *http.Request) {
	sec := r.PathValue("section")
	raw, ok := s.App.Cfg().Settings[sec]
	if !ok {
		writeErr(w, 404, "no_section", "unknown settings section")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (s *Server) hSettingsPut(w http.ResponseWriter, r *http.Request) {
	sec := r.PathValue("section")
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil || !json.Valid(b) {
		writeErr(w, 400, "bad_json", "invalid JSON")
		return
	}
	if _, ok := s.App.Cfg().Settings[sec]; !ok {
		writeErr(w, 404, "no_section", "unknown settings section")
		return
	}
	err = s.App.UpdateCfg(func(c *model.Config) error {
		c.Settings[sec] = json.RawMessage(b)
		return nil
	})
	if err != nil {
		writeErr(w, 500, "save", err.Error())
		return
	}
	s.applySettingsSideEffects(r, sec, b)
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) applySettingsSideEffects(r *http.Request, sec string, raw []byte) {
	ctx := r.Context()
	switch sec {
	case "identification":
		var v struct {
			Hostname  string `json:"hostname"`
			Workgroup string `json:"workgroup"`
		}
		_ = json.Unmarshal(raw, &v)
		if v.Hostname != "" {
			_ = s.App.Exec.SystemEffect(ctx, "hostnamectl", "set-hostname", v.Hostname)
		}
	case "access":
		var v struct {
			SSH struct {
				Enabled bool `json:"enabled"`
			} `json:"ssh"`
		}
		_ = json.Unmarshal(raw, &v)
		if jsonHas(raw, "ssh", "enabled") {
			// a partial PUT that omits the toggle must not silently
			// disable+stop the service (zero-value bool reads as false)
			act := "disable"
			if v.SSH.Enabled {
				act = "enable"
			}
			_ = s.App.Exec.SystemEffect(ctx, "systemctl", act, "ssh")
		}
	case "smb":
		var v struct {
			Enabled bool `json:"enabled"`
		}
		_ = json.Unmarshal(raw, &v)
		act, st := "disable", "stop"
		if v.Enabled {
			act, st = "enable", "start"
		}
		if jsonHas(raw, "enabled") { // same: only act on an explicit toggle
			_ = s.App.Exec.SystemEffect(ctx, "systemctl", act, "smbd")
			_ = s.App.Exec.SystemEffect(ctx, "systemctl", st, "smbd")
		}
		_ = s.App.Mgr.ApplyExports(ctx)
	case "nfs":
		var v struct {
			Enabled bool `json:"enabled"`
		}
		_ = json.Unmarshal(raw, &v)
		act, st := "disable", "stop"
		if v.Enabled {
			act, st = "enable", "start"
		}
		if jsonHas(raw, "enabled") {
			_ = s.App.Exec.SystemEffect(ctx, "systemctl", act, "nfs-server")
			_ = s.App.Exec.SystemEffect(ctx, "systemctl", st, "nfs-server")
			_ = s.App.Exec.SystemEffect(ctx, "exportfs", "-ra")
		}
	case "users":
		var v struct {
			Users []model.User `json:"users"`
		}
		_ = json.Unmarshal(raw, &v)
		seen := map[string]bool{}
		for _, u := range v.Users {
			if u.Name == "" || seen[u.Name] {
				continue
			}
			seen[u.Name] = true
			if !linuxUserRe.MatchString(u.Name) {
				continue // no option smuggling / absurd names into useradd
			}
			_ = s.App.Exec.SystemEffect(ctx, "useradd", "-m", "-s", "/bin/bash", u.Name)
		}
	case "network":
		if paths.IsSandbox() {
			return
		}
		var v struct {
			Interfaces []struct {
				Name string   `json:"name"`
				DHCP bool     `json:"dhcp"`
				Addr string   `json:"addr"`
				GW   string   `json:"gw"`
				DNS  []string `json:"dns"`
			} `json:"interfaces"`
		}
		_ = json.Unmarshal(raw, &v)
		var y strings.Builder
		y.WriteString("network:\n  version: 2\n  ethernets:\n")
		for _, i := range v.Interfaces {
			// these strings land in a root-owned netplan file that
			// `netplan apply` parses — nothing unvalidated may pass
			if !ifaceNameRe.MatchString(i.Name) {
				continue
			}
			if i.GW != "" && net.ParseIP(i.GW) == nil {
				continue
			}
			fmt.Fprintf(&y, "    %s:\n", i.Name)
			if i.DHCP {
				y.WriteString("      dhcp4: true\n")
			} else if i.Addr != "" {
				if _, _, err := net.ParseCIDR(i.Addr); err != nil {
					continue // malformed CIDR would corrupt the whole file
				}
				fmt.Fprintf(&y, "      addresses: [%s]\n", i.Addr)
				if i.GW != "" {
					fmt.Fprintf(&y, "      routes: [{to: default, via: %s}]\n", i.GW)
				}
				var dns []string
				for _, d := range i.DNS {
					if net.ParseIP(d) != nil {
						dns = append(dns, d)
					}
				}
				if len(dns) > 0 {
					fmt.Fprintf(&y, "      nameservers: {addresses: [%s]}\n", strings.Join(dns, ", "))
				}
			}
		}
		_ = os.WriteFile("/etc/netplan/90-ubunraid-managed.yaml", []byte(y.String()), 0o600)
		_ = s.App.Exec.SystemEffect(ctx, "netplan", "apply")
	case "usb":
		var v struct {
			Mode string `json:"mode"`
		}
		_ = json.Unmarshal(raw, &v)
		_ = s.App.Mgr.ApplyUSBHardening(ctx, v.Mode == "usb")
	}
}

func (s *Server) hUserPassword(w http.ResponseWriter, r *http.Request) {
	user := r.PathValue("name")
	var body struct {
		Password        string `json:"password"`
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if user == "root" {
		// same rules as /api/password: proof of the current credential and
		// the same minimum strength (this endpoint used to bypass both).
		if s.App.Auth.IsSet() && !s.App.Auth.Check("root", body.CurrentPassword) {
			writeErr(w, 403, "current_password_required", "current password is incorrect")
			return
		}
		if len(body.Password) < 6 {
			writeErr(w, 400, "weak_password", "at least 6 characters")
			return
		}
		if err := s.App.Auth.SetPassword(body.Password); err != nil {
			writeErr(w, 500, "io", err.Error())
			return
		}
		// rotating the credential revokes every session (auth.key binding);
		// re-issue this browser's own session so the actor stays logged in
		s.setSession(w)
		writeJSON(w, 200, map[string]any{"ok": true, "note": "web admin password updated"})
		return
	}
	if !engine.HasBinary("smbpasswd") {
		writeErr(w, 503, "not_installed", "samba not installed")
		return
	}
	// names reach smbpasswd argv; "-"-leading values are option injection
	// (-m<host> retargets the RPC with credential material)
	if !linuxUserRe.MatchString(user) {
		writeErr(w, 400, "bad_user", "invalid username")
		return
	}
	if len(body.Password) < 6 {
		writeErr(w, 400, "weak_password", "at least 6 characters")
		return
	}
	cmd := []string{"-s", "-a", user}
	out, err := s.App.Exec.RunWithStdin(r.Context(), "smbpasswd", cmd, body.Password+"\n")
	if err != nil {
		writeErr(w, 500, "smbpasswd", err.Error()+" "+out)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// ---------- system ----------

func (s *Server) hSystemProcs(w http.ResponseWriter, r *http.Request) {
	out, err := s.App.Exec.Run(r.Context(), "ps", "-eo", "pid,user,pcpu,pmem,comm,args", "--sort=-pcpu", "--headers")
	if err != nil {
		writeErr(w, 500, "ps", err.Error())
		return
	}
	type Proc struct {
		PID  string `json:"pid"`
		User string `json:"user"`
		CPU  string `json:"cpu"`
		Mem  string `json:"mem"`
		Cmd  string `json:"cmd"`
	}
	var procs []Proc
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 5 {
			continue
		}
		procs = append(procs, Proc{PID: f[0], User: f[1], CPU: f[2], Mem: f[3],
			Cmd: strings.Join(f[5:], " ")})
		if len(procs) >= 100 {
			break
		}
	}
	writeJSON(w, 200, map[string]any{"processes": procs})
}

func (s *Server) hSysinfo(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	out := map[string]string{}
	if engine.HasBinary("lspci") {
		out["pci"], _ = s.App.Exec.Run(ctx, "lspci", "-nn")
	}
	if engine.HasBinary("lsusb") {
		out["usb"], _ = s.App.Exec.Run(ctx, "lsusb")
	}
	out["lsblk"], _ = s.App.Exec.Run(ctx, "lsblk", "-ro", "NAME,SIZE,TYPE,MODEL,SERIAL,TRAN,MOUNTPOINT,FSTYPE")
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		out["meminfo"] = string(b)
	}
	out["uname"] = s.App.SystemInfo().Kernel
	writeJSON(w, 200, out)
}

func (s *Server) hLogs(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	tail := 500
	if t := r.URL.Query().Get("tail"); t != "" {
		fmt.Sscanf(t, "%d", &tail)
	}
	if tail < 1 {
		tail = 1
	}
	if tail > 5000 { // journalctl -n 100000000 would balloon memory/CPU
		tail = 5000
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	var lines []string
	switch {
	case name == "ubunraid":
		lines = s.App.Logs("", tail)
	case strings.HasPrefix(name, "snapraid:") || strings.HasPrefix(name, "mover:"):
		arr := strings.SplitN(name, ":", 2)[1]
		// engine events log to "parity:<array>" / "mover:<array>" channels;
		// the UI route name snapraid:<array> is a display alias for parity
		ch := "mover:" + arr
		if strings.HasPrefix(name, "snapraid:") {
			ch = "parity:" + arr
		}
		lines = s.App.Logs(ch, tail)
		if engine.HasBinary("journalctl") && !paths.IsSandbox() {
			if out, err := s.App.Exec.Run(ctx, "journalctl", "-u", "ubunraid", "--no-pager", "-n", fmt.Sprint(tail), "-o", "short-iso"); err == nil {
				lines = append(lines, strings.Split(strings.TrimSpace(out), "\n")...)
			}
		}
	case name == "syslog":
		if engine.HasBinary("journalctl") {
			if out, err := s.App.Exec.Run(ctx, "journalctl", "--no-pager", "-n", fmt.Sprint(tail), "-o", "short-iso"); err == nil {
				lines = strings.Split(strings.TrimSpace(out), "\n")
			}
		}
	case name == "dmesg":
		if out, err := s.App.Exec.Run(ctx, "dmesg"); err == nil {
			all := strings.Split(strings.TrimSpace(out), "\n")
			if len(all) > tail {
				all = all[len(all)-tail:]
			}
			lines = all
		}
	case name == "smb", name == "nfs", name == "docker", name == "vm":
		unit := map[string]string{"smb": "smbd", "nfs": "nfs-server", "docker": "docker", "vm": "libvirtd"}[name]
		if engine.HasBinary("journalctl") && !paths.IsSandbox() {
			if out, err := s.App.Exec.Run(ctx, "journalctl", "-u", unit, "--no-pager", "-n", fmt.Sprint(tail), "-o", "short-iso"); err == nil {
				lines = strings.Split(strings.TrimSpace(out), "\n")
			}
		}
	default:
		writeErr(w, 404, "no_log", "unknown log name")
		return
	}
	if lines == nil {
		lines = []string{}
	}
	writeJSON(w, 200, map[string]any{"lines": lines})
}

func (s *Server) hPower(w http.ResponseWriter, r *http.Request) {
	switch r.PathValue("action") {
	case "reboot", "shutdown", "powerdown":
	default:
		writeErr(w, 400, "bad_action", "reboot|shutdown|powerdown")
		return
	}
	act := "poweroff"
	if r.PathValue("action") == "reboot" {
		act = "reboot"
	}
	go func() {
		time.Sleep(2 * time.Second) // let the response flush
		_ = s.App.Exec.SystemEffect(context.Background(), "systemctl", act)
	}()
	writeJSON(w, 202, map[string]any{"ok": true})
}

func (s *Server) hAckNotif(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if r.Body != nil { // optional body; absent or "*" acks everything
		b, _ := io.ReadAll(io.LimitReader(r.Body, 4096))
		_ = json.Unmarshal(b, &body)
	}
	if body.ID == "" || body.ID == "*" {
		writeJSON(w, 200, map[string]any{"acked": s.App.AckNotifications()})
		return
	}
	writeJSON(w, 200, map[string]any{"acked": s.App.AckNotification(body.ID)})
}

// ---------- backup / diagnostics ----------

// redactConfigJSON strips credential material from config.json bytes so
// exports/diagnostics honour the UI's promise that SMTP credentials,
// webhook tokens and SSH keys never leave the machine.
func redactConfigJSON(b []byte) ([]byte, bool) {
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, false
	}
	if set, _ := m["settings"].(map[string]any); set != nil {
		if smtp, _ := set["smtp"].(map[string]any); smtp != nil {
			if s, ok := smtp["password"].(string); ok && s != "" {
				smtp["password"] = "[redacted]"
			}
		}
		if no, _ := set["notifications"].(map[string]any); no != nil {
			for _, k := range []string{"webhook_url", "discord_webhook"} {
				if s, ok := no[k].(string); ok && s != "" {
					no[k] = "[redacted]"
				}
			}
		}
	}
	if users, _ := m["users"].([]any); users != nil {
		for _, u := range users {
			if um, _ := u.(map[string]any); um != nil {
				if k, ok := um["ssh_keys"].([]any); ok && len(k) > 0 {
					um["ssh_keys"] = []any{"[redacted]"}
				}
			}
		}
	}
	out, err := json.MarshalIndent(m, "", "  ")
	return out, err == nil
}

func tarGzDir(prefix string, dir string, excludeRe *strings.Replacer) ([]byte, error) {
	var buf bytes.Buffer
	gz := newGzipper(&buf)
	tw := tar.NewWriter(gz)
	werr := filepath.Walk(dir, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(dir, p)
		rel = excludeRe.Replace(rel)
		if strings.Contains(rel, "passwd") || strings.Contains(rel, "hmac") {
			return nil // never ship credentials in backups
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		if rel == "config.json" { // secrets live inside the config, not in their own file
			if red, ok := redactConfigJSON(data); ok {
				data = red
			} else {
				return nil // unparseable: export nothing rather than raw
			}
		}
		hdr := &tar.Header{Name: prefix + "/" + rel, Mode: 0o600, Size: int64(len(data)), ModTime: info.ModTime()}
		if err := tw.WriteHeader(hdr); err != nil {
			return nil
		}
		_, _ = tw.Write(data)
		return nil
	})
	// close writers BEFORE reading buf, or the archive is empty
	if err := tw.Close(); err != nil && werr == nil {
		werr = err
	}
	if err := gz.Close(); err != nil && werr == nil {
		werr = err
	}
	return buf.Bytes(), werr
}

func (s *Server) hBackupExport(w http.ResponseWriter, r *http.Request) {
	b, err := tarGzDir("ubunraid", paths.Etc(), strings.NewReplacer())
	if err != nil {
		writeErr(w, 500, "backup", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+fmt.Sprintf("ubunraid-backup-%s.tar.gz", time.Now().Format("20060102-1504"))+`"`)
	_, _ = w.Write(b)
}

func (s *Server) hBackupImport(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseMultipartForm(32 << 20)
	f, _, err := r.FormFile("file")
	if err != nil {
		f, _, err = r.FormFile("archive") // the SPA posts the part as 'archive'
	}
	if err != nil {
		writeErr(w, 400, "no_file", "multipart 'file' (or 'archive') required (tar.gz)")
		return
	}
	defer f.Close()
	// Stage outside the live tree, validate, only then swap: a bad archive
	// must never clobber a working config in place.
	stage := paths.Etc() + ".import"
	_ = os.RemoveAll(stage)
	if err := os.MkdirAll(stage, 0o700); err != nil {
		writeErr(w, 500, "import", err.Error())
		return
	}
	n, err := untarGzLimit(f, stage, 64<<20)
	if err != nil {
		os.RemoveAll(stage)
		writeErr(w, 400, "import", err.Error())
		return
	}
	if b, err := os.ReadFile(filepath.Join(stage, "config.json")); err == nil {
		var cand model.Config
		if err := json.Unmarshal(b, &cand); err != nil {
			os.RemoveAll(stage)
			writeErr(w, 400, "bad_config", "config.json: "+err.Error())
			return
		}
		cand.ApplyDefaults()
		if err := cand.Validate(); err != nil {
			os.RemoveAll(stage)
			writeErr(w, 400, "bad_config", err.Error())
			return
		}
	}
	live := paths.Etc()
	err = filepath.Walk(stage, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(stage, p)
		target := filepath.Join(live, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		return os.Rename(p, target)
	})
	os.RemoveAll(stage)
	if err != nil {
		writeErr(w, 500, "import", err.Error())
		return
	}
	if err := s.App.ReloadCfg(); err != nil {
		writeErr(w, 500, "reload", err.Error())
		return
	}
	_ = s.App.Mgr.ApplyExports(r.Context())
	s.App.AddNotification("warn", "system", fmt.Sprintf("Configuration imported (%d files)", n), "Arrays/shares updated; start arrays to apply.")
	writeJSON(w, 200, map[string]any{"ok": true, "files": n})
}

func (s *Server) hDiagnostics(w http.ResponseWriter, r *http.Request) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name, content string) {
		f, err := zw.Create(name)
		if err == nil {
			_, _ = f.Write([]byte(content))
		}
	}
	add("version.txt", s.App.Version+"\nkernel: "+s.App.SystemInfo().Kernel+"\n")
	add("state.json", mustJSON(s.App.Snapshot()))
	add("logs/ubunraid.log", strings.Join(s.App.Logs("", 2000), "\n"))
	if out, err := s.App.Exec.Run(r.Context(), "lsblk", "-Ja"); err == nil {
		add("lsblk.json", out)
	}
	if engine.HasBinary("ip") {
		if out, err := s.App.Exec.Run(r.Context(), "ip", "addr"); err == nil {
			add("ip-addr.txt", out)
		}
	}
	// config sans secrets
	etc, _ := filepath.Abs(paths.Etc())
	_ = filepath.Walk(etc, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(etc, p)
		if strings.Contains(rel, "passwd") || strings.Contains(rel, "hmac") {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		if rel == "config.json" { // same redaction as backup export
			if red, ok := redactConfigJSON(b); ok {
				b = red
			} else {
				b = []byte("{\"redacted\": \"config.json unparseable\"}")
			}
		}
		add("config/"+rel, string(b))
		return nil
	})
	_ = zw.Close()
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="ubunraid-diagnostics.zip"`)
	_, _ = w.Write(buf.Bytes())
}

func mustJSON(v any) string {
	b, _ := json.MarshalIndent(v, "", " ")
	return string(b)
}

// ---------- docker ----------

func (s *Server) hDockerSummary(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.App.Services()["docker"])
}

func (s *Server) hDockerContainers(w http.ResponseWriter, r *http.Request) {
	cs, err := s.App.DockerContainers()
	if err != nil {
		writeErr(w, 503, "not_installed", err.Error())
		return
	}
	writeJSON(w, 200, cs)
}

func (s *Server) hDockerAction(w http.ResponseWriter, r *http.Request) {
	id, action := r.PathValue("id"), r.PathValue("action")
	if !dockerIDRe.MatchString(id) {
		writeErr(w, 400, "bad_id", "invalid container id")
		return
	}
	var err error
	switch action {
	case "start", "stop", "restart":
		_, err = s.App.DockerPost("/containers/"+id+"/"+action+"?t=30", 60*time.Second)
	case "remove":
		_, err = s.App.DockerDo("DELETE", "/containers/"+id+"?force=true", nil, 60*time.Second)
	default:
		writeErr(w, 400, "bad_action", "start|stop|restart|remove")
		return
	}
	if err != nil {
		writeErr(w, 500, "docker", err.Error())
		return
	}
	s.App.Hub.Publish("state", map[string]any{"dirty": []string{"services"}})
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) hDockerLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tail := r.URL.Query().Get("tail")
	if tail == "" {
		tail = "200"
	}
	b, err := s.App.DockerGet("/containers/"+id+"/logs?stdout=1&stderr=1&tail="+tail, 10*time.Second)
	if err != nil {
		writeErr(w, 500, "docker", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"lines": demuxDockerLog(b)})
}

// demuxDockerLog strips the 8-byte docker stream headers when present.
func demuxDockerLog(b []byte) []string {
	out := []string{}
	clean := b
	if len(b) > 8 && (b[0] == 1 || b[0] == 2) && b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0 {
		var bb []byte
		i := 0
		for i+8 <= len(b) {
			n := int(b[i+4]) | int(b[i+5])<<8 | int(b[i+6])<<16 | int(b[i+7])<<24
			start, end := i+8, i+8+n
			if end > len(b) {
				start, end = i+8, len(b)
			}
			bb = append(bb, b[start:end]...)
			i = end
			_ = n
		}
		clean = bb
	}
	for _, l := range strings.Split(strings.TrimSpace(string(clean)), "\n") {
		if l != "" {
			out = append(out, l)
		}
	}
	return out
}

// cdromDisableSed comments out any deb line mentioning cdrom (covers both
// `cdrom:` URIs and `file:/cdrom` installer leftovers).
const cdromDisableSed = `s|^([[:space:]]*deb[^#].*cdrom.*)|# ubunraid-disabled: \1|`

// dockerInstallScript builds the in-unit install script (#9): it first
// disables any installer-cdrom apt sources — their Packages fetch is fatal to
// apt-get update once the install medium is unmounted — then installs Docker.
func dockerInstallScript() string {
	disableCdrom := `for f in /etc/apt/sources.list /etc/apt/sources.list.d/*; do [ -f "$f" ] && sed -i -E '` + cdromDisableSed + `' "$f"; done; ` +
		`rm -f /etc/apt/sources.list.d/cdrom*.list; `
	return "set -e; " + disableCdrom +
		"apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io && systemctl enable --now docker"
}

func (s *Server) hDockerInstall(w http.ResponseWriter, r *http.Request) {
	if paths.IsSandbox() {
		writeErr(w, 400, "sandbox", "package install disabled in sandbox")
		return
	}
	go func() {
		s.App.Hub.Publish("job", map[string]any{"id": "docker-install", "label": "Installing Docker", "pct": -1})
		// --wait makes systemd-run block until the unit finishes, so the
		// notification below reports the install's real outcome (#9), not
		// just that the job was launched. --collect cleans the unit up.
		err := s.App.Exec.SystemEffect(context.Background(), "systemd-run", "--unit=ubunraid-docker-install", "--wait", "--collect",
			"/bin/sh", "-c", dockerInstallScript())
		kind := "finished"
		if err != nil {
			kind = "error"
			s.App.AddNotification("error", "system", "Docker install failed", err.Error())
		} else {
			s.App.AddNotification("info", "system", "Docker installed and started", "")
		}
		s.App.Hub.Publish("job", map[string]any{"id": "docker-install", "kind": kind})
	}()
	writeJSON(w, 202, map[string]any{"ok": true})
}

// ---------- vm ----------

func (s *Server) hVMSummary(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"installed": engine.HasBinary("virsh"), "domains": []any{}}
	if engine.HasBinary("virsh") && !paths.IsSandbox() {
		if res, err := s.App.Exec.Run(r.Context(), "virsh", "list", "--all", "--name"); err == nil {
			var doms []string
			for _, l := range strings.Split(strings.TrimSpace(res), "\n") {
				if l != "" {
					doms = append(doms, l)
				}
			}
			sort.Strings(doms)
			out["domains"] = doms
		}
	}
	writeJSON(w, 200, out)
}

// hDockerApps implements GET /api/docker/apps (saved app configs, API.md).
// Configs live in <varlib>/apps.json; written by the Apps page create flow
// once container provisioning lands (POST stays 501 until then).
func (s *Server) hDockerApps(w http.ResponseWriter, r *http.Request) {
	if _, err := s.App.DockerGet("/version", 3*time.Second); err != nil {
		writeErr(w, 503, "not_installed", "docker is not available")
		return
	}
	apps := []map[string]any{}
	if b, err := os.ReadFile(paths.VarLib() + "/apps.json"); err == nil {
		_ = json.Unmarshal(b, &apps)
	}
	writeJSON(w, 200, apps)
}

var vmNameRe = regexp.MustCompile(`^[A-Za-z0-9_.\-]{1,64}$`)

// container ids go verbatim into the docker socket API path — keep them to
// the character set docker itself issues (no '?', '../', '%' tricks).
var dockerIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.\-]{0,127}$`)

// POSIX username rule for useradd (rejects leading '-', option smuggling).
var linuxUserRe = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

// jsonHas reports whether the JSON object carries a nested key path, so
// service toggles only act on payloads that actually mention them.
func jsonHas(raw []byte, path ...string) bool {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return false
	}
	for i, k := range path {
		v, ok := m[k]
		if !ok {
			return false
		}
		if i == len(path)-1 {
			return true
		}
		if json.Unmarshal(v, &m) != nil {
			return false
		}
	}
	return false
}

// netplan interface names: kernel-style only, never YAML structural chars.
var ifaceNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.\-]{0,15}$`)

// hVMDomains implements GET /api/vm/domains (API.md) via virsh.
func (s *Server) hVMDomains(w http.ResponseWriter, r *http.Request) {
	if !engine.HasBinary("virsh") {
		writeErr(w, 503, "not_installed", "libvirt is not installed")
		return
	}
	res, err := s.App.Exec.Run(r.Context(), "virsh", "-q", "list", "--all")
	if err != nil {
		writeErr(w, 503, "not_installed", "virsh failed: "+err.Error())
		return
	}
	domains := []map[string]any{}
	for _, line := range strings.Split(strings.TrimSpace(res), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		domains = append(domains, map[string]any{
			"name":    f[1],
			"state":   strings.Join(f[2:], " "),
			"running": f[0] != "-",
		})
	}
	writeJSON(w, 200, domains)
}

// hVMAction implements POST /api/vm/domains/{name}/{start|stop|shutdown}.
func (s *Server) hVMAction(w http.ResponseWriter, r *http.Request) {
	name, action := r.PathValue("name"), r.PathValue("action")
	if !vmNameRe.MatchString(name) {
		writeErr(w, 400, "bad_name", "invalid domain name")
		return
	}
	switch action {
	case "start", "stop", "shutdown", "reboot":
	default:
		writeErr(w, 400, "bad_action", "start|stop|shutdown|reboot")
		return
	}
	if !engine.HasBinary("virsh") {
		writeErr(w, 503, "not_installed", "libvirt is not installed")
		return
	}
	if _, err := s.App.Exec.Run(r.Context(), "virsh", action, name); err != nil {
		writeErr(w, 502, "virsh_failed", err.Error())
		return
	}
	s.App.Hub.Publish("state", map[string]any{"reason": "vm:" + action})
	writeJSON(w, 200, map[string]any{"ok": true})
}

// hVMInstall implements POST /api/vm/install (API.md): background apt job,
// same shape as hDockerInstall.
func (s *Server) hVMInstall(w http.ResponseWriter, r *http.Request) {
	if paths.IsSandbox() {
		writeErr(w, 400, "sandbox", "package install disabled in sandbox")
		return
	}
	go func() {
		s.App.Hub.Publish("job", map[string]any{"id": "vm-install", "label": "Installing libvirt", "pct": -1})
		script := "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libvirt-daemon-system qemu-utils && systemctl enable --now libvirtd"
		err := s.App.Exec.SystemEffect(context.Background(), "systemd-run", "--unit=ubunraid-vm-install", "/bin/sh", "-c", script)
		kind := "finished"
		if err != nil {
			kind = "error"
			s.App.AddNotification("error", "system", "libvirt install failed", err.Error())
		} else {
			s.App.AddNotification("info", "system", "libvirt install started (background job ubunraid-vm-install)", "")
		}
		s.App.Hub.Publish("job", map[string]any{"id": "vm-install", "kind": kind})
	}()
	writeJSON(w, 202, map[string]any{"ok": true})
}

var _ = path.Clean
