# Ubunraid web UI

The web frontend for Ubunraid — a tiny, fast SPA that looks and behaves like the
Unraid 7 webGUI but drives a stock Ubuntu Server NAS (snapraid + mergerfs)
through the Ubunraid daemon.

* **Contract version:** `API.md v1` (see `../docs/API.md`). Every request, field
  name and SSE event in this directory follows that file exactly; nothing here
  invents endpoints.
* **No build step, no framework, no bundler, no CDN.** ES modules loaded
  straight from disk, inline SVG sprite, locally subset fonts.
* **Nothing reaches the internet.** No external URL appears in any file; the UI
  is fully usable on an air-gapped LAN.

## Preview it without a backend

```sh
cd Ubunraid/webui
python3 -m http.server 8088 -d .
# then open:
#   http://127.0.0.1:8088/?mock=1          rich two-array demo (default)
#   http://127.0.0.1:8088/?mock=min        no arrays yet → Add Array CTA
#   http://127.0.0.1:8088/?mock=usb        USB boot mode (Boot page measures)
#   http://127.0.0.1:8088/?mock=1&pw=1     first run → forced set-password
#   http://127.0.0.1:8088/?mock=1&insec=1  running unprotected (warning chip)
#   http://127.0.0.1:8088/?mock=1&mockspeed=0   freeze the parity simulation
```

`?mock=…` swaps the API transport (`js/api.js` → `setTransport`) for
`js/mock.js`, a full in-browser simulator: 40+ routes, SSE event stream, parity
progress that actually advances, temp jitter, notifications, docker lifecycle,
settings writes with schema-ish validation (unknown key → `400 unknown_key`).
Page navigation, dialogs, sorting and optimistic toggles all behave exactly as
they will against the daemon — the only thing replaced is the network.

Parity bars move **only** from SSE `parity` events; the mock emits those on a
250 ms timer, which is why the bars animate in preview.

## How the Go daemon embeds it

```go
//go:embed all:webui
var webuiFS embed.FS
```

Serve `webui/` as the document root, `index.html` for `/` and for any unknown
non-`/api/` path (the router is hash-based, so a 404 fallback is enough), and
keep `/api/*` for the daemon. Exclude the dev-only paths from a release build:

| path | ship? | why |
| --- | --- | --- |
| `index.html`, `css/`, `js/` (except `js/mock.js`), `fonts/` | yes | the app |
| `js/mock.js` | optional | dev preview; 22 KB min, never loaded unless `?mock=` is present |
| `fixtures/` (248 KB), `.preview/`, `dev/` | no | mock data, screenshots, test harness |

Serve with `Cache-Control: no-cache` on `index.html`, long `immutable` on
`css/`, `js/`, `fonts/` (they are content-versioned by release), and enable
gzip/brotli — the first load is 29 KB gzipped, plus one 19.8 KB font.

## File map

```
index.html            app shell, 8.1 KB: inline critical CSS tokens, boot
                      skeleton, splash → app handoff
css/app.css           the whole design system (28 KB source / 26 KB min / 6 KB gz):
                      Unraid 7 dark palette, tables, cards, forms, pills,
                      parity bars, dialogs, toasts, skeletons, 400 px layout
js/
  main.js             bootstrap: mock detection → /api/status → /api/me →
                      router + chrome + SSE; auth guard for the 3 states
  api.js              fetch wrapper; ApiError{code,status,path}; transport is
                      swappable (that is how the mock hooks in)
  sse.js              EventSource client: hello/state/parity/op/notify/disk/
                      job, exponential backoff (≤30 s), resync via GET
                      /api/state after >15 s gaps, reconnect after >45 s
  store.js            pub/sub state: snapshot, parity map, jobs, prefs, rev
  router.js           hash router, lazy route chunks, NAV, SETTINGS_MENU,
                      TOOLS_MENU, guard + bare pages
  ui.js               topbar (nav/search/bell/power), Table (sortable + sort
                      persisted), dialog, confirm, toast, parity bar, gauges,
                      forms, skeletons, pills, optimistic toggles, status strip
  util.js             byte/duration/rate/temp/date formatting, escaping,
                      localStorage, sort helper
  icons.js            ~80 inline SVG icons → one sprite, <use href="#i-…">
  mock.js             dev-only in-browser backend (see above)
  pages/
    main.js           #/Main — management access strip, one card per array
                      (parity ops, 13-column disk table, cache, mover, parity
                      history, log tail), free devices, Add Array wizard
    shares.js         #/Shares — table + edit/add dialogs
    apps.js           #/Apps — nav parity placeholder (feed is planned)
    docker.js         #/Docker — containers, logs, add form, templates,
                      "not installed" path with apt progress
    vms.js            #/VMs — capabilities, libvirt install, domains
    activity.js       #/Activity — event timeline, parity timeline chart, syslog
    settings.js       #/Settings[/section] — menu + one form per section,
                      users CRUD, netplan interface editor
    tools.js          #/Tools[/section] — log viewers, system info, parity
                      history, share usage, search, ports, diagnostics, stubs
    boot.js           #/Boot — boot device identity, wear measures, config backup
    login.js          #/login — set-password (first run) + login
fixtures/             48 JSON files matching API.md shapes + _gen.mjs (regenerator)
                      state-rich.json / state-min.json / state-usb.json + one
                      file per settings section, log, docker/vm/sysinfo/search
fonts/                Bitstream Vera subset (39.5 KB both faces) + licence
dev/                  validate.mjs (static checks), Playwright smoke / interaction /
                      style-audit harness, and the screenshot script
.preview/             screenshots taken by the harness (Chromium, 1440×900 + 400 px)
```

