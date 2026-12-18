// Package api serves the JSON API, SSE stream, and embedded SPA.
package api

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/app"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/auth"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/webui"
)

type Server struct {
	App   *app.App
	mux   *http.ServeMux
	guard *loginGuard
}

func New(a *app.App) *Server {
	s := &Server{App: a, guard: newLoginGuard()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mwHeaders(gzipMw(s.mwAuth(s.mux))) }

// ---------- middleware ----------

// mwHeaders is defense-in-depth for an admin UI served over plain HTTP on a
// LAN: with 60+ innerHTML templates in the SPA, a single missed esc() (device
// serials are attacker-pluggable) must not be able to load remote code or
// frame-click the admin. API payloads are auth-bound and must never be
// cached by any shared/browser cache.
func (s *Server) mwHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data:; connect-src 'self'; font-src 'self'; "+
				"object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) mwAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if !strings.HasPrefix(p, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		switch p {
		case "/api/status":
			next.ServeHTTP(w, r)
			return
		case "/api/login":
			next.ServeHTTP(w, r)
			return
		case "/api/password":
			// public only for first-run setup
			if !s.App.Auth.IsSet() {
				next.ServeHTTP(w, r)
				return
			}
		}
		set := s.App.Auth.IsSet()
		insecure := !set && s.App.Cfg().Web.AllowUnprotected
		if !set {
			if insecure {
				next.ServeHTTP(w, r)
				return
			}
			writeErr(w, http.StatusForbidden, "password_setup_required", "set the admin password first")
			return
		}
		tok := auth.SessionFromRequest(r)
		if user, ok := s.App.Auth.ValidUser(tok); ok && user == "root" {
			next.ServeHTTP(w, r)
			return
		}
		writeErr(w, http.StatusUnauthorized, "unauthorized", "login required")
	})
}

func gzipMw(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") ||
			strings.HasPrefix(r.URL.Path, "/api/events") {
			next.ServeHTTP(w, r)
			return
		}
		gz := gzip.NewWriter(w)
		defer gz.Close()
		w.Header().Set("Content-Encoding", "gzip")
		next.ServeHTTP(&gzipWriter{ResponseWriter: w, gz: gz}, r)
	})
}

type gzipWriter struct {
	http.ResponseWriter
	gz *gzip.Writer
}

