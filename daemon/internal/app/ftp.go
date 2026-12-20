package app

// FTP lifecycle (issue #18): the daemon owns /etc/vsftpd.conf and the
// vsftpd unit. Enabling from Settings writes the generated config and
// (re)starts the unit; disabling stops+disables it so the port closes.
// Sandbox mode records the systemctl calls without touching the host,
// exactly like the SMB/NFS paths.

import (
	"context"
	"fmt"
	"os"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

// ApplyFTP writes the vsftpd config (always, so the file reflects intent)
// and drives the unit. A missing binary is reported, never installed
// silently — installing packages is a Settings job in its own right (M2).
func (a *App) ApplyFTP(ctx context.Context, s engine.FTPSettings) error {
	s = s.Normalized()
	conf := engine.GenerateFTPConf(s)
	if err := os.WriteFile(paths.FTPConfFile(), []byte(conf), 0o600); err != nil {
		return fmt.Errorf("write %s: %w", paths.FTPConfFile(), err)
	}
	if !s.Enabled {
		_ = a.Exec.SystemEffect(ctx, "systemctl", "disable", "--now", "vsftpd")
		a.Log("system", "ftp: disabled")
		return nil
	}
	if !engine.HasBinary("vsftpd") && !paths.IsSandbox() {
		return fmt.Errorf("vsftpd is not installed — apt install vsftpd first (or let Ubunraid manage it in a later milestone)")
	}
	if err := a.Exec.SystemEffect(ctx, "systemctl", "enable", "vsftpd"); err != nil {
		return fmt.Errorf("enable vsftpd: %w", err)
	}
	if err := a.Exec.SystemEffect(ctx, "systemctl", "restart", "vsftpd"); err != nil {
		return fmt.Errorf("restart vsftpd: %w", err)
	}
	a.Log("system", fmt.Sprintf("ftp: enabled on port %d (anonymous=%v, write=%v, root=%s)", s.Port, s.Anonymous, s.AnonWrite, s.Root))
	return nil
}
