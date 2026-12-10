package engine

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Cases below use REAL output lines captured from snapraid 13.0-1 (v0 series)
// during live probes on llpc (Dec 2026).

func TestParseProgressLine(t *testing.T) {
	cases := []struct {
		line   string
		pct    float64
		mb     float64
		errs   int
		hasPct bool
	}{
		{"0%, 0 MB", 0, 0, 0, true},
		{"100% completed, 105 MB accessed in 0:00", 100, 105, 0, true},
		{"42%, 3.5 GiB", 42, 3.5 * 1024, 0, true},
		{"7% 2 errors in 1:00", 7, 0, 2, true},
		{"160 recovered errors", 0, 0, 160, false}, // no pct → not a progress line
		{"Collecting data...", 0, 0, 0, false},
		{"msg:status: Everything OK", 0, 0, 0, false},
	}
	for _, c := range cases {
		pct, mb, errs, ok := ParseProgressLine(c.line)
		if ok != c.hasPct {
			t.Errorf("%q ok=%v want %v", c.line, ok, c.hasPct)
			continue
		}
		if ok && (pct != c.pct || mb != c.mb || errs != c.errs) {
			t.Errorf("%q got %v/%v/%v want %v/%v/%v", c.line, pct, mb, errs, c.pct, c.mb, c.errs)
		}
	}
}

func TestParseSumLog(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "fix.log")
	os.WriteFile(p, []byte(
		"msg:progress: Fixing...\n"+
			"msg:verbose: block 123 mismatch\n"+
			"summary:error:40\n"+
			"summary:error_recovered:40\n"+
			"summary:error_unrecoverable:0\n"+
			"summary:exit:recovered\n"), 0o644)
	s, err := ParseSumLog(p)
	if err != nil {
		t.Fatal(err)
	}
	if s.Exit != "recovered" || s.Errors != 40 || s.ErrorsRecovered != 40 || s.ErrorsUnrecov != 0 {
		t.Errorf("got %+v", s)
	}
}

func TestRenderConf(t *testing.T) {
	got := RenderConf("array2", 2, []string{"disk1", "disk2", "disk3"}, []string{"*/lost+found"})
	must := []string{
		"data disk1 " + filepath.Join("/mnt/.ubunraid/array2/disk1") + "/",
		"parity " + filepath.Join("/mnt/.ubunraid/array2/parity/snapraid.parity"),
		"2-parity " + filepath.Join("/mnt/.ubunraid/array2/parity2/snapraid.parity2"),
		"content ", "exclude */lost+found",
	}
	for _, m := range must {
		if !strings.Contains(got, m) {
			t.Errorf("conf missing %q:\n%s", m, got)
		}
	}
	for _, bad := range []string{"backup ", "xattr", "lock ", "par2 ",
		"data " + filepath.Join("/mnt/.ubunraid/array2/parity")} {
		if strings.Contains(got, bad) {
			t.Errorf("conf contains v0-invalid %q:\n%s", bad, got)
		}
	}
	// content copy rule: parity+1 copies
	if n := strings.Count(got, "content "); n < 4 {
		t.Errorf("2-parity array needs >=4 content copies, got %d", n)
	}
}

func TestSnapArgs(t *testing.T) {
	a := SnapArgs("/c.conf", "/r/op.log", "sync", "")
	joined := strings.Join(a, " ")
	if !strings.Contains(joined, "sync") || strings.Contains(joined, "-m") || strings.Contains(joined, "-R") {
		t.Errorf("v0 sync must not carry -m/-R: %v", a)
	}
	if !strings.Contains(joined, "-l /r/op.log") {
		t.Errorf("missing -l machine log: %v", a)
	}
	b := SnapArgs("/c.conf", "/r/op.log", "rebuild", "disk2")
	jb := strings.Join(b, " ")
	if !strings.Contains(jb, "-d disk2") || !strings.Contains(jb, "-U") || !strings.Contains(jb, "-E") || !strings.HasSuffix(jb, "fix") {
		t.Errorf("rebuild must map to forced scoped fix: %v", b)
	}
	c := SnapArgs("/c.conf", "/r/op.log", "check", "disk1")
	jc := strings.Join(c, " ")
	if !strings.Contains(jc, "-d disk1") || !strings.HasSuffix(jc, "check") {
		t.Errorf("scoped check args: %v", c)
	}
}
