// Package webui embeds the built SPA (daemon/internal/webui/dist), populated
// by `make webui` (rsync from repo webui/). Keep the placeholder so the module
// always compiles.
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
