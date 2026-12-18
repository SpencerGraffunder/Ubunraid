// Command ubunraid — the Ubunraid daemon (web UI + storage engine).
//
//	ubunraid serve    [--root DIR] [--addr :80] [--no-autostart]
//	ubunraid mover <array> [--root DIR]
//	ubunraid firstboot [--root DIR]
//	ubunraid status   [--root DIR]
//	ubunraid version
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/api"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/app"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

var version = "0.1.0-dev"

// rootFlag carries the parsed --root to newApp so subcommands re-init
// paths with the SAME sandbox prefix. Passing "" here used to reset
// paths.Root to "/" (or $UBUNRAID_ROOT), clobbering the flag value
// parsed in main (issue #25).
var rootFlag string

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: ubunraid serve|mover|firstboot|status|version")
		os.Exit(2)
	}
	cmd := os.Args[1]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	root := fs.String("root", "", "sandbox root prefix (dev/E2E); default /")
	addr := fs.String("addr", ":80", "listen address for serve")
	noAuto := fs.Bool("no-autostart", false, "skip array autostart (dev)")
	_ = fs.Parse(os.Args[2:])
	rootFlag = *root

	if err := paths.Init(*root); err != nil {
		fmt.Fprintln(os.Stderr, "paths:", err)
		os.Exit(1)
	}

	switch cmd {
	case "serve":
		runServe(*addr, *noAuto)
	case "mover":
		runMover(fs.Args())
	case "firstboot":
		runFirstboot()
	case "status":
		runStatus()
	case "version":
		fmt.Println(version)
	default:
		fmt.Fprintln(os.Stderr, "unknown command", cmd)
		os.Exit(2)
	}
}

func newApp() *app.App {
	a, err := app.New(rootFlag, version)
	if err != nil {
		fmt.Fprintln(os.Stderr, "init:", err)
		os.Exit(1)
	}
	return a
}

func runServe(addr string, noAuto bool) {
	a := newApp()

	go pollLoop(a, 5*time.Second)
	go a.FlushPeriodic()
	go shareSizeLoop(a)
	if !noAuto {
		a.AutoStartArrays()
	}

	srv := &http.Server{
		Addr: addr,
		// no ReadTimeout: SSE streams are long-lived; header/idle bounds
		// still stop slowloris-style stalls on the sole admin surface
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       2 * time.Minute,
		Handler:           api.New(a).Handler(),
	}
	// First scan BEFORE accepting requests: the setup wizard and any API
	// client that immediately creates an array need the device list on the
	// very first call (pollLoop's first tick is seconds away).
	a.PollDevicesNow()

	go func() {
		fmt.Printf("ubunraid %s serving on %s (root=%s)\n", version, addr, paths.Root)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintln(os.Stderr, "listen:", err)
			os.Exit(1)
		}
	}()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

func pollLoop(a *app.App, d time.Duration) {
	t := time.NewTicker(d)
	defer t.Stop()
	for range t.C {
		a.PollDevicesNow()
	}
	a.PollDevicesNow()
}

func shareSizeLoop(a *app.App) {
	time.Sleep(15 * time.Second)
	for {
		a.RefreshShareSizes(3 * time.Second)
		time.Sleep(5 * time.Minute)
	}
}

func runMover(args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "usage: ubunraid mover <array>")
		os.Exit(2)
	}
	a := newApp()
	st, err := a.Mgr.RunMover(context.Background(), args[0])
	if err != nil {
		fmt.Fprintln(os.Stderr, "mover:", err)
		os.Exit(1)
	}
	b, _ := json.Marshal(st)
	fmt.Println(string(b))
}

func runFirstboot() {
	a := newApp()
	ctx := context.Background()
	t, err := a.Mgr.DetectInstallTarget(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "firstboot: target detect:", err)
		os.Exit(1)
	}
	b, _ := json.MarshalIndent(t, "", "  ")
	if err := os.WriteFile(paths.InstallTargetFile(), b, 0o600); err != nil {
		fmt.Fprintln(os.Stderr, "firstboot:", err)
		os.Exit(1)
	}
	fmt.Printf("install target: %s (%s) → mode=%s\n", t.Dev, t.Transport, t.Mode)

	if paths.IsSandbox() {
		fmt.Println("sandbox mode: skipping netplan/ssh/motd hardening steps")
		return
	}
	if t.Mode == "usb" {
		_ = a.Mgr.ApplyUSBHardening(ctx, true)
		a.AddNotification("info", "system", "USB boot drive detected — wear-protection enabled",
			"Journal in RAM, zram swap, noatime, batched state writes; free-space cache not offered.")
	}
	// console banner pointing at the web UI
	ip := "?"
	for _, x := range a.SystemInfo().IP {
		ip = x
		break
	}
	motd := fmt.Sprintf("\n  Ubunraid %s — manage this server at http://%s/\n\n", version, ip)
	_ = os.WriteFile("/etc/motd", []byte(motd), 0o644)
	_ = os.WriteFile("/etc/issue", []byte("Ubunraid "+version+" (\\n) — http://"+ip+"/\\n\\l\n"), 0o644)
}

func runStatus() {
	a := newApp()
	a.PollDevicesNow()
	b, _ := json.MarshalIndent(a.Snapshot(), "", "  ")
	fmt.Println(string(b))
}

var _ = engine.ErrBusy
