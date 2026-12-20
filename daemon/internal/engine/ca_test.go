package engine

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testFeed = `{
  "apps": 5,
  "last_updated_timestamp": 1797740068,
  "last_updated": "2026-12-19 11:11",
  "categories": [{"Cat":"MediaServer:","Des":"Media Servers"}],
  "applist": [
    {"Name":"Vaultwarden","Repository":"dani-garcia/vaultwarden","Overview":"Unofficial Bitwarden compatible server",
     "CategoryList":["Tools-Utilities","Network"],"downloads":987654,"LastUpdateScan":1797000001,
     "Icon":"https://raw.githubusercontent.com/x/icon.png","WebUI":"http://[IP]:[PORT:80]/",
     "Support":"https://forums/s","Project":"https://github.com/dani-garcia/vaultwarden",
     "TemplateURL":"https://raw.githubusercontent.com/x/vaultwarden.xml","ExtraSearchTerms":"password bitwarden"},
    {"Name":"Jellyfin","Repository":"jellyfin/jellyfin","Overview":"The Free Software Media System",
     "CategoryList":["MediaServer:Video"],"downloads":500000,"LastUpdateScan":1797000002,
     "TemplateURL":"https://raw.githubusercontent.com/y/jellyfin.xml"},
    {"Name":"BadApp","Repository":"evil/blocked","Overview":"blacklisted repo should never appear",
     "CategoryList":["Tools-Utilities"],"downloads":9999999,"LastUpdateScan":1797000003,
     "TemplateURL":"https://raw.githubusercontent.com/z/bad.xml"},
    {"Name":"OldApp","Repository":"dead/app","Overview":"deprecated repo should never appear",
     "CategoryList":["Tools-Utilities"],"downloads":8888888,"LastUpdateScan":1797000004,
     "TemplateURL":"https://raw.githubusercontent.com/z/old.xml"},
    {"Name":"SomePlugin","Repository":"plug/in","Plugin":true,"Overview":"plugins are not docker apps",
     "CategoryList":["Plugins"],"downloads":7777777,"LastUpdateScan":1797000005}
  ],
  "repositories": {},
  "blacklisted": {"evil/blocked": "malware"},
  "deprecated": {"dead/app": "end of life"}
}`

func TestParseCAFeedFilters(t *testing.T) {
	c, err := ParseCAFeed([]byte(testFeed))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if c.Count() != 2 {
		t.Fatalf("want 2 installable apps (blacklist/deprecated/plugin removed), got %d", c.Count())
	}
	items, total := c.Search("", "", "", 50, 0)
	if total != 2 || items[0].Name != "Vaultwarden" {
		t.Fatalf("default sort should lead with highest-download non-filtered app: %+v", items)
	}
	if c.Updated != 1797740068 {
		t.Fatalf("feed timestamp not carried: %d", c.Updated)
	}
}

func TestCAFeedSearchCategorySort(t *testing.T) {
	c, err := ParseCAFeed([]byte(testFeed))
	if err != nil {
		t.Fatal(err)
	}
	items, total := c.Search("bitwarden", "", "", 50, 0)
	if total != 1 || items[0].Repository != "dani-garcia/vaultwarden" {
		t.Fatalf("ExtraSearchTerms must be searchable: %+v", items)
	}
	items, total = c.Search("", "MediaServer:Video", "", 50, 0)
	if total != 1 || items[0].Name != "Jellyfin" {
		t.Fatalf("category filter broken: %+v", items)
	}
	items, _ = c.Search("", "", "name", 50, 0)
	if items[0].Name != "Jellyfin" { // J < V
		t.Fatalf("name sort broken: %+v", items)
	}
	if got := c.Categories(); len(got) != 3 { // Tools-Utilities, Network, MediaServer:Video
		t.Fatalf("category aggregation wrong: %+v", got)
	}
}

func TestParseCATemplate(t *testing.T) {
	xmlDoc := `<?xml version="1.0" encoding="utf-8"?>
<Container version="2">
  <Name>Vaultwarden</Name>
  <Repository Tag="latest">dani-garcia/vaultwarden</Repository>
  <Registry>https://hub.docker.com/r/dani-garcia/vaultwarden/</Registry>
  <Icon>https://x/icon.png</Icon>
  <Category>Tools-Utilities</Category>
  <WebUI>http://[IP]:[PORT:80]/</WebUI>
  <Overview>The unofficial Bitwarden server.</Overview>
  <Support>https://forums/s</Support>
  <Project>https://github.com/dani-garcia/vaultwarden</Project>
  <Port><ContainerPort>80</ContainerPort><Default>8384</Default><Mode>tcp</Mode></Port>
  <Path><Target>/data</Target><Default>/mnt/array1/vaultwarden/data</Default><Mode>rw</Mode></Path>
  <Path><Target>/etc/letsencrypt</Target><Default></Default><Mode>ro</Mode></Path>
  <Variable><Name>DOMAIN</Name><Default>v.example.com</Default></Variable>
  <Device><Value>/dev/dri</Value></Device>
</Container>`
	tm, err := ParseCATemplate([]byte(xmlDoc))
	if err != nil {
		t.Fatalf("template parse: %v", err)
	}
	if tm.Repository != "dani-garcia/vaultwarden" || tm.Tag != "latest" {
		t.Fatalf("repo/tag: %+v", tm)
	}
	if len(tm.Ports) != 1 || tm.Ports[0].Host != "8384" || tm.Ports[0].Container != "80" || tm.Ports[0].Proto != "tcp" {
		t.Fatalf("ports: %+v", tm.Ports)
	}
	if len(tm.Paths) != 2 || tm.Paths[1].Mode != "ro" {
		t.Fatalf("paths: %+v", tm.Paths)
	}
	if len(tm.Vars) != 1 || tm.Vars[0].Name != "DOMAIN" {
		t.Fatalf("vars: %+v", tm.Vars)
	}
	if len(tm.Device) != 1 || tm.Device[0].Value != "/dev/dri" {
		t.Fatalf("devices: %+v", tm.Device)
	}
	p := ContainerPreset(CAApp{Name: "Vaultwarden", Repository: tm.Repository}, tm)
	if p["image"] != "dani-garcia/vaultwarden:latest" || p["name"] != "vaultwarden" {
		t.Fatalf("preset identity: %+v", p)
	}
	if p["ports"] != "8384:80/tcp" {
		t.Fatalf("preset ports: %q", p["ports"])
	}
	if !strings.Contains(p["volumes"], "/mnt/array1/vaultwarden/data:/data:rw") {
		t.Fatalf("preset volumes: %q", p["volumes"])
	}
	if p["env"] != "DOMAIN=v.example.com" {
		t.Fatalf("preset env: %q", p["env"])
	}
}

