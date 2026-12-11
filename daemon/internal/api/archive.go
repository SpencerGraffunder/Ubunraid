package api

// archive helpers shared by backup/diagnostics endpoints

import (
	"archive/tar"
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func newGzipper(w io.Writer) *gzip.Writer { return gzip.NewWriter(w) }

// untarGzLimit extracts a tar.gz into dir, refusing escapes and oversized
// entries; skips credential files. Returns file count.
func untarGzLimit(r io.Reader, dir string, maxTotal int64) (int, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return 0, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	n := int64(0)
	count := 0
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return count, err
		}
		name := filepath.Clean(strings.TrimPrefix(h.Name, "ubunraid/"))
		if name == "." || strings.HasPrefix(name, "..") || filepath.IsAbs(name) {
			continue
		}
		if strings.Contains(name, "passwd") || strings.Contains(name, "hmac") {
			continue
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		n += h.Size
		if n > maxTotal {
			return count, errTooLarge
		}
		target := filepath.Join(dir, name)
		if h.Size > 8<<20 {
			return count, fmt.Errorf("%w: %s exceeds 8 MiB", errTooLarge, name) // never silently truncate a config
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			continue
		}
		f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
		if err != nil {
			continue
		}
		written, err := io.Copy(f, io.LimitReader(tr, 8<<20))
		f.Close()
		if err != nil {
			continue
		}
		_ = written
		count++
	}
	return count, nil
}

var errTooLarge = &sizeErr{}

type sizeErr struct{}

func (e *sizeErr) Error() string { return "archive too large" }
