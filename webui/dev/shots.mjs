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
const OUT = new URL('../.preview/', import.meta.url).pathname;

const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const p = await ctx.newPage();
const shots = [
  ['01-main', '/?mock=rich#/Main', 2600],
  ['02-main-scrolled', '/?mock=rich#/Main', 2600],
  ['03-shares', '/?mock=rich#/Shares', 1800],
  ['04-docker', '/?mock=rich#/Docker', 1800],
  ['05-activity', '/?mock=rich#/Activity', 1800],
  ['06-settings', '/?mock=rich#/Settings', 1800],
  ['07-settings-smb', '/?mock=rich#/Settings/smb', 1800],
  ['08-tools-syslog', '/?mock=rich#/Tools/syslog', 1800],
  ['09-tools-info', '/?mock=rich#/Tools/info', 1800],
  ['10-boot', '/?mock=usb#/Boot', 1800],
  ['11-empty-state', '/?mock=min#/Main', 1800],
  ['12-login', '/?mock=rich&pw=1#/login', 1600],
  ['13-mobile-main', '/?mock=rich#/Main', 2400],
  ['14-mobile-shares', '/?mock=rich#/Shares', 1800],
];
for (const [name, path, wait] of shots) {
  await p.goto(BASE + path, { waitUntil: 'load' });
  await p.waitForTimeout(wait);
  if (name === '02-main-scrolled') await p.evaluate(() => window.scrollTo(0, 780));
  if (name.startsWith('13') || name.startsWith('14')) await p.setViewportSize({ width: 400, height: 820 });
  else await p.setViewportSize({ width: 1440, height: 900 });
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${OUT}/${name}.png`, fullPage: ['11-empty-state', '12-login', '13-mobile-main'].includes(name) });
  console.log('shot', name);
}
// wizard + dialogs as separate shots
await p.setViewportSize({ width: 1440, height: 900 });
await p.goto(BASE + '/?mock=rich#/Main', { waitUntil: 'load' });
await p.waitForTimeout(2200);
await p.click('#subnav [data-act=add-array]');
await p.waitForTimeout(700);
await p.screenshot({ path: `${OUT}/20-wizard-step1.png` });
for (let i = 0; i < 2; i++) {
  const nx = p.locator('.modal [data-act=w-next]').first();
  if (await nx.count()) { await nx.click(); await p.waitForTimeout(600); }
}
await p.screenshot({ path: `${OUT}/21-wizard-disks.png` });
const nx = p.locator('.modal [data-act=w-next]').first();
if (await nx.count()) { await nx.click(); await p.waitForTimeout(600); }
await p.screenshot({ path: `${OUT}/22-wizard-review.png` });
await p.keyboard.press('Escape');
await p.waitForTimeout(300);
await p.goto(BASE + '/?mock=rich#/Shares', { waitUntil: 'load' });
await p.waitForTimeout(1800);
await p.click('[data-act=edit-share]');
await p.waitForTimeout(700);
await p.screenshot({ path: `${OUT}/23-share-edit.png` });
await b.close();
console.log('done');
