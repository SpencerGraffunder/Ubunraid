package engine

import "syscall"

type statfsT struct {
	Bsize  int64
	Blocks int64
	Bfree  int64
	Bavail int64
}

func newStatfs(path string) *statfsT {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return nil
	}
	return &statfsT{
		Bsize:  int64(st.Bsize),
		Blocks: int64(st.Blocks),
		Bfree:  int64(st.Bfree),
		Bavail: int64(st.Bavail),
	}
}

// MountHealthy reports whether a mount is actually serving IO — a detached
// device leaves an EIO mount that still shows up in /proc/mounts.
func MountHealthy(path string) bool { return newStatfs(path) != nil }
