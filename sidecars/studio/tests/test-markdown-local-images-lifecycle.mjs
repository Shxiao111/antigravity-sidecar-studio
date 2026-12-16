import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const readPublic = (rel) => readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');
const readVendor = (rel) => readFileSync(new URL(`../node_modules/${rel}`, import.meta.url), 'utf8');

function setupDom(t, { fetchImpl, lang = 'en' } = {}) {
  const dom = new JSDOM('<div id="stage"></div><div id="toolbar"></div>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  t.after(() => window.close());

  const blobs = new Map();
  const revokedUrls = [];
  let nextBlobId = 0;

  window.Blob = Blob;
  window.TextDecoder = TextDecoder;
  window.AbortController = AbortController;
  window.URL.createObjectURL = (blob) => {
    const url = `blob:http://127.0.0.1/${++nextBlobId}`;
    blobs.set(url, blob);
    return url;
  };
  window.URL.revokeObjectURL = (url) => {
    revokedUrls.push(url);
    blobs.delete(url);
  };

  window.fetch = (url, opts) => {
    if (typeof fetchImpl === 'function') return fetchImpl(String(url), opts);
    return Promise.resolve({
      ok: false,
      status: 404,
      headers: new window.Headers(),
      text: async () => 'Not found',
      blob: async () => new Blob([]),
    });
  };

  const dicts = {};
  window.WSCompactChrome = { mountFontControls: () => () => {} };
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

  window.eval(readVendor('marked/lib/marked.umd.js'));
  window.eval(readVendor('dompurify/dist/purify.min.js'));
  for (const rel of [
    'i18n/en-previewers.js',
    'i18n/zh-CN-previewers.js',
    'shared.js',
    'previewers/markdown-image-utils.js',
    'previewers/markdown-local-images.js',
    'previewers/text-viewer.js',
  ]) {
    window.eval(readPublic(rel));
  }

  return { window, blobs, revokedUrls };
}

test('renderTextOrImagePreview loads local images, sanitizes SVG, differentiates 404/403/unsupported/remote, deduplicates cache, and revokes on destroy', async (t) => {
  const requests = [];
  const docPath = 'C:\\ws\\docs\\readme.md';
  const mdContent = [
    '![Local PNG](a.png)',
    '![Dup PNG](./a.png)',
    '![Local SVG](diagram.svg)',
    '![Missing](missing.png)',
    '![Outside](../../secret.png)',
    '![BadExt](readme.txt)',
    '![Remote](https://example.com/remote.png)',
    '![ProtoRel](//cdn.example.com/a.png)',
    '![Inline](data:image/png;base64,iVBORw0KGgo=)',
  ].join('\n\n');

  const { window, blobs, revokedUrls } = setupDom(t, {
    fetchImpl: async (url) => {
      requests.push(url);
      if (url.includes('readme.md')) {
        return {
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '12345' }),
          arrayBuffer: async () => new TextEncoder().encode(mdContent).buffer,
          text: async () => mdContent,
        };
      }
      if (url.includes('a.png')) {
        return {
          ok: true,
          status: 200,
          headers: new window.Headers(),
          blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'application/octet-stream' }),
        };
      }
      if (url.includes('diagram.svg')) {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><circle cx="5" cy="5" r="4"/></svg>';
        return {
          ok: true,
          status: 200,
          headers: new window.Headers(),
          blob: async () => new Blob([svg], { type: 'text/plain; charset=utf-8' }),
        };
      }
      if (url.includes('missing.png')) return { ok: false, status: 404, headers: new window.Headers() };
      if (url.includes('secret.png')) return { ok: false, status: 403, headers: new window.Headers() };
      return { ok: false, status: 500, headers: new window.Headers() };
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'readme.md', ext: '.md', path: docPath, category: 'markdown', mtimeMs: 12345 },
    stageEl: stage,
    toolbarEl: toolbar,
    conversationId: 'conv-1',
    getWorkspaceRoots: () => ['C:\\ws'],
    getWorkspaceGen: () => 2,
    onSaveFile: async () => ({ success: true }),
  });

  await delay(30);

  const imgs = [...stage.querySelectorAll('img')];
  assert.equal(imgs.length, 4);
  assert.equal(imgs[0].getAttribute('alt'), 'Local PNG');
  assert.equal(imgs[0].src, imgs[1].src);
  assert.equal(blobs.get(imgs[0].src)?.type, 'image/png');

  const svgBlob = blobs.get(imgs[2].src);
  assert.equal(svgBlob?.type, 'image/svg+xml');
  const svgText = await svgBlob.text();
  assert.ok(svgText.includes('<circle'));
  assert.doesNotMatch(svgText, /<script/i);
  assert.ok(imgs[3].src.startsWith('data:image/png;base64,'));

  const placeholders = [...stage.querySelectorAll('.ws-md-img-placeholder')].map((el) => el.textContent);
  assert.ok(placeholders.some((txt) => txt.includes('[Local image not found: Missing]')));
  assert.ok(placeholders.some((txt) => txt.includes('[Local image outside workspace: Outside]')));
  assert.ok(placeholders.some((txt) => txt.includes('[Local image failed to load: BadExt]')));
  assert.ok(placeholders.some((txt) => txt.includes('[External image blocked: Remote]')));
  assert.ok(placeholders.some((txt) => txt.includes('[External image blocked: ProtoRel]')));

  const aPngRequests = requests.filter((u) => u.includes('a.png'));
  assert.equal(aPngRequests.length, 1);
  assert.ok(aPngRequests[0].includes('workspaceGen=2'));
  assert.equal(requests.some((u) => u.includes('readme.txt')), false);

  const splitBtn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View');
  splitBtn.click();
  assert.equal(stage.querySelectorAll('.ws-editor-pane img').length, 4);
  assert.equal(requests.filter((u) => u.includes('a.png')).length, 1);

  assert.equal(blobs.size, 2);
  ctrl.destroy();
  assert.equal(revokedUrls.length, 2);
  assert.equal(blobs.size, 0);
});

