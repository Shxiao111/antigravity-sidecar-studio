import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { withStudioHarness } from './studio-harness.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const STUDIO_DIR = resolve(__dirname, '..');

const readPublic = (rel) => readFileSync(join(STUDIO_DIR, 'public', rel), 'utf8');
const readVendor = (rel) => readFileSync(join(STUDIO_DIR, 'node_modules', rel), 'utf8');

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function setupViewerDom(t, { diskBytes, truncated = false, lang = 'en', filePath, ext, category, prevState = {} }) {
  const dom = new JSDOM(
    '<div id="previewPane"><div id="previewHeader"><div class="ws-preview-actions"></div><span id="previewEngineBadge"></span></div><div id="toolbar"></div><div id="stage"></div></div>',
    { url: 'http://127.0.0.1/', runScripts: 'outside-only' }
  );
  const { window } = dom;
  t.after(() => window.close());

  window.Blob = Blob;
  window.TextEncoder = TextEncoder;
  window.TextDecoder = TextDecoder;
  window.AbortController = AbortController;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.WSCompactChrome = { mountFontControls: () => () => {} };

  const dicts = {};
  window.WSI18n = {
    register: (l, entries) => {
      dicts[l] = entries;
    },
    t: (key, params) => {
      const tpl = dicts[lang]?.[key] ?? dicts.en?.[key] ?? key;
      if (!params) return tpl;
      return tpl.replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : ''));
    },
  };

  let currentDisk = Buffer.from(diskBytes);
  const saveRequests = [];

  window.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('/api/file/raw')) {
      const headers = new window.Headers({ 'X-File-Mtime': '123456' });
      if (truncated) headers.set('X-File-Truncated', '1');
      return {
        ok: true,
        status: 200,
        headers,
        arrayBuffer: async () =>
          currentDisk.buffer.slice(currentDisk.byteOffset, currentDisk.byteOffset + currentDisk.byteLength),
      };
    }
    return { ok: false, status: 404, headers: new window.Headers(), text: async () => '' };
  };

  window.eval(readVendor('marked/lib/marked.umd.js'));
  window.eval(readVendor('dompurify/dist/purify.min.js'));
  for (const rel of [
    'i18n/en-previewers.js',
    'i18n/zh-CN-previewers.js',
    'shared.js',
    'revision-store.js',
    'diff-engine.js',
    'diff-review.js',
    'previewers/markdown-image-utils.js',
    'previewers/markdown-local-images.js',
    'previewers/text-viewer.js',
  ]) {
    window.eval(readPublic(rel));
  }

  return {
    window,
    dicts,
    saveRequests,
    stage: window.document.getElementById('stage'),
    toolbar: window.document.getElementById('toolbar'),
    mount: async (overrideState) => {
      const file = {
        name: `sample${ext}`,
        ext,
        path: filePath,
        category,
        mtimeMs: 123456,
        version: 'v1',
      };
      const ctrl = await window.WSModules.renderTextOrImagePreview({
        file,
        stageEl: window.document.getElementById('stage'),
        toolbarEl: window.document.getElementById('toolbar'),
        getWorkspaceRoots: () => [dirname(filePath)],
        getWorkspaceGen: () => 1,
        prevState: overrideState ?? prevState,
        onSaveFile: async (payload) => {
          saveRequests.push(payload);
          if (payload.encoding === 'utf8') {
            currentDisk = Buffer.from(payload.content, 'utf8');
            writeFileSync(filePath, currentDisk);
          }
          return { success: true };
        },
      });
      t.after(() => ctrl.destroy());
      return { ctrl, file };
    },
  };
}

test('S1: non-UTF-8 files (GBK, invalid UTF-8, UTF-16 LE/BE) open read-only with 0 save requests and unchanged SHA-256', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cases = [
    { name: 'gbk.md', ext: '.md', category: 'markdown', bytes: Buffer.from('d6d0cec40d0a61', 'hex') },
    { name: 'bad-utf8.txt', ext: '.txt', category: 'text', bytes: Buffer.from('fffefd8081', 'hex') },
    { name: 'utf16le.txt', ext: '.txt', category: 'text', bytes: Buffer.from('fffe61000a00', 'hex') },
    { name: 'utf16be.md', ext: '.md', category: 'markdown', bytes: Buffer.from('feff0061000a', 'hex') },
  ];

  for (const lang of ['en', 'zh-CN']) {
    for (const c of cases) {
      const filePath = join(dir, `${lang}-${c.name}`);
      writeFileSync(filePath, c.bytes);
      const beforeHash = sha256(readFileSync(filePath));

      const env = setupViewerDom(t, {
        diskBytes: c.bytes,
        lang,
        filePath,
        ext: c.ext,
        category: c.category,
        prevState: { mdMode: 'edit', codeMode: 'edit', autoSave: true },
      });
      const { ctrl } = await env.mount();

      assert.equal(env.stage.querySelector('textarea'), null, `${c.name} must not render editable textarea`);
      const bannerText = env.stage.querySelector('.ws-text-readonly-banner')?.textContent || '';
      assert.ok(
        bannerText.includes(env.dicts[lang]['text.unsupportedEncoding']),
        `${c.name} (${lang}) must display unsupportedEncoding banner`
      );

      // Ctrl+S, autoSave wait, and explicit flushSave must produce 0 save requests
      env.window.dispatchEvent(
        new env.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
      );
      await ctrl.flushSave({ silent: false });
      await delay(1100);

      assert.equal(env.saveRequests.length, 0);
      assert.equal(sha256(readFileSync(filePath)), beforeHash);
    }
  }
});