func TestParseCATemplateV2Config(t *testing.T) {
	// Real-world templating v2 shape (selfhosters vaultwarden, trimmed):
	// everything is a <Config Type="…"> and tags live in <Branch>.
	xmlDoc := `<?xml version="1.0"?>
<Container version="2">
  <Name>vaultwarden</Name>
  <Repository>vaultwarden/server</Repository>
  <Registry>https://hub.docker.com/r/vaultwarden/server/</Registry>
  <Support>https://forums/x</Support>
  <Project>https://github.com/dani-garcia/vaultwarden/</Project>
  <Branch>
    <Tag>latest</Tag>
    <TagDescription>default</TagDescription>
  </Branch>
  <Branch><Tag>alpine</Tag></Branch>
  <Overview>Vaultwarden is a Bitwarden server API implementation.&#xD;
    more text</Overview>
  <Category>Tools:</Category>
  <WebUI>http://[IP]:[PORT:80]/admin</WebUI>
  <Config Name="WebUI HTTP Port" Target="80" Default="4743" Mode="tcp" Type="Port" Required="true" Mask="false"/>
  <Config Name="Storage" Target="/data" Default="/mnt/user/appdata/vaultwarden" Mode="rw" Type="Path"/>
  <Config Name="SIGNUPS_ALLOWED" Target="SIGNUPS_ALLOWED" Default="true|false" Type="Variable"/>
  <Config Name="ADMIN_TOKEN" Target="ADMIN_TOKEN" Default="" Type="Variable" Mask="true"/>
  <Config Name="GPU" Target="/dev/dri" Type="Device"/>
</Container>`
	tm, err := ParseCATemplate([]byte(xmlDoc))
	if err != nil {
		t.Fatalf("v2 parse: %v", err)
	}
	if tm.Tag != "latest" { // from first <Branch>
		t.Fatalf("branch tag: %q", tm.Tag)
	}
	if len(tm.Ports) != 1 || tm.Ports[0].Host != "4743" || tm.Ports[0].Container != "80" {
		t.Fatalf("v2 ports: %+v", tm.Ports)
	}
	if len(tm.Paths) != 1 || tm.Paths[0].Host != "/mnt/user/appdata/vaultwarden" {
		t.Fatalf("v2 paths: %+v", tm.Paths)
	}
	if len(tm.Vars) != 2 || tm.Vars[0].Name != "SIGNUPS_ALLOWED" || tm.Vars[0].Value != "" {
		t.Fatalf("option-list default must blank out: %+v", tm.Vars)
	}
	if len(tm.Device) != 1 || tm.Device[0].Value != "/dev/dri" {
		t.Fatalf("v2 devices: %+v", tm.Device)
	}
	p := ContainerPreset(CAApp{Name: "vaultwarden"}, tm)
	if p["ports"] != "4743:80/tcp" {
		t.Fatalf("v2 preset ports: %q", p["ports"])
	}
	if !strings.Contains(p["volumes"], "/mnt/user/appdata/vaultwarden:/data:rw") {
		t.Fatalf("v2 preset volumes: %q", p["volumes"])
	}
}

func TestFetchCATemplateHostAllowlist(t *testing.T) {
	for _, bad := range []string{
		"http://raw.githubusercontent.com/x/y.xml",          // http
		"https://evil.com/raw.githubusercontent.com/x.xml",  // lookalike host
		"https://raw.githubusercontent.com.evil.com/x.xml",  // suffix trick
		"",                                                  // empty
	} {
		if _, err := FetchCATemplate(context.Background(), bad); err == nil {
			t.Fatalf("template fetch must reject %q", bad)
		}
	}
}

func TestFetchCAFeedHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(testFeed))
	}))
	defer srv.Close()
	data, err := FetchCAFeed(context.Background(), srv.URL)
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	c, err := ParseCAFeed(data)
	if err != nil || c.Count() != 2 {
		t.Fatalf("roundtrip: %v %+v", err, c)
	}
}
