// Playwright smoke test for the Ubunraid webui: visits every route in mock mode,
// collects console/page errors, screenshots each into webui/.preview/.
// Resolve Playwright from $PLAYWRIGHT_DIR, this repo's node_modules, or a global install.
async function loadPlaywright() {
  const cands = [
    process.env.PLAYWRIGHT_DIR && (process.env.PLAYWRIGHT_DIR + '/index.js'),
    'playwright',
    '/home/graffunder/.local/lib/node_modules/playwright/index.js',
  ].filter(Boolean);
  for (const c of cands) {
    try { const m = await import(c); return m.default ?? m; } catch { /* next */ }
  }
  throw new Error('playwright not found — npm i -g playwright && npx playwright install chromium');
}
const { chromium } = await loadPlaywright();


const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const OUT = new URL('../.preview/', import.meta.url).pathname;
const routes = [
  ['dashboard', '/?mock=1#/Dashboard'],
  ['dashboard-min', '/?mock=min#/Dashboard'],
  ['main', '/?mock=1#/Main'],
  ['main-rich', '/?mock=rich#/Main'],
  ['shares', '/?mock=1#/Shares'],
  ['apps', '/?mock=1#/Apps'],
  ['docker', '/?mock=1#/Docker'],
  ['vms', '/?mock=1#/VMs'],
  ['activity', '/?mock=1#/Activity'],
  ['settings', '/?mock=1#/Settings'],
  ['settings-identification', '/?mock=1#/Settings/identification'],
  ['settings-network', '/?mock=1#/Settings/network'],
  ['settings-users', '/?mock=1#/Settings/users'],
  ['settings-notifications', '/?mock=1#/Settings/notifications'],
  ['tools', '/?mock=1#/Tools'],
  ['tools-syslog', '/?mock=1#/Tools/syslog'],
  ['tools-info', '/?mock=1#/Tools/info'],
  ['tools-parity', '/?mock=1#/Tools/parity'],
  ['tools-search', '/?mock=1#/Tools/search?q=jelly'],
  ['boot', '/?mock=1#/Boot'],
  ['boot-usb', '/?mock=usb#/Boot'],
  ['main-min', '/?mock=min#/Main'],
  ['login', '/?mock=1#/login'],
];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(`[console.${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errs.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => errs.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) errs.push(`[http ${r.status()}] ${r.url()}`); });

const results = [];
for (const [name, path] of routes) {
  const before = errs.length;
  await page.goto(BASE + path, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(1400);
  const info = await page.evaluate(() => ({
    title: document.querySelector('#outlet .card-head h2, #login-card h2, h2')?.textContent?.trim() || '',
    outletLen: (document.querySelector('#outlet')?.innerHTML || document.body.innerHTML).length,
    cards: document.querySelectorAll('#outlet .card').length,
    rows: document.querySelectorAll('#outlet tbody tr').length,
    bars: document.querySelectorAll('#outlet .pbar, #outlet .bar').length,
    skeletons: document.querySelectorAll('.sk').length,
    hash: location.hash,
    chip: document.querySelector('#conn-chip')?.textContent?.trim() || '',
    nav: document.querySelectorAll('#nav a').length,
  }));
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: name === 'main' || name === 'settings' });
  const newErrs = errs.slice(before);
  results.push({ name, path, ...info, errs: newErrs.length });
  console.log(`${name.padEnd(24)} title=${JSON.stringify(info.title).slice(0, 42).padEnd(44)} cards=${String(info.cards).padStart(2)} rows=${String(info.rows).padStart(3)} skel=${info.skeletons} chip=${info.chip}${newErrs.length ? '  ERRS=' + newErrs.length : ''}`);
  for (const e of newErrs) console.log('    ' + e.slice(0, 220));
}

// interaction spot-checks (full flow coverage lives in interact.mjs)
await page.goto(BASE + '/?mock=rich#/Main', { waitUntil: 'load' });
await page.waitForTimeout(3000);
const bar1 = await page.locator('.pbar i').first().evaluate((e) => e.style.width || '');
await page.waitForTimeout(2500);
const bar2 = await page.locator('.pbar i').first().evaluate((e) => e.style.width || '');
console.log(`\nparity bar animated: ${bar1 || '\u2205'} \u2192 ${bar2 || '\u2205'}`);
await page.screenshot({ path: `${OUT}/parity-progress.png` });
await page.locator('#subnav [data-act=add-array]').click();
await page.waitForTimeout(700);
const dlg = await page.locator('.modal-head h3').first().textContent().catch(() => 'NO DIALOG');
console.log('add-array wizard dialog:', (dlg || 'NO DIALOG').trim());
await page.screenshot({ path: `${OUT}/add-array-wizard.png` });
await page.keyboard.press('Escape');

await browser.close();
const uniq = [...new Set(errs)];
console.log(`\n=== ${uniq.length} unique console/network issue(s) ===`);
for (const e of uniq.slice(0, 40)) console.log('  ' + e.slice(0, 240));
