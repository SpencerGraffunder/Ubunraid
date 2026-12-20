# Ubunraid HTTP API contract (v1 — FROZEN for UI work)

Base: same origin as UI. JSON everywhere. All timestamps RFC3339. Sizes in
bytes unless `*_pct` (0–100). All endpoints require auth session cookie unless
listed public. `GET /api/*` are read-only; `POST/PATCH/DELETE` mutate.

Errors: `{"error":{"code":"<stable_code>","message":"human"}}` + proper status.

## Session & auth

| Route | Method | Body | Notes |
|---|---|---|---|
| `/api/status` | GET | — | **public**: `{need_password:bool, insecure:bool, version}` — first-load bootstrap |
| `/api/password` | POST | `{password}` | first-run set, or change (authed) |
| `/api/login` | POST | `{user:"root", password}` | sets cookie; returns `{ok:true}`; 401 on bad |
| `/api/logout` | POST | — | clears cookie |
| `/api/me` | GET | — | `{user:"root", role:"admin"}` or 401 |

## State snapshot (the page-data workhorse)

`GET /api/state` → 200:

```json
{
  "server_time": "2026-12-10T14:00:00Z",
  "system": {
    "hostname":"ubunraid","version":"0.1.0","mode":"ssd|usb","ip":["192.168.4.50"],
    "kernel":"...","uptime_s":123,"cpu":{"model":"...","cores":8,"load1":0.4},
    "mem":{"total_b":0,"used_b":0},"temp_c":42.0,"parity_active":false,
    "update":{"available":false,"current":"0.1.0","latest":null}
  },
  "arrays":[{
    "name":"array1","state":"started|stopped|degraded|missing",
    "need_sync":true,"fs":"ext4",
    "sizes":{"total_b":0,"used_b":0,"free_b":0},
    "parity":[ {"slot":"parity","disk":{DISK}|null},
               {"slot":"parity2","disk":{DISK}|null} ],
    "disks":[ {"slot":1,"disk":{DISK}|null,"emulated":false} ],
    "cache":{"mode":"none|devices|bootfree|devices+bootfree","devices":[{DISK}],
             "bootfree":{"enabled":false,"offered":true,"size_b":0,"used_b":0},
             "used_b":0,"free_b":0},
    "op":{"action":"idle|sync|check|scrub|fix|rebuild|canceling",
          "pct":0.0,"mbps":0,"eta_s":0,"errors":0,"repaired":0,"dry":false,
          "started":null,"run_id":null},
    "last_op":{"action":"sync","result":"ok|error|cancelled","duration_s":0,"at":"...","errors":0},
    "mover":{"schedule":"daily","days":[0,1,2,3,4,5,6],"agedays":7,
             "last":{"at":"...","moved_files":0,"moved_b":0,"result":"ok"}},
    "history":[ {"at":"...","action":"check","result":"ok","duration_s":0,"errors":0} ]
  }],
  "shares":[{
    "name":"media","array":"array1","used_b":0,
    "comments":"","export":"auto|enabled|disabled","security":"public|private|secure",
    "cache":"prefer|only|avoid|disable","alerting":false
  }],
  "devices":[{DEV}],
  "notifications":[{N}],
  "services":{"smb":{"installed":true,"running":true},"nfs":{"installed":false},
              "docker":{"installed":true,"running":true,"containers":3,"running_containers":2},
              "vm":{"installed":false,"domains":0},"ftp":{"installed":false}},
  "settings_sections":["identification","display","access","web","smb","nfs",
                       "share","disk","syslog","smtp","scheduler","network",
                       "users","notifications","docker","vm","usb"]
}
```

`{DISK}` (a physical disk, assigned or free):

```json
{
  "id":"ata-WDC_WD80EFAX-...","dev":"/dev/sdf","transport":"sata|usb|nvme",
  "removable":false,"rotational":true,"size_b":8000000000000,
  "model":"WDC WD80EFAX","serial":"...","vendor":"...","fw":"...",
  "temp_c":34.0,"smart":"PASSED|UNKNOWN|FAILED",
  "fs":null|"ext4","mounted_on":null|"/mnt/array1/disk2","used_b":0,"free_b":0,
  "flags":["spinning|spinstopped|foreign_fs|member_of:array2"],
  "spin":"active|standby|sleep|unknown"
}
```

