package engine

import (
	"strings"
	"testing"
)

func TestGenerateFTPConfSafeDefaults(t *testing.T) {
	conf := GenerateFTPConf(FTPSettings{})
	for _, want := range []string{
		"# ubunraid generated", "listen=YES", "anonymous_enable=NO",
		"local_enable=YES", "port=21", "pasv_min_port=46000",
	} {
		if !strings.Contains(conf, want) {
			t.Errorf("conf missing %q\n%s", want, conf)
		}
	}
	if strings.Contains(conf, "anon_upload_enable=YES") {
		t.Error("default conf must not open anonymous uploads")
	}
}

func TestGenerateFTPConfAnonymousModes(t *testing.T) {
	ro := GenerateFTPConf(FTPSettings{Anonymous: true})
	if !strings.Contains(ro, "anonymous_enable=YES") || !strings.Contains(ro, "anon_root=/mnt/user") {
		t.Errorf("anonymous conf wrong:\n%s", ro)
	}
	if !strings.Contains(ro, "anon_upload_enable=NO") || !strings.Contains(ro, "anon_world_readable_only=YES") {
		t.Error("anonymous read-only mode must deny uploads and world-reading")
	}
	rw := GenerateFTPConf(FTPSettings{Anonymous: true, AnonWrite: true})
	if !strings.Contains(rw, "anon_upload_enable=YES") || !strings.Contains(rw, "anon_mkdir_write_enable=YES") {
		t.Errorf("anon write flags missing:\n%s", rw)
	}
	// AnonWrite without Anonymous must never leak upload flags.
	off := GenerateFTPConf(FTPSettings{AnonWrite: true})
	if strings.Contains(off, "anon_upload_enable=YES") || strings.Contains(off, "anonymous_enable=YES") {
		t.Error("AnonWrite must be inert without Anonymous")
	}
}

func TestFTPSettingsNormalized(t *testing.T) {
	s := FTPSettings{Port: 0, Root: "relative/path"}.Normalized()
	if s.Port != 21 || s.Root != "/mnt/user" {
		t.Errorf("bad port/root not clamped: %+v", s)
	}
	s = FTPSettings{Port: 99999}.Normalized()
	if s.Port != 21 {
		t.Errorf("port 99999 must clamp to 21, got %d", s.Port)
	}
	s = FTPSettings{Port: 2121, Root: "/srv/ftp"}.Normalized()
	if s.Port != 2121 || s.Root != "/srv/ftp" {
		t.Errorf("valid values must survive: %+v", s)
	}
}
