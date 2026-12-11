// icons.js — inline SVG sprite (FA-like subset), self-hosted, no CDN.
// Usage: icon('hdd') -> <svg class="ic"><use href="#i-hdd"/></svg>

export const ICONS = {
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  'bell-off': '<path d="M6 9a6 6 0 0 1 9-5"/><path d="M18 12V9"/><path d="M4 15s2-1 2-6"/><path d="M3 3l18 18"/>',
  power: '<path d="M12 3v9"/><path d="M7.7 6.3a7 7 0 1 0 8.6 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 4v4h-4M3 20v-4h4"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.5L16.5 9"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  alert: '<path d="M12 3l9.5 17H2.5z"/><path d="M12 9v5M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  pencil: '<path d="M4 20h4L20 8l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  cog: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  download: '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  upload: '<path d="M12 21V9"/><path d="M7 13l5-5 5 5"/><path d="M4 4h16"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/>',
  'chevron-down': '<path d="M6 9l6 6 6-6"/>',
  'chevron-right': '<path d="M9 6l6 6-6 6"/>',
  docker: '<path d="M4 13h14a4 4 0 0 0 .5-3M4 13l1.5 4.5A4 4 0 0 0 9.3 20h5a5 5 0 0 0 4.7-3.4"/><rect x="6" y="8" width="3" height="3"/><rect x="10.5" y="8" width="3" height="3"/><rect x="10.5" y="4" width="3" height="3"/><rect x="15" y="8" width="3" height="3"/>',
  vm: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  hdd: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M6 12h6M16 12h1"/><path d="M6 17v-2M18 17v-2"/>',
  'hdd-x': '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M9 10l6 4M15 10l-6 4"/>',
  array: '<rect x="3" y="4" width="18" height="5" rx="1"/><rect x="3" y="10.5" width="18" height="5" rx="1"/><rect x="3" y="17" width="18" height="4" rx="1"/>',
  usb: '<path d="M12 21V7"/><path d="M9 21h6"/><path d="M12 7l-4 4V8l4-4 4 4v3z"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M4 10h3M4 14h3M17 10h3M17 14h3M10 4v3M14 4v3M10 17v3M14 17v3"/>',
  ram: '<rect x="3" y="8" width="18" height="8" rx="1"/><path d="M7 16v3M12 16v3M17 16v3M7 11v2M12 11v2M17 11v2"/>',
  thermo: '<path d="M14 14V6a2 2 0 1 0-4 0v8a4 4 0 1 0 4 0z"/><path d="M12 9v6"/>',
  net: '<path d="M12 20v-4"/><path d="M6 16h12a4 4 0 0 0-4-4H10a4 4 0 0 0-4 4z"/><path d="M9 8h6M12 8V4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  key: '<circle cx="8" cy="14" r="4"/><path d="M11 11l8-8 2 2-1.5 1.5L21 8l-2 2-2-2-1.5 1.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  mail: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M4 7l8 6 8-6"/>',
  users: '<circle cx="9" cy="9" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><path d="M16 7a3 3 0 0 1 0 6M17 19a6 6 0 0 0-2-4.5"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-8 8"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
  move: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  bug: '<path d="M8 8a4 4 0 0 1 8 0"/><rect x="7" y="8" width="10" height="10" rx="5"/><path d="M4 12h3M17 12h3M5 7l2 2M19 7l-2 2M5 17l2-2M19 17l-2-2"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M9 4v5h6V4M8 14h8v6H8z"/>',
  apps: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
  parity: '<path d="M4 6h7v12H4z"/><path d="M13 6h7v12h-7z"/><path d="M6 9h3M15 9h3M6 15h3M15 15h3"/>',
  cancel: '<circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/>',
  flag: '<path d="M6 21V4h11l-2 4 2 4H6"/>',
  wifi: '<path d="M4 10a12 12 0 0 1 16 0M7 13.5a8 8 0 0 1 10 0M10 17a4 4 0 0 1 4 0"/><path d="M12 20h.01"/>',
  swap: '<path d="M4 8h12l-3-3M20 16H8l3 3"/>',
  bolt: '<path d="M13 2L5 14h5l-1 8 8-12h-5z"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  tag: '<path d="M3 12l9-9 9 9-9 9z"/>',
  'log-out': '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 8l-4 4 4 4M6 12h9"/>',
  logo: '<rect x="3" y="5" width="18" height="4" rx="1"/><rect x="3" y="10.5" width="18" height="4" rx="1" opacity=".7"/><rect x="3" y="16" width="18" height="4" rx="1" opacity=".45"/>',
};

let installed = false;
export function installSprite() {
  if (installed || document.getElementById('ub-sprite')) return (installed = true);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'ub-sprite';
  svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = Object.entries(ICONS)
    .map(([k, d]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${d}</symbol>`)
    .join('');
  document.body.appendChild(svg);
  installed = true;
}

export const icon = (name, cls = '') =>
  ICONS[name] ? `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>` : '';