test('destroy() aborts in-flight requests and ignores late responses', async (t) => {
  let aborted = false;
  let resolveSlowFetch;
  const { window, blobs } = setupDom(t, {
    fetchImpl: (url, opts) => {
      if (url.includes('doc.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode('![Slow](slow.png)').buffer,
        });
      }
      opts?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Promise((resolve) => {
        resolveSlowFetch = resolve;
      });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: '/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['/ws'],
  });

  assert.ok(stage.querySelector('.ws-md-img-placeholder.is-loading'));
  ctrl.destroy();
  assert.equal(aborted, true);

  resolveSlowFetch({
    ok: true,
    status: 200,
    headers: new window.Headers(),
    blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
  });
  await delay(20);
  assert.equal(blobs.size, 0);
});

test('H1: UNC and non-local file:// authorities are blocked before any /api/file/raw request', async (t) => {
  const requests = [];
  const mdContent = [
    '![UNC](file://evil-host/share/a.png)',
    '![UNCRaw](<\\\\\\\\evil-host\\\\share\\\\b.png>)',
  ].join('\n\n');

  const { window } = setupDom(t, {
    fetchImpl: async (url) => {
      requests.push(url);
      if (url.includes('readme.md')) {
        return {
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode(mdContent).buffer,
        };
      }
      throw new Error(`Unexpected fetch for blocked UNC path: ${url}`);
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'readme.md', ext: '.md', path: 'C:\\ws\\readme.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:\\ws'],
  });
  await delay(20);

  assert.equal(requests.length, 1);
  const placeholders = [...stage.querySelectorAll('.ws-md-img-placeholder')].map((el) => el.textContent);
  assert.equal(placeholders.length, 2);
  assert.ok(placeholders.every((p) => p.includes('[Local image outside workspace:')));

  assert.equal(
    window.WSMarkdownLocalImages.resolveLocalImagePath('\\\\trusted-nas\\docs\\img\\pic.png', {
      docPath: '\\\\trusted-nas\\docs\\readme.md',
      workspaceRoots: ['\\\\trusted-nas\\docs'],
    }).ok,
    true
  );
  ctrl.destroy();
});

