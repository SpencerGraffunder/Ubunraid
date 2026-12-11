package engine

// Export generation: SMB share stanzas + NFS exports, rebuilt from the
// share table and pushed to the services (recorded no-op in sandbox).

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/model"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

func (m *Manager) ApplyExports(ctx context.Context) error {
	var smb strings.Builder
	smb.WriteString("# ubunraid generated — do not edit\n")
	var nfs strings.Builder
	nfs.WriteString("# ubunraid generated — do not edit\n")

	shares := m.SharesCfg()
	for _, s := range shares {
		if s.Export == "disabled" {
			continue
		}
		rt := m.RT(s.Array)
		if rt.state() != "started" {
			continue
		}
		path := paths.ArrayPool(s.Array) + "/" + s.Name
		if st, err := os.Stat(path); err != nil || !st.IsDir() {
			continue
		}
		smb.WriteString(smbStanza(s))
		if s.Security != "private" {
			// /etc/exports separates fields on whitespace: a share name
			// with a space (legal in the share regex) must be octal-escaped
			// or the export line silently targets the wrong path.
			nfs.WriteString(fmt.Sprintf("%s *(rw,sync,no_subtree_check,root_squash)\n", nfsEscape(path)))
		}
	}

	if err := os.MkdirAll(paths.Etc(), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(paths.SMBSharesFile(), []byte(smb.String()), 0o644); err != nil {
		return err
	}
	if HasBinary("exportfs") || !paths.IsSandbox() {
		if err := os.MkdirAll("/etc/exports.d", 0o755); err == nil {
			target := paths.NFSExportsFile()
			if !paths.IsSandbox() {
				target = "/etc/exports.d/ubunraid.exports"
			}
			_ = os.WriteFile(target, []byte(nfs.String()), 0o644)
		}
	}

	if HasBinary("smbcontrol") {
		_ = m.ensureSMBInclude()
		_ = m.Exec.SystemEffect(ctx, "smbcontrol", "all", "reload-config")
	}
	if HasBinary("exportfs") {
		_ = m.Exec.SystemEffect(ctx, "exportfs", "-ra")
	}
	return nil
}

func nfsEscape(p string) string {
	// man exports: whitespace and backslash in path names must be octal-
	// escaped; backslash itself first so the escapes are not re-escaped.
	p = strings.ReplaceAll(p, `\`, `\134`)
	p = strings.ReplaceAll(p, " ", `\040`)
	p = strings.ReplaceAll(p, "\t", `\011`)
	return strings.ReplaceAll(p, "\n", `\012`)
}

func smbStanza(s *model.Share) string {
	var b strings.Builder
	fmt.Fprintf(&b, "[%s]\n", s.Name)
	fmt.Fprintf(&b, "   path = %s\n", paths.ArrayPool(s.Array)+"/"+s.Name)
	b.WriteString("   browseable = yes\n   read only = no\n   create mask = 0664\n   directory mask = 0775\n   force user = root\n   case sensitive = no\n")
	switch s.Security {
	case "secure":
		b.WriteString("   guest ok = no\n   valid users = @ubunraid_shares\n")
	case "private":
		b.WriteString("   guest ok = no\n   browseable = no\n   valid users = root\n")
	default: // public
		b.WriteString("   guest ok = yes\n   force directory mode = 0775\n")
	}
	if s.Comments != "" {
		fmt.Fprintf(&b, "   comment = %s\n", sanitizeSMB(s.Comments))
	}
	b.WriteString("\n")
	return b.String()
}

func sanitizeSMB(s string) string {
	return strings.NewReplacer("\n", " ", "\r", "", "[", "(", "]", ")").Replace(s)
}

// ensureSMBInclude appends the include marker to smb.conf once (real mode).
func (m *Manager) ensureSMBInclude() error {
	if paths.IsSandbox() {
		return nil
	}
	const conf = "/etc/samba/smb.conf"
	b, err := os.ReadFile(conf)
	if err != nil {
		return err
	}
	marker := "include = /etc/ubunraid/smb-shares.conf"
	if strings.Contains(string(b), marker) {
		return nil
	}
	f, err := os.OpenFile(conf, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.WriteString("\n" + marker + "\n")
	return err
}
