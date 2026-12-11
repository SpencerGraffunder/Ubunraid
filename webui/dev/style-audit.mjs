// Computed-style + geometry audit: proves the design tokens actually apply and
// that nothing overflows its container on the key pages.
const { chromium } = await (async () => {
  const c = ['playwright', '/home/graffunder/.local/lib/node_modules/playwright/index.js'];
  for (const m of c) { try { const x = await import(m); return x.default ?? x; } catch {} }
  throw new Error('playwright missing');
})();
const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const b = await chromium.launch();
const page = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const routes = ['#/Main', '#/Shares', '#/Docker', '#/Activity', '#/Settings/smb', '#/Tools/info', '#/Boot'];
let issues = 0;
for (const r of routes) {
  await page.goto(BASE + '/?mock=rich' + r, { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  const a = await page.evaluate(() => {
    const cs = getComputedStyle(document.body);
    const hd = document.querySelector('header');
    const out = document.querySelector('#outlet');
    const over = [...document.querySelectorAll('#outlet *')].filter((e) => {
      const bb = e.getBoundingClientRect();
      return bb.width > 0 && (bb.right > document.documentElement.clientWidth + 2);
    }).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().right));
    const bar = document.querySelector('.pbar i');
    const th = document.querySelector('#outlet th');
    return {
      bodyBg: cs.backgroundColor, bodyColor: cs.color, font: cs.fontFamily.slice(0, 24), fs: cs.fontSize,
      headerH: hd ? Math.round(hd.getBoundingClientRect().height) : 0,
      headerBg: hd ? getComputedStyle(hd).backgroundColor : '',
      outletMax: out ? getComputedStyle(out).maxWidth : '',
      thFont: th ? getComputedStyle(th).textTransform + '/' + getComputedStyle(th).fontSize : '',
      barBg: bar ? getComputedStyle(bar).backgroundImage.slice(0, 46) : 'no bar',
      sprite: document.querySelectorAll('svg.ic use').length,
      overflow: over.slice(0, 4),
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      fonts: [...document.fonts].map((f) => `${f.family}:${f.status}`).join(','),
    };
  });
  const bad = [];
  if (a.bodyBg !== 'rgb(29, 27, 27)') bad.push(`body bg ${a.bodyBg}`);
  if (a.bodyColor !== 'rgb(242, 242, 242)') bad.push(`body color ${a.bodyColor}`);
  if (!/bitstream/i.test(a.font)) bad.push(`font ${a.font}`);
  if (a.headerH !== 48) bad.push(`header ${a.headerH}px`);
  if (a.docOverflow > 2) bad.push(`doc overflow ${a.docOverflow}px`);
  if (a.overflow.length) bad.push(`overflow ${a.overflow.join(' | ')}`);
  if (!/Bitstream Vera Sans:loaded/.test(a.fonts)) bad.push(`fonts ${a.fonts}`);
  issues += bad.length;
  console.log(`${bad.length ? 'FAIL' : 'ok  '} ${r.padEnd(16)} fs=${a.fs} th=${a.thFont} outlet=${a.outletMax} icons=${a.sprite} bar=${a.barBg}${bad.length ? '  << ' + bad.join('; ') : ''}`);
}
console.log(issues ? `\n${issues} style issue(s)` : '\nall design tokens applied, no overflow');
await b.close();
process.exit(issues ? 1 : 0);
