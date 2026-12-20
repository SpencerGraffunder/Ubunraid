// CA (Unraid Community Applications) catalog reader.
//
// Ubunraid does not reimplement an app store: it reads the same public feed
// the official CA plugin reads (applicationFeed.json, maintained by the CA
// maintainers), filters it the same way (blacklisted/deprecated repos and
// plugin entries removed), and hands installs to the Docker add-container
// form via the app's own template XML. Nothing here executes a container:
// the template is parsed into pre-fill data for the review form only
// (issues #3 / #14).
package engine

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

// DefaultCAFeed is the canonical Community Applications app feed (the URL is
// published by the CA maintainers; a lime-technology S3 mirror exists but
// raw.githubusercontent is what CA itself hits first).
const DefaultCAFeed = "https://raw.githubusercontent.com/Squidly271/AppFeed/master/applicationFeed.json"

// CAApp is one catalog entry after filtering.
type CAApp struct {
	Name       string   `json:"name"`
	Repository string   `json:"repository"`
	Overview   string   `json:"overview"`
	Categories []string `json:"categories"`
	Downloads  int      `json:"downloads"`
	Updated    int64    `json:"updated"` // unix seconds (LastUpdateScan)
	Icon       string   `json:"icon"`
	WebUI      string   `json:"webui,omitempty"`
	Support    string   `json:"support,omitempty"`
	Project    string   `json:"project,omitempty"`
	Template   string   `json:"template,omitempty"` // author's template XML URL
}

type caFeedEntry struct {
	Name             string   `json:"Name"`
	Repository       string   `json:"Repository"`
	Overview         string   `json:"Overview"`
	ExtraSearchTerms string   `json:"ExtraSearchTerms"`
	CategoryList     []string `json:"CategoryList"`
	Downloads        int      `json:"downloads"`
	LastUpdateScan   int64    `json:"LastUpdateScan"`
	Icon             string   `json:"Icon"`
	WebUI            string   `json:"WebUI"`
	Support          string   `json:"Support"`
	Project          string   `json:"Project"`
	TemplateURL      string   `json:"TemplateURL"`
	Plugin           bool     `json:"Plugin"`
}

type caFeedRaw struct {
	LastUpdatedTS int64           `json:"last_updated_timestamp"`
	Applist       []caFeedEntry   `json:"applist"`
	Blacklisted   json.RawMessage `json:"blacklisted"`
	Deprecated    json.RawMessage `json:"deprecated"`
}

// CACatalog is a parsed + filtered feed.
type CACatalog struct {
	Updated int64    `json:"updated"` // feed's own last_updated_timestamp
	Fetched int64    `json:"fetched"` // when we pulled it, unix seconds
	apps    []CAApp
	hay     []string // lowercased search haystack per app (name+repo+overview+terms+cats)
}

// ParseCAFeed decodes the community feed. Entries that are plugins or live in
// the blacklisted/deprecated maps are dropped, matching CA's own filtering —
// Ubunraid never shows or installs them.
func ParseCAFeed(data []byte) (*CACatalog, error) {
	var raw caFeedRaw
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("ca feed: %w", err)
	}
	if len(raw.Applist) == 0 {
		return nil, errors.New("ca feed: empty applist")
	}
	skip := map[string]bool{}
	for _, blob := range [][]byte{raw.Blacklisted, raw.Deprecated} {
		var m map[string]json.RawMessage
		if len(blob) > 0 && json.Unmarshal(blob, &m) == nil {
			for k := range m {
				skip[strings.ToLower(k)] = true
			}
		}
	}
	c := &CACatalog{Updated: raw.LastUpdatedTS, Fetched: time.Now().Unix()}
	for _, e := range raw.Applist {
		if e.Plugin || e.Repository == "" || skip[strings.ToLower(e.Repository)] {
			continue
		}
		c.apps = append(c.apps, CAApp{
			Name: e.Name, Repository: e.Repository, Overview: e.Overview,
			Categories: e.CategoryList, Downloads: e.Downloads, Updated: e.LastUpdateScan,
			Icon: e.Icon, WebUI: e.WebUI, Support: e.Support, Project: e.Project, Template: e.TemplateURL,
		})
		bits := []string{e.Name, e.Repository, e.Overview, e.ExtraSearchTerms}
		bits = append(bits, e.CategoryList...)
		c.hay = append(c.hay, strings.ToLower(strings.Join(bits, " ")))
	}
	return c, nil
}