func (g *gzipWriter) Write(b []byte) (int, error) { return g.gz.Write(b) }
func (g *gzipWriter) Flush() {
	_ = g.gz.Flush()
	if f, ok := g.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// ---------- bootstrap endpoints ----------

func (s *Server) routes() {
	m := http.NewServeMux()
	s.mux = m

	m.HandleFunc("GET /api/status", s.hStatus)
	m.HandleFunc("POST /api/login", s.hLogin)
	m.HandleFunc("POST /api/logout", s.hLogout)
	m.HandleFunc("GET /api/me", s.hMe)
	m.HandleFunc("POST /api/password", s.hPassword)

	m.HandleFunc("GET /api/state", s.hState)
	m.HandleFunc("GET /api/events", s.hEvents)
	m.HandleFunc("GET /api/devices", s.hDevices)

	m.HandleFunc("POST /api/arrays", s.hArrayCreate)
	m.HandleFunc("PATCH /api/arrays/{name}", s.hArrayPatch)
	m.HandleFunc("DELETE /api/arrays/{name}", s.hArrayDelete)
	m.HandleFunc("POST /api/arrays/{name}/start", s.hArrayStart)
	m.HandleFunc("POST /api/arrays/{name}/stop", s.hArrayStop)
	m.HandleFunc("POST /api/arrays/{name}/parity", s.hParity)
	m.HandleFunc("POST /api/arrays/{name}/parity/cancel", s.hParityCancel)
	m.HandleFunc("POST /api/arrays/{name}/rebuild", s.hRebuild)
	m.HandleFunc("POST /api/arrays/{name}/cache/replace", s.hCacheReplace)
	m.HandleFunc("POST /api/arrays/{name}/mover/run", s.hMoverRun)

	m.HandleFunc("GET /api/shares", s.hShares)
	m.HandleFunc("POST /api/shares", s.hShareCreate)
	m.HandleFunc("PATCH /api/shares/{array}/{name}", s.hSharePatch)
	m.HandleFunc("DELETE /api/shares/{array}/{name}", s.hShareDelete)

	m.HandleFunc("POST /api/disks/identify", s.hIdentify)
	m.HandleFunc("POST /api/disks/spindown", s.hSpindown)
	m.HandleFunc("POST /api/disks/smart", s.hSmartTest)

	m.HandleFunc("GET /api/settings/{section}", s.hSettingsGet)
	m.HandleFunc("PUT /api/settings/{section}", s.hSettingsPut)
	m.HandleFunc("POST /api/users/{name}/password", s.hUserPassword)

	m.HandleFunc("GET /api/system", s.hSystemProcs)
	m.HandleFunc("GET /api/sysinfo", s.hSysinfo)
	m.HandleFunc("GET /api/logs/{name}", s.hLogs)
	m.HandleFunc("POST /api/system/{action}", s.hPower)
	m.HandleFunc("POST /api/notifications/ack", s.hAckNotif)
	m.HandleFunc("GET /api/backup/export", s.hBackupExport)
	// API.md documents the export as POST (the SPA downloads via POST form);
	// keep GET for browsers/curl too
	m.HandleFunc("POST /api/backup/export", s.hBackupExport)
	m.HandleFunc("POST /api/backup/import", s.hBackupImport)
	m.HandleFunc("GET /api/diagnostics", s.hDiagnostics)

	m.HandleFunc("GET /api/docker/summary", s.hDockerSummary)
	m.HandleFunc("GET /api/docker/containers", s.hDockerContainers)
	m.HandleFunc("POST /api/docker/containers/{id}/{action}", s.hDockerAction)
	m.HandleFunc("GET /api/docker/containers/{id}/logs", s.hDockerLogs)
	m.HandleFunc("POST /api/docker/install", s.hDockerInstall)
	m.HandleFunc("GET /api/docker/apps", s.hDockerApps)

	m.HandleFunc("GET /api/vm/summary", s.hVMSummary)
	m.HandleFunc("GET /api/vm/domains", s.hVMDomains)
	m.HandleFunc("POST /api/vm/domains/{name}/{action}", s.hVMAction)
	m.HandleFunc("POST /api/vm/install", s.hVMInstall)

	// static SPA
	sub := webui.FS()
	m.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		// Unknown /api/* must never fall back to HTML — clients parse JSON.
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			writeErr(w, 404, "not_found", "no such endpoint")
			return
		}
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p == "" || strings.Contains(p, "..") {
			p = "index.html"
		}
		data, err := fs.ReadFile(sub, p)
		if err != nil {
			if data2, err2 := fs.ReadFile(sub, p+"/index.html"); err2 == nil {
				data, p = data2, p+"/index.html"
			} else {
				data, err = fs.ReadFile(sub, "index.html")
				if err != nil {
					http.Error(w, "ui not embedded", 500)
					return
				}
				p = "index.html"
			}
		}
		if strings.HasSuffix(p, ".html") {
			w.Header().Set("Cache-Control", "no-cache")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=300")
		}
		if ct := mimeByExt(p); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		_, _ = w.Write(data)
	})
}

func mimeByExt(p string) string {
	switch {
	case strings.HasSuffix(p, ".html"):
		return "text/html; charset=utf-8"
	case strings.HasSuffix(p, ".js"):
		return "text/javascript; charset=utf-8"
	case strings.HasSuffix(p, ".css"):
		return "text/css; charset=utf-8"
	case strings.HasSuffix(p, ".json"):
		return "application/json"
	case strings.HasSuffix(p, ".svg"):
		return "image/svg+xml"
	case strings.HasSuffix(p, ".woff"):
		return "font/woff"
	case strings.HasSuffix(p, ".woff2"):
		return "font/woff2"
	case strings.HasSuffix(p, ".png"):
		return "image/png"
	}
	return ""
}

// ---------- bootstrap handlers ----------

func (s *Server) hStatus(w http.ResponseWriter, r *http.Request) {
	set := s.App.Auth.IsSet()
	writeJSON(w, 200, map[string]any{
		"need_password": !set,
		"insecure":      !set && s.App.Cfg().Web.AllowUnprotected,
		"authenticated": s.authed(r),
		"version":       s.App.Version,
	})
}

func (s *Server) authed(r *http.Request) bool {
	if !s.App.Auth.IsSet() {
		return s.App.Cfg().Web.AllowUnprotected
	}
	u, ok := s.App.Auth.ValidUser(auth.SessionFromRequest(r))
	return ok && u == "root"
}

