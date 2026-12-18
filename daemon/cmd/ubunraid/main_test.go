package main

import (
	"testing"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

// Issue #25: `serve -root DIR` printed root=/ because runServe -> app.New("")
// re-ran paths.Init(""), resetting the sandbox prefix parsed from the flag.
// The flag value must survive every subcommand's newApp() call.
func TestNewAppKeepsRootFlag(t *testing.T) {
	dir := t.TempDir()

	oldFlag := rootFlag
	oldRoot := paths.Root
	defer func() { rootFlag = oldFlag; paths.Root = oldRoot }()

	// Exactly what main() does for `-root DIR`...
	rootFlag = dir
	if err := paths.Init(dir); err != nil {
		t.Fatalf("paths.Init: %v", err)
	}
	want := paths.Root

	// ...followed by what every subcommand does via newApp().
	_ = newApp()

	if paths.Root != want {
		t.Errorf("paths.Root after newApp() = %q, want %q (flag clobbered)", paths.Root, want)
	}
}