// Count returns the number of installable apps after filtering.
func (c *CACatalog) Count() int { return len(c.apps) }

// Categories returns the distinct categories with counts, sorted by count.
func (c *CACatalog) Categories() []struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
} {
	counts := map[string]int{}
	for _, a := range c.apps {
		for _, cat := range a.Categories {
			if cat = strings.TrimSpace(cat); cat != "" {
				counts[cat]++
			}
		}
	}
	out := make([]struct {
		Name  string `json:"name"`
		Count int    `json:"count"`
	}, 0, len(counts))
	for n, k := range counts {
		out = append(out, struct {
			Name  string `json:"name"`
			Count int    `json:"count"`
		}{n, k})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// Search filters by space-separated terms (every term must appear in the
// entry's haystack), an optional exact category, and sorts by downloads
// (default), updated, or name. Returns the page + the pre-page total.
func (c *CACatalog) Search(q, category, sortKey string, limit, offset int) ([]CAApp, int) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	terms := strings.Fields(strings.ToLower(q))
	var hits []int
	for idx := range c.apps {
		if len(terms) > 0 {
			ok := true
			for _, t := range terms {
				if !strings.Contains(c.hay[idx], t) {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
		}
		if category != "" && !hasCategory(c.apps[idx].Categories, category) {
			continue
		}
		hits = append(hits, idx)
	}
	sort.SliceStable(hits, func(a, b int) bool {
		x, y := c.apps[hits[a]], c.apps[hits[b]]
		switch sortKey {
		case "updated":
			return x.Updated > y.Updated
		case "name":
			return strings.ToLower(x.Name) < strings.ToLower(y.Name)
		default:
			if x.Downloads != y.Downloads {
				return x.Downloads > y.Downloads
			}
			return strings.ToLower(x.Name) < strings.ToLower(y.Name)
		}
	})
	total := len(hits)
	if offset > total {
		offset = total
	}
	end := min(offset+limit, total)
	out := make([]CAApp, 0, end-offset)
	for _, idx := range hits[offset:end] {
		out = append(out, c.apps[idx])
	}
	return out, total
}

func hasCategory(cats []string, want string) bool {
	for _, c := range cats {
		if strings.EqualFold(strings.TrimSpace(c), want) {
			return true
		}
	}
	return false
}

// FetchCAFeed downloads the feed (bounded, with timeout).
func FetchCAFeed(ctx context.Context, feedURL string) ([]byte, error) {
	if feedURL == "" {
		feedURL = DefaultCAFeed
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, feedURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("ca feed: HTTP %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 48<<20)) // feed is ~25MB mid-2026
	if err != nil {
		return nil, err
	}
	// sanity: parse before the caller caches it
	if _, err := ParseCAFeed(data); err != nil {
		return nil, err
	}
	return data, nil
}

// ---------- template XML ----------

// CATemplate is the review-form shape of an author's Unraid template.
type CATemplate struct {
	Name       string            `json:"name"`
	Repository string            `json:"repository"`
	Tag        string            `json:"tag"`
	Registry   string            `json:"registry,omitempty"`
	Overview   string            `json:"overview,omitempty"`
	Category   string            `json:"category,omitempty"`
	WebUI      string            `json:"webui,omitempty"`
	Support    string            `json:"support,omitempty"`
	Project    string            `json:"project,omitempty"`
	Ports      []CATemplatePort  `json:"ports,omitempty"`
	Paths      []CATemplatePath  `json:"paths,omitempty"`
	Vars       []CATemplateVar   `json:"vars,omitempty"`
	Device     []CATemplateDev   `json:"devices,omitempty"`
}

type CATemplatePort struct {
	Container string `json:"container"`
	Host      string `json:"host"`
	Proto     string `json:"proto"`
}
type CATemplatePath struct {
	Target string `json:"target"`
	Host   string `json:"host"`
	Mode   string `json:"mode"` // rw|ro
}
type CATemplateVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}
type CATemplateDev struct {
	Value string `json:"value"`
}

type xmlContainer struct {
	XMLName    xml.Name `xml:"Container"`
	Name       string   `xml:"Name"`
	Registry   string   `xml:"Registry"`
	Support    string   `xml:"Support"`
	Project    string   `xml:"Project"`
	Overview   string   `xml:"Overview"`
	Category   string   `xml:"Category"`
	WebUI      string   `xml:"WebUI"`
	Repository struct {
		Value string `xml:",chardata"`
		Tag   string `xml:"Tag,attr"`
	} `xml:"Repository"`
	Branches []struct {
		Tag string `xml:"Tag"`
	} `xml:"Branch"`
	// Legacy templating form: typed child elements.
	Ports []struct {
		Container string `xml:"ContainerPort"`
		Default   string `xml:"Default"`
		Mode      string `xml:"Mode"`
	} `xml:"Port"`
	Paths []struct {
		Target  string `xml:"Target"`
		Default string `xml:"Default"`
		Mode    string `xml:"Mode"`
	} `xml:"Path"`
	Vars []struct {
		Name    string `xml:"Name"`
		Default string `xml:"Default"`
	} `xml:"Variable"`
	Devices []struct {
		Value string `xml:"Value"`
	} `xml:"Device"`
	// Templating v2 (current CA/selfhosters form): one self-describing
	// <Config> element per field, typed by attribute.
	Configs []struct {
		Name    string `xml:"Name,attr"`
		Target  string `xml:"Target,attr"`
		Default string `xml:"Default,attr"`
		Mode    string `xml:"Mode,attr"`
		Type    string `xml:"Type,attr"`
		Mask    string `xml:"Mask,attr"`
	} `xml:"Config"`
}

// ParseCATemplate parses an Unraid dockerMan template XML (the selfhosters /
// CA schema: <Container><Repository Tag>…<Port><Path><Variable><Device>).
func ParseCATemplate(data []byte) (*CATemplate, error) {
	var xc xmlContainer
	if err := xml.Unmarshal(data, &xc); err != nil {
		return nil, fmt.Errorf("ca template: %w", err)
	}
	if strings.TrimSpace(xc.Repository.Value) == "" {
		return nil, errors.New("ca template: no <Repository>")
	}
	t := &CATemplate{
		Name: xc.Name, Repository: strings.TrimSpace(xc.Repository.Value),
		Tag: xc.Repository.Tag, Registry: xc.Registry, Overview: xc.Overview,
		Category: xc.Category, WebUI: xc.WebUI, Support: xc.Support, Project: xc.Project,
	}
	if t.Tag == "" && len(xc.Branches) > 0 {
		t.Tag = strings.TrimSpace(xc.Branches[0].Tag) // templating v2 tags live in <Branch>
	}
	if t.Tag == "" {
		t.Tag = "latest"
	}
	for _, p := range xc.Ports {
		if p.Container == "" {
			continue
		}
		proto := strings.ToLower(p.Mode)
		if proto != "udp" {
			proto = "tcp"
		}
		host := p.Default
		if host == "" {
			host = p.Container
		}
		t.Ports = append(t.Ports, CATemplatePort{Container: p.Container, Host: host, Proto: proto})
	}
	for _, p := range xc.Paths {
		if p.Target == "" {
			continue
		}
		mode := "rw"
		if strings.EqualFold(p.Mode, "ro") {
			mode = "ro"
		}
		t.Paths = append(t.Paths, CATemplatePath{Target: p.Target, Host: p.Default, Mode: mode})
	}
	for _, v := range xc.Vars {
		if v.Name == "" {
			continue
		}
		t.Vars = append(t.Vars, CATemplateVar{Name: v.Name, Value: v.Default})
	}
	for _, d := range xc.Devices {
		if d.Value == "" {
			continue
		}
		t.Device = append(t.Device, CATemplateDev{Value: d.Value})
	}
	// Templating v2: <Config Type="…"> carries everything the legacy typed
	// elements did, in one shape. Merge after the legacy pass so a (rare)
	// template carrying both does not lose the v2 entries.
	for _, c := range xc.Configs {
		switch strings.ToLower(c.Type) {
		case "port":
			if c.Target == "" {
				continue
			}
			proto := strings.ToLower(c.Mode)
			if proto != "udp" {
				proto = "tcp"
			}
			host := c.Default
			if host == "" {
				host = c.Target
			}
			t.Ports = append(t.Ports, CATemplatePort{Container: c.Target, Host: host, Proto: proto})
		case "path":
			if c.Target == "" {
				continue
			}
			mode := "rw"
			if strings.EqualFold(c.Mode, "ro") {
				mode = "ro"
			}
			t.Paths = append(t.Paths, CATemplatePath{Target: c.Target, Host: c.Default, Mode: mode})
		case "variable":
			if c.Target == "" {
				continue
			}
			val := c.Default
			if strings.Contains(val, "|") || c.Mask == "true" {
				val = "" // option lists ("true|false") and masked secrets: leave for the user
			}
			t.Vars = append(t.Vars, CATemplateVar{Name: c.Target, Value: val})
		case "device":
			if c.Target == "" {
				continue
			}
			t.Device = append(t.Device, CATemplateDev{Value: c.Target})
		}
	}
	return t, nil
}

// allowedTemplateHosts: template XML lives with its author; the feed itself
// is already untrusted input, so we only ever follow raw.githubusercontent
// links (that is what TemplateURL values are in practice) — never arbitrary
// hosts, which would turn the daemon into an SSRF proxy.
func allowedTemplateHosts(u *url.URL) bool {
	return u.Scheme == "https" && u.Host == "raw.githubusercontent.com"
}

// FetchCATemplate downloads + parses a template XML with host allowlist.
func FetchCATemplate(ctx context.Context, templateURL string) (*CATemplate, error) {
	u, err := url.Parse(strings.TrimSpace(templateURL))
	if err != nil || !allowedTemplateHosts(u) {
		return nil, fmt.Errorf("template host not allowed (https + raw.githubusercontent.com only)")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("ca template: HTTP %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	return ParseCATemplate(data)
}

// ContainerPreset maps a catalog app + template onto the Docker add-container
// form fields (name, image, ports, volumes, env, webui). Host paths for
// /config-style defaults land under /mnt/array1/<app> — the same convention
// the shares docs recommend; users review every line before create.
func ContainerPreset(app CAApp, t *CATemplate) map[string]string {
	name := app.Name
	if name == "" {
		name = t.Repository
	}
	name = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			return r
		case r >= 'A' && r <= 'Z':
			return r + ('a' - 'A')
		case r == '-' || r == '_' || r == '.':
			return r
		default:
			return '-'
		}
	}, name)
	image := t.Repository
	if t.Tag != "" {
		image += ":" + t.Tag
	}
	p := map[string]string{"name": name, "image": image, "restart": "unless-stopped"}
	var ports, vols, env []string
	for _, x := range t.Ports {
		ports = append(ports, x.Host+":"+x.Container+"/"+x.Proto)
	}
	slug := strings.NewReplacer("/", "-", ":", "-").Replace(t.Repository)
	for _, x := range t.Paths {
		host := x.Host
		if host == "" {
			host = "/mnt/array1/" + slug + x.Target
		}
		vols = append(vols, host+":"+x.Target+":"+x.Mode)
	}
	for _, v := range t.Vars {
		env = append(env, v.Name+"="+v.Value)
	}
	if len(ports) > 0 {
		p["ports"] = strings.Join(ports, "\n")
	}
	if len(vols) > 0 {
		p["volumes"] = strings.Join(vols, "\n")
	}
	if len(env) > 0 {
		p["env"] = strings.Join(env, "\n")
	}
	if t.WebUI != "" {
		p["webui"] = t.WebUI
	}
	return p
}

// CatalogFromCache / caching live in the app package (they touch paths + a
// mutex); this file stays pure parsing + fetch.