`{DEV}` = candidate device (subset of DISK fields: id, dev, transport,
removable, rotational, size_b, model, serial, fs, flags). A device is listed
in `devices[]` when not currently an assigned member of any array.

`{N}` notification: `{"id":"n-42","at":"...","level":"info|warn|error|alert",
"category":"parity|disk|mover|system|update","subject":"...","description":"...",
"ack":false}`

## Arrays

| Route | Body / notes |
|---|---|
| `POST /api/arrays` | `{name, fs, parity:[ids], disks:[ids], cache:{devices:[ids], bootfree:false, agedays:7}}` → 201 array object. Only valid while not started (a brand-new array always is). |
| `PATCH /api/arrays/{name}` | change assignments/fs/cache while **stopped** |
| `DELETE /api/arrays/{name}` | remove stopped array (config only, never wipes; `?wipe=none|quick` reserved) |
| `POST /api/arrays/{name}/start` | `{format_missing:false}` → begins start sequence (async; watch SSE) |
| `POST /api/arrays/{name}/stop` | async stop |
| `POST /api/arrays/{name}/parity` | `{action:"sync|check|scrub|fix", dry:false, disk:null|1...}` fix/check dry-run via `dry:true`; 409 if op active |
| `POST /api/arrays/{name}/parity/cancel` | graceful cancel |
| `POST /api/arrays/{name}/rebuild` | `{slot:N, target_device_id:"..."}` snapraid rebuild onto blank disk |
| `POST /api/arrays/{name}/mover/run` | run mover now (async) |

## Shares

`GET /api/shares` · `POST /api/shares {name,array,comments,export,security,cache}`
· `PATCH /api/shares/{array}/{name}` · `DELETE /api/shares/{array}/{name}`
(delete asks `{purge_data:false}`). Share names unique across arrays
(`409 share_name_taken`).

## Disks

- `POST /api/disks/identify` `{id, on:true|false}` (LED blink where supported)
- `POST /api/disks/smart` `{id, test:"short|long"}`
- `GET /api/disks/{id}/smart` → full smartctl json (best-effort passthrough)
- `POST /api/disks/spindown` `{id, minutes:0}` (0 = cancel)

## Settings sections

`GET /api/settings/{section}` and `PUT /api/settings/{section}` (full section
replace; unknown keys rejected). Sections (v1 fields):

- `identification`: `{hostname, comment, dns:{mode:"auto|manual",servers:[]}, timezone, locale, workgroup}`
- `display`: `{theme:"dark", date_format, temperature_unit:"c|f", default_page}`
- `access`: `{smb:{enabled,workgroup,extras,security:"user" },...}` — SMB and NFS get own sections; `access` holds `{ssh:{enabled,root:"no|prohibit-password"}, web:{port_http:80,port_https:0,https_enabled:false}}`
- `smb`: `{enabled, workgroup, min_protocol, max_protocol, guest_ok, enable_homes, extras:"raw smb.conf snippet"}`
- `nfs`: `{enabled, mountd_port, statd_port, locked:false, nfsv3:true, nfsv4:true, security:"sys"}`
- `share` (defaults for new shares): `{export, security, cache, enabledisk, include_hidden}`
- `disk`: `{default_fs:"ext4", spinup_groups, spindown_hours:0, enable_writecache, enable_trim, tcpdump:false, max_open_files}`
- `syslog`: `{retention_days, rotate_size_mb, remote_syslog:"", syslog_tcp:false}`
- `smtp`: `{enabled, host, port, user, password, from, tls}` (stored 0600)
- `scheduler`: `{parity_check:{month:"1|2|...|12",day:1..28,hour:0,priority:"normal"}, parity_scrub:{...}, mover:{...}, history_retention_days}`
- `network`: `{interfaces:[{name, dhcp, addr, gw, dns:[...] }], hostname}` — write generates netplan + `netplan apply`
- `users`: `{users:[{name, role:"user|admin", smb:true, expires, ssh_keys:[]}]}` CRUD via `PUT` whole list
- `notifications`: `{ack_threshold:"info", webhook_url:"", discord_webhook:"", telegram:"", smtp_use:false, parity_summary:true, alerts:{temp_warn:55, temp_crit:65, fill_warn:90}}`
- `usb`: `{mode:"auto|usb|ssd", measures:{journald_volatile:true, log_tmpfs:true, zram:true, batched_state:true}}` (read-only view when auto)
- `docker`: `{enabled, disk_image_path, host_access:true, compose_dirs:[]}`
- `vm`: `{enabled, default_image_dir, default_iso_dir, bridge:"br0"}`

