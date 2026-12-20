// Package paths centralizes every filesystem location the daemon touches.
// A single sandbox prefix (--root / UBUNRAID_ROOT) redirects ALL of them,
// which is what makes the loopback-disk E2E test safe to run on any host.
package paths

import (
	"os"
	"path/filepath"
	"strings"
)

var Root = "/"

// Init sets the sandbox root. Must be called once at startup.
func Init(root string) error {
	if root == "" {
		root = os.Getenv("UBUNRAID_ROOT")
	}
	if root == "" {
		Root = "/"
		return nil
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return err
	}
	Root = strings.TrimRight(abs, "/")
	for _, d := range []string{Etc(), VarLib(), Run(), MountsBase(), SharesCacheDir()} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return err
		}
	}
	return nil
}

func P(parts ...string) string {
	if Root == "/" {
		return filepath.Join("/", filepath.Join(parts...))
	}
	return filepath.Join(append([]string{Root}, parts...)...)
}

func Etc() string               { return P("etc/ubunraid") }
func VarLib() string            { return P("var/lib/ubunraid") }
func Run() string               { return P("run/ubunraid") }
func ConfigFile() string        { return filepath.Join(Etc(), "config.json") }
func PasswordFile() string      { return filepath.Join(Etc(), "passwd") }
func InstallTargetFile() string { return filepath.Join(Etc(), "install-target.json") }

func SnapraidDir() string          { return filepath.Join(Etc(), "snapraid") }
func SnapraidConf(a string) string { return filepath.Join(SnapraidDir(), a+".conf") }
func ContentDir() string           { return filepath.Join(VarLib(), "snapraid") }
func HistoryFile() string          { return filepath.Join(VarLib(), "history.json") }
func NotifyFile() string           { return filepath.Join(VarLib(), "notifications.json") }
func BootCacheBase() string        { return filepath.Join(VarLib(), "bootcache") }

// MembersBase is the hidden namespace where array member disks mount.
func MembersBase() string               { return P("mnt/.ubunraid") }
func ArrayMembers(a string) string      { return filepath.Join(MembersBase(), a) }
func MemberMount(a, slot string) string { return filepath.Join(ArrayMembers(a), slot) }
func ArrayPool(a string) string         { return P("mnt/" + a) }
func CacheDir(a string) string          { return filepath.Join(BootCacheBase(), a) }

func MountsBase() string     { return P("mnt") }
func SharesCacheDir() string { return filepath.Join(Run(), "sharesize") }

func SMBSharesFile() string    { return filepath.Join(Etc(), "smb-shares.conf") }

// FTPConfFile: the daemon owns vsftpd's config outright (issue #18) —
// Settings → FTP regenerates this file, hand edits are expected to vanish.
func FTPConfFile() string { return P("etc/vsftpd.conf") }
func NFSExportsFile() string   { return P("etc/exports.d/ubunraid.exports") }
func SMBIncludeMarker() string { return "include = " + SMBSharesFile() }

// IsSandbox reports whether the daemon runs with a redirect prefix.
// System-level side effects (systemctl reload, ssh, netplan, samba writes
// to /etc/samba, fstab) become recorded no-ops in sandbox mode.
func IsSandbox() bool { return Root != "/" }
