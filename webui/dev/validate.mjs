#!/usr/bin/env node
// Static validator for the Ubunraid webui: ESM syntax, named-export resolution,
// icon keys, asset references. Run: node scratch/validate.mjs <webui-dir>
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';

const root = resolve(process.argv[2] || '.');
const files = [];
(function walk(d) {
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (statSync(p).isDirectory()) { if (e !== 'node_modules' && e !== '.preview') walk(p); }
    else files.push(p);
  }
})(root);

const js = files.filter((f) => f.endsWith('.js') && !f.includes('fixtures/_gen'));
const rel = (p) => relative(root, p);
let problems = 0;
const fail = (m) => { problems++; console.log('FAIL ' + m); };

/* ---- 1. named-export map + import resolution ---- */
const exportsOf = new Map();
for (const f of js) {
  const src = readFileSync(f, 'utf8');
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const part of m[1].split(',')) {
      const t = part.trim(); if (!t) continue;
      names.add((t.split(/\s+as\s+/)[1] || t).trim());
    }
  for (const m of src.matchAll(/^export\s+default\b/gm)) names.add('default');
  exportsOf.set(f, names);
}

for (const f of js) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/^import\s+([^;]*?)\s+from\s+['"]([^'"]+)['"]/gms)) {
    const clause = m[1].trim();
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const target = resolve(dirname(f), spec);
    if (!existsSync(target)) fail(`${rel(f)}: imports missing file ${spec}`);
    if (!/^{/.test(clause)) continue;
    const wanted = clause.slice(clause.indexOf('{') + 1, clause.lastIndexOf('}'))
      .split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => s.split(/\s+as\s+/)[0].trim());
    const have = exportsOf.get(target);
    if (!have) continue;
    for (const w of wanted) if (!have.has(w)) fail(`${rel(f)}: '${w}' is not exported by ${rel(target)}`);
  }
}

/* ---- 2. icon() keys must exist in ICONS ---- */
const iconsSrc = readFileSync(join(root, 'js/icons.js'), 'utf8');
const iconKeys = new Set([...iconsSrc.matchAll(/^\s{2}(['"]?)([a-z0-9-]+)\1\s*:/gm)].map((m) => m[2]));
for (const f of js) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\bicon\(\s*'([a-z0-9-]+)'/g))
    if (!iconKeys.has(m[1])) fail(`${rel(f)}: icon('${m[1]}') not in ICONS`);
}

/* ---- 3. index.html + CSS asset references exist ---- */
const html = readFileSync(join(root, 'index.html'), 'utf8');
for (const m of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
  const u = m[1];
  if (/^https?:/.test(u)) { fail(`index.html: external reference ${u}`); continue; }
  if (/^[a-z]+:/.test(u)) continue; // data:, mailto:, blob: …
  if (!existsSync(join(root, u))) fail(`index.html: missing asset ${u}`);
}
const css = readFileSync(join(root, 'css/app.css'), 'utf8');
for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)/g)) {
  const u = m[1];
  if (/^(https?:|data:)/.test(u)) { if (/^https?:/.test(u)) fail(`app.css: external url ${u}`); continue; }
  if (!existsSync(join(root, 'css', u))) fail(`app.css: missing url ${u}`);
}
for (const f of js.concat([html])) {
  const src = typeof f === 'string' ? f : '';
  for (const m of (src || '').matchAll(/https?:\/\/[^\s'"`)]+/g))
    if (!/example\.|localhost|127\.0\.0\.1|w3\.org|unraid\.net|tailwindcss/.test(m[0]))
      fail(`external URL in ${rel(typeof f === 'string' ? f : '.')}: ${m[0]}`);
}

/* ---- 4. routes referenced vs router ROUTES ---- */
const routerSrc = readFileSync(join(root, 'js/router.js'), 'utf8');
const routes = new Set([...routerSrc.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]));
const hrefs = new Set();
for (const f of js) for (const m of readFileSync(f, 'utf8').matchAll(/#\/([A-Za-z]+)/g)) hrefs.add(m[1]);
for (const h of hrefs) if (!routes.has(h) && !['login'].includes(h)) fail(`link to #/${h} but no ROUTES entry (routes: ${[...routes].join(',')})`);

/* ---- 5. store/api selectors used exist ---- */
const storeSrc = readFileSync(join(root, 'js/store.js'), 'utf8');
const apiSrc = readFileSync(join(root, 'js/api.js'), 'utf8');
const storeEx = exportsOf.get(join(root, 'js/store.js'));
const apiEx = exportsOf.get(join(root, 'js/api.js'));
for (const f of js) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\bstore\.([A-Za-z0-9_$]+)\s*\(/g)) if (!storeEx.has(m[1])) fail(`${rel(f)}: store.${m[1]}() missing`);
  for (const m of src.matchAll(/\bapi\.([A-Za-z0-9_$]+)\s*\(/g)) if (!apiEx.has(m[1])) fail(`${rel(f)}: api.${m[1]}() missing`);
  for (const m of src.matchAll(/\bstore\.(S|snap|on|onAny|emit)\b(?!)/g)) void m;
}
void storeSrc; void apiSrc;

/* ---- 6. fixtures referenced by mock.js exist + parse ---- */
const mockSrc = readFileSync(join(root, 'js/mock.js'), 'utf8');
for (const m of mockSrc.matchAll(/load\(`([^`$]+\.json)`\)/g))
  if (!existsSync(join(root, 'fixtures', m[1]))) fail(`mock.js: missing fixture ${m[1]}`);
for (const f of files.filter((x) => x.endsWith('.json'))) {
  try { JSON.parse(readFileSync(f, 'utf8')); } catch (e) { fail(`bad JSON ${rel(f)}: ${e.message}`); }
}

console.log(problems ? `\n${problems} problem(s)` : '\nall static checks passed');
console.log(`checked ${js.length} js, ${files.filter((f) => f.endsWith('.json')).length} json, ${files.filter((f) => f.endsWith('.css')).length} css`);
process.exit(problems ? 1 : 0);