## Devices & system

- `GET /api/devices` → fresh `{DEV}[]` (state also embeds a cached copy)
- `GET /api/system` → `{processes:[{pid,user,cpu,mem,cmd}], disk_queue, shares_usage:[...]}` (Processes page)
- `GET /api/logs/{name}?tail=500` — names: `syslog` (journal), `dmesg`,
  `ubunraid`, `snapraid:<array>`, `smb`, `nfs`, `mover:<array>` → `{lines:[...]}`
- `GET /api/sysinfo` → `{pci:[...], usb:[...], nvme:[...], cpu_flags, dmidecode}` (raw-ish tables for Info page)
- `GET /api/search?q=` → `{hits:[{page,label,href}]}` (client mostly local; server for arrays/shares/containers)
- `POST /api/system/{reboot|shutdown|powerdown}`
- `POST /api/backup/export` → zip of config (streamed). `POST /api/backup/import` multipart zip.
- `GET /api/diagnostics` → streamed tar.gz (logs + configs, sanitized).

## Docker / VM (honest capability)

- `GET /api/docker/summary` · `GET /api/docker/containers` ·
  `POST /api/docker/containers/{id}/{start|stop|restart|remove}` ·
  `GET /api/docker/containers/{id}/logs?tail=200&follow=1` (follow = SSE) ·
  `POST /api/docker/install` (async apt job → SSE `job`) ·
  `POST /api/docker/apps` (create container from form) ·
  `GET /api/docker/apps` (saved app configs). `503 not_installed` when absent.
- `GET /api/vm/domains`, `POST /api/vm/domains/{name}/{start|stop|shutdown}`,
  `POST /api/vm/install` (apt libvirt), `POST /api/vm/domains` (XML-lite create
  — v1 stub: 501 with message).

## SSE stream — `GET /api/events`

`text/event-stream`; events (JSON payloads):

| event | payload |
|---|---|
| `hello` | `{server_time}` |
| `state` | full `GET /api/state` snapshot, ≤2/s after dirty, ≥3 s between |
| `parity` | `{array,action,pct,mbps,eta_s,errors,run_id}` — up to 5/s (progress bar smoothness) |
| `op` | `{array, kind:"started|finished|error", ...}` toast + log row |
| `notify` | one `{N}` object |
| `disk` | `{id, event:"added|removed|temp|smart"}` (debounces full refresh) |
| `job` | `{id,label,step,pct}` (apt installs, mover runs, rebuilds) |

Client keeps last snapshot; on gap/`retry` does `GET /api/state`.

## Community Applications — `/api/apps/*` (issue #3 / #14)

| Route | Behavior |
| --- | --- |
| `GET /api/apps/catalog?q=&category=&sort=downloads\|updated\|name&limit=&offset=` | Search/browse the CA `applicationFeed.json`. Always served from the daemon's disk cache (`var/lib/ubunraid/apps-feed.json`, 12 h TTL, background refresh when stale, stale-on-error). Plugin entries and `blacklisted`/`deprecated` repositories are filtered exactly as CA filters them. Shape: `{info:{fetched,updated,count,stale,last_error}, categories:[{name,count}], total, items:[{name,repository,overview,categories,downloads,updated,icon,webui,support,project,template}]}`. `503 catalog_unavailable` when nothing is cached and the feed is unreachable. |
| `POST /api/apps/refresh` | Force a synchronous re-pull. `502 feed_unreachable` keeps serving the cached copy. |
| `GET /api/apps/template?url=&name=&repository=` | Fetch + parse the app's **author template XML** and return `{template, preset}`. `url` is allowlisted to `https://raw.githubusercontent.com` — the daemon is never a general fetch proxy for feed-supplied URLs. `preset` pre-fills `POST /api/docker/apps`'s review form; nothing installs without that review. |

Feed URL override: `settings.apps.feed_url` in `config.json` (default: the
canonical CA feed). Icons are NOT proxied — the SPA renders letter tiles so
`img-src 'self'` CSP holds.

## Reserved for M2+ (do NOT build UI flows yet, stub links allowed)

