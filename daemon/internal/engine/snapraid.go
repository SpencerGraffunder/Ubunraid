package engine

// snapraid wrapper targeting the snapraid v0-series CLI (Ubuntu 26.04 ships
// snapraid 13 = "v0" rewrite). One config instance per array — this is what
// makes multiple independent arrays possible.
//
// v0 facts this file encodes (probed live against 13.0-1):
//   - conf: `data NAME DIR`, `parity FILE`, `2-parity FILE`, `content FILE`
//     (repeated; no `backup`, no `xattr`, no `lock`, no `par2`)
//   - no `format` command: first `sync` creates the parity file
//   - dirty state: `diff` exit code 2 (0 = clean, 1 = error) [man:509]
//   - progress: `\r`-separated "NN%, M MB" lines (M = accessed bytes, NOT a
//     rate — caller derives MB/s from deltas)
//   - results: `-l LOG` machine lines `summary:exit:<ok|recovered|error|stop>`,
//     `summary:error:`, `summary:error_recovered:`, `summary:error_unrecoverable:`
//   - cancel: SIGINT — partial work is kept (v0 resumes where it stopped)
//   - recovery: wipe/reformat the member, then `snapraid -d NAME -U -E fix`
//     restores all files recorded for that disk from parity
//   - safety: sync aborts (msg:fatal, no summary) when a disk looks emptied —
//     surfaced as an op error; user must fix/rebuild deliberately

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

// RenderConf renders snapraid v0 config content for one array.
// diskSlots are the data-disk names in order (disk1..diskN).
func RenderConf(array string, parityCount int, diskSlots []string, excludes []string) string {
	var b strings.Builder
	b.WriteString("# ubunraid generated — do not edit (managed by ubunraid daemon)\n")
	for _, d := range diskSlots {
		b.WriteString(fmt.Sprintf("data %s %s/\n", d, paths.MemberMount(array, d)))
	}
	if parityCount >= 1 {
		b.WriteString(fmt.Sprintf("parity %s/snapraid.parity\n", paths.MemberMount(array, "parity")))
	}
	if parityCount >= 2 {
		b.WriteString(fmt.Sprintf("2-parity %s/snapraid.parity2\n", paths.MemberMount(array, "parity2")))
	}
	// v0 rule: at least one content copy per parity plus one, on separate disks
	b.WriteString("content " + paths.ContentDir() + "/" + array + ".content\n")
	if parityCount >= 1 {
		b.WriteString("content " + paths.MemberMount(array, "parity") + "/snapraid.content\n")
	}
	if parityCount >= 2 {
		b.WriteString("content " + paths.MemberMount(array, "parity2") + "/snapraid.content\n")
	}
	if len(diskSlots) > 0 {
		// extra copy on first data disk (snapraid auto-excludes it)
		b.WriteString("content " + paths.MemberMount(array, diskSlots[0]) + "/snapraid.content\n")
	}
	for _, ex := range excludes {
		b.WriteString("exclude " + ex + "\n")
	}
	return b.String()
}

func parityName(i int) string {
	if i == 0 {
		return "parity"
	}
	return "parity2"
}

type OpEvent struct {
	Array  string  `json:"array"`
	Action string  `json:"action"`
	Pct    float64 `json:"pct"`
	MBps   float64 `json:"mbps"`
	ETAs   int     `json:"eta_s"`
	Errors int     `json:"errors"`
}

var (
	rePct   = regexp.MustCompile(`(\d+(?:\.\d+)?)\s*%`)
	reSize  = regexp.MustCompile(`([\d.]+)\s*(PiB|TiB|GiB|MiB|KiB|B|PB|TB|GB|MB|KB)\b`)
	reErrs  = regexp.MustCompile(`(?i)(\d+)(?:\s+\w+){0,2}\s+errors?\b`)
)

// ParseProgressLine extracts pct, accessed-MB and error counts from a
// snapraid progress line. Returns ok=false for non-progress lines.
func ParseProgressLine(line string) (pct float64, mb float64, errs int, ok bool) {
	m := rePct.FindStringSubmatch(line)
	if m == nil {
		return 0, 0, 0, false
	}
	p, err := strconv.ParseFloat(m[1], 64)
	if err != nil || p > 100 {
		return 0, 0, 0, false
	}
	if sm := reSize.FindStringSubmatch(line); sm != nil {
		if v, e := strconv.ParseFloat(sm[1], 64); e == nil {
			mb = toMB(v, strings.ToUpper(sm[2]))
		}
	}
	if em := reErrs.FindStringSubmatch(line); em != nil {
		errs, _ = strconv.Atoi(em[1])
	}
	return p, mb, errs, true
}

func toMB(v float64, unit string) float64 {
	switch unit {
	case "B":
		return v / (1024 * 1024)
	case "KIB", "KB":
		return v / 1024
	case "MIB", "MB":
		return v
	case "GIB", "GB":
		return v * 1024
	case "TIB", "TB":
		return v * 1024 * 1024
	case "PIB", "PB":
		return v * 1024 * 1024 * 1024
	}
	return 0
}

// SnapSummary is parsed from the v0 `-l` machine log.
type SnapSummary struct {
	Exit            string // ok|recovered|error|stop|...
	Errors          int
	ErrorsRecovered int
	ErrorsUnrecov   int
	Raw             map[string]string
}

func ParseSumLog(path string) (SnapSummary, error) {
	b, err := os.ReadFile(path)
	s := SnapSummary{Raw: map[string]string{}}
	if err != nil {
		return s, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		if !strings.HasPrefix(line, "summary:") {
			continue
		}
		f := strings.SplitN(strings.TrimPrefix(line, "summary:"), ":", 2)
		if len(f) != 2 {
			continue
		}
		v := strings.TrimSpace(f[1])
		s.Raw[f[0]] = v
		switch f[0] {
		case "exit":
			s.Exit = v
		case "error":
			s.Errors, _ = strconv.Atoi(v)
		case "error_recovered":
			s.ErrorsRecovered, _ = strconv.Atoi(v)
		case "error_unrecoverable":
			s.ErrorsUnrecov, _ = strconv.Atoi(v)
		}
	}
	return s, nil
}

// SnapArgs builds snapraid argv for an operation (v0 CLI).
// diskName is the v0 data-disk NAME (our slot name, e.g. "disk2"); "" = whole array.
func SnapArgs(conf, logPath, action, diskName string) []string {
	args := []string{"-c", conf, "-l", logPath}
	switch action {
	case "fix", "rebuild":
		if diskName != "" {
			args = append(args, "-d", diskName)
		}
		if action == "rebuild" {
			// member was wiped/reformatted: new fs uuid + empty disk are the
			// expected state, so force past both guards
			args = append(args, "-U", "-E")
		}
		args = append(args, "fix")
	case "check":
		if diskName != "" {
			args = append(args, "-d", diskName)
		}
		args = append(args, "check")
	case "scrub":
		args = append(args, "scrub")
	default: // sync
		args = append(args, "sync")
	}
	return args
}

// NeedSync runs `snapraid diff` (v0: exit 2 when changes are pending).
func (e *Exec) NeedSync(ctx context.Context, conf string) (bool, error) {
	_, err := e.Run(ctx, "snapraid", "-c", conf, "diff")
	if err == nil {
		return false, nil
	}
	if strings.Contains(err.Error(), "exit status 2") {
		return true, nil
	}
	return false, err
}
