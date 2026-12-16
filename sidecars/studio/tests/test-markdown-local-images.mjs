import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const readPublic = (rel) => readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');
const readVendor = (rel) => readFileSync(new URL(`../node_modules/${rel}`, import.meta.url), 'utf8');

function setupUnitDom(t, { lang = 'en' } = {}) {
  const dom = new JSDOM('<div id="stage"></div><div id="toolbar"></div>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  t.after(() => window.close());

  window.Blob = Blob;
  window.TextDecoder = TextDecoder;
  const dicts = {};
  window.WSI18n = {
    register: (l, entries) => {
      dicts[l] = entries;
    },
    t: (key, params) => {
      const template = dicts[lang]?.[key] ?? dicts.en?.[key] ?? key;
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : ''));
    },
  };

  window.eval(readVendor('dompurify/dist/purify.min.js'));
  for (const rel of [
    'i18n/en-previewers.js',
    'i18n/zh-CN-previewers.js',
    'shared.js',
    'previewers/markdown-image-utils.js',
    'previewers/markdown-local-images.js',
  ]) {
    window.eval(readPublic(rel));
  }

  return { window, dicts };
}

test('i18n previewer dictionaries keep 1:1 key parity for local image keys', () => {
  const dicts = {};
  const win = { WSI18n: { register: (lang, obj) => { dicts[lang] = obj; } } };
  new Function('window', readPublic('i18n/zh-CN-previewers.js'))(win);
  new Function('window', readPublic('i18n/en-previewers.js'))(win);
  assert.deepEqual(Object.keys(dicts['zh-CN']).sort(), Object.keys(dicts.en).sort());
  for (const k of [
    'viewer.localImageFailed',
    'viewer.localImageLoading',
    'viewer.localImageNotFound',
    'viewer.localImageOutsideWorkspace',
  ]) {
    assert.ok(dicts['zh-CN'][k], `Missing zh-CN key ${k}`);
    assert.ok(dicts.en[k], `Missing en key ${k}`);
  }
});

test('classifyImageSrc distinguishes inline, remote, protocol-relative, and local paths', (t) => {
  const { window } = setupUnitDom(t);
  const { classifyImageSrc } = window.WSMarkdownLocalImages;

  assert.equal(classifyImageSrc('').kind, 'invalid');
  assert.equal(classifyImageSrc('data:image/png;base64,AAA').kind, 'inline');
  assert.equal(classifyImageSrc('blob:http://127.0.0.1/1').kind, 'inline');
  assert.equal(classifyImageSrc('https://example.com/a.png').kind, 'remote');
  assert.equal(classifyImageSrc('http://example.com/a.png').kind, 'remote');
  assert.equal(classifyImageSrc('//cdn.example.com/a.png').kind, 'remote');
  assert.equal(classifyImageSrc('data:text/html,<script>').kind, 'remote');
  assert.equal(classifyImageSrc('a.png').kind, 'local');
  assert.equal(classifyImageSrc('./img/a.png').kind, 'local');
  assert.equal(classifyImageSrc('/assets/a.png').kind, 'local');
  assert.equal(classifyImageSrc('C:\\repo\\a.png').kind, 'local');
  assert.equal(classifyImageSrc('file:///C:/repo/a.png').kind, 'local');
});

