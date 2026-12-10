// Package engine performs the real work: mounts, formats, snapraid, mergerfs,
// exports. SystemEffect commands (systemctl, ssh, netplan, samba reload) are
// recorded no-ops in sandbox mode so the E2E test can drive everything else
// for real without touching the host.
package engine

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"sync"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

type Exec struct {
	mu       sync.Mutex
	recorded []string // sandbox log of skipped system effects
}

func (e *Exec) Sandbox() bool { return paths.IsSandbox() }

// Run executes a command for real and returns combined output.
func (e *Exec) Run(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	out := buf.String()
	if err != nil {
		return out, fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, tail(out, 400))
	}
	return out, nil
}

// RunWithStdin runs a command feeding stdin lines (e.g. smbpasswd -s).
func (e *Exec) RunWithStdin(ctx context.Context, name string, args []string, stdin string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdin = strings.NewReader(stdin)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	out := buf.String()
	if err != nil {
		return out, fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, tail(out, 300))
	}
	return out, nil
}

// SystemEffect runs host-level service commands; recorded and skipped under
// sandbox. Returns nil when skipped.
func (e *Exec) SystemEffect(ctx context.Context, name string, args ...string) error {
	if e.Sandbox() {
		e.mu.Lock()
		e.recorded = append(e.recorded, name+" "+strings.Join(args, " "))
		e.mu.Unlock()
		return nil
	}
	_, err := e.Run(ctx, name, args...)
	return err
}

func (e *Exec) Recorded() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]string{}, e.recorded...)
}

// HasBinary reports whether an executable exists in PATH.
func HasBinary(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

func tail(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}