test('S1: valid UTF-8 containing U+FFFD remains editable; truncated mid-multibyte stays read-only without encoding error', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s1-valid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Valid UTF-8 containing literal U+FFFD (ef bf bd)
  const validPath = join(dir, 'replacement.txt');
  const validBytes = Buffer.from('efbfbd610a', 'hex');
  writeFileSync(validPath, validBytes);

  const envValid = setupViewerDom(t, {
    diskBytes: validBytes,
    filePath: validPath,
    ext: '.txt',
    category: 'text',
    prevState: { codeMode: 'edit', autoSave: false },
  });
  await envValid.mount();
  const ta = envValid.stage.querySelector('textarea');
  assert.ok(ta, 'Valid UTF-8 with literal U+FFFD must remain editable');
  ta.value += '!';
  ta.dispatchEvent(new envValid.window.Event('input', { bubbles: true }));
  ta.dispatchEvent(
    new envValid.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
  );
  await delay(10);
  assert.equal(envValid.saveRequests.length, 1);
  assert.equal(readFileSync(validPath).toString('hex'), 'efbfbd610a21');

  // Truncated in the middle of 3-byte UTF-8 char '中' (e4 b8 ad)
  const truncPath = join(dir, 'truncated.md');
  const truncBytes = Buffer.from('616263e4b8', 'hex');
  writeFileSync(truncPath, truncBytes);
  const envTrunc = setupViewerDom(t, {
    diskBytes: truncBytes,
    truncated: true,
    filePath: truncPath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'source', autoSave: true },
  });
  await envTrunc.mount();
  const banner = envTrunc.stage.querySelector('.ws-text-readonly-banner')?.textContent || '';
  assert.equal(banner, envTrunc.dicts.en['text.truncated']);
  assert.equal(envTrunc.stage.querySelector('textarea'), null);
});

test('S2: ordinary edits preserve UTF-8 BOM, LF/CRLF/mixed EOLs, trailing newline, double-save, live edit, and diff baseline', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const matrix = [
    { name: 'md-crlf.md', ext: '.md', cat: 'markdown', mode: 'edit', auto: true, hex: '610d0a62' },
    { name: 'md-split-bom.md', ext: '.md', cat: 'markdown', mode: 'split', auto: false, hex: 'efbbbf610d0a620d0a' },
    { name: 'txt-bom-crlf.txt', ext: '.txt', cat: 'text', mode: 'edit', auto: false, hex: 'efbbbf610d0a62' },
    { name: 'txt-lf-trail.txt', ext: '.txt', cat: 'text', mode: 'edit', auto: true, hex: '610a620a' },
    { name: 'txt-mixed-eol.txt', ext: '.txt', cat: 'text', mode: 'edit', auto: false, hex: 'efbbbf610d0a620a63' },
  ];

  for (const m of matrix) {
    const filePath = join(dir, m.name);
    const orig = Buffer.from(m.hex, 'hex');
    writeFileSync(filePath, orig);
    const env = setupViewerDom(t, {
      diskBytes: orig,
      filePath,
      ext: m.ext,
      category: m.cat,
      prevState: m.cat === 'markdown' ? { mdMode: m.mode, autoSave: m.auto } : { codeMode: m.mode, autoSave: m.auto },
    });
    const { ctrl, file } = await env.mount();

    const ta = env.stage.querySelector('textarea');
    assert.ok(ta, `${m.name} textarea must mount`);
    assert.equal(ta.value.startsWith('\uFEFF'), false, `${m.name} textarea must not expose BOM`);
    ta.value += '!';
    ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));

    if (m.auto) {
      await delay(1100);
    } else {
      ta.dispatchEvent(
        new env.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
      );
      await delay(10);
    }
    assert.equal(env.saveRequests.length, 1, `${m.name} must save once`);
    assert.equal(readFileSync(filePath).toString('hex'), `${m.hex}21`, `${m.name} must preserve exact BOM and EOLs`);

    // Second consecutive edit & save must not duplicate BOM
    ta.value += '?';
    ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));
    await ctrl.flushSave({ silent: false });
    assert.equal(readFileSync(filePath).toString('hex'), `${m.hex}213f`, `${m.name} second save must not double BOM`);

    // Diff between opened baseline and draft/saved must only reflect actual character change, not BOM/CRLF phantom diff
    const openedSnap = env.window.WSRevisionStore.list(file.path)[0];
    const diffFromOpened = env.window.WSDiffEngine.computeDiff(openedSnap.content, ctrl.getDraftContent());
    assert.equal(diffFromOpened.added, 1, `${m.name} diff must show 1 added line`);
    assert.equal(diffFromOpened.removed, 1, `${m.name} diff must show 1 removed line`);
    assert.equal(diffFromOpened.hunks.length, 1, `${m.name} diff must not produce phantom whole-file diff`);
    const diffFromSaved = env.window.WSDiffEngine.computeDiff(ctrl.getLoadedContent(), ctrl.getDraftContent());
    assert.equal(diffFromSaved.hunks.length, 0);
  }

  // Also test Markdown live inline edit with BOM + CRLF
  const livePath = join(dir, 'live-bom-crlf.md');
  const liveHex = 'efbbbf232048690d0a0d0a50617261';
  writeFileSync(livePath, Buffer.from(liveHex, 'hex'));
  const envLive = setupViewerDom(t, {
    diskBytes: Buffer.from(liveHex, 'hex'),
    filePath: livePath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl: liveCtrl } = await envLive.mount();
  const blocks = [...envLive.stage.querySelectorAll('.ws-md-live-rendered')];
  assert.equal(blocks.length, 2);
  blocks[1].click();
  const blockTa = envLive.stage.querySelector('.ws-md-block-editor');
  assert.ok(blockTa);
  blockTa.value += '!';
  blockTa.dispatchEvent(new envLive.window.Event('input', { bubbles: true }));
  await liveCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(livePath).toString('hex'), `${liveHex}21`);
});

