package engine

// FTP (vsftpd) config generation. Like the SMB path, the daemon OWNS the
// config file outright — a hand-edited /etc/vsftpd.conf is overwritten on the
// next apply, which is the documented contract (issue #18). The generator is
// pure so it is unit-testable without root.

import (
	"fmt"
	"strings"
)

type FTPSettings struct {
	Enabled   bool   `json:"enabled"`
	Port      int    `json:"port"`
	Anonymous bool   `json:"anonymous"`
	AnonWrite bool   `json:"anon_write"`
	Root      string `json:"root"`
}

// Normalized clamps garbage into safe operating bounds. Port must be valid;
// the root must be an absolute path — sessions land in the mergerfs share
// view by default so FTP never exposes raw disks.
func (s FTPSettings) Normalized() FTPSettings {
	if s.Port <= 0 || s.Port > 65535 {
		s.Port = 21
	}
	if s.Root == "" || !strings.HasPrefix(s.Root, "/") {
		s.Root = "/mnt/user"
	}
	if !s.Anonymous {
		s.AnonWrite = false
	}
	return s
}

func GenerateFTPConf(s FTPSettings) string {
	s = s.Normalized()
	var b strings.Builder
	b.WriteString("# ubunraid generated — do not edit (Settings → Services → FTP)\n")
	b.WriteString("listen=YES\n")
	b.WriteString("listen_ipv6=NO\n")
	b.WriteString("background=NO\n")
	fmt.Fprintf(&b, "port=%d\n", s.Port)
	// Bounded passive range so the box needs no firewall surprises.
	b.WriteString("pasv_enable=YES\npasv_min_port=46000\npasv_max_port=46100\n")
	if s.Anonymous {
		b.WriteString("anonymous_enable=YES\n")
		fmt.Fprintf(&b, "anon_root=%s\n", s.Root)
		if s.AnonWrite {
			b.WriteString("anon_upload_enable=YES\nanon_mkdir_write_enable=YES\n")
		} else {
			b.WriteString("anon_upload_enable=NO\nanon_mkdir_write_enable=NO\nanon_world_readable_only=YES\n")
		}
	} else {
		b.WriteString("anonymous_enable=NO\n")
	}
	// Web users (root + Samba users) double as FTP logins, same accounts.
	b.WriteString("local_enable=YES\n")
	b.WriteString("write_enable=YES\n")
	b.WriteString("local_umask=022\n")
	b.WriteString("secure_chroot_dir=/var/run/vsftpd/empty\n")
	b.WriteString("xferlog_enable=YES\n")
	b.WriteString("connect_from_port_20=YES\n")
	b.WriteString("fsync_enable=NO\n")
	return b.String()
}