func (s *Server) hLogin(w http.ResponseWriter, r *http.Request) {
	if !s.App.Auth.IsSet() {
		writeErr(w, 403, "password_setup_required", "no password configured")
		return
	}
	ip := loginIP(r)
	release, wait := s.guard.acquire(ip)
	if release == nil {
		secs := int(wait.Seconds()) + 1
		w.Header().Set("Retry-After", fmt.Sprint(secs))
		writeErr(w, http.StatusTooManyRequests, "try_later",
			fmt.Sprintf("too many login attempts; retry in %ds", secs))
		return
	}
	var body struct {
		User     string `json:"user"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		release()
		writeErr(w, 400, "bad_json", err.Error())
		return
	}
	if !s.App.Auth.Check(orRoot(body.User), body.Password) {
		s.guard.failure(ip)
		release()
		time.Sleep(600 * time.Millisecond) // slow down brute force
		writeErr(w, 401, "bad_credentials", "invalid credentials")
		return
	}
	s.guard.success(ip)
	release()
	s.setSession(w)
	writeJSON(w, 200, map[string]any{"ok": true})
}

func orRoot(u string) string {
	if u == "" {
		return "root"
	}
	return u
}

func (s *Server) setSession(w http.ResponseWriter) {
	// Persistent 10-year cookie (issue #19): no login/session timeout for
	// normal use. The TOKEN itself carries no expiry either; the real
	// invalidation events are logout (cookie cleared below), credential
	// rotation (signing key changes), and machine-secret loss.
	http.SetCookie(w, &http.Cookie{
		Name: auth.CookieName, Value: s.App.Auth.IssueToken("root"),
		Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode,
		MaxAge: 10 * 365 * 24 * 3600,
	})
}

func (s *Server) hLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: auth.CookieName, Value: "", Path: "/", MaxAge: -1})
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) hMe(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"user": "root", "role": "admin"})
}

func (s *Server) hPassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Password         string `json:"password"`
		CurrentPassword  string `json:"current_password"`
		AllowUnprotected bool   `json:"allow_unprotected"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, 400, "bad_json", err.Error())
		return
	}
	// Once a credential exists, changing it must prove knowledge of it: a
	// hijacked-but-authenticated browser session (XSS, leftover tab) must not
	// be able to lock the owner out by taking over the account.
	if s.App.Auth.IsSet() && !s.App.Auth.Check("root", body.CurrentPassword) {
		writeErr(w, 403, "current_password_required", "current password is incorrect")
		return
	}
	if body.Password == "" && !body.AllowUnprotected {
		writeErr(w, 400, "weak_password", "password must not be empty")
		return
	}
	firstRun := !s.App.Auth.IsSet()
	if body.Password != "" {
		if len(body.Password) < 6 {
			writeErr(w, 400, "weak_password", "at least 6 characters")
			return
		}
		if err := s.App.Auth.SetPassword(body.Password); err != nil {
			writeErr(w, 500, "io", err.Error())
			return
		}
	}
	if body.AllowUnprotected {
		_ = s.App.UpdateCfg(func(c *model.Config) error { c.Web.AllowUnprotected = true; return nil })
	}
	s.setSession(w)
	s.App.AddNotification("info", "system", "Admin password configured", "")
	writeJSON(w, 200, map[string]any{"ok": true, "first_run": firstRun})
}

// ---------- state / SSE ----------

func (s *Server) hState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.App.Snapshot())
}

func (s *Server) hEvents(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)

	sub := s.App.Hub.Subscribe()
	defer s.App.Hub.Unsubscribe(sub)

	send := func(topic string, payload any) error {
		b, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		_, err = io.WriteString(w, "event: "+topic+"\ndata: "+string(b)+"\n\n")
		if err == nil {
			fl.Flush()
		}
		return err
	}

	if err := send("hello", map[string]any{"server_time": time.Now()}); err != nil {
		return
	}
	if err := send("state", s.App.Snapshot()); err != nil {
		return
	}

	lastState := time.Now()
	pendingState := false
	var trail <-chan time.Time
	for {
		select {
		case <-r.Context().Done():
			return
		case <-trail:
			// trailing edge of the coalescer: the DROPPED event was possibly
			// the last change, so emit one final snapshot instead of leaving
			// the client stale until the next unrelated event.
			trail = nil
			pendingState = false
			if err := send("state", s.App.Snapshot()); err != nil {
				return
			}
			lastState = time.Now()
		case ev, ok := <-sub.Ch:
			if !ok {
				return
			}
			switch ev.Topic {
			case "state":
				if time.Since(lastState) < 1500*time.Millisecond {
					if !pendingState {
						pendingState = true
						trail = time.After(1600 * time.Millisecond)
					}
					continue // coalesced; trailing timer guarantees delivery
				}
				lastState = time.Now()
				if err := send("state", s.App.Snapshot()); err != nil {
					return
				}
			case "parity", "op", "notify", "disk", "job":
				if err := send(ev.Topic, ev.Payload); err != nil {
					return
				}
				if ev.Topic == "op" || ev.Topic == "notify" {
					// piggyback fresh state shortly after structural changes
					if err := send("state", s.App.Snapshot()); err != nil {
						return
					}
					lastState = time.Now()
				}
			}
		case <-time.After(25 * time.Second):
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			fl.Flush()
		}
	}
}
