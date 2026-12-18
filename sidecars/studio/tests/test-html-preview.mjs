import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { ALLOWED_EXTERNAL_PREVIEW_EXTS } from '../lib/security.mjs';
import { classifyFile, isDocumentCategory, isPreviewableCategory } from '../lib/workspace.mjs';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const staticHtml = '<h1>你好</h1>\n<p>Preview</p>';
const scriptedHtml = staticHtml + '\n<script>document.title = "Executed";</script>';

function setup(t, { source = scriptedHtml, editable = true, truncated = false, prevState } = {}) {
  const { window } = new JSDOM('<div id="stage"></div><div id="toolbar"></div>', {
    url: 'http://127.0.0.1/', runScripts: 'outside-only',
  });
  t.after(() => window.close());
  const blobs = new Map();
  let next = 0;
  const saved = [];
  const revisions = [];
  const copied = [];
  window.Blob = Blob;
  window.TextDecoder = TextDecoder;
  window.URL.createObjectURL = blob => {
    const url = `blob:http://127.0.0.1/${++next}`;
    blobs.set(url, blob);
    return url;
  };
  window.URL.revokeObjectURL = url => {
    assert.ok(blobs.delete(url), 'Only active blob URLs are revoked');
  };
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async text => copied.push(text) } });
  window.fetch = async () => new Response(source, { headers: truncated ? { 'X-File-Truncated': '1' } : {} });
  window.WSRevisionStore = { record: (path, data) => revisions.push([path, data]) };
  const dictionaries = {};
  window.WSI18n = {
    register: (lang, entries) => { dictionaries[lang] = entries; },
    t: key => dictionaries.en[key] || key,
  };
  for (const path of ['i18n/en-previewers.js', 'i18n/zh-CN-previewers.js', 'shared.js', 'diff-review.js', 'icons.js',
    'previewers/html-preview.js', 'previewers/text-viewer.js']) window.eval(read(path));
  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctx = {
    stageEl: stage, toolbarEl: toolbar, prevState,
    file: { name: 'page.htm', ext: '.htm', path: '/workspace/page.htm', category: 'html' },
    onSaveFile: editable ? async data => { saved.push(data); return { success: true }; } : null,
  };
  let controller;
  const open = async (overrides = {}) => {
    controller?.destroy();
    controller = await window.WSModules.renderTextOrImagePreview({ ...ctx, ...overrides });
    return controller;
  };
  t.after(() => controller?.destroy());
  const click = (label, root = toolbar) => {
    const button = [...root.querySelectorAll('button')].find(item => item.textContent === label);
    assert.ok(button, `Expected button "${label}"`);
    button.click();
  };
  const frame = () => stage.querySelector('iframe');
  return { window, stage, toolbar, open, ctx, click, frame, blobs, saved, copied, revisions, dictionaries };
}

test('HTML extensions are previewable documents and eligible for external preview', () => {
  for (const ext of ['.html', '.htm', '.HTML', '.HTM']) {
    const category = classifyFile(`sample${ext}`);
    assert.equal(category, 'html');
    assert.equal(isDocumentCategory(category), true);
    assert.equal(isPreviewableCategory(category), true);
    assert.equal(ALLOWED_EXTERNAL_PREVIEW_EXTS.has(ext.toLowerCase()), true);
  }
});

test('HTML deep links and diff review recognize both formats and translations have key parity', t => {
  const { window, dictionaries } = setup(t);
  for (const ext of ['.html', '.htm']) {
    assert.equal(window.WSShared.classifyClientExt(ext, 'code'), 'html');
    assert.equal(window.WSDiffReview.handles({ category: 'html', path: `/workspace/page${ext}` }), true);
    assert.equal(window.WSIcons.fileIconName({ category: 'html', ext }), 'code-html');
  }
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries['zh-CN']).sort());
});

