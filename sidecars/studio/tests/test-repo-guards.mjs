import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getVendorManifest } from '../lib/static-registry.mjs';
import { classifyFile } from '../lib/workspace.mjs';
import { scanPrivacyViolations } from '../../../scripts/check-privacy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');
const REPO_ROOT = resolve(STUDIO_DIR, '..', '..');

function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function runRepoGuards() {
  let checks = 0;

  // 1. Zero native binaries in node_modules
  const nativeExts = new Set(['.node', '.dll', '.exe', '.so', '.dylib']);
  const nmFiles = walkFiles(join(STUDIO_DIR, 'node_modules'));
  assert.ok(nmFiles.length > 0, 'sidecars/studio/node_modules must be installed');
  const nativeBins = nmFiles.filter((f) => nativeExts.has(extname(f).toLowerCase()));
  assert.deepEqual(nativeBins, [], `Forbidden native binaries in node_modules: ${nativeBins.join(', ')}`);
  checks += 1;

  // 2. Zero build step & ESM Node >= 20
  const pkg = JSON.parse(readFileSync(join(STUDIO_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module', 'package.json must be ESM (type: module)');
  assert.match(String(pkg.engines?.node || ''), />=\s*20\b/, 'engines.node must require >=20');
  assert.equal(pkg.scripts?.build, undefined, 'package.json must not define a build script');
  const allDeps = new Set([
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ]);
  for (const bundler of ['webpack', 'vite', 'esbuild', 'rollup', 'parcel', 'turbopack', 'typescript', 'babel']) {
    assert.equal(allDeps.has(bundler), false, `Zero-build constraint violated by dependency: ${bundler}`);
  }
  checks += 1;

  // 3. 100% offline / zero CDN & vendor manifest alignment
  const indexHtml = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
  const { vendorFiles, vendorDirs } = getVendorManifest(STUDIO_DIR);
  const vendorFileRoutes = new Set(vendorFiles.map(([route]) => route));
  const vendorDirPrefixes = vendorDirs.map(([prefix]) => `${prefix}/`);

  const assetRefs = [];
  for (const m of indexHtml.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["']/gi)) {
    assetRefs.push(m[1]);
  }
  assert.ok(assetRefs.length > 0, 'index.html must declare local script/link assets');
  for (const ref of assetRefs) {
    assert.ok(ref.startsWith('/'), `index.html asset must be root-relative local path, got: ${ref}`);
    assert.doesNotMatch(ref, /^(?:https?:)?\/\//i, `Forbidden external CDN/URL in index.html: ${ref}`);
    if (ref.startsWith('/vendor/')) {
      const covered =
        vendorFileRoutes.has(ref) || vendorDirPrefixes.some((prefix) => ref.startsWith(prefix));
      assert.ok(covered, `Vendor asset in index.html is not registered in getVendorManifest: ${ref}`);
    } else if (ref !== '/preload.js') {
      const diskPath = join(PUBLIC_DIR, ref.slice(1));
      assert.ok(existsSync(diskPath), `Missing local asset referenced by index.html: ${ref}`);
    }
  }

  const cssFiles = walkFiles(PUBLIC_DIR).filter((f) => extname(f).toLowerCase() === '.css');
  for (const cssFile of cssFiles) {
    const css = readFileSync(cssFile, 'utf8');
    assert.doesNotMatch(
      css,
      /@import\s+[^;]*(?:https?:)?\/\/|url\(\s*['"]?(?:https?:)?\/\//i,
      `Forbidden external URL in CSS: ${cssFile}`
    );
  }
  checks += 1;

  // 4. Strict CSP in index.html
  const cspMatch = /<meta\b[^>]*http-equiv=(["'])Content-Security-Policy\1[^>]*content=(["'])([^\2]+?)\2/i.exec(
    indexHtml
  );
  assert.ok(cspMatch, 'index.html must define a Content-Security-Policy meta tag');
  const csp = cspMatch[3];
  const directives = csp.split(';').map(value => value.trim().replace(/\s+/g, ' '));
  for (const required of [
    "default-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    'frame-src blob:',
    "base-uri 'none'",
    "form-action 'none'",
  ]) {
    const name = required.split(' ')[0];
    assert.deepEqual(directives.filter(value => value.split(' ')[0].toLowerCase() === name), [required]);
  }
  assert.doesNotMatch(csp, /(?:^|\s)\*(?:\s|;|$)|https?:|unsafe-eval/i, `index.html CSP too permissive: ${csp}`);
  checks += 1;

  // 5. Full frontend JS syntax check (node --check)
  const publicJsFiles = walkFiles(PUBLIC_DIR).filter((f) => extname(f).toLowerCase() === '.js');
  assert.ok(publicJsFiles.length > 0, 'public/ must contain JS files');
  for (const jsFile of publicJsFiles) {
    const res = spawnSync(process.execPath, ['--check', jsFile], { encoding: 'utf8' });
    assert.equal(res.status, 0, `Syntax check failed for ${jsFile}:\n${res.stderr || res.stdout}`);
  }
  checks += 1;

  // 6. Privacy & hygiene scan
  const privacyHits = scanPrivacyViolations(REPO_ROOT);
  assert.deepEqual(privacyHits, [], `Privacy violations found:\n${privacyHits.join('\n')}`);
  checks += 1;

  // 7. KaTeX security config
  const mdMath = readFileSync(join(PUBLIC_DIR, 'previewers', 'markdown-math.js'), 'utf8');
  assert.match(mdMath, /\btrust\s*:\s*false\b/, 'markdown-math.js must keep KaTeX trust: false');
  assert.match(mdMath, /\bthrowOnError\s*:\s*false\b/, 'markdown-math.js must keep KaTeX throwOnError: false');
  checks += 1;

  // 8. Release packaging boundary
  const releaseSrc = readFileSync(join(REPO_ROOT, 'scripts', 'release.mjs'), 'utf8');
  const filesMatch = /for\s*\(\s*const\s+fileName\s+of\s*\[([^\]]+)\]/.exec(releaseSrc);
  const dirsMatch = /for\s*\(\s*const\s+dirName\s+of\s*\[([^\]]+)\]/.exec(releaseSrc);
  assert.ok(filesMatch && dirsMatch, 'scripts/release.mjs packaging lists must exist');
  assert.doesNotMatch(filesMatch[1], /AGENTS\.md/, 'Root AGENTS.md must not be packaged in release zips');
  assert.doesNotMatch(dirsMatch[1], /['"]docs['"]/, 'docs/ must not be packaged in release zips');
  for (const reqDir of ['assets', 'rules', 'skills']) {
    assert.ok(dirsMatch[1].includes(`'${reqDir}'`), `release.mjs must package ${reqDir}/`);
  }
  assert.ok(existsSync(join(REPO_ROOT, 'rules', 'AGENTS.md')), 'rules/AGENTS.md must exist');
  checks += 1;

  // 9. rules/AGENTS.md byte budget (<= 1024 B)
  const rulesBytes = readFileSync(join(REPO_ROOT, 'rules', 'AGENTS.md'));
  assert.ok(rulesBytes.length <= 1024, `rules/AGENTS.md exceeds 1024 B budget (${rulesBytes.length} B)`);
  const rulesText = rulesBytes.toString('utf8');
  checks += 1;

  // 10. Preview extension parity across rules/AGENTS.md, SKILL.md, and workspace.mjs
  const skillText = readFileSync(join(REPO_ROOT, 'skills', 'sidecar-studio', 'SKILL.md'), 'utf8');
  const corePreviewExts = ['.docx', '.xlsx', '.xls', '.csv', '.pptx', '.pdf', '.md', '.html', '.htm', '.mp4'];
  for (const ext of corePreviewExts) {
    assert.notEqual(classifyFile(`sample${ext}`), 'other', `workspace.mjs must classify ${ext}`);
    assert.ok(rulesText.includes(ext), `rules/AGENTS.md missing preview extension: ${ext}`);
    assert.ok(skillText.includes(ext), `SKILL.md missing preview extension: ${ext}`);
  }
  checks += 1;

  // 11. SKILL.md CLI parity with sidecars/studio/scripts/update.mjs
  const updateScriptPath = join(STUDIO_DIR, 'scripts', 'update.mjs');
  assert.ok(existsSync(updateScriptPath), 'sidecars/studio/scripts/update.mjs must exist');
  assert.ok(skillText.includes('sidecars/studio/scripts/update.mjs'), 'SKILL.md must reference update.mjs');
  const updateSrc = readFileSync(updateScriptPath, 'utf8');
  for (const flag of ['--check', '--force', '--apply', '--mirror']) {
    assert.ok(skillText.includes(flag), `SKILL.md missing update flag: ${flag}`);
    assert.ok(updateSrc.includes(flag), `update.mjs missing documented flag: ${flag}`);
  }
  checks += 1;

  // 12. No broken ./docs/... links in CHANGELOG*.md
  for (const cl of ['CHANGELOG.md', 'CHANGELOG.en.md']) {
    const content = readFileSync(join(REPO_ROOT, cl), 'utf8');
    for (const m of content.matchAll(/\]\(\.\/(docs\/[^)#\s]+)\)/g)) {
      const target = join(REPO_ROOT, m[1]);
      assert.ok(existsSync(target), `Broken docs link in ${cl}: ./${m[1]}`);
    }
  }
  checks += 1;

  // 13. Sticky Markdown code scrollbar layout and theme isolation
  const cssRules = (path, selector) => {
    const css = readFileSync(join(PUBLIC_DIR, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = (css.match(/[^{}]+\{[^{}]*\}/g) || [])
      .filter((block) => block.slice(0, block.indexOf('{')).split(',').some((part) => part.trim() === selector));
    assert.ok(rules.length, `Missing ${selector} rule in ${path}`);
    return rules.map((rule) => rule.slice(rule.indexOf('{'))).join('\n');
  };
  const wrapperSelector = '.ws-md-body .ws-md-code-block';
  const wrapper = cssRules('styles.css', wrapperSelector);
  assert.match(wrapper, /overflow:\s*clip\s*;/, 'Sticky tray must resolve against the pane scrollport');
  const traySelector = '.ws-md-body .ws-md-code-scrollbar';
  const tray = cssRules('styles.css', traySelector);
  assert.match(tray, /user-select:\s*none/);
  assert.match(tray, /background:\s*var\(--ws-md-code-bg\)/);
  assert.doesNotMatch(tray, /position:\s*sticky/);
  const sticky = cssRules('styles.css', traySelector + '.is-sticky');
  assert.match(sticky, /position:\s*sticky/);
  assert.match(sticky, /bottom:\s*0\s*;/);
  const hidden = cssRules('styles.css', traySelector + '[hidden]');
  assert.match(hidden, /display:\s*none/);
  const prism = cssRules('themes/obsidian-prism.css', `:root[data-skin="prism"] ${wrapperSelector}`);
  assert.match(prism, /--ws-md-code-bg:\s*var\(--prism-code-bg\)/);
  assert.match(prism, /box-shadow:\s*var\(--prism-top-edge\)/);
  const font = cssRules('compact-chrome.css', wrapperSelector);
  assert.match(font, /font-size:\s*calc\(var\(--ws-md-font-size/);
  for (const rules of [wrapper, prism, font]) {
    assert.doesNotMatch(rules, /[{;]\s*overflow(?:-[xy])?\s*:[^;}]*\b(?:hidden|auto|scroll)\b/i);
  }
  assert.match(cssRules('styles.css', `${wrapperSelector} > pre`), /font-size:\s*inherit/);
  assert.match(cssRules('styles.css', '.ws-md-body .ws-md-code-scroll-spacer'), /height:\s*1px\s*;/);
  checks += 1;

  // 14. ESM CLI entry points must not use raw import.meta.url.endsWith(...)
  const entryScanRoots = [join(REPO_ROOT, 'scripts'), STUDIO_DIR];
  for (const scanRoot of entryScanRoots) {
    const stack = [scanRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile() && /\.(?:mjs|js)$/i.test(entry.name) && full !== __filename) {
          const src = readFileSync(full, 'utf8');
          assert.doesNotMatch(
            src,
            /\bimport\.meta\.url\.endsWith\s*\(/,
            `Forbidden raw import.meta.url.endsWith() in ${full}; use pathToFileURL/fileURLToPath instead.`
          );
        }
      }
    }
  }
  checks += 1;

  console.log(`[repo-guards] ALL PASSED (${checks} checks)`);
}

runRepoGuards();