test('M1 & L1 & L2: full Marked+DOMPurify pipeline preserves Windows paths, file:// URIs, blob:, mixed %, and rejects %2F', async (t) => {
  const fetchedPaths = [];
  const mdContent = [
    '![WinSlash](C:/ws/a.png)',
    '![WinBack](C:\\ws\\b.png)',
    '![FileUri](file:///C:/ws/c.png)',
    '![FileLocalhost](file://localhost/C:/ws/d.png)',
    '![MixedPct](100%%20done.png)',
    '![EncodedSep](a%2Fb.png)',
    '![BlobUrl](blob:http://127.0.0.1/existing-blob)',
  ].join('\n\n');

  const { window } = setupDom(t, {
    fetchImpl: async (url) => {
      const p = new URL(url, 'http://127.0.0.1').searchParams.get('path') || '';
      fetchedPaths.push(p);
      if (p.endsWith('readme.md')) {
        return {
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode(mdContent).buffer,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new window.Headers(),
        blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      };
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'readme.md', ext: '.md', path: 'C:\\ws\\docs\\readme.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:\\ws'],
  });
  await delay(30);

  for (const expected of [
    'C:\\ws\\a.png',
    'C:\\ws\\b.png',
    'C:\\ws\\c.png',
    'C:\\ws\\d.png',
    'C:\\ws\\docs\\100% done.png',
  ]) {
    assert.ok(fetchedPaths.includes(expected), `Missing ${expected}`);
  }
  assert.equal(fetchedPaths.some((p) => p.includes('a/b.png') || p.includes('a\\b.png')), false);

  const imgs = [...stage.querySelectorAll('img')];
  assert.equal(imgs.length, 6);
  assert.equal(imgs[5].src, 'blob:http://127.0.0.1/existing-blob');
  ctrl.destroy();
});

test('M5 & M6 & L3 & L4: error URL revoke, concurrency <=4, truncated fail, detached L3, and sync fetch throw', async (t) => {
  let active = 0;
  let maxActive = 0;
  let throwSyncOnce = true;

  const md = [
    '![1](1.png)', '![2](2.png)', '![3](3.png)',
    '![4](4.png)', '![5](5.png)', '![6](6.png)',
    '![T](trunc.png)',
  ].join('\n\n');

  const { window, blobs, revokedUrls } = setupDom(t, {
    fetchImpl: (url) => {
      if (url.includes('doc.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode(md).buffer,
        });
      }
      if (throwSyncOnce && url.includes('1.png')) {
        throwSyncOnce = false;
        throw new Error('Sync fetch boom');
      }
      if (url.includes('trunc.png')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Truncated': '1' }),
          blob: async () => new Blob([new Uint8Array([1])], { type: 'image/png' }),
        });
      }
      active += 1;
      if (active > maxActive) maxActive = active;
      return delay(15).then(() => {
        active -= 1;
        return {
          ok: true,
          status: 200,
          headers: new window.Headers(),
          blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
        };
      });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: '/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['/ws'],
    onSaveFile: async () => ({ success: true }),
  });

  await delay(80);
  assert.ok(maxActive <= 4, `Concurrency must be <= 4, saw ${maxActive}`);
  assert.ok(
    [...stage.querySelectorAll('.ws-md-img-placeholder')].some((el) => el.textContent.includes('[Local image failed to load: T]'))
  );

  const splitBtn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View');
  splitBtn.click();
  await delay(60);
  const splitImgs = [...stage.querySelectorAll('.ws-editor-pane img')];
  assert.equal(splitImgs.length, 6);

  const brokenUrl = splitImgs[0].src;
  const revokedBefore = revokedUrls.length;
  splitImgs[0].dispatchEvent(new window.Event('error'));
  assert.equal(revokedUrls.length, revokedBefore + 1);
  assert.equal(blobs.has(brokenUrl), false);

  const sourceBtn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source');
  sourceBtn.click();
  await delay(40);
  assert.equal(stage.querySelectorAll('img').length, 0);

  ctrl.destroy();
  assert.equal(blobs.size, 0);
});

test('M4 targeted: onWorkspaceChange refreshes mounted images in-place without rerendering or losing split-editor draft', async (t) => {
  let gen = 1;
  let roots = ['/ws-a'];
  let fetchCount = 0;
  const md = '![Pic](img.png)';

  const { window, blobs, revokedUrls } = setupDom(t, {
    fetchImpl: (url) => {
      if (url.includes('note.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode(md).buffer,
        });
      }
      fetchCount += 1;
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new window.Headers(),
        blob: async () => new Blob([new Uint8Array([137, 80, 78, 71, gen])], { type: 'image/png' }),
      });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'note.md', ext: '.md', path: '/ws-a/note.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => roots,
    getWorkspaceGen: () => gen,
    onSaveFile: async () => ({ success: true }),
  });

  const splitBtn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View');
  splitBtn.click();
  await delay(30);

  const ta = stage.querySelector('textarea');
  ta.value = '![Pic](img.png)\n\nunsaved draft';
  const firstUrl = stage.querySelector('.ws-editor-pane img')?.src;
  assert.ok(firstUrl);
  assert.equal(fetchCount, 1);

  gen = 2;
  roots = ['/ws-b'];
  ctrl.onWorkspaceChange();
  await delay(30);

  const secondUrl = stage.querySelector('.ws-editor-pane img')?.src;
  assert.ok(secondUrl && secondUrl !== firstUrl);
  assert.equal(fetchCount, 2);
  assert.equal(revokedUrls.includes(firstUrl), true);
  assert.equal(ta.value, '![Pic](img.png)\n\nunsaved draft');

  ctrl.destroy();
  assert.equal(blobs.size, 0);
});

test('M6 targeted: cache eviction (>100 images) never revokes URLs still referenced by mounted <img> elements', async (t) => {
  const md = Array.from({ length: 101 }, (_, i) => `![I${i}](img-${i}.png)`).join('\n\n');

  const { window, blobs, revokedUrls } = setupDom(t, {
    fetchImpl: (url) => {
      if (url.includes('gallery.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode(md).buffer,
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new window.Headers(),
        blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'gallery.md', ext: '.md', path: '/ws/gallery.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['/ws'],
  });

  await delay(120);
  const imgs = [...stage.querySelectorAll('img')];
  assert.equal(imgs.length, 101);
  assert.equal(revokedUrls.length, 0);
  assert.equal(blobs.size, 101);

  ctrl.destroy();
  assert.equal(revokedUrls.length, 101);
  assert.equal(blobs.size, 0);
});