test('S2: live multiline edit and split, undo, and insertion before the final newline preserve exact bytes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-mixed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const mode of ['live', 'split']) {
    const filePath = join(dir, mode + '.md');
    const original = 'a\r\nbc\nd\r\n';
    writeFileSync(filePath, original);
    const env = setupViewerDom(t, {
      diskBytes: Buffer.from(original), filePath, ext: '.md', category: 'markdown',
      prevState: { mdMode: mode, autoSave: false },
    });
    const { ctrl } = await env.mount();
    async function change(value, expected) {
      if (mode === 'live') env.stage.querySelector('.ws-md-live-rendered').click();
      const ta = env.stage.querySelector('textarea');
      ta.value = value;
      ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));
      await ctrl.flushSave({ silent: false });
      assert.deepEqual(readFileSync(filePath), Buffer.from(expected), mode + ' ' + JSON.stringify(value));
    }
    if (mode === 'live') {
      await change('a\nbC\nd', 'a\r\nbC\nd\r\n');
      await change('a\nbC\nd!', 'a\r\nbC\nd!\r\n');
    } else {
      await change('a\nb\nc\nd\n', 'a\r\nb\r\nc\nd\r\n');
      await change('a\nbc\nd\n', original);
      await change('a\nbc\nd!\n', 'a\r\nbc\nd!\r\n');
    }
  }
});

test('S2: app saves a real snapshot, compares it with disk, and blocks overwrite after an encoding change', async () => {
  const path = '/workspace-a/doc.txt';
  let disk = Buffer.from('\uFEFFa\r\nbc\nd\r\n');
  let version = 'v1';
  let writes = 0;
  await withStudioHarness({
    beforeApp(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        if (url.startsWith('/api/file/raw?')) {
          return new Response(disk, { headers: { 'X-File-Version': version, 'X-File-Mtime': '100' } });
        }
        if (url === '/api/file/save') {
          writes++;
          disk = Buffer.from(JSON.parse(opts.body).content);
          version = 'v2';
          return Response.json({ success: true, version, mtimeMs: 100, size: disk.length });
        }
        return baseFetch(url, opts);
      };
      for (const script of ['i18n/en-previewers.js', 'revision-store.js', 'diff-engine.js', 'diff-review.js', 'previewers/text-viewer.js']) {
        window.eval(readPublic(script));
      }
    },
  }, async ({ window, bridge, document, flush }) => {
    await bridge.openFile({ name: 'doc.txt', path, ext: '.txt', category: 'text', version, mtimeMs: 100 });
    document.querySelector('#previewSubtoolbar .ws-seg button:last-child').click();
    const ta = document.querySelector('#previewStage textarea');
    ta.value = 'a\nbC\nd\n';
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    await bridge.saveActiveFile({ silent: true });
    const saved = window.WSRevisionStore.getLatest(path);
    assert.equal(saved.source, 'saved');
    assert.equal(saved.version, 'v2');
    assert.equal(saved.content, '\uFEFFa\r\nbC\nd\r\n');
    assert.deepEqual(disk, Buffer.from(saved.content));
    const review = window.WSDiffReview;
    assert.equal(review.open({ snapshotId: saved.id }), true);
    const panel = document.getElementById('diffReviewPanel');
    const [left, right] = panel.querySelectorAll('select');
    assert.equal(left.value, saved.id);
    right.value = 'disk';
    right.dispatchEvent(new window.Event('change'));
    await flush();
    assert.equal(panel.querySelector('output').textContent, '+0 / -0');
    assert.equal(panel.querySelectorAll('.ws-diff-hunk').length, 0);
    review.close();

    ta.value += 'draft';
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    version = 'v3';
    disk = Buffer.from('valid UTF-8');
    review.onExternalChange({ path, version });
    review.open();
    await flush();
    const overwrite = document.querySelector('#diffReviewPanel footer button:last-child');
    assert.equal(overwrite.disabled, false);
    version = 'v4';
    disk = Buffer.from('d6d0cec4', 'hex');
    review.onExternalChange({ path, version });
    await flush();
    assert.equal(overwrite.disabled, true);
    assert.match(document.querySelector('#diffReviewPanel .ws-text-readonly-banner').textContent, /UTF-8/);
    overwrite.click();
    assert.equal(writes, 1);
    assert.deepEqual(disk, Buffer.from('d6d0cec4', 'hex'));
    review.close();
  });
});

test('S2 (P2-5): CSV conflict review warns and disables overwrite when disk file becomes GB18030', async () => {
  const csvPath = '/workspace-a/data.csv';
  let csvDisk = Buffer.from('a,b\n1,2\n');
  let version = 'cv1';
  await withStudioHarness({
    beforeApp(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        if (String(url).startsWith('/api/file/raw?')) {
          return new Response(csvDisk, { headers: { 'X-File-Version': version, 'X-File-Mtime': '100' } });
        }
        return baseFetch(url, opts);
      };
      for (const script of ['i18n/en-previewers.js', 'revision-store.js', 'diff-engine.js', 'diff-review.js', 'previewers/text-viewer.js']) {
        window.eval(readPublic(script));
      }
      window.WSModules.renderXlsxPreview = window.WSModules.renderTextOrImagePreview;
    },
  }, async ({ window, bridge, document, flush }) => {
    await bridge.openFile({ name: 'data.csv', path: csvPath, ext: '.csv', category: 'xlsx', version, mtimeMs: 100 });
    document.querySelector('#previewSubtoolbar .ws-seg button:last-child').click();
    const ta = document.querySelector('#previewStage textarea');
    ta.value += '3,4\n';
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));

    const review = window.WSDiffReview;
    csvDisk = Buffer.from('a,b\n9,9\n');
    version = 'cv1b';
    review.onExternalChange({ path: csvPath, version });
    assert.equal(review.open(), true);
    await flush();
    const overwrite = document.querySelector('#diffReviewPanel footer button:last-child');
    assert.equal(overwrite.disabled, false, 'Overwrite must be enabled when dirty CSV draft compares against valid UTF-8');

    csvDisk = Buffer.from('d6d0cec42c310a', 'hex');
    version = 'cv2';
    review.onExternalChange({ path: csvPath, version });
    await flush();
    assert.equal(overwrite.disabled, true);
    assert.match(document.querySelector('#diffReviewPanel .ws-text-readonly-banner').textContent, /UTF-8/);
    review.close();
  });
});

