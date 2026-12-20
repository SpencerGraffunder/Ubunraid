package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/app"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
)

func sandboxTermServer(t *testing.T) *httptest.Server {
	t.Helper()
	a, err := app.New(t.TempDir(), "test")
	if err != nil {
		t.Fatalf("app.New: %v", err)
	}
	// Same posture as first-boot "run unprotected": the WS tests dial
	// without a login round-trip; mwAuth still gates everything else.
	if err := a.UpdateCfg(func(c *model.Config) error {
		c.Web.AllowUnprotected = true
		return nil
	}); err != nil {
		t.Fatalf("unprotected: %v", err)
	}
	ts := httptest.NewServer(New(a).Handler())
	t.Cleanup(ts.Close)
	return ts
}

func TestTerminalWSEchoAndResize(t *testing.T) {
	ts := sandboxTermServer(t)
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws"
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v (status %v)", err, resp)
	}
	defer conn.Close()

	if err := conn.WriteMessage(websocket.BinaryMessage, []byte("echo UBUNRAID_$((40+2))_OK\r")); err != nil {
		t.Fatalf("write: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var got strings.Builder
	for !strings.Contains(got.String(), "UBUNRAID_42_OK") {
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("waiting for echo got %q err %v", got.String(), err)
		}
		got.Write(data)
	}

	// resize control frames must be accepted without dropping the session
	if err := conn.WriteMessage(websocket.TextMessage, []byte(`{"t":"resize","cols":100,"rows":30}`)); err != nil {
		t.Fatalf("resize write: %v", err)
	}
	if err := conn.WriteMessage(websocket.BinaryMessage, []byte("echo AFTER_RESIZE\r")); err != nil {
		t.Fatalf("post-resize write: %v", err)
	}
	for !strings.Contains(got.String(), "AFTER_RESIZE") {
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("post-resize read: %v", err)
		}
		got.Write(data)
	}
}

func TestTerminalWSRejectsForeignOrigin(t *testing.T) {
	ts := sandboxTermServer(t)
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws"
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL,
		http.Header{"Origin": []string{"http://evil.example"}})
	if err == nil {
		conn.Close()
		t.Fatal("foreign Origin was accepted")
	}
	if resp == nil || resp.StatusCode != 403 {
		t.Fatalf("expected 403 for foreign Origin, got %v", resp)
	}
}

func TestTerminalWSUpgradesThroughGzip(t *testing.T) {
	// Browsers send Accept-Encoding: gzip even on WS upgrades; the gzip
	// middleware must not wrap (and thereby hijack-proof) the writer.
	ts := sandboxTermServer(t)
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws"
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL,
		http.Header{"Accept-Encoding": []string{"gzip"}})
	if err != nil {
		t.Fatalf("gzip'd upgrade refused: %v (status %v)", err, resp)
	}
	defer conn.Close()
	if err := conn.WriteMessage(websocket.BinaryMessage, []byte("echo GZIP_UPGRADE_OK\r")); err != nil {
		t.Fatalf("write: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var got strings.Builder
	for !strings.Contains(got.String(), "GZIP_UPGRADE_OK") {
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v (%q)", err, got.String())
		}
		got.Write(data)
	}
}

func TestTerminalWSRequiresAuthByDefault(t *testing.T) {
	a, err := app.New(t.TempDir(), "test")
	if err != nil {
		t.Fatalf("app.New: %v", err)
	}
	ts := httptest.NewServer(New(a).Handler())
	defer ts.Close()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws"
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil || resp == nil || resp.StatusCode != 403 {
		t.Fatalf("expected 403 password_setup_required without auth, got %v (%v)", resp, err)
	}
}
