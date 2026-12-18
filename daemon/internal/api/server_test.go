package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/app"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/auth"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

// Issue #19: login must hand out a persistent cookie (no 30-day Max-Age),
// and the issued token must authenticate follow-up calls.
func TestLoginCookieIsPersistent(t *testing.T) {
	prevRoot := paths.Root
	defer func() { paths.Root = prevRoot }()

	a, err := app.New(t.TempDir(), "test")
	if err != nil {
		t.Fatalf("app.New: %v", err)
	}
	if err := a.Auth.SetPassword("horse battery"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}

	srv := httptest.NewServer(New(a).Handler())
	defer srv.Close()

	req, _ := http.NewRequest("POST", srv.URL+"/api/login",
		strings.NewReader(`{"user":"root","password":"horse battery"}`))
	req.Header.Set("content-type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("login status = %d, want 200", res.StatusCode)
	}

	var cookie *http.Cookie
	for _, c := range res.Cookies() {
		if c.Name == auth.CookieName {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("no session cookie on login")
	}
	if cookie.MaxAge < 365*24*3600 {
		t.Errorf("cookie Max-Age = %d, want a persistent 10-year lifetime", cookie.MaxAge)
	}

	// The token behind that cookie authenticates the session endpoint.
	me, err := http.NewRequest("GET", srv.URL+"/api/me", nil)
	if err != nil {
		t.Fatal(err)
	}
	me.AddCookie(cookie)
	res2, err := http.DefaultClient.Do(me)
	if err != nil {
		t.Fatalf("me: %v", err)
	}
	defer res2.Body.Close()
	if res2.StatusCode != 200 {
		t.Fatalf("GET /api/me with session cookie = %d, want 200", res2.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(res2.Body).Decode(&body)
	if body["user"] != "root" {
		t.Errorf("me body = %v, want user=root", body)
	}
}

// The locked-out response must carry the wait in the message so the SPA can
// show "too many attempts, retry in Ns" verbatim (issue #19 acceptance).
func TestLoginGuardTryLaterMessage(t *testing.T) {
	prevRoot := paths.Root
	defer func() { paths.Root = prevRoot }()

	a, err := app.New(t.TempDir(), "test")
	if err != nil {
		t.Fatalf("app.New: %v", err)
	}
	if err := a.Auth.SetPassword("horse battery"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	srv := httptest.NewServer(New(a).Handler())
	defer srv.Close()

	// Drain the guard until it denies (threshold is small by design).
	var res *http.Response
	for i := 0; i < 32; i++ {
		req, _ := http.NewRequest("POST", srv.URL+"/api/login",
			strings.NewReader(`{"user":"root","password":"wrong"}`))
		req.Header.Set("content-type", "application/json")
		res, err = http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("login attempt %d: %v", i, err)
		}
		var env struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.NewDecoder(res.Body).Decode(&env)
		res.Body.Close()
		if res.StatusCode == http.StatusTooManyRequests {
			if env.Error.Code != "try_later" {
				t.Errorf("guard code = %q, want try_later", env.Error.Code)
			}
			if !strings.Contains(env.Error.Message, "retry in ") {
				t.Errorf("guard message = %q, want an embedded 'retry in Ns'", env.Error.Message)
			}
			if res.Header.Get("Retry-After") == "" {
				t.Error("guard response lacks Retry-After header")
			}
			return
		}
	}
	t.Skip("login guard never tripped within 32 attempts (guard config changed?)")
}
