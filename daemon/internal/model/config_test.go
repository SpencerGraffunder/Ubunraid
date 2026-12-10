package model

import "testing"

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
