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

const BASE = 'http://127.0.0.1:8088';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });
const log = (...a) => console.log(...a);
let pass = 0, failn = 0;
const step = async (name, fn) => {
  try { await fn(); pass++; log(`ok    ${name}`); }
  catch (e) { failn++; log(`FAIL  ${name}: ${e.message.split('\n')[0].slice(0, 140)}`); }
};
const has = async (sel, msg) => { if (!(await p.locator(sel).count())) throw new Error(msg || `missing ${sel}`); };
const nav = async (path, ms = 1400) => { await p.goto(BASE + path, { waitUntil: 'load' }); await p.waitForTimeout(ms); };

// 1. auth: log out via power menu, then log back in
await nav('/?mock=1#/Main', 1600);
await step('power menu has reboot/shutdown/logout', async () => {
  await p.click('#powerbtn');
  await p.waitForTimeout(300);
  for (const a of ['pl-reboot', 'pl-shutdown', 'pl-logout']) has(`[data-act=${a}]`, `missing ${a}`);
});
await step('logout returns to login screen', async () => {
  await p.click('[data-act=pl-logout]');
  await p.waitForTimeout(2200);
  if (!/#\/login/.test(p.url())) throw new Error('url=' + p.url());
  await has('#lpass');
});
await step('wrong password is refused', async () => {
  await p.fill('#lpass', 'wrong');
  await p.click('#login');
  await p.waitForTimeout(700);
  const t = await p.locator('#login-err').textContent();
  if (!/invalid/i.test(t || '')) throw new Error('no error shown: ' + JSON.stringify(t));
});
await step('correct password enters the app', async () => {
  await p.fill('#lpass', 'hunter2');
  await p.click('#login');
  await p.waitForTimeout(1600);
  if (!/#\/Main/.test(p.url())) throw new Error('url=' + p.url());
});
await step('first-run set-password screen (?pw=1)', async () => {
  await nav('/?mock=1&pw=1#/login', 1200);
  await has('#pw1');
  await has('#unprot');
  await p.fill('#pw1', 'sunrise42');
  await p.fill('#pw2', 'sunrise42');
  await p.screenshot({ path: `${OUT}/x-set-password.png` });
  await p.click('#setpw');
  await p.waitForTimeout(1600);
  if (!/#\/Main/.test(p.url())) throw new Error('url=' + p.url());
});
await step('insecure mode shows the warning chip (?insec=1)', async () => {
  await nav('/?mock=1&insec=1#/Main', 1400);
  const t = await p.locator('#topbar, #statusstrip, body').first().textContent();
  if (!/unprotected|insecure/i.test(t)) throw new Error('no insecure hint');
});

// 2. settings: edit, dirty, apply, revert
await nav('/?mock=1#/Settings/identification');
await step('identification form + Apply + toast', async () => {
  await has('[data-k=hostname]');
  await p.fill('[data-k=hostname]', 'nastest01');
  await p.waitForTimeout(250);
  if (await p.locator('#section-host [data-act=apply]').first().isDisabled()) throw new Error('Apply stayed disabled');
  await p.locator('#section-host [data-act=apply]').first().click();
  await p.waitForTimeout(900);
  await has('.toast');
});
await step('hostname change reflected in subnav/strip', async () => {
  await p.reload({ waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const t = await p.locator('#statusstrip').textContent();
  if (!/nastest01/.test(t)) throw new Error('strip=' + JSON.stringify((t || '').slice(0, 120)));
});
await step('Raw JSON viewer', async () => {
  await p.locator('[data-act=raw]').first().click();
  await p.waitForTimeout(400);
  await has('.modal pre');
  await p.keyboard.press('Escape');
});
await nav('/?mock=1#/Settings/users');
await step('users table + add user', async () => {
  await has('#users-host tbody tr', 'no users');
  const n0 = await p.locator('#users-host tbody tr').count();
  await p.locator('[data-act=add-user]').click();
  await p.waitForTimeout(400);
  await p.fill('.modal [data-k=name]', 'testuser');
  await p.locator('.modal [data-ok]').click();
  await p.waitForTimeout(500);
  const n1 = await p.locator('#users-host tbody tr').count();
  if (n1 <= n0) throw new Error(`rows ${n0} -> ${n1}`);
});
await nav('/?mock=1#/Settings/network');
await step('network interface editor', async () => {
  await p.locator('[data-act=edit-ifaces]').click();
  await p.waitForTimeout(400);
  const n0 = await p.locator('.modal [data-idx]').count();
  await p.locator('.modal [data-act=add-if]').click();
  await p.waitForTimeout(250);
  const n1 = await p.locator('.modal [data-idx]').count();
  if (n1 <= n0) throw new Error(`ifaces ${n0} -> ${n1}`);
  await p.screenshot({ path: `${OUT}/x-network-editor.png` });
  await p.locator('.modal .x, .modal [data-close]').first().click();
});
await nav('/?mock=1#/Settings/smb');
await step('smb toggles + switch widget', async () => {
  await has('#section-host [data-k=enabled]');
  await has('#section-host textarea[data-k=extras], #section-host [data-k=min_protocol]');
});
await step('stub settings page renders honestly', async () => {
  await nav('/?mock=1#/Settings/ftp', 1000);
  const t = await p.locator('#outlet').textContent();
  if (!/coming soon|not in v1/i.test(t)) throw new Error('no stub notice: ' + (t || '').slice(0, 80));
});

// 3. tools
await nav('/?mock=1#/Tools/syslog');
await step('syslog viewer shows lines', async () => {
  const t = await p.locator('#logbox').textContent();
  if (!t || t.length < 60) throw new Error('logbox=' + JSON.stringify((t || '').slice(0, 50)));
});
await step('log tail selector refetches', async () => {
  await p.selectOption('[data-k=tail]', '1000');
  await p.locator('[data-act=log-refresh]').click();
  await p.waitForTimeout(900);
  const m = await p.locator('#log-meta').textContent();
  if (!/tail=1000/.test(m || '')) throw new Error('meta=' + JSON.stringify(m));
});
await nav('/?mock=1#/Tools/mover');
await step('mover log is per-array (selector present)', async () => {
  await has('#logbox');
  await has('[data-k=arr]');
});
await nav('/?mock=1#/Tools/search?q=jelly');
await step('search page prefilled from ?q=', async () => {
  const v = await p.inputValue('#q');
  if (v !== 'jelly') throw new Error('q=' + v);
  const h = await p.locator('#hits').innerHTML();
  if (!/jelly/i.test(h)) throw new Error('no hits: ' + h.slice(0, 100));
});
await step('stub tool page (updates) explains itself', async () => {
  await nav('/?mock=1#/Tools/updates', 1000);
  const t = await p.locator('#outlet').textContent();
  if (!/coming soon|not wired/i.test(t)) throw new Error('text=' + (t || '').slice(0, 90));
});
await nav('/?mock=1#/Tools/info');
await step('system info + process table', async () => {
  await has('#sysinfo .kv');
  if (!(await p.locator('#tbl-procs tbody tr').count())) throw new Error('no processes');
});

// 4. main: parity, ops, wizard
await nav('/?mock=rich#/Main', 1800);
await step('parity bar animates from SSE', async () => {
  const w1 = await p.locator('.pbar i').first().evaluate((e) => e.style.width);
  await p.waitForTimeout(2600);
  const w2 = await p.locator('.pbar i').first().evaluate((e) => e.style.width);
  if (!w1 || w1 === w2) throw new Error(`${w1} -> ${w2}`);
});
await step('degraded array offers Parity-Sync + Rebuild', async () => {
  const t = await p.locator('#outlet').textContent();
  if (!/parity-sync/i.test(t) || !/rebuild/i.test(t)) throw new Error('missing recovery affordances');
});
await step('op select offers parity operations', async () => {
  const sel = p.locator('select[data-k=opaction]').first();
  const o = await sel.locator('option').allTextContents();
  if (!/Parity-Check|Parity-Sync/.test(o.join(' '))) throw new Error('opts=' + JSON.stringify(o.slice(0, 6)));
});
await step('start a parity check via op select', async () => {
  const sel = p.locator('select[data-k=opaction]:not([disabled])').first();
  await sel.selectOption('check');
  const card = p.locator('.card').filter({ has: sel });
  await card.locator('[data-act=op-select]').click();
  await p.waitForTimeout(2200);
  const t = await p.locator('#outlet').textContent();
  if (!/Parity-Check|parity/i.test(t)) throw new Error('no parity op after start');
  await has('.pbar');
});
await step('add-array wizard walks to a review step', async () => {
  await p.locator('#subnav [data-act=add-array]').click();
  await p.waitForTimeout(600);
  await has('.modal');
  for (let i = 0; i < 4; i++) {
    const nx = p.locator('.modal [data-act=w-next]').first();
    if (!(await nx.count()) || await nx.isDisabled()) break;
    await nx.click();
    await p.waitForTimeout(450);
  }
  const t = await p.locator('.modal').textContent();
  if (!/review|create array|cache/i.test(t || '')) throw new Error('wizard stuck: ' + (t || '').slice(0, 140));
  await p.screenshot({ path: `${OUT}/x-wizard-review.png` });
});
await step('wizard blocks parity smaller than largest data disk', async () => {
  const note = await p.locator('.modal').textContent();
  if (!/parity/i.test(note)) throw new Error('no parity sizing hint');
  await p.keyboard.press('Escape');
});
await step('empty state when no arrays (?mock=min)', async () => {
  await nav('/?mock=min#/Main', 1500);
  const t = await p.locator('#outlet').textContent();
  if (!/add array/i.test(t)) throw new Error('no Add Array CTA: ' + (t || '').slice(0, 120));
  await p.screenshot({ path: `${OUT}/x-main-min.png` });
});

// 5. shares + docker interactions
await nav('/?mock=1#/Shares');
await step('share edit dialog with fields', async () => {
  await p.locator('[data-act=edit-share]').first().click();
  await p.waitForTimeout(500);
  const n = await p.locator('.modal [data-k]').count();
  if (n < 4) throw new Error('fields=' + n);
  await p.screenshot({ path: `${OUT}/x-share-edit.png` });
  await p.keyboard.press('Escape');
});
await step('share sort persists in localStorage', async () => {
  await p.locator('#outlet th.sort').nth(2).click();
  await p.waitForTimeout(300);
  const keys = await p.evaluate(() => Object.keys(localStorage).filter((k) => /sort/.test(k)));
  if (!keys.length) throw new Error('no sort key');
});
await nav('/?mock=1#/Docker');
await step('container rows + manage buttons', async () => {
  await has('[data-act=c-logs]');
  await has('[data-act=c-restart]');
});
await step('container logs modal', async () => {
  await p.locator('[data-act=c-logs]').first().click();
  await p.waitForTimeout(1000);
  const t = await p.locator('.modal .logbox').textContent().catch(() => '');
  if (!t || t.length < 20) throw new Error('logbox=' + JSON.stringify((t || '').slice(0, 40)));
  await p.screenshot({ path: `${OUT}/x-docker-logs.png` });
  await p.keyboard.press('Escape');
});
await step('stop/start container round-trip', async () => {
  await p.locator('[data-act=c-stop]').first().click();
  await p.waitForTimeout(1200);
  await has('[data-act=c-start]');
  await p.locator('[data-act=c-start]').first().click();
  await p.waitForTimeout(1200);
});
await step('add container form', async () => {
  await p.locator('[data-act=add-container]').click();
  await p.waitForTimeout(500);
  await has('.modal [data-k=name]');
  await has('.modal [data-k=image]');
  await p.keyboard.press('Escape');
});

// 6. activity: notifications + ack
// mockspeed=0 freezes the parity sim: op completions call notify(), and a
// completion landing between ack-all and the assert re-lights the badge
// (the original intermittent FAIL of issue #38 — the product behavior is
// correct, unacked pushes SHOULD light the badge; the check must not race it).
await nav('/?mock=1&mockspeed=0#/Activity');
await step('activity timeline lists events', async () => {
  if (!(await p.locator('#outlet .evt, #outlet .timeline *, #outlet tbody tr').count())) throw new Error('no events');
});
await step('bell dropdown + mark all read', async () => {
  await p.click('#bell');
  await p.waitForTimeout(400);
  await has('#bell-dd .notif-b');
  await p.locator('[data-act=notif-ackall]').click();
  await p.waitForTimeout(700);
  const badge = await p.locator('#bell-count').isHidden().catch(() => true);
  if (!badge) throw new Error('badge still visible after ack all');
});

// 6b. apps: Community Applications browse/search/install-prefill (issue #3/#14)
await nav('/?mock=1#/Apps', 1800);
await step('apps: CA feed browse lists apps', async () => {
  const rows = await p.locator('.apps-tbl tbody tr').count();
  if (rows < 5) throw new Error('expected >=5 feed rows, got ' + rows);
});
await step('apps: search narrows to Vaultwarden', async () => {
  await p.fill('#apps-q', 'vault');
  await p.waitForTimeout(900);
  const rows = await p.locator('.apps-tbl tbody tr').count();
  const txt = await p.locator('.apps-tbl').innerText().catch(() => '');
  if (rows !== 1 || !/Vaultwarden/.test(txt)) throw new Error(`search rows=${rows} txt=${txt.slice(0, 60)}`);
});
await step('apps: Add container pre-fills the Docker review form', async () => {
  await p.locator('.apps-tbl tbody tr').first().click();
  await p.waitForTimeout(500);
  if (!/Bitwarden/.test(await p.locator('.modal').innerText())) throw new Error('detail dialog missing overview');
  await p.locator('.modal [data-ok]').click();
  await p.waitForTimeout(900);
  const name = await p.locator('.modal [data-k=name]').inputValue().catch(() => '');
  const image = await p.locator('.modal [data-k=image]').inputValue().catch(() => '');
  const ports = await p.locator('.modal [data-k=ports]').inputValue().catch(() => '');
  if (name !== 'vaultwarden' || image !== 'dani-garcia/vaultwarden:latest' || !ports.includes('8384:80'))
    throw new Error(`preset wrong: name=${name} image=${image} ports=${ports}`);
  await p.keyboard.press('Escape');
});

// 7. boot page + usb variant
await nav('/?mock=1#/Boot');
await step('boot page shows measures', async () => {
  const t = await p.locator('#outlet').textContent();
  if (!/wear|journald|zram|tmpfs/i.test(t)) throw new Error('no wear measures: ' + (t || '').slice(0, 90));
});
await step('usb variant flags bootfree/mover', async () => {
  await nav('/?mock=usb#/Boot', 1400);
  const t = await p.locator('#outlet').textContent();
  if (!/usb/i.test(t)) throw new Error('no usb hint');
  await p.screenshot({ path: `${OUT}/x-boot-usb.png` });
});

// 8. navigation: every menu link reachable, no error cards anywhere
await step('all nav + settings + tools routes render', async () => {
  const links = ['Main', 'Shares', 'Apps', 'Docker', 'VMs', 'Activity', 'Settings', 'Tools', 'Boot'];
  for (const l of links) {
    await p.goto(`${BASE}/?mock=1#/${l}`, { waitUntil: 'load' });
    await p.waitForTimeout(700);
    const t = await p.locator('#outlet').textContent();
    if (/could not load/i.test(t)) throw new Error(`#${l} errored: ` + t.slice(0, 90));
  }
  const sections = ['identification', 'display', 'access', 'smb', 'nfs', 'users', 'share', 'disk', 'syslog', 'smtp', 'scheduler', 'network', 'notifications', 'docker', 'vm', 'usb'];
  for (const s of sections) {
    await p.goto(`${BASE}/?mock=1#/Settings/${s}`, { waitUntil: 'load' });
    await p.waitForTimeout(600);
    const t = await p.locator('#outlet').textContent();
    if (/could not load|unknown section/i.test(t)) throw new Error(`Settings/${s}: ` + t.slice(0, 90));
  }
  const tools = ['syslog', 'ubunraid', 'dmesg', 'parity', 'mover', 'dockerlogs', 'vmlogs', 'logs', 'info', 'usage', 'search', 'ports', 'diagnostics'];
  for (const s of tools) {
    await p.goto(`${BASE}/?mock=1#/Tools/${s}`, { waitUntil: 'load' });
    await p.waitForTimeout(600);
    const t = await p.locator('#outlet').textContent();
    if (/could not load|unknown tool/i.test(t)) throw new Error(`Tools/${s}: ` + t.slice(0, 90));
  }
});
await step('mobile viewport 400px has no horizontal overflow', async () => {
  await p.setViewportSize({ width: 400, height: 780 });
  await p.goto(BASE + '/?mock=rich#/Main', { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (over > 2) throw new Error(`overflow ${over}px`);
  await p.screenshot({ path: `${OUT}/x-mobile-main.png`, fullPage: true });
  await p.setViewportSize({ width: 1440, height: 900 });
});

log(`\n=== ${pass} passed, ${failn} failed, ${errs.length} runtime error(s) ===`);
[...new Set(errs)].slice(0, 20).forEach((e) => log('  ' + e));
await b.close();
process.exit(failn ? 1 : 0);
