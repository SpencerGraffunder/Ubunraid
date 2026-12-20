# UI parity map — Unraid 7 → Ubunraid

Ground truth used to build this map (kept in the lab, not in the repo):
Unraid 7.4.1 `bzmodules` extracted webroot
(`/usr/local/emhttp/plugins/dynamix/*.page`, `webGui/styles/default-*.css`)
plus a local Unraid evaluation VM. **No Unraid code or assets are copied** —
look & feel is imitated; fonts are the open-licensed Bitstream Vera set.

## Top-level navigation (identical order & casing to Unraid 7)

`MAIN · SHARES · APPS · DOCKER · VMs · ACTIVITY · SETTINGS · TOOLS`
right side: search box · notifications bell (count) · ping icon · user/power menu.
Bottom-left status strip: server identity, load, parity state.

SETTINGS expands to a two-column panel (like Unraid): System group
(Display, Identification, Date & Time→Identification, Network Settings,
Access, SMB, NFS, FTP, Users, Schedule, Syslog, SMTP email, Web terminal),
Services group (Docker, VM Manager), Notifications group (Notifications,
SMTP), Logging (Syslog settings), VMs (VM Manager, CPU pinning stub),
WebUI (Settings, Language stub), User access (Users, User Preferences stub).

## Page-by-page map

| Unraid page (.page) | Ubunraid route | Status |
|---|---|---|
| Main.page / Dashboard.page | `#/Main` | **v1 full**: one card-stack per array: Management Access strip on top; per array: parity management (op dropdown, Start/Stop, status bar w/ progress), disk table (slot, device, model+serial, size, fs, used, avail, temp, last-check history dots, identify LED), Add Array button (the multi-array feature), cache devices table + bootfree toggle, System devices, parity history, log tail |
| Shares.page / ShareList / ShareEdit | `#/Shares` | **v1 full**: share table (name, array badge, security, cache, export, comments, usage, open/move/edit/delete) + edit dialog with every Unraid field (export auto/enabled/disabled × split levels replaced by array+cache policy), Add Share |
| — (Unraid has one array) | `#/Main` "Add Array" wizard | **v1 exclusive feature**: name, pick parity (0–2), pick data disks (any count), pick cache, fs; second array etc. |
| Flash.*/Boot.* | `#/Boot` | **v1 full**: boot device identity (badge SSD/USB-protected), usage, mode measures list w/ status, config backup/export/import, boot params view |
| Settings.page menu | `#/Settings/*` | **v1**: Identification, Display, Access(SSH/Web), SMB, NFS, Share defaults, Disk settings, Scheduler, Syslog, SMTP, Network, Users, Notifications, WebUI, USB mode. `Date&Time` folded into Identification; FTP stub page; "Web terminal" = real xterm.js wired to daemon pty (M2 — link shows Coming-soon badge) |
| Docker.page / Settings Docker | `#/Docker` | **v1 core**: containers table (icon, name, status, stats, repo, manage buttons, logs modal), container add form (name/image/env/volumes/ports/net), app templates list = local JSON (no CA store in v1), Docker settings page (enable/install via apt job) |
| VMs.page | `#/VMs` | v1 honest stub: capability state, install button (libvirt job), domains table when present, add-VM form disabled with roadmap note (M3) |
| Apps.page | `#/Apps` | **implemented**: CA feed browse + search (terms across name/repo/overview/category, category chips, sort by downloads/updated/name), app detail dialog, and **Add container** which parses the app's author template and pre-fills the Docker review form (issues #3/#14). CA icons intentionally not loaded (CSP `img-src 'self'`) — letter tiles instead |
| Activity.page | `#/Activity` | **v1**: event timeline (notifications history), parity timeline chart (bars per run w/ result color), update history placeholder, syslog tail |
| Tools.page menu | `#/Tools/*` | **v1**: Syslog viewer, System Info (devices/lspci/lsusb/lsmod tables), Docker/VM logs links, New Dev stub, Parity History, Share Info (usage), Apply updates stub, Diagnostics (download tar.gz), Search, Terminal stub, Prohibited ports (from settings), Logs (rotate/delete), Permission manager stub (M2) |
| Login / set-password | `#/login` | **v1**: forced set-root-password screen when unset (same flow as Unraid 7.4.1), explicit unprotected-mode escape hatch w/ persistent warning chip |

## Visual spec (clone, not copy)

Palette/typography cloned from stock `default-color-palette.css` +
`default-dynamix.css` (lab copies: `~/Ubunraid-lab/ref/css/*.css`):

- Dark base near-black `#202223`-family, slightly lighter cards `#333`-family,
  blue accent `#0072c6`-family, green `#7ec20c`-family for OK states, amber
  warnings, red `#f81212`-family alerts (read the CSS file for exact tokens —
  it is authoritative over this line).
- Font stack: Bitstream Vera Sans (open license, bundled subset) fallback
  sans; uppercase small-caps section headers; 4–6 px radius cards; thin 1px
  borders; table rows alternate subtle shade; status pills.
- Layout: fixed 48 px top bar (logo left, nav tabs, search+icons right),
  content max-width 1400 px centered on a subtle dotted-grid background,
  sub-nav strip under header per page, right-justified form buttons like
  Unraid's dialogs (Apply/Cancel bottom-right).
- Icons: self-hosted FA-like icon subset (inline SVG sprite); no external CDNs.

## Responsiveness budget (product requirement)

- Initial HTML < 15 KB (app shell + inline critical CSS), bundle < 150 KB,
  fonts < 60 KB — all served from the NAS itself with precompressed `.br`
  next to originals; first meaningful paint < 1 s on 5 Mbps.
- Every list/detail transition = client-side route + fetch of one small API
  section; zero full-page loads after boot. Parity bars animate from SSE only.
- Skeleton rows rendered before data arrives; optimistic UI for toggles.

## Interaction parity notes (things Unraid users expect)

- Disk-slot dropdowns show free devices with size/model; incompatible choices
  (smaller than existing member when parity present) are blocked with tooltip.
- Array operations gated like Unraid: assignments editable only while stopped;
  parity ops dropdown disabled while running; cancel is graceful with note.
- Toasts bottom-right + bell history; confirm dialogs for destructive actions;
  "This array needs a sync" banner after changes.
- Search (top bar) filters pages, arrays, shares, containers locally, instant.
- All tables sortable + state-persistent; dark theme only in v1 (Unraid parity:
  theme picker exists, only "Dark" shipped + "Coming soon" others).