test('S2 (P1-1): CR/LF splice boundaries preserve line count and byte-exact undo', (t) => {
  const env = setupViewerDom(t, {
    diskBytes: Buffer.from('a\rb\nc'),
    filePath: join(tmpdir(), 'crlf-boundary.txt'),
    ext: '.txt',
    category: 'text',
  });
  const { WSShared } = env.window;
  const fmt1 = WSShared.createTextFormatState('a\rb\nc', { hasBom: false });
  const deleted = WSShared.applyNormalizedTextEdit('a\rb\nc', 'a\n\nc', fmt1);
  assert.equal(WSShared.toTextareaValue(deleted, fmt1), 'a\n\nc');
  const undone1 = WSShared.applyNormalizedTextEdit(deleted, 'a\nb\nc', fmt1);
  assert.equal(undone1, 'a\rb\nc');

  const fmt2 = WSShared.createTextFormatState('a\rc', { hasBom: false });
  assert.equal(fmt2.defaultEol, '\r');
  const fmtLf = { hasBom: false, defaultEol: '\n' };
  const inserted = WSShared.applyNormalizedTextEdit('a\rc', 'a\n\nc', fmtLf);
  assert.equal(WSShared.toTextareaValue(inserted, fmtLf), 'a\n\nc');
  const undone2 = WSShared.applyNormalizedTextEdit(inserted, 'a\nc', fmtLf);
  assert.equal(undone2, 'a\rc');

  // P2-1: Non-boundary deletion + undo restores original non-default LF in mixed-EOL doc
  const fmtMixed = WSShared.createTextFormatState('a\r\nb\nc', { hasBom: false });
  const delSecond = WSShared.applyNormalizedTextEdit('a\r\nb\nc', 'a\nbc', fmtMixed);
  assert.equal(delSecond, 'a\r\nbc');
  const undoSecond = WSShared.applyNormalizedTextEdit(delSecond, 'a\nb\nc', fmtMixed);
  assert.equal(undoSecond, 'a\r\nb\nc');
});

test('S2 (P1): live Markdown block join with block.trailing preserves blank line and undo', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-live-trail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const filePath = join(dir, 'trail.md');
  const orig = Buffer.from('a\rb\n# H\r\n');
  writeFileSync(filePath, orig);
  const env = setupViewerDom(t, {
    diskBytes: orig,
    filePath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl } = await env.mount();
  const blocks = [...env.stage.querySelectorAll('.ws-md-live-rendered')];
  assert.equal(blocks.length, 2);
  blocks[0].click();
  const ta = env.stage.querySelector('.ws-md-block-editor');
  assert.ok(ta);
  ta.value = 'a\n';
  ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));
  await ctrl.flushSave({ silent: false, keepEditing: true });
  const savedAfterDel = readFileSync(filePath, 'utf8');
  assert.equal(savedAfterDel.replace(/\r\n?/g, '\n'), 'a\n\n# H\n');

  // Undo back to 'a\nb' restores exact original bytes
  ta.value = 'a\nb';
  ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));
  await ctrl.flushSave({ silent: false });
  assert.deepEqual(readFileSync(filePath), orig);
});

test('S2 (P2-1): >512 KiB mixed-EOL files and undo/redo/undo sequences restore exact bytes', (t) => {
  const env = setupViewerDom(t, {
    diskBytes: Buffer.from('x'),
    filePath: join(tmpdir(), 'big-undo.txt'),
    ext: '.txt',
    category: 'text',
  });
  const { WSShared } = env.window;
  const bigPrefix = 'x'.repeat(524288);
  const rawOpen = `${bigPrefix}a\r\nb\nc`;
  const fmt = WSShared.createTextFormatState(rawOpen, { hasBom: false });

  const step1 = WSShared.applyNormalizedTextEdit(rawOpen, `${bigPrefix}a\nb\nc!`, fmt);
  assert.equal(step1, `${bigPrefix}a\r\nb\nc!`);

  const step2 = WSShared.applyNormalizedTextEdit(step1, `${bigPrefix}a\nbc!`, fmt);
  assert.equal(step2, `${bigPrefix}a\r\nbc!`);

  const undoToStep1 = WSShared.applyNormalizedTextEdit(step2, `${bigPrefix}a\nb\nc!`, fmt);
  assert.equal(undoToStep1, `${bigPrefix}a\r\nb\nc!`);

  // Undo -> Redo -> Undo preserves both directions
  const redoToStep2 = WSShared.applyNormalizedTextEdit(undoToStep1, `${bigPrefix}a\nbc!`, fmt);
  assert.equal(redoToStep2, `${bigPrefix}a\r\nbc!`);
  const undoAgain = WSShared.applyNormalizedTextEdit(redoToStep2, `${bigPrefix}a\nb\nc!`, fmt);
  assert.equal(undoAgain, `${bigPrefix}a\r\nb\nc!`);
});