test('prepared HTML puts the offline CSP first for full documents and fragments', t => {
  const { window } = setup(t);
  const { prepareHtml } = window.WSHtmlPreview;
  for (const input of [
    '<!DOCTYPE html><html lang="zh"><head><title>Title</title></head><body><p>Hello</p></body></html>',
    '\uFEFF<!DOCTYPE html><!-- <head> -->\n<html><head data-note=">"><title>Title</title></head><body><p>Hello</p></body></html>',
    '<html><p>Hello</p></html>',
    '<head data-note=">"><title>Title</title></head><p>Hello</p>',
    '\uFEFF<p>Hello</p>',
    '<style>p { color: green }</style><head><script>0</script></head><p>Hello</p>',
  ]) {
    for (const enabled of [false, true]) {
      const output = prepareHtml(input, enabled);
      const parsed = new window.DOMParser().parseFromString(output, 'text/html');
      const { head, body, documentElement } = parsed;
      assert.equal(body.textContent.trim(), 'Hello');
      assert.match(output, /^<!DOCTYPE html>/i);
      if (input.includes('lang="zh"')) assert.equal(documentElement.lang, 'zh');
      if (input.includes('data-note')) assert.equal(head.getAttribute('data-note'), '>');
      assert.equal(head.firstElementChild.httpEquiv.toLowerCase(), 'content-security-policy');
      assert.equal(head.firstElementChild.content, `default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; script-src '${enabled ? 'unsafe-inline' : 'none'}'; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`);
      assert.equal(head.querySelector('meta[http-equiv="x-dns-prefetch-control"]').content, 'off');
      if (enabled) assert.equal(head.firstElementChild.nextElementSibling.tagName, 'SCRIPT');
      else assert.ok(!head.firstElementChild.nextElementSibling.matches('script'));
    }
  }
});

test('prepared HTML leaves fragment links usable and neutralizes document navigation and network hints', t => {
  const { window } = setup(t);
  const prepared = window.WSHtmlPreview.prepareHtml(`
    <base href="https://example.test/" target="_blank">
    <META HTTP-EQUIV="ReFrEsH" content="0;url=/local">
    <link rel="dns-prefetch" href="//example.test">
    <link rel="preconnect" href="//example.test">
    <a id="relative" href="/local" ping="/visit">local</a>
    <a id="internal" target="_top" href="#section">section</a>
    <svg><a xlink:href="//example.test">remote</a></svg>
    <template><meta http-equiv="refresh" content="0;url=/local"></template>
  `, false);
  const { documentElement: doc } = new window.DOMParser().parseFromString(prepared, 'text/html');
  assert.equal(doc.querySelectorAll('base, meta[http-equiv="ReFrEsH"], link').length, 0);
  assert.equal(doc.querySelector('#relative').hasAttribute('href'), false);
  assert.equal(doc.querySelector('#relative').hasAttribute('ping'), false);
  assert.equal(doc.querySelector('#internal').getAttribute('href'), '#section');
  assert.equal(doc.querySelector('#internal').hasAttribute('target'), false);
  assert.equal(doc.querySelector('svg a').hasAttribute('xlink:href'), false);
  assert.equal(doc.querySelector('template').content.querySelector('meta'), null);
});

test('the prepared root is serialized by the HTML parser and keeps XML-prefixed attributes', t => {
  const { window } = setup(t);
  const malformed = '<html lang=fr data-note=bare"quote onload="0"><head>' +
    '<script id="author">0</script><meta name=odd"tail></head><body>Text</body></html>';
  const xmlPrefixed = '<?xml version="1.0"?><html lang="fr" dir="rtl" class="doc" data-id="42"><p>Text</p></html>';
  for (const enabled of [false, true]) {
    const parse = input => new window.DOMParser().parseFromString(window.WSHtmlPreview.prepareHtml(input, enabled), 'text/html');
    const prepared = parse(malformed);
    assert.equal(prepared.documentElement.getAttribute('data-note'), 'bare"quote');
    assert.equal(prepared.documentElement.hasAttribute('onload'), false);
    assert.equal(prepared.head.firstElementChild.httpEquiv.toLowerCase(), 'content-security-policy');
    assert.equal(prepared.querySelectorAll('#author').length, 1);
    assert.equal(prepared.head.querySelector('meta[http-equiv="x-dns-prefetch-control"]').nextElementSibling.id, 'author');
    if (enabled) assert.equal(prepared.head.querySelector('script').id, '');
    const root = parse(xmlPrefixed).documentElement;
    assert.equal(root.lang, 'fr');
    assert.equal(root.dir, 'rtl');
    assert.equal(root.className, 'doc');
    assert.equal(root.dataset.id, '42');
  }
});

