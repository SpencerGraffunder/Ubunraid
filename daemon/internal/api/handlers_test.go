package api

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestDockerInstallScriptShape(t *testing.T) {
	s := dockerInstallScript()
	for _, want := range []string{
		"set -e;",                        // unit must exit non-zero so --wait reports failure (#9)
		cdromDisableSed,                  // cdrom deb lines disabled before update
		"rm -f /etc/apt/sources.list.d/cdrom*.list",
		"apt-get update -qq",
		"docker.io",
		"systemctl enable --now docker",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("install script missing %q\nscript: %s", want, s)
		}
	}
}

// The disable step must comment out cdrom sources (both URI shapes) and leave
// network sources untouched — run the exact sed the script embeds.
func TestCdromDisableSedBehavior(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "sources.list")
	in := "deb cdrom:[Ubunraid 0.1]/ stable main\n" +
		"deb http://archive.ubuntu.com/ubuntu stable main\n" +
		"deb [trusted=yes] file:/cdrom stable main\n" +
		"# deb cdrom:[already commented]/ stable main\n"
	if err := os.WriteFile(f, []byte(in), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("sh", "-c", `sed -i -E '`+cdromDisableSed+`' `+f)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("sed failed: %v %s", err, out)
	}
	got, _ := os.ReadFile(f)
	lines := strings.Split(strings.TrimSpace(string(got)), "\n")
	if len(lines) != 4 {
		t.Fatalf("line count changed: %q", got)
	}
	if !strings.HasPrefix(lines[0], "# ubunraid-disabled: ") {
		t.Errorf("cdrom: URI line not disabled: %q", lines[0])
	}
	if strings.HasPrefix(lines[1], "#") {
		t.Errorf("network source wrongly disabled: %q", lines[1])
	}
	if !strings.HasPrefix(lines[2], "# ubunraid-disabled: ") {
		t.Errorf("file:/cdrom line not disabled: %q", lines[2])
	}
	if strings.HasPrefix(lines[3], "# ubunraid-disabled: #") {
		t.Errorf("already-commented line double-disabled: %q", lines[3])
	}
}