test('S2 (P2-1 & P2-4): live restore-initial undo preserves mixed EOLs, and deleting duplicate lines preserves untouched EOL', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-r4-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1. P2-1: live mode restore to initialContent then undo back to intermediate mixed-EOL state
  const livePath = join(dir, 'live-restore.md');
  writeFileSync(livePath, Buffer.from('a\r\nb\nc'));
  const envLive = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nb\nc'),
    filePath: livePath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl: liveCtrl } = await envLive.mount();
  envLive.stage.querySelector('.ws-md-live-rendered').click();
  const liveTa = envLive.stage.querySelector('.ws-md-block-editor');
  for (const val of ['A\nb\nc', 'A\nb\nC', 'a\nb\nc', 'A\nb\nC']) {
    liveTa.value = val;
    liveTa.dispatchEvent(new envLive.window.Event('input', { bubbles: true }));
  }
  await liveCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(livePath, 'utf8'), 'A\r\nb\nC');

  // 2. P2-4: deleting first duplicate line via selection + beforeinput preserves second line CRLF
  const dupPath = join(dir, 'dup-lines.txt');
  writeFileSync(dupPath, Buffer.from('a\r\nx\nx\r\nb'));
  const envDup = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nx\nx\r\nb'),
    filePath: dupPath,
    ext: '.txt',
    category: 'text',
    prevState: { codeMode: 'edit', autoSave: false },
  });
  const { ctrl: dupCtrl } = await envDup.mount();
  const dupTa = envDup.stage.querySelector('textarea');
  dupTa.setSelectionRange(2, 4); // selects first 'x\n'
  dupTa.dispatchEvent(new envDup.window.Event('beforeinput', { bubbles: true }));
  dupTa.value = 'a\nx\nb';
  dupTa.setSelectionRange(2, 2);
  dupTa.dispatchEvent(new envDup.window.Event('input', { bubbles: true }));
  await dupCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(dupPath, 'utf8'), 'a\r\nx\r\nb');
});

test('S4: property runner is silent on import and runs under a Chinese+space path', (t) => {
  const propEntry = join(STUDIO_DIR, 'tests', 'run-property-tests.mjs');

  // 1. Importing does not auto-run
  const importCheck = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import { runAllPropertySuites } from ${JSON.stringify(pathToFileURL(propEntry).href)}; console.log('IMPORT_OK', typeof runAllPropertySuites);`],
    { cwd: STUDIO_DIR, encoding: 'utf8' }
  );
  assert.equal(importCheck.status, 0, importCheck.stderr);
  assert.equal(importCheck.stdout.trim(), 'IMPORT_OK function');

  // 2. Running from a path containing Chinese characters and spaces
  const specialParent = mkdtempSync(join(tmpdir(), 'ws-测试 目录-'));
  const junctionStudio = join(specialParent, 'studio');
  symlinkSync(STUDIO_DIR, junctionStudio, 'junction');
  t.after(() => {
    try {
      rmdirSync(junctionStudio);
    } catch {}
    rmSync(specialParent, { recursive: true, force: true });
  });

  const propRun = spawnSync(
    process.execPath,
    ['--preserve-symlinks', join(junctionStudio, 'tests', 'run-property-tests.mjs')],
    {
      cwd: junctionStudio,
      encoding: 'utf8',
    }
  );
  assert.equal(propRun.status, 0, `Property tests failed under Chinese+space path:\n${propRun.stderr}\n${propRun.stdout}`);
  assert.match(propRun.stdout, /\[pbt\] ALL PASSED: \d+ properties, [1-9]\d* cases in .+ seed=\d+/);

  const npmPropRun = spawnSync('npm run test:prop', {
    cwd: junctionStudio,
    encoding: 'utf8',
    shell: true,
  });
  assert.equal(npmPropRun.status, 0, `npm run test:prop failed under Chinese+space path:\n${npmPropRun.stderr}\n${npmPropRun.stdout}`);
  assert.match(npmPropRun.stdout, /\[pbt\] ALL PASSED: \d+ properties, [1-9]\d* cases in .+ seed=\d+/);
});

test('S4: a failing property exits with its actual failure and counterexample', () => {
  const failRun = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { createSuiteRunner, Arb } from ${JSON.stringify(pathToFileURL(join(STUDIO_DIR, 'tests', 'pbt-engine.mjs')).href)}; const s = createSuiteRunner('fail-check'); s.forAll('must fail', Arb.int(1, 5), () => { throw new Error('boom'); }, { runs: 1 });`,
    ],
    { cwd: STUDIO_DIR, encoding: 'utf8' }
  );
  assert.equal(failRun.status, 1, failRun.stderr);
  assert.match(failRun.stderr, /\[fail-check\] Property "must fail" failed at iteration 1\/1/);
  assert.match(failRun.stderr, /Shrunk counterexample: 1\s+Error: boom/);
});

test('S4: the real CLI refuses a suite with properties but zero executed cases', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-pbt-zero-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['run-property-tests.mjs', 'pbt-engine.mjs']) {
    copyFileSync(join(__dirname, file), join(dir, file));
  }
  // Isolate the CLI guard by supplying zero-run suites with the normal engine.
  for (const [module, name] of [
    ['markdown-and-frontend', 'runMarkdownAndFrontendProperties'],
    ['region-annotations', 'runRegionAnnotationProperties'],
    ['security-and-paths', 'runSecurityAndPathProperties'],
    ['transcript-and-workspace', 'runTranscriptAndWorkspaceProperties'],
    ['updater-and-prefs', 'runUpdaterAndPrefsProperties'],
  ]) {
    writeFileSync(join(dir, 'prop-' + module + '.mjs'), [
      "import { createSuiteRunner, Arb } from './pbt-engine.mjs';",
      'export function ' + name + '() {',
      "  const suite = createSuiteRunner('zero');",
      "  suite.forAll('empty', Arb.int(0, 1), () => true, { runs: 0 });",
      '  return suite.summary();',
      '}',
    ].join('\n'));
  }
  const run = spawnSync(process.execPath, ['run-property-tests.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /Refusing vacuous pass: props=5, runs=0/);
  assert.doesNotMatch(run.stdout, /ALL PASSED/);
});

