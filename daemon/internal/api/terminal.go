package api

// WebSocket PTY terminal (issue #16). The route rides the normal /api/
// middleware chain, so the session cookie gates the upgrade exactly like
// every other endpoint; cross-origin upgrades are refused so a foreign page
// cannot ride a logged-in browser's cookie into a root shell. The PTY lives
// only while the socket is alive (plus an idle timeout) and is torn down —
// with its shell — when the socket drops.

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"time"

	"github.com/creack/pty"
	"github.com/gorilla/websocket"
)

const (
	termIdleTimeout = 15 * time.Minute
	termWriteWait   = 5 * time.Second
	termMaxCols     = 1000
	termMaxRows     = 1000
)

var termUpgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin: func(r *http.Request) bool {
		o := r.Header.Get("Origin")
		if o == "" {
			return true // non-browser client; cookie auth already gated the route
		}
		u, err := url.Parse(o)
		return err == nil && u.Host == r.Host
	},
}

type termResize struct {
	T    string `json:"t"`
	Cols uint16 `json:"cols"`
	Rows uint16 `json:"rows"`
}

func (s *Server) hTerminalWS(w http.ResponseWriter, r *http.Request) {
	conn, err := termUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return // Upgrade wrote the failure already
	}
	defer conn.Close()

	shell := "/bin/bash"
	if _, err := os.Stat(shell); err != nil {
		shell = "/bin/sh"
	}
	cmd := exec.Command(shell)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	ptmx, err := pty.Start(cmd)
	if err != nil {
		_ = conn.WriteControl(websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.CloseInternalServerErr, "pty: "+err.Error()),
			time.Now().Add(termWriteWait))
		return
	}
	s.App.Log("system", "terminal: shell started")
	defer func() {
		_ = ptmx.Close()
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
		conn.Close()
		s.App.Log("system", "terminal: shell exited")
	}()

	// Idle timeout: a forgotten tab costs nothing after 15 quiet minutes.
	idle := time.AfterFunc(termIdleTimeout, func() { _ = conn.Close() })
	defer idle.Stop()

	// pty → websocket
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 32*1024)
		for {
			n, rerr := ptmx.Read(buf)
			if n > 0 && conn.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
				return
			}
			if rerr != nil {
				return
			}
		}
	}()

	// websocket → pty (+ JSON resize control frames)
	for {
		mt, data, rerr := conn.ReadMessage()
		if rerr != nil {
			break
		}
		idle.Reset(termIdleTimeout)
		if mt == websocket.TextMessage {
			var m termResize
			if json.Unmarshal(data, &m) == nil && m.T == "resize" &&
				m.Cols > 0 && m.Cols <= termMaxCols && m.Rows > 0 && m.Rows <= termMaxRows {
				_ = pty.Setsize(ptmx, &pty.Winsize{Rows: m.Rows, Cols: m.Cols})
			}
			continue
		}
		if _, werr := ptmx.Write(data); werr != nil {
			break
		}
	}
}
