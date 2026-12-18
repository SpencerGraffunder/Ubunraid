package model

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidateArray(t *testing.T) {
	c := Default()
	ok := &Array{Name: "array1", FS: "ext4", Parity: []string{"by-id/p"}, Disks: []string{"by-id/d1"}}
	if err := c.ValidateArray(ok, ""); err != nil {
		t.Fatalf("valid array rejected: %v", err)
	}
	if err := c.ValidateArray(&Array{Name: "Bad Name", Disks: []string{"x"}}, ""); err == nil {
		t.Error("bad name accepted")
	}
	if err := c.ValidateArray(&Array{Name: "a2", Parity: []string{"p", "p2", "p3"}, Disks: []string{"d"}}, ""); err == nil {
		t.Error("3 parities accepted")
	}
	if err := c.ValidateArray(&Array{Name: "a2", Disks: []string{"d", "d"}}, ""); err == nil {
		t.Error("duplicate disk accepted")
	}
	c.Arrays = append(c.Arrays, ok)
	if err := c.ValidateArray(&Array{Name: "array1", Disks: []string{"d"}}, "other"); err == nil {
		t.Error("duplicate array name accepted")
	}
	if err := c.ValidateArray(&Array{Name: "array1", Disks: []string{"d"}}, "array1"); err != nil {
		t.Errorf("self-exclusion failed: %v", err)
	}
}

func TestDeviceAssignments(t *testing.T) {
	c := Default()
	c.Arrays = []*Array{
		{Name: "a1", Parity: []string{"p1"}, Disks: []string{"d1", "d2"}, Cache: CacheSpec{Devices: []string{"c1"}}},
		{Name: "a2", Parity: []string{"p2"}, Disks: []string{"d3"}},
	}
	m := c.DeviceAssignments()
	want := map[string]string{"p1": "a1:parity", "d1": "a1:disk1", "d2": "a1:disk2", "c1": "a1:cache", "p2": "a2:parity", "d3": "a2:disk1"}
	for k, v := range want {
		if m[k] != v {
			t.Errorf("%s: got %q want %q", k, m[k], v)
		}
	}
}

// Issue #17: language/locale plumbing is pruned — but old configs that still
// carry the keys must load untouched (ignore, never error).
func TestLanguageKeysPrunedOldConfigsTolerated(t *testing.T) {
	c := Default()
	if id := string(c.Settings["identification"]); strings.Contains(id, "locale") {
		t.Errorf("new default identification still carries locale: %s", id)
	}
	if _, bad := c.Settings["language"]; bad {
		t.Error("new default still has a language section")
	}
	old := `{"version":1,"settings":{` +
		`"identification":{"hostname":"nas","locale":"de_DE.UTF-8","language":"de"},` +
		`"language":{"ui":"de"}}}`
	dir := t.TempDir()
	p := filepath.Join(dir, "ubunraid.json")
	if err := os.WriteFile(p, []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := Load(p)
	if err != nil {
		t.Fatalf("old config with locale/language keys must load: %v", err)
	}
	if !strings.Contains(string(got.Settings["identification"]), "de_DE.UTF-8") {
		t.Error("legacy identification was rewritten instead of kept")
	}
}
