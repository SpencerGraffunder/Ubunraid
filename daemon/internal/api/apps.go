// api/apps.go — Community Applications catalog endpoints (issues #3 / #14).
//
// GET  /api/apps/catalog?q=&category=&sort=downloads|updated|name&limit=&offset=
// POST /api/apps/refresh            force re-pull of the feed
// GET  /api/apps/template?url=<author template XML>
//
// Catalog reads always answer from the best-known cache (background refresh
// when stale); template fetches are host-allowlisted inside the engine so the
// daemon never becomes a general fetch proxy for feed-supplied URLs.
package api

import (
	"net/http"
	"strconv"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
)

func (s *Server) hAppsCatalog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cat := s.App.AppsCatalog(r.Context())
	if cat == nil {
		writeErr(w, 503, "catalog_unavailable",
			"app catalog is empty and the feed could not be fetched — check network, or POST /api/apps/refresh")
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	items, total := cat.Search(q.Get("q"), q.Get("category"), q.Get("sort"), limit, offset)
	writeJSON(w, 200, map[string]any{
		"info":       s.App.AppsInfo(),
		"categories": cat.Categories(),
		"total":      total,
		"items":      items,
	})
}

func (s *Server) hAppsRefresh(w http.ResponseWriter, r *http.Request) {
	cat, err := s.App.AppsRefresh(r.Context(), "")
	if err != nil {
		writeErr(w, 502, "feed_unreachable", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "info": s.App.AppsInfo(), "count": cat.Count()})
}

func (s *Server) hAppTemplate(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	u := q.Get("url")
	if u == "" {
		writeErr(w, 400, "bad_request", "url is required")
		return
	}
	t, err := s.App.AppTemplate(r.Context(), u)
	if err != nil {
		writeErr(w, 502, "template_unreachable", err.Error())
		return
	}
	// The UI passes the catalog identity alongside the template URL; the
	// preset is the add-container form pre-fill (always user-reviewed).
	preset := engine.ContainerPreset(engine.CAApp{Name: q.Get("name"), Repository: q.Get("repository")}, t)
	writeJSON(w, 200, map[string]any{"template": t, "preset": preset})
}