test('the notice inspector distinguishes scripts and blocked resources from ordinary markup', t => {
  const { window } = setup(t);
  const { inspectHtml } = window.WSHtmlPreview;
  const fixtures = [
    [`<!-- <script>x</script><img src="https://example.test/i"> --><p>onclick=x url(file.css)</p>
      <a href="https://example.test/">Visit</a><svg><use href="#icon"></use></svg>
      <style>p::after { content: "url(local.png)"; }</style>
      <img src="data:image/png;base64,AA"><img src="blob:placeholder"><iframe src="about:blank"></iframe>`, false, false, false],
    [`<script type="application/json">{}</script><script type="application/ld+json">{}</script>
      <script type="text/template"></script><script type="text/plain" src="label.txt"></script>
      <div src="label" href="javascript:label" srcset="label.png" poster="placeholder">Text</div>`, false, false, false],
    ['<ScRiPt>1</ScRiPt>', true, false, false],
    ['<script type="  Text/JavaScript1.5  ">0</script>', true, false, false],
    ['<script type="application/x-ecmascript">0</script>', true, false, false],
    ['<script type="module">0</script>', true, false, false],
    ['<p title="onload=example" onClick = "test()">x</p>', true, false, false],
    ['<a href="java&#x09;script&#58;test()">link</a>', true, false, false],
    ['<script src="//example.test/script.js"></script>', true, true, false],
    ['<link rel="stylesheet" href="https://example.test/style.css"><iframe src="http://example.test"></iframe>', false, true, false],
    ['<video src=./a.mp4 poster=/poster.png></video><audio src="a.mp3"></audio><source src="../b.mp4">', false, false, true],
    ['<img srcset="data:image/png;base64,AAAA 1x, /large.png 2x, //example.test/large.png 3x">', false, true, true],
    ['<style>/* url(ignored.png) */ @import "main.css"; p { background: url(//example.test/bg) }</style>', false, true, true],
    [`<p style="background:url('icons/picture.png')">x</p>`, false, false, true],
    ['<svg><rect fill="url(paint.svg#red)"/><path filter="url(//example.test/filter.svg#f)"/></svg>', false, true, true],
    ['<svg><rect fill="url(#grad)" stroke="url(#stroke)"/></svg>', false, false, false],
    [`<style>p { background: image-set("photo.png" 1x, url(data:image/png;base64,AA) 2x); }</style>`, false, false, true],
    [`<style>p { background: -webkit-image-set("https://example.test/photo.png" type("image/png") 1x); }</style>`, false, true, false],
    [`<style>p { background: image-set(url(data:image/png;base64,AA) type("image/png") 1x); }</style>`, false, false, false],
    ['<img src="file:///C:/a.png">', false, true, false],
  ];
  for (const [html, scripts, external, relative] of fixtures) {
    assert.deepEqual({ ...inspectHtml(html) }, { scripts, external, relative }, html);
  }
});

test('HTML data blocks and unrelated URL-shaped attributes leave the notice hidden', async t => {
  const { stage, open, frame } = setup(t, {
    source: '<script type="application/json">{}</script><div src="label">Text</div>',
  });
  await open();
  assert.ok(frame());
  assert.equal(stage.querySelector('.ws-html-notice'), null);
});

test('editable HTML renders by default and reuses source, editing, split, save, and anchor behavior', async t => {
  const { window, stage, toolbar, open, click, frame, blobs, saved, copied, revisions } = setup(t, {
    source: '\uFEFF' + staticHtml, prevState: { autoSave: false },
  });
  const viewer = await open();
  const wrap = () => [...toolbar.querySelectorAll('button')].find(button => button.textContent === 'Wrap Lines');
  assert.deepEqual([...toolbar.querySelectorAll('.ws-seg button')].map(x => x.textContent), ['Preview', 'Edit', 'Split View', 'Source']);
  assert.equal(toolbar.querySelector('.ws-seg .is-active').textContent, 'Preview');
  assert.equal(frame().getAttribute('sandbox'), '');
  assert.ok(frame().src.startsWith('blob:'));
  assert.equal(frame().hasAttribute('srcdoc'), false);
  assert.equal(blobs.get(frame().src).type, 'text/html;charset=utf-8');
  assert.equal(stage.querySelector('.ws-html-notice'), null);
  assert.ok(wrap().classList.contains('is-hidden'));
  assert.equal(revisions[0][1].content, '\uFEFF' + staticHtml);
  click('Source');
  assert.ok(!wrap().classList.contains('is-hidden'));
  assert.equal(blobs.size, 0);
  assert.equal(stage.querySelectorAll('.ws-code-line')[1].textContent, '<p>Preview</p>');
  click('Wrap Lines');
  assert.ok(!stage.querySelector('.ws-code-table').classList.contains('is-wrap'));
  click('Edit');
  assert.ok(wrap().classList.contains('is-hidden'));
  assert.ok(stage.querySelector('textarea'));
  click('Split View');
  assert.ok(wrap().classList.contains('is-hidden'));
  const oldUrl = frame().src;
  const editor = stage.querySelector('textarea');
  editor.value = '<h1>Changed</h1>\n<p>Second line</p>';
  editor.setSelectionRange(18, editor.value.length);
  assert.equal(viewer.selectionAnchor(editor).endLine, 2);
  editor.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(frame().src, oldUrl, 'An edit does not redraw until the debounce expires');
  await delay(130);
  assert.ok(!blobs.has(oldUrl));
  assert.match(await blobs.get(frame().src).text(), /<h1>Changed<\/h1>/);
  editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
  await delay(0);
  assert.equal(saved[0].encoding, 'utf8');
  assert.equal(saved[0].content, '\uFEFF' + editor.value);
  click('Copy All Text');
  assert.equal(copied[0], editor.value);
  assert.equal(viewer.jumpToAnchor({ startLine: 2 }), true);
  assert.equal(viewer.getState().mdMode, 'source');
  assert.ok(!wrap().classList.contains('is-hidden'));
  assert.equal(blobs.size, 0);
});

