// app/apps.go — Community Applications catalog lifecycle: disk cache with a
// TTL, serve-stale-on-error, one in-flight refresh guard (issues #3 / #14).
package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/engine"
	"github.com/SpencerGraffunder/Ubunraid/daemon/internal/paths"
)

// CATTL is how fresh the cached feed must look before we kick a background
// refresh; stale data is always better than no data, so searches are served
// from cache regardless.
const CATTL = 12 * time.Hour

// AppsCatalog returns the best-known catalog, loading the disk cache on
// first use. A stale catalog triggers one background refresh, never a stall.
// Returns nil only when nothing is cached and the first synchronous load
// failed (offline fresh box).
func (a *App) AppsCatalog(ctx context.Context) *engine.CACatalog {
	a.caMu.Lock()
	if a.caCat == nil {
		if data, err := os.ReadFile(paths.AppsFeedCacheFile()); err == nil {
			if cat, err := engine.ParseCAFeed(data); err == nil {
				if fi, serr := os.Stat(paths.AppsFeedCacheFile()); serr == nil {
					a.caFetched = fi.ModTime()
					cat.Fetched = fi.ModTime().Unix()
				}
				a.caCat = cat
			}
		}
	}
	stale := a.caCat == nil || time.Since(a.caFetched) > CATTL
	kick := stale && !a.caBusy && a.caCat != nil
	a.caMu.Unlock()

	if kick {
		go func() { _, _ = a.AppsRefresh(context.Background(), "") }()
	}
	if a.caCat != nil {
		return a.caCat
	}
	cat, err := a.AppsRefresh(ctx, "")
	if err != nil {
		return nil
	}
	return cat
}

// AppsRefresh pulls + caches the feed. feedURL "" uses the config
// settings.apps.feed_url, then the engine default. Concurrent calls
// coalesce onto the single in-flight fetch.
func (a *App) AppsRefresh(ctx context.Context, feedURL string) (*engine.CACatalog, error) {
	if feedURL == "" {
		if raw, ok := a.Cfg().Settings["apps"]; ok {
			var s struct {
				FeedURL string `json:"feed_url"`
			}
			if json.Unmarshal(raw, &s) == nil && s.FeedURL != "" {
				feedURL = s.FeedURL
			}
		}
	}
	a.caMu.Lock()
	if a.caBusy {
		a.caMu.Unlock()
		for i := 0; i < 100; i++ { // coalesce: wait out the in-flight refresh
			time.Sleep(200 * time.Millisecond)
			a.caMu.Lock()
			done, cat := !a.caBusy, a.caCat
			a.caMu.Unlock()
			if done {
				if cat == nil {
					return nil, errors.New("apps: refresh in flight failed")
				}
				return cat, nil
			}
		}
		return nil, errors.New("apps: refresh timeout")
	}
	a.caBusy = true
	a.caMu.Unlock()

	data, cat, err := func() ([]byte, *engine.CACatalog, error) {
		d, ferr := engine.FetchCAFeed(ctx, feedURL)
		if ferr != nil {
			return nil, nil, ferr
		}
		c, perr := engine.ParseCAFeed(d) // FetchCAFeed already sanity-parsed
		return d, c, perr
	}()

	a.caMu.Lock()
	a.caBusy = false
	if err != nil {
		a.caErr = err.Error()
		a.caMu.Unlock()
		return nil, err
	}
	// The RAW feed goes to disk (byte-identical to what CA published); it is
	// re-parsed on load, so our structs never bake a cache schema.
	if werr := os.WriteFile(paths.AppsFeedCacheFile(), data, 0o644); werr != nil {
		// Cache write failure is not fatal: the catalog still serves this run.
		a.caErr = "cache write: " + werr.Error()
	}
	a.caCat = cat
	a.caFetched = time.Now()
	a.caErr = ""
	a.caMu.Unlock()
	return cat, nil
}

// AppsInfo reports cache freshness for the UI chips.
func (a *App) AppsInfo() map[string]any {
	a.caMu.Lock()
	defer a.caMu.Unlock()
	out := map[string]any{"last_error": a.caErr}
	if a.caCat != nil {
		out["fetched"] = a.caFetched.Unix()
		out["updated"] = a.caCat.Updated
		out["count"] = a.caCat.Count()
		out["stale"] = time.Since(a.caFetched) > CATTL
	}
	return out
}

// AppTemplate fetches an app's author template XML (host-allowlisted inside
// the engine) for the install review form.
func (a *App) AppTemplate(ctx context.Context, templateURL string) (*engine.CATemplate, error) {
	return engine.FetchCATemplate(ctx, templateURL)
}