test('S2 (Round 5 P2-1): undo history does not override explicit duplicate-line selection', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-r5-p21-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const dispatchInput = (ta, window, inputType = '') => {
    let ev;
    if (inputType && typeof window.InputEvent === 'function') {
      ev = new window.InputEvent('input', { bubbles: true, inputType });
    } else {
      ev = new window.Event('input', { bubbles: true });
      if (inputType) Object.defineProperty(ev, 'inputType', { value: inputType });
    }
    ta.dispatchEvent(ev);
  };

  // 1. Full/split editor: delete first x\n -> undo -> delete second x\r\n
  const filePath = join(dir, 'dup-undo.txt');
  writeFileSync(filePath, Buffer.from('a\r\nx\nx\r\nb'));
  const env = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nx\nx\r\nb'),
    filePath,
    ext: '.txt',
    category: 'text',
    prevState: { codeMode: 'edit', autoSave: false },
  });
  const { ctrl } = await env.mount();
  const ta = env.stage.querySelector('textarea');

  // Step 1: delete first 'x\n' (2..4) -> 'a\r\nx\r\nb'
  ta.setSelectionRange(2, 4);
  ta.dispatchEvent(new env.window.Event('beforeinput', { bubbles: true }));
  ta.value = 'a\nx\nb';
  ta.setSelectionRange(2, 2);
  dispatchInput(ta, env.window, 'deleteContentBackward');
  await ctrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(filePath, 'utf8'), 'a\r\nx\r\nb');

  // Step 2: historyUndo -> 'a\r\nx\nx\r\nb'
  ta.value = 'a\nx\nx\nb';
  ta.setSelectionRange(2, 4);
  dispatchInput(ta, env.window, 'historyUndo');
  await ctrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(filePath, 'utf8'), 'a\r\nx\nx\r\nb');

  // Step 3: delete second 'x\r\n' (4..6) -> must be 'a\r\nx\nb', NOT cached 'a\r\nx\r\nb'
  ta.setSelectionRange(4, 6);
  ta.dispatchEvent(new env.window.Event('beforeinput', { bubbles: true }));
  ta.value = 'a\nx\nb';
  ta.setSelectionRange(4, 4);
  dispatchInput(ta, env.window, 'deleteContentBackward');
  await ctrl.flushSave({ silent: false });
  assert.equal(readFileSync(filePath, 'utf8'), 'a\r\nx\nb');

  // 2. Live Markdown block editor: same delete-first -> undo -> delete-second sequence
  const mdPath = join(dir, 'dup-undo-live.md');
  writeFileSync(mdPath, Buffer.from('a\r\nx\nx\r\nb'));
  const envLive = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nx\nx\r\nb'),
    filePath: mdPath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl: liveCtrl } = await envLive.mount();
  envLive.stage.querySelector('.ws-md-live-rendered').click();
  const liveTa = envLive.stage.querySelector('.ws-md-block-editor');

  liveTa.setSelectionRange(2, 4);
  liveTa.dispatchEvent(new envLive.window.Event('beforeinput', { bubbles: true }));
  liveTa.value = 'a\nx\nb';
  liveTa.setSelectionRange(2, 2);
  dispatchInput(liveTa, envLive.window, 'deleteContentBackward');

  liveTa.value = 'a\nx\nx\nb';
  liveTa.setSelectionRange(2, 4);
  dispatchInput(liveTa, envLive.window, 'historyUndo');

  liveTa.setSelectionRange(4, 6);
  liveTa.dispatchEvent(new envLive.window.Event('beforeinput', { bubbles: true }));
  liveTa.value = 'a\nx\nb';
  liveTa.setSelectionRange(4, 4);
  dispatchInput(liveTa, envLive.window, 'deleteContentBackward');

  await liveCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(mdPath, 'utf8'), 'a\r\nx\nb');
});

test('S2 (Round 5 P2-2): live Markdown formatting buttons preserve untouched mixed delimiters', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-r5-p22-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const mdPath = join(dir, 'mixed-format.md');
  writeFileSync(mdPath, Buffer.from('a\r\nb\nc'));
  const env = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nb\nc'),
    filePath: mdPath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl } = await env.mount();
  env.stage.querySelector('.ws-md-live-rendered').click();
  const ta = env.stage.querySelector('.ws-md-block-editor');
  const btn = (label) => [...env.stage.querySelectorAll('.ws-md-block-btn')].find((b) => b.textContent === label);

  // Wrap entire multiline selection with Bold (**...**), preserving \r\n and \n
  ta.setSelectionRange(0, ta.value.length);
  btn('B').click();
  await ctrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(mdPath, 'utf8'), '**a\r\nb\nc**');

  // Toggle Quote on and back off across mixed-EOL lines
  const qBtn = [...env.stage.querySelectorAll('.ws-md-block-btn')].find((b) => b.textContent === 'Quote');
  ta.setSelectionRange(0, ta.value.length);
  qBtn.click();
  await ctrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(mdPath, 'utf8'), '> **a\r\n> b\n> c**');

  ta.setSelectionRange(0, ta.value.length);
  qBtn.click();
  await ctrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(mdPath, 'utf8'), '**a\r\nb\nc**');

  // Italic wrap preserves mixed EOLs
  ta.setSelectionRange(0, ta.value.length);
  btn('I').click();
  await ctrl.flushSave({ silent: false });
  assert.equal(readFileSync(mdPath, 'utf8'), '***a\r\nb\nc***');
});