test('resolveLocalImagePath resolves Windows, POSIX, relative, root-relative, file URI, encoded, and non-image paths', (t) => {
  const { window } = setupUnitDom(t);
  const { resolveLocalImagePath } = window.WSMarkdownLocalImages;

  const winDoc = 'C:\\workspace\\repo\\docs\\readme.md';
  const winRoots = ['C:\\workspace\\repo'];

  assert.deepEqual(resolveLocalImagePath('a.png', { docPath: winDoc, workspaceRoots: winRoots }), {
    ok: true,
    resolvedPath: 'C:\\workspace\\repo\\docs\\a.png',
    ext: '.png',
    mime: 'image/png',
  });
  assert.equal(
    resolveLocalImagePath('./sub/b.jpg?w=100#top', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\docs\\sub\\b.jpg'
  );
  assert.equal(
    resolveLocalImagePath('../assets/%E4%B8%AD%E6%96%87%20100%25.webp', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\assets\\中文 100%.webp'
  );
  assert.equal(
    resolveLocalImagePath('100%_raw.png', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\docs\\100%_raw.png'
  );
  assert.equal(
    resolveLocalImagePath('/assets/logo.svg', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\assets\\logo.svg'
  );
  assert.equal(
    resolveLocalImagePath('file:///C:/workspace/repo/a.png', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\a.png'
  );
  assert.equal(
    resolveLocalImagePath('file://localhost/C:/workspace/repo/b.png', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\workspace\\repo\\b.png'
  );
  assert.deepEqual(
    resolveLocalImagePath('/assets/a.png', { docPath: 'D:\\outside\\note.md', workspaceRoots: winRoots }),
    { ok: false, reason: 'outside', resolvedPath: '/assets/a.png' }
  );
  assert.equal(
    resolveLocalImagePath('../../../../secret.png', { docPath: winDoc, workspaceRoots: winRoots }).resolvedPath,
    'C:\\secret.png'
  );
  assert.deepEqual(
    resolveLocalImagePath('notes.md', { docPath: winDoc, workspaceRoots: winRoots }),
    { ok: false, reason: 'unsupported', resolvedPath: 'C:\\workspace\\repo\\docs\\notes.md' }
  );

  const posixDoc = '/workspace/proj/docs/guide.md';
  const posixRoots = ['/workspace/proj'];
  assert.equal(
    resolveLocalImagePath('/assets/pic.avif', { docPath: posixDoc, workspaceRoots: posixRoots }).resolvedPath,
    '/workspace/proj/assets/pic.avif'
  );
  assert.equal(
    resolveLocalImagePath('/workspace/proj/assets/pic.png', { docPath: posixDoc, workspaceRoots: posixRoots }).resolvedPath,
    '/workspace/proj/assets/pic.png'
  );
  assert.equal(
    resolveLocalImagePath('/assets/pic.png', { docPath: '/external/doc.md', workspaceRoots: posixRoots }).reason,
    'outside'
  );
  assert.equal(
    resolveLocalImagePath('/external/pic.png', { docPath: '/external/doc.md', workspaceRoots: posixRoots }).resolvedPath,
    '/external/pic.png'
  );
});

test('sanitizeSvgText strips active XSS payloads while preserving safe SVG geometry and internal #id refs', (t) => {
  const { window } = setupUnitDom(t);
  const { sanitizeSvgText } = window.WSMarkdownLocalImages;

  const dirtySvg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">
      <defs>
        <linearGradient id="g1"><stop offset="0%" stop-color="#f00"/></linearGradient>
      </defs>
      <script>alert("xss")</script>
      <foreignObject width="50" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(2)</script></body></foreignObject>
      <a href="https://evil.example"><rect width="10" height="10"/></a>
      <rect width="80" height="80" fill="url(#g1)" onclick="alert(3)" />
    </svg>
  `;
  const clean = sanitizeSvgText(dirtySvg);
  assert.ok(clean.includes('<svg'), 'Clean SVG must keep <svg>');
  assert.ok(clean.includes('<rect'), 'Clean SVG must keep <rect>');
  assert.ok(clean.includes('url(#g1)'), 'Clean SVG must preserve internal #id reference');
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /foreignObject/i);
  assert.doesNotMatch(clean, /onload=/i);
  assert.doesNotMatch(clean, /onclick=/i);
  assert.doesNotMatch(clean, /https:\/\/evil\.example/i);

  assert.equal(sanitizeSvgText('<script>alert(1)</script>'), '');
});

test('M2 & M3: SVG sanitizer preserves valid XML, <use>, quoted/spaced url(#id), NBSP, and raster data:, while stripping external refs', (t) => {
  const { window } = setupUnitDom(t);
  const { sanitizeSvgText } = window.WSMarkdownLocalImages;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" style="background:url(https://evil.example/bg.png)" fill="url(https://evil.example/fill)">
      <defs>
        <linearGradient id="g"><stop offset="0%" stop-color="#0f0"/></linearGradient>
        <rect id="shape" width="10" height="10"/>
      </defs>
      <style>.cls { fill: red; } .bad { background: url(https://evil.example/css.png); }</style>
      <use href="#shape"/>
      <rect width="20" height="20" style="fill:url('#g');stroke:red"/>
      <rect width="20" height="20" style="fill:url( #g);stroke:blue"/>
      <text x="10" y="30">A&#160;B</text>
      <image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>
      <image href="https://evil.example/ext.png" width="10" height="10"/>
    </svg>
  `;
  const clean = sanitizeSvgText(svg);
  const parsed = new window.DOMParser().parseFromString(clean, 'image/svg+xml');
  assert.equal(parsed.querySelector('parsererror'), null, `Sanitized SVG must be valid XML:\n${clean}`);
  assert.ok(parsed.querySelector('use[href="#shape"]'), 'Must preserve <use href="#shape">');
  assert.ok(clean.includes("url('#g')") || clean.includes('url("#g")') || clean.includes('url(#g)'), 'Must preserve style url(#id)');
  assert.ok(clean.includes('stroke:red') && clean.includes('stroke:blue'), 'Must preserve safe CSS properties');
  assert.ok(clean.includes('A\u00A0B') || clean.includes('A&#160;B'), 'Must preserve NBSP as valid XML');
  assert.ok(clean.includes('data:image/png;base64,iVBORw0KGgo='), 'Must preserve safe raster data:image');
  assert.doesNotMatch(clean, /https:\/\/evil\.example/i, 'Must strip all external URLs including root attrs and <style>');
});