`/api/update*` (OTA), `/api/encript*` (disk encryption), `/api/ap*` (wireless),
`/api/wol`, `/api/vpn`, `apikey` CRUD, FTP settings writes.

## Implementation status notes (2026-12-10)

- `POST /api/docker/apps` (container create-from-form) and
  `POST /api/vm/domains` (XML-lite create) are contract slots the UI
  submits to but the daemon has not provisioned yet; they answer
  `405`/`404` with the standard error envelope (M2 milestones).
  Everything the pages call today — `GET /api/docker/apps`,
  `GET /api/vm/domains`, `POST /api/vm/domains/{name}/{action}`,
  `POST /api/vm/install` — is live.
- Unknown `/api/*` paths always answer with the JSON error envelope
  (`404 not_found`), never the SPA fallback HTML.

### Addenda (2026-12-11, hardening pass — additive, backward compatible)

- `POST /api/password` and `POST /api/users/root/password` additionally
  accept `current_password`; once a credential exists it is REQUIRED
  (`403 current_password_required` otherwise; first-run setup is exempt).
  Rotating the password revokes every issued session; the acting browser
  receives a fresh cookie in the response.
- `POST /api/login` enforces a per-IP lockout: repeated failures yield
  `429 try_later` with `Retry-After` (parallel attempts while a
  verification is in flight are also `429`).
- Every response carries `Content-Security-Policy` (`default-src 'self'`,
  `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`; all `/api/*` responses are `Cache-Control:
  no-store`.
- Missing-member semantics: `POST /api/arrays/{name}/start` accepts
  `allow_missing` → array boots `degraded` with `emulated: true` slots in
  the snapshot; a degraded array accepts only `rebuild` as parity action
  (`sync`/`check`/`scrub` are refused to protect parity).
- `cache.missing` in `/api/state` is true when a configured cache device
  is absent **or its mount is IO-dead** (detached device whose mount
  survived as EIO).
- `POST /api/arrays/{name}/rebuild` accepts `target_device_id` (assign +
  format a spare, then parity-restore onto it);
  `POST /api/arrays/{name}/cache/replace {device_id}` is live (format a
  spare into the dead cache slot; data not parity-protected by design).

## Implementation status notes (2026-12-11, hardening pass 2 — additive, backward compatible)

- Mover is an operation now: `POST /api/arrays/{name}/mover` still answers
  `202` immediately, but the run reserves the array op slot — parity
  actions during a move answer `409 busy` — and a move that relocated
  files sets `need_sync` on the array.
- Destructive-op guard: format-on-start and rebuild-with-target refuse a
  device that is the install disk or hosts any mounted partition outside
  `/mnt/.ubunraid` (`op_failed` message contains `refusing to format`).
- Backup export is `tar.gz` delivered as JSON field `archive` (the frozen
  `zip` wording above describes intent, not the wire format);
  `GET /api/backup/export` is accepted in addition to `POST`. Secrets
  (`smtp.password`, webhook URLs, ssh keys) export as `[redacted]`.
- Backup import stages the archive, parses + validates the candidate
  `config.json` (names, device ids, array/share cross-refs) and only then
  swaps it in: an invalid or hostile archive answers `bad_config` and the
  live config is untouched.
- `POST /api/notifications/ack` accepts optional `{"id": "n-12"}` to ack a
  single notification; absent or `"*"` acks all.
- Log channels are per array: `GET /api/logs/snapraid:<array>` returns
  that array's parity log only (alias of channel `parity:<array>`);
  `mover:<array>` likewise.
- `PUT /api/settings/{section}` changes service state (sshd, smbd,
  nfs-server) only when the submitted JSON explicitly carries the
  `enabled` key — partial payloads no longer disable services.
- `POST /api/users/{user}/password`: for `root` this endpoint enforces the
  same `current_password` rule as `/api/password`
  (`403 current_password_required`) and the ≥6-char minimum; Samba user
  names are validated.
- `GET /api/diagnostics` bundles the config redacted exactly like the
  backup export.
- `POST /api/arrays/{name}/cache/replace` now also rebuilds the mergerfs
  pool mount after formatting the spare: the fresh branch (same mountpoint,
  new filesystem) is adopted by the running pool, so cache-first writes
  resume without an array restart. The operation includes a brief pool
  remount window.