test('S2 (Round 6 P2-1 & P2-2): live return-to-initial preserves currentSource, and ordered undo/redo preserves distinct raw states', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-r6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const dispatchInput = (ta, window, inputType = '') => {
    let ev;
    if (inputType && typeof window.InputEvent === 'function') {
      ev = new window.InputEvent('input', { bubbles: true, inputType });
    } else {
      ev = new window.Event('input', { bubbles: true });
      if (inputType) Object.defineProperty(ev, 'inputType', { value: inputType });
    }
    ta.dispatchEvent(ev);
  };

  // 1. P2-1: Live Markdown fresh edit returning to initial normalized text keeps updated currentSource
  const liveInitPath = join(dir, 'live-init-return.md');
  writeFileSync(liveInitPath, Buffer.from('a\r\nx\nb'));
  const envInit = setupViewerDom(t, {
    diskBytes: Buffer.from('a\r\nx\nb'),
    filePath: liveInitPath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl: initCtrl } = await envInit.mount();
  envInit.stage.querySelector('.ws-md-live-rendered').click();
  const initTa = envInit.stage.querySelector('.ws-md-block-editor');

  initTa.setSelectionRange(2, 2);
  initTa.dispatchEvent(new envInit.window.Event('beforeinput', { bubbles: true }));
  initTa.value = 'a\nx\nx\nb';
  initTa.setSelectionRange(4, 4);
  dispatchInput(initTa, envInit.window, 'insertFromPaste');

  initTa.setSelectionRange(4, 6);
  initTa.dispatchEvent(new envInit.window.Event('beforeinput', { bubbles: true }));
  initTa.value = 'a\nx\nb';
  initTa.setSelectionRange(4, 4);
  dispatchInput(initTa, envInit.window, 'deleteContentBackward');

  await initCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(liveInitPath, 'utf8'), 'a\r\nx\r\nb');

  // Appending '!' stays consistent with stored currentSource
  initTa.setSelectionRange(5, 5);
  initTa.dispatchEvent(new envInit.window.Event('beforeinput', { bubbles: true }));
  initTa.value = 'a\nx\nb!';
  initTa.setSelectionRange(6, 6);
  dispatchInput(initTa, envInit.window, 'insertText');
  await initCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(liveInitPath, 'utf8'), 'a\r\nx\r\nb!');

  // 2. P2-2: Multi-step ordered undo/redo across identical normalized text in full & live editors
  for (const [label, isLive] of [['full', false], ['live', true]]) {
    const p = join(dir, `ordered-${label}.${isLive ? 'md' : 'txt'}`);
    writeFileSync(p, Buffer.from('a\r\nx\nb'));
    const env = setupViewerDom(t, {
      diskBytes: Buffer.from('a\r\nx\nb'),
      filePath: p,
      ext: isLive ? '.md' : '.txt',
      category: isLive ? 'markdown' : 'text',
      prevState: isLive ? { mdMode: 'live', autoSave: false } : { codeMode: 'edit', autoSave: false },
    });
    const { ctrl } = await env.mount();
    if (isLive) env.stage.querySelector('.ws-md-live-rendered').click();
    const ta = isLive ? env.stage.querySelector('.ws-md-block-editor') : env.stage.querySelector('textarea');

    // Step 1: append '!' -> 'a\r\nx\nb!'
    ta.setSelectionRange(5, 5);
    ta.dispatchEvent(new env.window.Event('beforeinput', { bubbles: true }));
    ta.value = 'a\nx\nb!';
    ta.setSelectionRange(6, 6);
    dispatchInput(ta, env.window, 'insertText');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\nb!');

    // Step 2: insert duplicate 'x\n' at offset 2 -> 'a\r\nx\r\nx\nb!'
    ta.setSelectionRange(2, 2);
    ta.dispatchEvent(new env.window.Event('beforeinput', { bubbles: true }));
    ta.value = 'a\nx\nx\nb!';
    ta.setSelectionRange(4, 4);
    dispatchInput(ta, env.window, 'insertFromPaste');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\r\nx\nb!');

    // Step 3: delete second duplicate (4..6) -> 'a\r\nx\r\nb!'
    ta.setSelectionRange(4, 6);
    ta.dispatchEvent(new env.window.Event('beforeinput', { bubbles: true }));
    ta.value = 'a\nx\nb!';
    ta.setSelectionRange(4, 4);
    dispatchInput(ta, env.window, 'deleteContentBackward');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\r\nb!');

    // 3x historyUndo
    ta.value = 'a\nx\nx\nb!';
    dispatchInput(ta, env.window, 'historyUndo');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\r\nx\nb!');

    ta.value = 'a\nx\nb!';
    dispatchInput(ta, env.window, 'historyUndo');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\nb!', `${label}: second undo must restore earlier LF representation`);

    ta.value = 'a\nx\nb';
    dispatchInput(ta, env.window, 'historyUndo');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\nb');

    // 3x historyRedo
    ta.value = 'a\nx\nb!';
    dispatchInput(ta, env.window, 'historyRedo');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\nb!');

    ta.value = 'a\nx\nx\nb!';
    dispatchInput(ta, env.window, 'historyRedo');
    await ctrl.flushSave({ silent: false, keepEditing: true });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\r\nx\nb!');

    ta.value = 'a\nx\nb!';
    dispatchInput(ta, env.window, 'historyRedo');
    await ctrl.flushSave({ silent: false });
    assert.equal(readFileSync(p, 'utf8'), 'a\r\nx\r\nb!', `${label}: third redo must restore later CRLF representation`);
  }

  // 3. Formatting gap checks: lone CR, Ctrl+B/I/E shortcuts, List, H2, CR/LF untoggle, and undo after formatting
  const fmtPath = join(dir, 'fmt-extra.md');
  writeFileSync(fmtPath, Buffer.from('a\rb\r\nc'));
  const envFmt = setupViewerDom(t, {
    diskBytes: Buffer.from('a\rb\r\nc'),
    filePath: fmtPath,
    ext: '.md',
    category: 'markdown',
    prevState: { mdMode: 'live', autoSave: false },
  });
  const { ctrl: fmtCtrl } = await envFmt.mount();
  envFmt.stage.querySelector('.ws-md-live-rendered').click();
  const fmtTa = envFmt.stage.querySelector('.ws-md-block-editor');
  const fmtBtn = (label) => [...envFmt.stage.querySelectorAll('.ws-md-block-btn')].find((b) => b.textContent === label);

  fmtTa.setSelectionRange(0, fmtTa.value.length);
  fmtTa.dispatchEvent(new envFmt.window.KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '**a\rb\r\nc**');

  fmtTa.setSelectionRange(0, fmtTa.value.length);
  fmtBtn('List').click();
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '- **a\r- b\r\n- c**');

  fmtTa.setSelectionRange(0, fmtTa.value.length);
  fmtBtn('H2').click();
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '## - **a\r- b\r\n- c**');

  // Step-by-step historyUndo and historyRedo through each formatting state
  fmtTa.value = '- **a\n- b\n- c**';
  dispatchInput(fmtTa, envFmt.window, 'historyUndo');
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '- **a\r- b\r\n- c**');

  fmtTa.value = '**a\nb\nc**';
  dispatchInput(fmtTa, envFmt.window, 'historyUndo');
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '**a\rb\r\nc**');

  fmtTa.value = 'a\nb\nc';
  dispatchInput(fmtTa, envFmt.window, 'historyUndo');
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), 'a\rb\r\nc');

  fmtTa.value = '**a\nb\nc**';
  dispatchInput(fmtTa, envFmt.window, 'historyRedo');
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '**a\rb\r\nc**');

  fmtTa.value = '- **a\n- b\n- c**';
  dispatchInput(fmtTa, envFmt.window, 'historyRedo');
  await fmtCtrl.flushSave({ silent: false, keepEditing: true });
  assert.equal(readFileSync(fmtPath, 'utf8'), '- **a\r- b\r\n- c**');

  fmtTa.value = '## - **a\n- b\n- c**';
  dispatchInput(fmtTa, envFmt.window, 'historyRedo');
  await fmtCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(fmtPath, 'utf8'), '## - **a\r- b\r\n- c**');
});