## Verifying

```sh
node dev/validate.mjs .                    # static: imports/exports, icon keys,
                                           # asset refs, external URLs, fixtures parse
python3 -m http.server 8088 -d . &         # then:
node dev/smoke.mjs                         # every route: render + console/network errors
node dev/interact.mjs                      # 38 flow checks, exits non-zero on failure
node dev/style-audit.mjs                   # computed styles: palette tokens applied,
                                           # Bitstream loaded, 48px topbar, no overflow
node dev/shots.mjs                         # refresh .preview/
```

`dev/*` need Playwright (`npm i -g playwright && npx playwright install chromium`);
set `PLAYWRIGHT_DIR` or `BASE` to point them somewhere else.

Latest run on this machine (Chromium 159 via Playwright, 2026-12-10):
`validate.mjs` → all static checks passed; `smoke.mjs` → 21 routes rendered,
**0 console/page/network errors**; `interact.mjs` → **38 passed, 0 failed, 0
runtime errors**, including logout→login round trip, wrong-password refusal,
first-run set-password, settings Apply/dirty/revert, users CRUD, netplan editor,
log tail + follow, search, parity bar animating from SSE, starting a parity
check, the Add Array wizard, empty-state CTA, share edit, sort persistence,
container stop/start + logs, bell ack-all, and no horizontal overflow at 400 px;
`style-audit.mjs` → body `#1d1b1b`/`#f2f2f2`, Bitstream Vera Sans loaded, 13 px
body text, uppercase 11 px table headers, 48 px topbar, 0 px horizontal overflow.


## Budget

Measured with esbuild minify + gzip:

| | target | actual |
| --- | --- | --- |
| `index.html` | < 15 KB | 8.1 KB raw (3.1 KB gz) |
| CSS | < 25 KB min | 26.3 KB min (6.2 KB gz) — 1.3 KB over, 178 classes, no dead rules |
| JS all routes | — | 195 KB min, 63 KB gz |
| JS first load | — | 55 KB min, **19.9 KB gz** (route pages are lazy chunks, 37 KB gz total) |
| Fonts | < 60 KB | 39.5 KB (both faces, latin + latin-ext subset) |
| Ship raw | ~250 KB | 244 KiB (html + css + min js + fonts) |
| First load on 5 Mbps | < 1 s | ≈29 KB gz ≈ 0.05 s transfer (0.08 s with a font) |

## Multi-array, and where this UI deliberately differs from Unraid

* Unraid has exactly one array. Ubunraid has N: `#/Main` stacks one card per
  array, each with its own parity state, mover, cache pool, shares and history,
  and the **Add Array wizard** (name → parity 0–2 → data disks → cache or
  "free space on the boot drive" → filesystem → review) is the flagship flow.
  The bootfree option hides itself when `system.mode == "usb"`.
* Parity is per array, so the status strip shows one bar per running operation
  and the SSE `parity` events carry `array` — bars never interpolate locally,
  they render exactly what the daemon said.
* Everything the v1 API cannot do yet says so on screen instead of faking it:
  FTP settings, VM creation (`501`), update apply, apikeys, log deletion and the
  terminal are labelled `soon`/`M2` with the reason and the reserved endpoint.

## Contract ambiguities hit while building (daemon owner should rule)

1. **`/api/system` shape.** API.md lists `/api/system` as "live stats" without
   field names. The UI reads `processes[] {pid,user,cpu,mem,cmd}`,
   `disk_queue{dev:{}}` and `shares_usage[] {name,array,used_b,files,newest}`
   (Tools → System Info / Share Usage). If the daemon prefers different keys,
   those two tables are the only consumers.
2. **Boot device identity.** The Boot page wants `system.boot`
   (`{device, size_b, model, is_usb, fs, used_b, total_b, wear_pct}`) plus
   `settings.usb.measures`. API.md has `settings.usb` but no `system.boot`.
3. **`settings.users` round-trip.** The contract exposes users only as part of
   `settings/access`. The Users page reads/writes a `users` section
   (`{users:[{name,role,smb,expires,ssh_keys}]}`); if users must live under
   `access`, that one field moves.
4. **Per-array log names.** `GET /api/logs/{name}` accepts
   `snapraid:<array>` / `mover:<array>`; the UI also tolerates the dashed form.
   Pick one and the UI follows.
5. **Diagnostics + backup download.** `GET /api/diagnostics` and
   `POST /api/backup/export` are used as direct binary downloads (blob → save
   as). No JSON envelope is expected there.
6. **Network write semantics.** `PUT /api/settings/network` replaces
   `{hostname, interfaces[]}` and can cut the session. The UI warns and relies
   on the daemon's rollback; no separate confirm-token endpoint exists in v1.

None of these are blockers — each has exactly one consumer in the UI.