test('truncated rendered HTML groups its warning and preview in one constrained panel', async t => {
  const { stage, open, frame, click, dictionaries } = setup(t, { truncated: true });
  await open();
  assert.equal(stage.children.length, 1);
  const panel = stage.firstElementChild;
  assert.equal(panel.firstElementChild.textContent, dictionaries.en['text.truncated']);
  assert.ok(panel.lastElementChild.contains(frame()));
  click('Source');
  assert.equal(frame(), null);
  assert.ok(stage.querySelector('.ws-code-table'));
});

test('HTML auto-save writes the draft source using UTF-8 without preview markup', async t => {
  const { window, stage, open, click, saved } = setup(t, { source: staticHtml });
  await open();
  click('Edit');
  const editor = stage.querySelector('textarea');
  editor.value = staticHtml + '<p>自动保存</p>';
  editor.dispatchEvent(new window.Event('input', { bubbles: true }));
  await delay(1050);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].silent, true);
  assert.equal(saved[0].encoding, 'utf8');
  assert.equal(saved[0].content, editor.value);
});

test('the script opt-in lasts one open and every replaced or destroyed preview releases its URL', async t => {
  const { stage, open, ctx, click, frame, blobs } = setup(t);
  const viewer = await open();
  const offUrl = frame().src;
  click('Enable Scripts', stage.querySelector('.ws-html-notice'));
  assert.equal(frame().getAttribute('sandbox'), 'allow-scripts');
  assert.ok(!blobs.has(offUrl));
  const onUrl = frame().src;
  click('Edit');
  assert.equal(blobs.size, 0);
  click('Preview');
  assert.equal(frame().getAttribute('sandbox'), 'allow-scripts');
  assert.ok(!blobs.has(onUrl));
  const state = viewer.getState();
  assert.ok(!Object.hasOwn(state, 'scriptsEnabled'));
  await open({ prevState: { ...state, scriptsEnabled: true } });
  assert.equal(frame().getAttribute('sandbox'), '');
  click('Dismiss Notice', stage.querySelector('.ws-html-notice'));
  assert.equal(stage.querySelector('.ws-html-notice'), null);
  click('Enable Scripts');
  click('Disable Scripts');
  assert.equal(frame().getAttribute('sandbox'), '');
  let cleanup;
  await open({ file: { ...ctx.file, path: '/workspace/other.html', ext: '.html' }, registerCleanup: fn => { cleanup = fn; } });
  assert.equal(frame().getAttribute('sandbox'), '');
  assert.ok(stage.querySelector('.ws-html-notice'));
  cleanup();
  assert.equal(blobs.size, 0);
  assert.equal(frame(), null);
});

test('read-only and truncated HTML expose only preview and source, with valid restored modes', async t => {
  for (const options of [{ editable: false }, { truncated: true }]) {
    const { toolbar, open, click, frame, ctx } = setup(t, options);
    await open({ prevState: { mdMode: 'split' } });
    assert.deepEqual([...toolbar.querySelectorAll('.ws-seg button')].map(x => x.textContent), ['Preview', 'Source']);
    assert.ok(frame());
    click('Source');
    const restored = await open({ ...ctx, prevState: { mdMode: 'source' } });
    assert.equal(restored.getState().mdMode, 'source');
    assert.equal(frame(), null);
  }
});