test('S2 (Round 7 P1-1 & P2-1): grouped undo past retention limit never truncates saved text, and fallback never returns undefined', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-s2-r7-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const dispatchInput = (ta, window, inputType = '') => {
    let ev;
    if (inputType && typeof window.InputEvent === 'function') {
      ev = new window.InputEvent('input', { bubbles: true, inputType });
    } else {
      ev = new window.Event('input', { bubbles: true });
      if (inputType) Object.defineProperty(ev, 'inputType', { value: inputType });
    }
    ta.dispatchEvent(ev);
  };

  // 1. P1-1: grouped undo past MAX_UNDO_ENTRIES (64) must reconstruct full text instead of truncating suffix
  const grpPath = join(dir, 'grouped-undo.txt');
  writeFileSync(grpPath, Buffer.from('prefix tail'));
  const envGrp = setupViewerDom(t, {
    diskBytes: Buffer.from('prefix tail'),
    filePath: grpPath,
    ext: '.txt',
    category: 'text',
    prevState: { codeMode: 'edit', autoSave: false },
  });
  const { ctrl: grpCtrl } = await envGrp.mount();
  const grpTa = envGrp.stage.querySelector('textarea');

  grpTa.setSelectionRange(6, 6);
  grpTa.dispatchEvent(new envGrp.window.Event('beforeinput', { bubbles: true }));
  grpTa.value = 'prefix! tail';
  grpTa.setSelectionRange(7, 7);
  dispatchInput(grpTa, envGrp.window, 'insertText');

  let cur = 'prefix! tail';
  for (let i = 0; i < 65; i++) {
    const pos = 7 + i;
    grpTa.setSelectionRange(pos, pos);
    grpTa.dispatchEvent(new envGrp.window.Event('beforeinput', { bubbles: true }));
    cur = cur.slice(0, pos) + 'a' + cur.slice(pos);
    grpTa.value = cur;
    grpTa.setSelectionRange(pos + 1, pos + 1);
    dispatchInput(grpTa, envGrp.window, 'insertText');
  }

  // Move caret to end, then grouped historyUndo back to 'prefix! tail' with caret at 7
  grpTa.setSelectionRange(cur.length, cur.length);
  grpTa.dispatchEvent(new envGrp.window.Event('beforeinput', { bubbles: true }));
  grpTa.value = 'prefix! tail';
  grpTa.setSelectionRange(7, 7);
  dispatchInput(grpTa, envGrp.window, 'historyUndo');

  await grpCtrl.flushSave({ silent: false });
  assert.equal(readFileSync(grpPath, 'utf8'), 'prefix! tail');

  // 2. P2-1 (Nit-1): genuine map-only eviction fallback (target absent from _undoStack and _redoStack)
  for (const mode of ['meta-free', 'historyUndo', 'historyRedo']) {
    const { WSShared } = envGrp.window;
    const fmt = WSShared.createTextFormatState('prefix tail', { hasBom: false });
    let raw = 'prefix tail';
    for (const sfx of ['a', 'ab', 'a']) {
      raw = WSShared.applyNormalizedTextEdit(raw, 'prefix tail' + sfx, fmt);
    }
    for (let i = 1; i <= 63; i++) {
      raw = WSShared.applyNormalizedTextEdit(raw, 'prefix taila' + 'c'.repeat(i), fmt);
    }
    assert.equal(fmt._undoRawByNorm.size, 64);
    assert.equal(fmt._undoRawByNorm.keys().next().value, 'prefix tailab');
    assert.equal(fmt._undoStack.some((e) => e.norm === 'prefix tailab'), false);
    assert.equal(fmt._redoStack.some((e) => e.norm === 'prefix tailab'), false);
    const hint = mode === 'meta-free' ? null : { inputType: mode };
    const restored = WSShared.applyNormalizedTextEdit(raw, 'prefix tailab', fmt, hint);
    assert.equal(restored, 'prefix tailab', `${mode} must return captured map value before eviction`);
  }
});
