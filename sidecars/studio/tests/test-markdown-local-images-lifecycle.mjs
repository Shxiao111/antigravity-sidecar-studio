import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { withStudioHarness } from './studio-harness.mjs';

const readPublic = (rel) => readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');
const readVendor = (rel) => readFileSync(new URL(`../node_modules/${rel}`, import.meta.url), 'utf8');
const hangUntilAbort = (opts = {}) => new Promise((_, reject) => {
  const onAbort = () => {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    reject(err);
  };
  if (opts?.signal?.aborted) onAbort();
  else opts?.signal?.addEventListener('abort', onAbort, { once: true });
});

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

  window.HTMLElement.prototype.scrollIntoView = () => {};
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
    '![Inline](data:image/png;base64,' + PNG_A.toString('base64') + ')',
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
          blob: async () => new Blob([PNG_A], { type: 'application/octet-stream' }),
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
    blob: async () => new Blob([PNG_A], { type: 'image/png' }),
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
        blob: async () => new Blob([PNG_A], { type: 'image/png' }),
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
          blob: async () => new Blob([PNG_A], { type: 'image/png' }),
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
          blob: async () => new Blob([PNG_A], { type: 'image/png' }),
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
        blob: async () => new Blob([gen === 1 ? PNG_A : PNG_B], { type: 'image/png' }),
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
  const md = Array.from({ length: 102 }, (_, i) => `![I${i}](img-${i}.png)`).join('\n\n');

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
        blob: async () => new Blob([PNG_A], { type: 'image/png' }),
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
  assert.equal(imgs.length, 102);
  assert.equal(new Set(imgs.map(img => img.src)).size, 102);
  for (const img of imgs) assert.ok(blobs.has(img.src), 'revoked before hydration: ' + img.src);
  assert.equal(revokedUrls.length, 0);
  assert.equal(blobs.size, 102);

  ctrl.destroy();
  assert.equal(revokedUrls.length, 102);
  assert.equal(blobs.size, 0);
});

// Complete 1x1 red and blue RGB PNGs, including IDAT checksums.
const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64'
);
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
  'base64'
);

test('S3: 100 split-view redraws keep 1 mounted entry, 0 detached nodes, and clean up on mode switch / empty / destroy', async (t) => {
  const { window, blobs, revokedUrls } = setupDom(t, {
    fetchImpl: async (url) => {
      if (String(url).includes('doc.md')) {
        return {
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode('![A](a.png)\n\n![Dup](./a.png)').buffer,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new window.Headers(),
        blob: async () => new Blob([PNG_A], { type: 'image/png' }),
      };
    },
  });

  // Expose mountedEntries for exact lifecycle assertion
  const src = readPublic('previewers/markdown-local-images.js');
  window.eval(src.replace('const mountedEntries = new Set();', 'const mountedEntries = window.__trackedMounted = new Set();'));

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });

  await delay(40);
  const ta = stage.querySelector('textarea');
  assert.ok(ta);

  // Run 100 split-view redraws with single image reference
  ta.value = '![A](a.png)';
  for (let i = 0; i < 100; i++) {
    ta.value = `![A](a.png)\n\nLine ${i}`;
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    await delay(75);
  }

  assert.equal(stage.querySelectorAll('img').length, 1);
  assert.equal(window.__trackedMounted.size, 1);
  assert.equal([...window.__trackedMounted].filter((e) => !e.node.isConnected).length, 0);

  // Remove all images -> 0 mounted entries
  ta.value = 'No images left';
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
  await delay(75);
  assert.equal(window.__trackedMounted.size, 0);

  // Restore image then switch to Source mode -> 0 mounted entries
  ta.value = '![A](a.png)';
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
  await delay(75);
  assert.equal(window.__trackedMounted.size, 1);
  const sourceBtn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source');
  sourceBtn.click();
  assert.equal(window.__trackedMounted.size, 0);

  ctrl.destroy();
  assert.equal(window.__trackedMounted.size, 0);
  assert.equal(blobs.size, 0);
  assert.equal(revokedUrls.length, 1);
});

test('S5: replacing a.png updates all references to B while preserving draft, caret, unchanged b.png cache, and ignoring stale slow responses', async (t) => {
  let pngABytes = PNG_A;
  let pngAVer = 'ver-a';
  let hitsA = 0;
  let hitsB = 0;
  let slowMode = false;
  let resolveSlow;

  const { window, blobs } = setupDom(t, {
    fetchImpl: (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes('doc.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () =>
            new TextEncoder().encode('![A1](a.png)\n\n![A2](./a.png)\n\n![B](b.png)').buffer,
        });
      }
      if (u.includes('a.png')) {
        hitsA += 1;
        if (slowMode) {
          slowMode = false;
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Version': pngAVer }),
          blob: async () => new Blob([pngABytes], { type: 'image/png' }),
        });
      }
      if (u.includes('b.png')) {
        hitsB += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Version': 'ver-b' }),
          blob: async () => new Blob([PNG_B], { type: 'image/png' }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, headers: new window.Headers() });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });

  await delay(40);
  assert.equal(hitsA, 1);
  assert.equal(hitsB, 1);

  const ta = stage.querySelector('textarea');
  ta.value += '\n\nUnsaved draft line';
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
  ta.setSelectionRange(5, 11);
  await delay(80);

  // Trigger a slow stale request for a.png, then supersede it with PNG_B via onWorkspaceFilesChanged
  slowMode = true;
  await ctrl.onWorkspaceFilesChanged({ changedPaths: ['C:\\ws\\a.png'] });
  assert.equal(hitsA, 2);

  pngABytes = PNG_B;
  pngAVer = 'ver-b-new';
  await ctrl.onWorkspaceFilesChanged({ changedPaths: ['C:\\ws\\a.png'] });
  await delay(40);
  assert.equal(hitsA, 3);
  assert.equal(hitsB, 1, 'Unchanged b.png must not be re-fetched');

  // Late slow response with PNG_A resolves after PNG_B is shown -> must be ignored
  resolveSlow({
    ok: true,
    status: 200,
    headers: new window.Headers({ 'X-File-Version': 'ver-a-stale' }),
    blob: async () => new Blob([PNG_A], { type: 'image/png' }),
  });
  await delay(30);

  const imgs = [...stage.querySelectorAll('img')];
  assert.equal(imgs.length, 3);
  const bytesA1 = Buffer.from(await blobs.get(imgs[0].src).arrayBuffer());
  const bytesA2 = Buffer.from(await blobs.get(imgs[1].src).arrayBuffer());
  assert.equal(bytesA1.equals(PNG_B), true, 'First a.png reference must show PNG_B');
  assert.equal(bytesA2.equals(PNG_B), true, 'Second a.png reference must show PNG_B');
  assert.equal(ta.value.endsWith('Unsaved draft line'), true, 'Unsaved draft must be preserved');
  assert.equal(ta.selectionStart, 5);
  assert.equal(ta.selectionEnd, 11);

  // Toolbar explicit Refresh Images button also works without losing draft/caret
  const refreshBtn = toolbar.querySelector('[data-action="refresh-local-images"]');
  assert.ok(refreshBtn);
  assert.equal(blobs.size, 2, 'late response must not retain the first URL');
  ta.focus();
  const down = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
  // JSDOM does not apply the browser's default focus transfer on mousedown.
  if (refreshBtn.dispatchEvent(down)) refreshBtn.focus();
  assert.ok(down.defaultPrevented);
  refreshBtn.click();
  await delay(30);
  assert.equal(window.document.activeElement, ta);
  assert.equal(ta.selectionEnd, 11);
  assert.equal(blobs.size, 2);
  assert.equal(hitsA, 4);
  assert.equal(hitsB, 2);
  assert.equal(ta.value.endsWith('Unsaved draft line'), true);
  assert.equal(ta.selectionStart, 5);

  ctrl.destroy();
  assert.equal(blobs.size, 0);
});

function pngResponse(bytes = PNG_A, version = 'v1') {
  return new Response(bytes, { headers: { 'Content-Type': 'image/png', 'X-File-Version': version } });
}

async function imageFixture(t, { markdown = '![Pic](a.png)', fetchImage, mode = 'split' } = {}) {
  const requests = [];
  const env = setupDom(t, {
    fetchImpl: (url, opts) => {
      if (url.includes('doc.md')) return Promise.resolve(new Response(markdown));
      const request = new URL(url, 'http://127.0.0.1');
      requests.push(request);
      return fetchImage ? fetchImage(request, opts, requests.length) : pngResponse();
    },
  });
  const { document } = env.window;
  const stage = document.getElementById('stage');
  const toolbar = document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: '/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage, toolbarEl: toolbar,
    getWorkspaceRoots: () => ['/ws'], getWorkspaceGen: () => 1,
    prevState: { mdMode: mode, autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  t.after(() => ctrl.destroy());
  await delay(0);
  const click = (label) => [...toolbar.querySelectorAll('button')].find(b => b.textContent === label).click();
  return { ...env, stage, ctrl, requests, click };
}

test('S5: path changes, overflow and manual refresh evict unmounted images before returning to preview', async (t) => {
  for (const [mode, event] of [
    ['Source', { changedPaths: ['/ws/a.png'] }],
    ['Edit Source', { overflow: true }],
    ['Edit in Preview', { overflow: true }],
    ['Source', null],
  ]) {
    const { stage, ctrl, blobs, requests, click } = await imageFixture(t, {
      fetchImage: (_req, _opts, n) => pngResponse(n === 1 ? PNG_A : PNG_B),
    });
    assert.equal(blobs.size, 1);
    click(mode);
    if (mode === 'Edit in Preview') stage.querySelector('.ws-md-live-rendered').click();
    assert.equal(stage.querySelector('img'), null);
    if (event) await ctrl.onWorkspaceFilesChanged(event);
    else click('Refresh Images');
    assert.equal(blobs.size, 0, mode);
    assert.equal(requests.length, 1);
    click('Split View');
    await delay(0);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].searchParams.get('v'), '1');
    assert.deepEqual(Buffer.from(await blobs.get(stage.querySelector('img').src).arrayBuffer()), PNG_B);
    ctrl.destroy();
  }
});

test('S5: invalidating an unmounted pending image aborts it and ignores its late response', async (t) => {
  let finish, signal;
  const { ctrl, click, blobs, requests } = await imageFixture(t, {
    fetchImage: (_req, opts, n) => {
      if (n > 1) return pngResponse(PNG_B);
      signal = opts.signal;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  click('Source');
  await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'] });
  assert.ok(signal.aborted);
  finish(pngResponse());
  await delay(0);
  assert.equal(blobs.size, 0);
  click('Split View');
  await delay(0);
  assert.equal(requests[1].searchParams.get('v'), '1');
  assert.equal(blobs.size, 1);
});

test('S5: five overlapping refreshes release superseded URLs before destroy', async (t) => {
  const pending = [];
  const { ctrl, stage, blobs, requests } = await imageFixture(t, {
    fetchImage: (_req, _opts, n) => n === 1 ? pngResponse() : new Promise(resolve => pending.push(resolve)),
  });
  const oldUrl = stage.querySelector('img').src;
  for (let i = 1; i <= 5; i++) {
    await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'] });
    assert.ok(blobs.has(oldUrl), 'old image must remain usable while waiting');
  }
  assert.equal(pending.length, 4, 'fifth refresh must wait for a free fetch slot');
  pending[0](pngResponse());
  await delay(0);
  assert.deepEqual(requests.slice(1).map(req => req.searchParams.get('v')), ['1', '2', '3', '4', '5']);
  for (const finish of pending.slice(1, 4)) finish(pngResponse());
  await delay(0);
  assert.ok(blobs.has(oldUrl));
  pending.at(-1)(pngResponse(PNG_B));
  await delay(0);
  assert.equal(blobs.size, 1);
  assert.ok(!blobs.has(oldUrl));
  assert.ok(blobs.has(stage.querySelector('img').src));
  ctrl.destroy();
  assert.equal(blobs.size, 0);
});

for (const staleFirst of [true, false]) {
  test('S5: two refreshes with ' + (staleFirst ? 'stale' : 'current') + ' response first retain exactly one live URL', async (t) => {
    const pending = [];
    const { ctrl, blobs, stage } = await imageFixture(t, {
      fetchImage: (_req, _opts, n) => n === 1 ? pngResponse() : new Promise(resolve => pending.push(resolve)),
    });
    const original = stage.querySelector('img').src;
    for (let i = 0; i < 2; i++) await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'] });
    assert.equal(pending.length, 2);
    for (const i of staleFirst ? [0, 1] : [1, 0]) {
      pending[i](pngResponse(i ? PNG_B : PNG_A));
      await delay(0);
      assert.equal(blobs.size, 1);
      const url = stage.querySelector('img').src;
      assert.ok(blobs.has(url));
      if (staleFirst && i === 0) assert.equal(url, original);
      else assert.deepEqual(Buffer.from(await blobs.get(url).arrayBuffer()), PNG_B);
    }
    ctrl.destroy();
    assert.equal(blobs.size, 0);
  });
}

test('S5: image error leaves a refreshable placeholder without revoking the duplicate reference', async (t) => {
  const { ctrl, window, stage, blobs, requests, click } = await imageFixture(t, {
    markdown: '![A](a.png)\n\n![B](./a.png)',
  });
  for (const cached of [false, true]) {
    if (cached) { click('Source'); click('Split View'); }
    const [first, second] = stage.querySelectorAll('img');
    const url = first.src;
    assert.equal(url, second.src);
    first.dispatchEvent(new window.Event('error'));
    assert.ok(stage.querySelector('.ws-md-img-placeholder'));
    assert.ok(blobs.has(url));
    assert.ok(second.isConnected);
    await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'] });
    await delay(0);
    const restored = [...stage.querySelectorAll('img')];
    assert.equal(restored.length, 2);
    assert.equal(restored[0].src, restored[1].src);
    assert.ok(!blobs.has(url));
    assert.equal(blobs.size, 1);
  }
  assert.equal(requests.length, 3);
});

test('S5: changedPaths plus overflow does one fetch, skips current refresh, and rejects stale stat metadata', async (t) => {
  let stat = { exists: true, isFile: true, version: 'v1' };
  let resolveRefresh;
  const { ctrl, requests, blobs } = await imageFixture(t, {
    fetchImage: (req, _opts, n) => {
      if (req.pathname === '/api/file/stat') return Response.json(stat);
      if (n === 2) return new Promise(resolve => { resolveRefresh = resolve; });
      return pngResponse();
    },
  });
  await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'], overflow: true });
  await ctrl.onWorkspaceFilesChanged({ degraded: true });
  assert.deepEqual(requests.map(req => req.searchParams.get('v')), [null, '1']);
  resolveRefresh(pngResponse(PNG_B));
  await delay(0);
  await ctrl.onWorkspaceFilesChanged({ overflow: true });
  assert.equal(requests.length, 3);
  assert.equal(requests[2].pathname, '/api/file/stat');
  for (stat of [{ exists: true }, { exists: true, isFile: false, version: 'v1' },
    { exists: false, version: 'v1' }, { exists: true, version: 'v2' }]) {
    const start = requests.length;
    await ctrl.onWorkspaceFilesChanged({ overflow: true });
    await delay(0);
    assert.deepEqual(requests.slice(start).map(req => req.pathname), ['/api/file/stat', '/api/file/raw']);
    assert.equal(blobs.size, 1);
  }
});

test('S5: a delayed overflow stat cannot supersede a newer explicit refresh', async (t) => {
  let finishStat;
  const { ctrl, stage, blobs, requests } = await imageFixture(t, {
    fetchImage: (req, _opts, n) => {
      if (req.pathname === '/api/file/stat') return new Promise(resolve => { finishStat = resolve; });
      return n === 1 ? pngResponse() : pngResponse(PNG_B, 'v2');
    },
  });
  const check = ctrl.onWorkspaceFilesChanged({ overflow: true });
  await ctrl.onWorkspaceFilesChanged({ changedPaths: ['/ws/a.png'] });
  await delay(0);
  finishStat(Response.json({ exists: false }));
  await check;
  await delay(0);
  assert.deepEqual(requests.map(req => req.pathname), ['/api/file/raw', '/api/file/stat', '/api/file/raw']);
  assert.equal(blobs.size, 1);
  assert.deepEqual(Buffer.from(await blobs.get(stage.querySelector('img').src).arrayBuffer()), PNG_B);
});

test('S5: pollWatchState tracks tree and file roots, rollback, degraded checks and stale responses', async () => {
  const a = '/workspace-a', b = '/workspace-b';
  const states = new Map([[a, { rev: 2 }], [b, { rev: 8 }]]);
  const polls = [], notices = [], reloads = [];
  let poll, gate, treeGate, treeStarted, now = 100000;
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll = fn; return 0; }
        return interval(fn, ms);
      };
      window.Date.now = () => now;
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        const root = req.searchParams.get('root');
        if (req.pathname === '/api/workspace/tree') {
          reloads.push(root);
          if (treeGate && root === a) {
            treeStarted();
            await treeGate;
          }
        }
        if (req.pathname !== '/api/workspace/watch-state') return baseFetch(url, opts);
        polls.push([root, req.searchParams.get('sinceRev')]);
        const data = { success: true, ...states.get(root) };
        if (gate) await gate;
        return Response.json(data);
      };
    },
  }, async ({ bridge, window, get, triggerWorkspaceChange }) => {
    await bridge.openFile({ path: b + '/doc.md', name: 'doc.md', category: 'markdown', ext: '.md' });
    const state = bridge.getState();
    assert.equal(state.activeRoot, a);
    bridge.getActiveController().onWorkspaceFilesChanged = info => notices.push(structuredClone(info));
    reloads.length = 0;
    await poll();
    assert.deepEqual(polls.splice(0), [[a, null], [b, null]]);
    assert.deepEqual(notices.splice(0), [{ changedPaths: [], overflow: true, degraded: false }]);
    states.set(b, { rev: 9, changedPaths: [b + '/a.png'] });
    await poll();
    assert.deepEqual(polls.splice(0), [[a, '2'], [b, '8']]);
    assert.deepEqual(notices.splice(0), [{ changedPaths: [b + '/a.png'], overflow: false, degraded: false }]);
    assert.deepEqual(reloads, []);
    states.set(a, { rev: 1 });
    await poll();
    assert.deepEqual(reloads.splice(0), [a]);
    assert.equal(notices.pop().overflow, true);
    states.set(b, { rev: 9, degraded: true });
    await poll();
    assert.deepEqual(notices.pop(), { changedPaths: [], overflow: false, degraded: true });
    now += 2500;
    await poll();
    assert.equal(notices.length, 0);
    now += 30000;
    await poll();
    assert.deepEqual(notices.pop(), { changedPaths: [], overflow: false, degraded: true });
    states.set(b, { rev: 9, degraded: false });
    await poll();
    assert.deepEqual(notices.pop(), { changedPaths: [], overflow: true, degraded: false });
    await poll();
    assert.equal(notices.length, 0);

    const selectRoot = (root) => {
      const selector = get('rootSelector');
      selector.value = root;
      selector.dispatchEvent(new window.Event('change'));
    };
    let release;
    states.set(b, { rev: 10, changedPaths: [b + '/late.png'] });
    gate = new Promise(resolve => { release = resolve; });
    polls.length = 0;
    const late = poll();
    await poll();
    assert.equal(polls.length, 2, 'overlapping interval must not issue more requests');
    selectRoot(b);
    release();
    await late;
    assert.equal(notices.length, 0);
    gate = null;
    polls.length = 0;
    await poll();
    assert.deepEqual(polls, [[b, '9']], 'discarded response must not advance the file root');
    assert.deepEqual(notices.pop().changedPaths, [b + '/late.png']);

    // The watch request can finish before a root switch interrupts the tree reload.
    selectRoot(a);
    states.set(a, { rev: 2 });
    states.set(b, { rev: 11, changedPaths: [b + '/during-tree.png'] });
    const started = new Promise(resolve => { treeStarted = resolve; });
    treeGate = new Promise(resolve => { release = resolve; });
    const duringTree = poll();
    await started;
    selectRoot(b);
    release();
    await duringTree;
    assert.equal(notices.length, 0);
    polls.length = 0;
    await poll();
    assert.deepEqual(polls, [[b, '10']]);
    assert.deepEqual(notices.pop().changedPaths, [b + '/during-tree.png']);

    // Nit-1: mismatched data.root in watch-state response is ignored
    states.set(b, { root: '/wrong-root', rev: 99, changedPaths: ['/wrong-root/x.png'] });
    await poll();
    assert.equal(notices.length, 0);
    states.set(b, { root: b, rev: 11, changedPaths: [b + '/ok.png'] });
    await poll();
    assert.equal(notices.length, 0);
    states.set(b, { root: b, rev: 12, changedPaths: [b + '/ok.png'] });
    await poll();
    assert.deepEqual(notices.pop().changedPaths, [b + '/ok.png']);
    states.set(b, { root: b, rev: 11 });

    gate = new Promise(resolve => { release = resolve; });
    states.set(b, { rev: 12 });
    const oldWorkspace = poll();
    await triggerWorkspaceChange(['file:///workspace-b']);
    release();
    await oldWorkspace;
    assert.equal(notices.length, 0);
    assert.equal(state.watchPollInFlight, false);
    polls.length = 0;
    await poll();
    assert.deepEqual(polls, [[b, null]], 'new workspace requires a fresh baseline');
  });
});

test('S5 (P2-1 & P2-4): overflow invalidates pre-overflow in-flight loads and aborts pending stat on destroy', async (t) => {
  let resolveImgA;
  let imgHits = 0;
  let statAborted = false;
  let resolveStat;

  const { window, blobs } = setupDom(t, {
    fetchImpl: (url, opts) => {
      const u = String(url);
      if (u.includes('doc.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode('![A](a.png)').buffer,
        });
      }
      if (u.includes('/api/file/raw')) {
        imgHits += 1;
        if (imgHits === 1) {
          return new Promise((resolve) => {
            resolveImgA = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Version': 'ver-b' }),
          blob: async () => new Blob([PNG_B], { type: 'image/png' }),
        });
      }
      if (u.includes('/api/file/stat')) {
        opts?.signal?.addEventListener('abort', () => {
          statAborted = true;
        });
        return new Promise((resolve) => {
          resolveStat = resolve;
        });
      }
      return Promise.resolve({ ok: false, status: 404, headers: new window.Headers() });
    },
  });

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(15);
  assert.equal(imgHits, 1);

  // Overflow occurs while first load of A is still in-flight
  await ctrl.onWorkspaceFilesChanged({ overflow: true });
  assert.equal(imgHits, 2);
  resolveImgA({
    ok: true,
    status: 200,
    headers: new window.Headers({ 'X-File-Version': 'ver-a' }),
    blob: async () => new Blob([PNG_A], { type: 'image/png' }),
  });
  await delay(30);
  const img = stage.querySelector('img');
  assert.ok(img);
  assert.deepEqual(Buffer.from(await blobs.get(img.src).arrayBuffer()), PNG_B);

  // P2-4: overflow while cached triggers cancellable stat; destroy aborts it immediately
  const pendingOverflow = ctrl.onWorkspaceFilesChanged({ overflow: true });
  await delay(15);
  ctrl.destroy();
  assert.equal(statAborted, true);
  resolveStat?.({ ok: false, status: 499, headers: new window.Headers() });
  await pendingOverflow;
  assert.equal(blobs.size, 0);
});

test('S5 (P2-2/P2-3/P2-4): degraded polling does not abort slow load, stat timeout preserves confirmed invalidations, and delayed stat does not abort newer manual refresh', async (t) => {
  // 1. P2-3 & P2-4: two cached images; a.png stat confirms v2, b.png stat stalls and times out -> a.png still updates
  let imgBVer = 'vb1';
  let aHits = 0;
  let bHits = 0;
  const { window, blobs } = setupDom(t, {
    fetchImpl: (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes('doc.md')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new window.Headers({ 'X-File-Mtime': '1' }),
          arrayBuffer: async () => new TextEncoder().encode('![A](a.png)\n\n![B](b.png)').buffer,
        });
      }
      if (u.includes('/api/file/stat')) {
        if (u.includes('a.png')) {
          return Promise.resolve(Response.json({ exists: true, isFile: true, version: 'va2' }));
        }
        return hangUntilAbort(opts); // b.png stat stalls -> times out at WS_STAT_TIMEOUT_MS
      }
      if (u.includes('a.png')) {
        aHits += 1;
        return Promise.resolve(pngResponse(aHits === 1 ? PNG_A : PNG_B, aHits === 1 ? 'va1' : 'va2'));
      }
      if (u.includes('b.png')) {
        bHits += 1;
        return Promise.resolve(pngResponse(PNG_A, imgBVer));
      }
      return Promise.resolve({ ok: false, status: 404, headers: new window.Headers() });
    },
  });
  window.WS_STAT_TIMEOUT_MS = 35;

  const stage = window.document.getElementById('stage');
  const toolbar = window.document.getElementById('toolbar');
  const ctrl = await window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(30);
  assert.equal(aHits, 1);
  assert.equal(bHits, 1);

  await ctrl.onWorkspaceFilesChanged({ overflow: true });
  await delay(30);
  assert.equal(aHits, 2, 'Confirmed stale a.png must still refresh even when b.png stat times out');
  const imgs = [...stage.querySelectorAll('img')];
  assert.deepEqual(Buffer.from(await blobs.get(imgs[0].src).arrayBuffer()), PNG_B);

  // 2. P2-2: degraded: true without overflow does NOT abort an in-flight slow load
  let slowAborted = false;
  let resolveSlow;
  let slowHits = 0;
  const env2 = setupDom(t, {
    fetchImpl: (url, opts) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![Slow](slow.png)'));
      slowHits += 1;
      opts?.signal?.addEventListener('abort', () => { slowAborted = true; });
      return new Promise((resolve) => { resolveSlow = resolve; });
    },
  });
  const ctrl2 = await env2.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: env2.window.document.getElementById('stage'),
    toolbarEl: env2.window.document.getElementById('toolbar'),
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(10);
  await ctrl2.onWorkspaceFilesChanged({ changedPaths: [], overflow: false, degraded: true });
  await ctrl2.onWorkspaceFilesChanged({ changedPaths: [], overflow: false, degraded: true });
  assert.equal(slowAborted, false);
  assert.equal(slowHits, 1);
  resolveSlow(pngResponse(PNG_A));
  await delay(20);
  ctrl2.destroy();
  ctrl.destroy();
});

test('S5 (P2-5 & Nit): stalled watch-state times out per-root without blocking healthy root polling', async () => {
  const a = '/workspace-a', b = '/workspace-b';
  let poll;
  const polls = [];
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      window.WS_WATCH_TIMEOUT_MS = 35;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname !== '/api/workspace/watch-state') return baseFetch(url, opts);
        const root = req.searchParams.get('root');
        polls.push(root);
        if (root === b) return new Promise(() => {}); // stalled cross-root
        return Response.json({ success: true, root, rev: 2 });
      };
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: a + '/doc.md', name: 'doc.md', category: 'markdown', ext: '.md' });
    bridge.getActiveController().getReferencedWorkspaceRoots = () => [a, b];
    await poll();
    assert.deepEqual(polls, [a, b]);
    assert.equal(bridge.getState().watchPollInFlight, false);
    polls.length = 0;
    bridge.getActiveController().getReferencedWorkspaceRoots = () => [a];
    await poll();
    assert.deepEqual(polls, [a]);
  });
});

test('S5 (P2-2/P2-3/P2-4/P2-5): pre-overflow snapshot, independent stat retry, per-root seq, and directory ancestor invalidation', async (t) => {
  // 1. P2-2: overflow waits on a.png stat while user triggers manual refresh on b.png -> b.png refresh is NOT aborted
  let resolveAStat;
  let bRefreshHits = 0;
  let bAborted = false;
  const env1 = setupDom(t, {
    fetchImpl: (url, opts) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)\n\n![B](b.png)'));
      if (u.includes('/api/file/stat') && u.includes('a.png')) {
        return new Promise((resolve) => { resolveAStat = resolve; });
      }
      if (u.includes('/api/file/stat') && u.includes('b.png')) {
        return Promise.resolve(Response.json({ exists: true, isFile: true, version: bRefreshHits > 0 ? 'vb2' : 'vb1' }));
      }
      if (u.includes('b.png') && u.includes('v=')) {
        bRefreshHits += 1;
        opts?.signal?.addEventListener('abort', () => { bAborted = true; });
        return Promise.resolve(pngResponse(PNG_B, 'vb2'));
      }
      return Promise.resolve(pngResponse(PNG_A, u.includes('a.png') ? 'va1' : 'vb1'));
    },
  });
  const ctrl1 = await env1.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: env1.window.document.getElementById('stage'),
    toolbarEl: env1.window.document.getElementById('toolbar'),
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(20);
  const overflowPromise = ctrl1.onWorkspaceFilesChanged({ overflow: true });
  await delay(10);
  await ctrl1.onWorkspaceFilesChanged({ changedPaths: ['C:/ws/b.png'] });
  resolveAStat(Response.json({ exists: true, isFile: true, version: 'va1' }));
  await overflowPromise;
  await delay(20);
  assert.equal(bAborted, false);
  assert.equal(bRefreshHits, 1);
  ctrl1.destroy();

  // 2. P2-3: timed-out stat schedules bounded independent retry without needing another overflow
  let bStatCalls = 0;
  let bImgFetches = 0;
  const env2 = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = decodeURIComponent(String(url));
      if (u.includes('doc.md')) return Promise.resolve(new Response('![B](b.png)'));
      if (u.includes('/api/file/stat') && u.includes('b.png')) {
        bStatCalls += 1;
        if (bStatCalls === 1) return hangUntilAbort(opts); // 1st stat times out
        return Promise.resolve(Response.json({ exists: true, isFile: true, version: 'vb2' }));
      }
      bImgFetches += 1;
      return Promise.resolve(pngResponse(bImgFetches === 1 ? PNG_A : PNG_B, bImgFetches === 1 ? 'vb1' : 'vb2'));
    },
  });
  env2.window.WS_STAT_TIMEOUT_MS = 25;
  env2.window.WS_STAT_RETRY_MS = 30;
  const stage2 = env2.window.document.getElementById('stage');
  const ctrl2 = await env2.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage2,
    toolbarEl: env2.window.document.getElementById('toolbar'),
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(20);
  await ctrl2.onWorkspaceFilesChanged({ overflow: true });
  await delay(100);
  assert.equal(bStatCalls, 2);
  assert.equal(bImgFetches, 2);
  assert.deepEqual(Buffer.from(await env2.blobs.get(stage2.querySelector('img').src).arrayBuffer()), PNG_B);
  ctrl2.destroy();

  // 3. P2-5: directory rename invalidates descendant images without touching sibling prefix directories
  let assetsHits = 0;
  let otherHits = 0;
  const env3 = setupDom(t, {
    fetchImpl: (url) => {
      const u = decodeURIComponent(String(url)).replace(/\\/g, '/');
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](assets/a.png)\n\n![O](assets-other/b.png)'));
      if (u.includes('assets-other/b.png')) {
        otherHits += 1;
        return Promise.resolve(pngResponse(PNG_A, 'vo1'));
      }
      assetsHits += 1;
      return Promise.resolve(pngResponse(assetsHits === 1 ? PNG_A : PNG_B, assetsHits === 1 ? 'va1' : 'va2'));
    },
  });
  const stage3 = env3.window.document.getElementById('stage');
  const ctrl3 = await env3.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage3,
    toolbarEl: env3.window.document.getElementById('toolbar'),
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
  });
  await delay(20);
  assert.equal(assetsHits, 1);
  assert.equal(otherHits, 1);
  await ctrl3.onWorkspaceFilesChanged({ changedPaths: ['C:\\ws\\assets', 'C:\\ws\\assets.old'] });
  await delay(20);
  assert.equal(assetsHits, 2);
  assert.equal(otherHits, 1);
  assert.deepEqual(Buffer.from(await env3.blobs.get(stage3.querySelectorAll('img')[0].src).arrayBuffer()), PNG_B);
  ctrl3.destroy();

  // 4. P2-4: overlapping watch polls cannot roll back a healthy root's revision
  const a = '/workspace-a', b = '/workspace-b';
  let poll;
  let aRev = 1;
  let bCalls = 0;
  let releaseB1;
  const notices = [];
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      window.WS_WATCH_TIMEOUT_MS = 5000;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname !== '/api/workspace/watch-state') return baseFetch(url, opts);
        const root = req.searchParams.get('root');
        if (root === a) return Response.json({ success: true, root, rev: aRev });
        bCalls += 1;
        if (bCalls === 2) return new Promise((resolve) => { releaseB1 = () => resolve(Response.json({ success: true, root, rev: 1 })); });
        return Response.json({ success: true, root, rev: 1 });
      };
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: a + '/doc.md', name: 'doc.md', category: 'markdown', ext: '.md' });
    bridge.getActiveController().getReferencedWorkspaceRoots = () => [a, b];
    bridge.getActiveController().onWorkspaceFilesChanged = (info) => notices.push(info);
    await poll(); // baseline A=1, B=1
    notices.length = 0;

    aRev = 2;
    const poll1 = poll(); // receives A=2, waits on B1
    await delay(10);
    aRev = 3;
    // Simulate B no longer in flight while A=3 runs (as happens after B1 times out / finishes later)
    bridge.getState().watchRootInFlight.delete(a);
    const poll2 = poll(); // receives A=3, commits A=3
    await poll2;
    assert.equal(bridge.getState().watchRevs.get(a), 3);

    releaseB1();
    await poll1;
    assert.equal(bridge.getState().watchRevs.get(a), 3, 'Older poll1 must never roll back A from 3 to 2');
    assert.equal(notices.length, 1);
  });
});

test('S5 (P2-2 & P2-3): removed/source images stop retry timers cleanly, and slow tree reload does not starve watch commits', async (t) => {
  // 1. P2-2: removing image or switching to Source after stat timeout stops retry loop
  let statCalls = 0;
  let imgCalls = 0;
  const env = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)'));
      if (u.includes('/api/file/stat')) {
        statCalls += 1;
        return hangUntilAbort(opts); // timeout
      }
      imgCalls += 1;
      return Promise.resolve(pngResponse(imgCalls === 1 ? PNG_A : PNG_B, imgCalls === 1 ? 'va1' : 'va2'));
    },
  });
  env.window.WS_STAT_TIMEOUT_MS = 20;
  env.window.WS_STAT_RETRY_MS = 25;
  const stage = env.window.document.getElementById('stage');
  const toolbar = env.window.document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(20);
  await ctrl.onWorkspaceFilesChanged({ overflow: true });
  assert.equal(statCalls, 1);

  // Switch to Source mode -> clears mounted and cancels retry timer + evicts stale cache
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source').click();
  await delay(80);
  assert.equal(statCalls, 1, 'Retry timer must not spin while in Source mode');
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View').click();
  await delay(20);
  assert.equal(imgCalls, 2, 'Returning to Split View must fetch fresh image');

  // Remove image in split mode after another timeout -> retry stops cleanly
  await ctrl.onWorkspaceFilesChanged({ overflow: true });
  assert.equal(statCalls, 2);
  const ta = stage.querySelector('textarea');
  ta.value = 'No images';
  ta.dispatchEvent(new env.window.Event('input', { bubbles: true }));
  await delay(120);
  const callsAfterRemoval = statCalls;
  await delay(120);
  assert.equal(statCalls, callsAfterRemoval, 'Retry loop must stop after image is removed');
  ctrl.destroy();

  // 2. P2-3: slow reloadExpandedDirs() does not starve watch revision commit across overlapping polls
  const a = '/workspace-a';
  let poll;
  let treeGate;
  let releaseTree;
  let aRev = 1;
  const notices = [];
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree' && treeGate) {
          await treeGate;
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: a, rev: aRev });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: a + '/doc.md', name: 'doc.md', category: 'markdown', ext: '.md' });
    bridge.getActiveController().onWorkspaceFilesChanged = (info) => notices.push(info);
    await poll(); // baseline rev=1
    notices.length = 0;

    aRev = 2;
    treeGate = new Promise((resolve) => { releaseTree = resolve; });
    const firstPoll = poll();
    for (let i = 0; i < 5; i++) {
      await poll(); // overlapping polls must be skipped while firstPoll reloads tree
    }
    releaseTree();
    await firstPoll;
    assert.equal(bridge.getState().watchRevs.get(a), 2);
    assert.equal(notices.length, 1);
  });
});

test('S5 (Round 5 P2-3): unmount during final stat retry or retry exhaustion evicts stale cache', async (t) => {
  // 1. Switching to Source while the 3rd (final) retry stat is in flight must evict cache
  let statCalls = 0;
  let imgCalls = 0;
  let releaseThirdStat = null;
  let thirdStatStarted = null;
  const thirdStatGate = new Promise((resolve) => { thirdStatStarted = resolve; });
  const env = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)'));
      if (u.includes('/api/file/stat')) {
        statCalls += 1;
        if (statCalls === 4) {
          // 1 initial overflow + 2 timed-out retries + 3rd retry in flight
          thirdStatStarted();
          return new Promise((resolve) => { releaseThirdStat = resolve; });
        }
        return hangUntilAbort(opts); // hang until timeout
      }
      imgCalls += 1;
      return Promise.resolve(pngResponse(imgCalls === 1 ? PNG_A : PNG_B, imgCalls === 1 ? 'va1' : 'va2'));
    },
  });
  env.window.WS_STAT_TIMEOUT_MS = 15;
  env.window.WS_STAT_RETRY_MS = 15;
  const stage = env.window.document.getElementById('stage');
  const toolbar = env.window.document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(20);
  assert.equal(imgCalls, 1);

  void ctrl.onWorkspaceFilesChanged({ overflow: true });
  await thirdStatGate;
  assert.equal(statCalls, 4);

  // Switch to Source while the 3rd retry is mid-flight
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source').click();
  if (releaseThirdStat) releaseThirdStat(Response.json({ exists: true, isFile: true, version: 'va1' }));
  await delay(40);

  // Returning to Split View must fetch fresh image instead of reusing stale va1
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View').click();
  await delay(20);
  assert.equal(imgCalls, 2, 'Unmounting during final retry must evict stale cache');
  ctrl.destroy();

  // 2. Exhausting all 3 retries while mounted evicts unverified cache and fetches fresh image
  let statCalls2 = 0;
  let imgCalls2 = 0;
  const env2 = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc2.md')) return Promise.resolve(new Response('![A](a.png)'));
      if (u.includes('/api/file/stat')) {
        statCalls2 += 1;
        return hangUntilAbort(opts);
      }
      imgCalls2 += 1;
      return Promise.resolve(pngResponse(imgCalls2 === 1 ? PNG_A : PNG_B, imgCalls2 === 1 ? 'va1' : 'va2'));
    },
  });
  env2.window.WS_STAT_TIMEOUT_MS = 15;
  env2.window.WS_STAT_RETRY_MS = 15;
  const stage2 = env2.window.document.getElementById('stage');
  const toolbar2 = env2.window.document.getElementById('toolbar');
  const ctrl2 = await env2.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc2.md', ext: '.md', path: 'C:/ws/doc2.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage2,
    toolbarEl: toolbar2,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(20);
  assert.equal(imgCalls2, 1);

  await ctrl2.onWorkspaceFilesChanged({ overflow: true });
  await delay(180);
  assert.equal(statCalls2, 4, 'Initial stat + 3 retries = 4 attempts');
  assert.equal(imgCalls2, 2, 'Retry exhaustion must evict stale cache and re-fetch');
  ctrl2.destroy();
});

test('S5 (Round 5 P2-4): stalled tree reload on active root does not block watch polling on other roots', async (t) => {
  const a = '/workspace-a';
  const b = '/workspace-b';
  let poll;
  let stallTree = false;
  let releaseTree = null;
  let aRev = 1;
  let bRev = 1;
  const notices = [];
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 35;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree' && stallTree) {
          return new Promise((resolve) => {
            releaseTree = () => resolve(Response.json({ items: [] }));
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          const r = req.searchParams.get('root');
          return Response.json({
            success: true,
            root: r,
            rev: r === a ? aRev : bRev,
            changedPaths: r === b && bRev > 1 ? [b + '/fresh.png'] : [],
          });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: a + '/doc.md', name: 'doc.md', category: 'markdown', ext: '.md' });
    bridge.getActiveController().getReferencedWorkspaceRoots = () => [a, b];
    bridge.getActiveController().onWorkspaceFilesChanged = (info) => notices.push(info);
    await poll(); // baseline A=1, B=1
    notices.length = 0;

    // Root A changes and its tree reload stalls indefinitely; Root B changes concurrently
    aRev = 2;
    bRev = 2;
    stallTree = true;
    const stalledPoll = poll();
    await delay(10);

    // While stalledPoll is waiting on tree timeout, an overlapping poll for Root B is not blocked
    bRev = 3;
    await poll();
    await stalledPoll;

    assert.equal(bridge.getState().watchRevs.get(b), 3, 'Root B must advance even when Root A tree reload stalls');
    assert.ok(notices.some((n) => (n.changedPaths || []).includes(b + '/fresh.png')));
    assert.equal(bridge.getState().watchTreeDirty, true);

    // Once tree recovers, next poll clears watchTreeDirty
    stallTree = false;
    if (releaseTree) releaseTree();
    await poll();
    assert.equal(bridge.getState().watchTreeDirty, false);
  });
});

test('S5 (Round 6 P2-3): unmount during overflow invalidates pre-overflow in-flight image fetches', async (t) => {
  let aCalls = 0;
  let bCalls = 0;
  let statAborted = false;
  let bAborted = false;
  let resolveSlowB = null;
  const slowBStarted = new Promise((resolve) => {
    // captured in fetchImpl
    t._startB = resolve;
  });
  const statStarted = new Promise((resolve) => {
    t._startStat = resolve;
  });

  const env = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)\n![B](b.png)'));
      if (u.includes('/api/file/stat')) {
        if (opts.signal) opts.signal.addEventListener('abort', () => { statAborted = true; }, { once: true });
        t._startStat();
        return new Promise(() => {});
      }
      if (u.includes('a.png')) {
        aCalls += 1;
        return Promise.resolve(pngResponse(PNG_A, 'va1'));
      }
      if (u.includes('b.png')) {
        bCalls += 1;
        if (bCalls === 1) {
          if (opts.signal) opts.signal.addEventListener('abort', () => { bAborted = true; }, { once: true });
          t._startB();
          return new Promise((resolve) => { resolveSlowB = resolve; });
        }
        return Promise.resolve(pngResponse(PNG_B, 'vb2'));
      }
      return Promise.resolve(new Response('', { status: 404 }));
    },
  });
  const stage = env.window.document.getElementById('stage');
  const toolbar = env.window.document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await slowBStarted;
  await delay(15);
  assert.equal(aCalls, 1);
  assert.equal(bCalls, 1);

  void ctrl.onWorkspaceFilesChanged({ overflow: true });
  await statStarted;

  // Switch to Source while a.png stat and pre-overflow b.png are both in flight
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source').click();
  assert.equal(statAborted, true, 'Overflow stat batch must abort on unmount');
  assert.equal(bAborted, true, 'Pre-overflow in-flight image fetch must abort on unmount');

  // Even if the first b.png fetch resolves with stale bytes, returning to Split View must fetch fresh b.png
  resolveSlowB(pngResponse(PNG_A, 'vb1-stale'));
  await delay(20);
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View').click();
  await delay(20);
  assert.equal(bCalls, 2, 'Stale pre-overflow response must not be cached after unmount');
  ctrl.destroy();
});

test('S5 (Round 6 P2-4 & P2-5 & P2-6): bounded bootstrap, root-switch stale guard, and non-starving dir retries', async (t) => {
  // 1. P2-4: stalled initial tree does not block polling timer installation, and 503 root switch clears old DOM
  let bootPoll = null;
  let bootTreeAborted = false;
  let failRootBTree = false;
  let bHealthy = false;
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    treeByRoot: {
      '/workspace-a': [{ name: 'a-only.md', path: '/workspace-a/a-only.md', isDir: false }],
      '/workspace-b': [{ name: 'b-only.md', path: '/workspace-b/b-only.md', isDir: false }],
    },
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 20;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') bootPoll = fn;
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const r = req.searchParams.get('root');
          if (r === '/workspace-a' && !bHealthy) {
            if (opts.signal) opts.signal.addEventListener('abort', () => { bootTreeAborted = true; }, { once: true });
            return new Promise(() => {});
          }
          if (r === '/workspace-b' && failRootBTree) {
            return new Response('err', { status: 503 });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          const r = req.searchParams.get('root');
          return Response.json({ success: true, root: r, rev: 1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    assert.equal(bootTreeAborted, true, 'Initial stalled tree request must be aborted on timeout');
    assert.equal(bridge.getState().pollTimers.length, 3, 'Watch polling timers must install after bounded tree timeout');
    assert.equal(bridge.getState().watchTreeDirty, true);

    bHealthy = true;
    await bootPoll();
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /a-only\.md/);

    // Switch to Root B while Root B tree returns 503 -> old Root A rows must be cleared and watchTreeDirty set
    failRootBTree = true;
    const sel = document.getElementById('rootSelector');
    sel.value = '/workspace-b';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(20);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /a-only\.md/);
    assert.equal(bridge.getState().watchTreeDirty, true);

    failRootBTree = false;
    await bootPoll();
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /b-only\.md/);
  });

  // 2. P2-5: A -> B -> A switching prevents older A reload from overwriting newer A reload
  const a = '/workspace-a';
  const b = '/workspace-b';
  let poll5;
  let aRev5 = 1;
  let treeVersion = 1;
  let holdOldTree = false;
  let releaseOldTree = null;
  let oldTreeStarted = null;
  const oldTreeGate = new Promise((r) => { oldTreeStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll5 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const r = req.searchParams.get('root');
          if (r === a && holdOldTree) {
            holdOldTree = false;
            oldTreeStarted();
            return new Promise((resolve) => {
              releaseOldTree = () => resolve(Response.json({
                items: [{ name: 'old-a.md', path: a + '/old-a.md', isDir: false }],
              }));
            });
          }
          return Response.json({
            items: [{ name: `v${treeVersion}.md`, path: `${r}/v${treeVersion}.md`, isDir: false }],
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          const r = req.searchParams.get('root');
          return Response.json({ success: true, root: r, rev: r === a ? aRev5 : 1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    await poll5(); // baseline A=1
    aRev5 = 2;
    holdOldTree = true;
    const oldPoll = poll5();
    await oldTreeGate;

    const sel = document.getElementById('rootSelector');
    sel.value = b;
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(10);

    treeVersion = 3;
    aRev5 = 3;
    sel.value = a;
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(10);
    await poll5();
    assert.match(document.getElementById('treeContainer').textContent, /v3\.md/);

    releaseOldTree();
    await oldPoll;
    assert.match(document.getElementById('treeContainer').textContent, /v3\.md/, 'Late rev-2 A response must not overwrite rev-3');
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /old-a\.md/);
    assert.equal(bridge.getState().watchTreeDirty, false);
  });

  // 3. P2-6: 4 expanded dirs under tight deadline make forward progress without starving later dirs
  let poll6;
  let aRev6 = 1;
  let rev6TreeVer = 1;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 45;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll6 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          await delay(22);
          if (dir === '/workspace-a') {
            return Response.json({
              items: ['one', 'two', 'three', 'four'].map((d) => ({
                name: d, path: `/workspace-a/${d}`, isDir: true,
              })),
            });
          }
          return Response.json({
            items: [{ name: `r${rev6TreeVer}.md`, path: `${dir}/r${rev6TreeVer}.md`, isDir: false }],
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: aRev6 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    for (const d of ['one', 'two', 'three', 'four']) st.expandedDirs.add(`/workspace-a/${d}`);
    await poll6(); // baseline rev=1
    rev6TreeVer = 2;
    aRev6 = 2;
    for (let i = 0; i < 6 && (st.watchTreeDirty || i === 0); i++) {
      await poll6();
    }
    assert.equal(st.watchTreeDirty, false, 'All 4 expanded dirs must finish updating across polls');
    for (const d of ['one', 'two', 'three', 'four']) {
      const items = st.dirCache.get(`/workspace-a/${d}`) || [];
      assert.equal(items[0]?.name, 'r2.md', `Dir ${d} must not be starved`);
    }
    assert.match(document.getElementById('treeContainer').textContent, /r2\.md/);
  });
});

test('S5 (Round 7 P2-5): unmount does not cancel newer manual image refresh that superseded overflow stat', async (t) => {
  let aCalls = 0;
  let bCalls = 0;
  let a2Aborted = false;
  let b2Aborted = false;
  let startStat;
  let startB1;
  const statStarted = new Promise((r) => { startStat = r; });
  const b1Started = new Promise((r) => { startB1 = r; });

  const env = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)\n![B](b.png)'));
      if (u.includes('/api/file/stat')) {
        startStat();
        return new Promise(() => {});
      }
      if (u.includes('a.png')) {
        aCalls += 1;
        if (aCalls === 2 && opts.signal) {
          opts.signal.addEventListener('abort', () => { a2Aborted = true; }, { once: true });
        }
        return Promise.resolve(pngResponse(aCalls === 1 ? PNG_A : PNG_B, 'va' + aCalls));
      }
      if (u.includes('b.png')) {
        bCalls += 1;
        if (bCalls === 1) {
          startB1();
          return new Promise(() => {});
        }
        if (bCalls === 2 && opts.signal) {
          opts.signal.addEventListener('abort', () => { b2Aborted = true; }, { once: true });
        }
        return Promise.resolve(pngResponse(PNG_B, 'vb2'));
      }
      return Promise.resolve(new Response('', { status: 404 }));
    },
  });
  const stage = env.window.document.getElementById('stage');
  const toolbar = env.window.document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await b1Started;
  await delay(15);

  void ctrl.onWorkspaceFilesChanged({ overflow: true });
  await statStarted;

  // Trigger manual refresh for both A and B while overflow stat is pending
  toolbar.querySelector('[data-action="refresh-local-images"]').click();
  await delay(20);
  assert.equal(aCalls, 2);
  assert.equal(bCalls, 2);

  // Switching to Source must NOT abort the newer manual refreshes
  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source').click();
  assert.equal(a2Aborted, false, 'Newer manual A refresh must not be aborted on unmount');
  assert.equal(b2Aborted, false, 'Newer manual B refresh must not be aborted on unmount');

  [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View').click();
  await delay(20);
  assert.equal(aCalls, 2);
  assert.equal(bCalls, 2);
  ctrl.destroy();
});

test('S5 (Round 7 P2-2 & P2-3 & P2-4): stalled child rotation, direct-expand/search seq guards, and bounded revealFileInTree', async (t) => {
  // 1. P2-2: permanently stalled child dir rotates so sibling fast dir updates
  let poll1;
  let rev1 = 1;
  let treeVer1 = 1;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 25;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({
              items: [
                { name: 'dir', path: '/workspace-a/dir', isDir: true },
                { name: 'fast', path: '/workspace-a/fast', isDir: true },
              ],
            });
          }
          if (dir === '/workspace-a/dir' && treeVer1 > 1) {
            return new Promise(() => {}); // permanently stalled
          }
          return Response.json({
            items: [{ name: `r${treeVer1}.md`, path: `${dir}/r${treeVer1}.md`, isDir: false }],
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ bridge }) => {
    const st = bridge.getState();
    st.expandedDirs.add('/workspace-a/dir');
    st.expandedDirs.add('/workspace-a/fast');
    await poll1(); // baseline rev=1
    treeVer1 = 2;
    rev1 = 2;
    await poll1(); // dir times out and rotates behind fast
    await poll1(); // fast succeeds cleanly
    assert.equal(st.dirCache.get('/workspace-a/fast')?.[0]?.name, 'r2.md');
    assert.equal(st.watchTreeDirty, true);
  });

  // 2. P2-3: direct expand A/dir + debounced search must not overwrite after A -> B -> A or B switch
  let holdExpand = false;
  let releaseExpand = null;
  let expandStarted = null;
  const expandGate = new Promise((r) => { expandStarted = r; });
  let searchGateResolve = null;
  let holdSearch = false;
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    beforeApp(window) {
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'dir', path: '/workspace-a/dir', isDir: true }] });
          }
          if (dir === '/workspace-a/dir') {
            if (holdExpand) {
              holdExpand = false;
              expandStarted();
              return new Promise((resolve) => {
                releaseExpand = () => resolve(Response.json({
                  items: [{ name: 'OLD.md', path: '/workspace-a/dir/OLD.md', isDir: false }],
                }));
              });
            }
            return Response.json({ items: [{ name: 'NEW.md', path: '/workspace-a/dir/NEW.md', isDir: false }] });
          }
          return Response.json({ items: [{ name: 'b-file.md', path: '/workspace-b/b-file.md', isDir: false }] });
        }
        if (req.pathname === '/api/workspace/search' && holdSearch) {
          holdSearch = false;
          return new Promise((resolve) => {
            searchGateResolve = () => resolve(Response.json({
              items: [{ name: 'A-SEARCH.md', path: '/workspace-a/A-SEARCH.md', relPath: 'A-SEARCH.md', isDir: false }],
            }));
          });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    holdExpand = true;
    const dirRow = [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    dirRow.click();
    await expandGate;

    const sel = document.getElementById('rootSelector');
    sel.value = '/workspace-b';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(10);

    sel.value = '/workspace-a';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(10);

    const newDirRow = [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    newDirRow.click();
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);

    releaseExpand();
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /OLD\.md/);

    // Delayed search on A then switch to B must not inject A-SEARCH.md into B
    holdSearch = true;
    const searchInput = document.getElementById('treeSearchInput');
    searchInput.value = 'A-SEARCH';
    searchInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await delay(210);
    sel.value = '/workspace-b';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await delay(10);
    if (searchGateResolve) searchGateResolve();
    await delay(15);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /A-SEARCH\.md/);
  });

  // 3. P2-4: revealFileInTree uses bounded timeout, clears old root DOM, increments seq, and search timeout keeps dirty=true
  let stallRevealB = false;
  let revealAborted = false;
  let poll4;
  await withStudioHarness({
    initialUris: ['file:///workspace-a', 'file:///workspace-b'],
    treeByRoot: {
      '/workspace-a': [{ name: 'a.md', path: '/workspace-a/a.md', isDir: false }],
      '/workspace-b': [{ name: 'b.md', path: '/workspace-b/b.md', isDir: false }],
    },
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 30;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll4 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree' && req.searchParams.get('root') === '/workspace-b' && stallRevealB) {
          if (opts.signal) opts.signal.addEventListener('abort', () => { revealAborted = true; }, { once: true });
          return new Promise(() => {});
        }
        if (req.pathname === '/api/workspace/watch-state') {
          const r = req.searchParams.get('root');
          return Response.json({ success: true, root: r, rev: 1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    await bridge.openFile({ path: '/workspace-b/b.md', name: 'b.md', category: 'markdown', ext: '.md' });
    stallRevealB = true;
    const seqBefore = bridge.getState().treeReloadSeq;
    document.getElementById('previewLocateTreeBtn').click();
    await delay(50);

    assert.equal(revealAborted, true, 'revealFileInTree must abort stalled tree fetch on timeout');
    assert.equal(bridge.getState().activeRoot, '/workspace-b');
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /a\.md/);
    assert.equal(bridge.getState().watchTreeDirty, true);
    assert.ok(bridge.getState().treeReloadSeq > seqBefore);

    stallRevealB = false;
    await poll4();
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /b\.md/);

    // Nit-2: actual search-timeout during watch reload sets watchTreeDirty=true and recovers hit.md
    let stallSearch = true;
    const baseFetch4 = window.fetch;
    window.fetch = async (url, opts = {}) => {
      const req = new URL(url, window.location.origin);
      if (req.pathname === '/api/workspace/search') {
        if (stallSearch) return new Promise(() => {});
        return Response.json({ items: [{ name: 'hit.md', path: '/workspace-b/hit.md', relPath: 'hit.md', isDir: false }] });
      }
      return baseFetch4(url, opts);
    };
    const sInput = document.getElementById('treeSearchInput');
    sInput.value = 'hit';
    sInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await delay(210);
    assert.equal(bridge.getState().watchTreeDirty, false);
    await poll4(); // triggers reloadExpandedDirs with active search
    // Force rev bump so poll4 triggers reloadExpandedDirs
    const prevFetch = window.fetch;
    window.fetch = async (url, opts = {}) => {
      const req = new URL(url, window.location.origin);
      if (req.pathname === '/api/workspace/watch-state') {
        return Response.json({ success: true, root: '/workspace-b', rev: 2 });
      }
      return prevFetch(url, opts);
    };
    await poll4();
    assert.equal(bridge.getState().watchTreeDirty, true, 'Search timeout in watch reload must keep watchTreeDirty=true');
    stallSearch = false;
    await poll4();
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /hit\.md/);
  });
});

test('S5 (Round 8 P2-1..P2-4): same-root reveal dirty preservation, rapid dir collapse/expand, stalled child vs search, and search-clear unhandled rejection', async (t) => {
  // 1. P2-1: same-root revealFileInTree superseding in-flight watch reload preserves watchTreeDirty=true
  let poll1;
  let rev1 = 1;
  let holdRev2Tree = false;
  let releaseRev2Tree = null;
  let rev2TreeStarted = null;
  const rev2TreeGate = new Promise((r) => { rev2TreeStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          if (holdRev2Tree) {
            holdRev2Tree = false;
            rev2TreeStarted();
            return new Promise((resolve) => {
              releaseRev2Tree = () => resolve(Response.json({
                items: [
                  { name: 'a.md', path: '/workspace-a/a.md', isDir: false },
                  { name: 'new.md', path: '/workspace-a/new.md', isDir: false },
                ],
              }));
            });
          }
          return Response.json({
            items: rev1 === 1
              ? [{ name: 'a.md', path: '/workspace-a/a.md', isDir: false }]
              : [
                  { name: 'a.md', path: '/workspace-a/a.md', isDir: false },
                  { name: 'new.md', path: '/workspace-a/new.md', isDir: false },
                ],
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    await bridge.openFile({ path: '/workspace-a/a.md', name: 'a.md', category: 'markdown', ext: '.md' });
    await poll1(); // baseline rev=1
    rev1 = 2;
    holdRev2Tree = true;
    const rev2Poll = poll1();
    await rev2TreeGate;

    // Trigger same-root reveal while rev2 tree reload is in flight
    document.getElementById('previewLocateTreeBtn').click();
    await delay(10);
    releaseRev2Tree();
    await rev2Poll;

    if (bridge.getState().watchTreeDirty) {
      await poll1();
    }
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /new\.md/);
  });

  // 2. P2-2: rapid collapse + re-expand invalidates older in-flight dir response
  let dirFetchCount = 0;
  let releaseOldDir = null;
  let oldDirStarted = null;
  const oldDirGate = new Promise((r) => { oldDirStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'dir', path: '/workspace-a/dir', isDir: true }] });
          }
          if (dir === '/workspace-a/dir') {
            dirFetchCount += 1;
            if (dirFetchCount === 1) {
              oldDirStarted();
              return new Promise((resolve) => {
                releaseOldDir = () => resolve(Response.json({
                  items: [{ name: 'OLD.md', path: '/workspace-a/dir/OLD.md', isDir: false }],
                }));
              });
            }
            return Response.json({
              items: [{ name: 'NEW.md', path: '/workspace-a/dir/NEW.md', isDir: false }],
            });
          }
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const dirRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    dirRow().click(); // expand 1 (held)
    await oldDirGate;
    dirRow().click(); // collapse
    dirRow().click(); // expand 2 (NEW.md)
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);

    releaseOldDir();
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /OLD\.md/);
    assert.equal(bridge.getState().dirCache.get('/workspace-a/dir')?.[0]?.name, 'NEW.md');
  });

  // 3. P2-3: permanently stalled expanded child does not starve healthy search endpoint
  let poll3;
  let rev3 = 1;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 40;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll3 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'dir', path: '/workspace-a/dir', isDir: true }] });
          }
          if (rev3 > 1) return new Promise(() => {}); // permanently stalled child
          return Response.json({ items: [] });
        }
        if (req.pathname === '/api/workspace/search') {
          await delay(10);
          return Response.json({ items: [{ name: 'hit.md', path: '/workspace-a/hit.md', relPath: 'hit.md', isDir: false }] });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev3 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    bridge.getState().expandedDirs.add('/workspace-a/dir');
    await poll3(); // baseline rev=1
    const sInput = document.getElementById('treeSearchInput');
    sInput.value = 'hit';
    sInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await delay(210);
    assert.match(document.getElementById('treeContainer').textContent, /hit\.md/);

    rev3 = 2;
    await poll3();
    await poll3();
    assert.match(document.getElementById('treeContainer').textContent, /hit\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /Search failed/i);
    assert.equal(bridge.getState().watchTreeDirty, true);
  });

  // 4. P2-4 (Nit-1): clearing search during stalled root fetch cancels debounce, records pending root, avoids unhandledRejection, and recovers
  const rejections = [];
  const onUnhandled = (err) => rejections.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  let stallRoot = false;
  let rootTreeCalls = 0;
  let poll4b;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 30;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll4b = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          if (stallRoot) {
            rootTreeCalls += 1;
            return new Promise(() => {});
          }
          return Response.json({
            items: [{ name: 'a.md', path: '/workspace-a/a.md', isDir: false }],
          });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: 1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    await poll4b(); // healthy baseline rev=1
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.deepEqual(bridge.getState().pendingTreeDirs, []);

    bridge.getState().dirCache.clear();
    stallRoot = true;
    rootTreeCalls = 0;
    const sInput = document.getElementById('treeSearchInput');
    sInput.value = 'q';
    sInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    document.getElementById('treeSearchClearBtn').click();
    await delay(250);

    assert.equal(rootTreeCalls, 1, 'Debounce must be cancelled so clearing search triggers only 1 root fetch');
    assert.equal(rejections.length, 0, 'Clearing search during stalled root fetch must not leak unhandledRejection');
    assert.equal(bridge.getState().watchTreeDirty, true);
    assert.ok(bridge.getState().pendingTreeDirs.includes('/workspace-a'));
    assert.ok(document.getElementById('treeContainer').querySelector('.ws-tree-empty'));

    stallRoot = false;
    await poll4b(); // unchanged rev=1 recovery
    assert.equal(bridge.getState().watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /a\.md/);
  });
});

test('S5 (Round 9 P2-1..P2-3): superseded reload preserves root refresh, batched reload respects dirSeq, and same-root reveal preserves unrelated expand', async (t) => {
  // 1. P2-1: activeRootChanged reload superseded while pendingTreeDirs=[dir] still refreshes root on retry
  let poll1;
  let rev1 = 1;
  let stallDirOnRev2 = false;
  let holdRev3Dir = false;
  let releaseRev3Dir = null;
  let rev3DirStarted = null;
  const rev3DirGate = new Promise((r) => { rev3DirStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      window.WS_TREE_TIMEOUT_MS = 25;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            const items = [{ name: 'dir', path: '/workspace-a/dir', isDir: true }];
            if (rev1 >= 3) items.push({ name: 'new.md', path: '/workspace-a/new.md', isDir: false });
            return Response.json({ items });
          }
          if (dir === '/workspace-a/dir') {
            if (stallDirOnRev2) return new Promise(() => {});
            if (holdRev3Dir) {
              holdRev3Dir = false;
              rev3DirStarted();
              return new Promise((resolve) => {
                releaseRev3Dir = () => resolve(Response.json({ items: [] }));
              });
            }
            return Response.json({ items: [] });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    st.expandedDirs.add('/workspace-a/dir');
    await poll1(); // rev=1

    rev1 = 2;
    stallDirOnRev2 = true;
    await poll1(); // dir times out -> pendingTreeDirs = ['/workspace-a/dir']
    assert.equal(st.watchTreeDirty, true);
    assert.deepEqual(st.pendingTreeDirs, ['/workspace-a/dir']);

    stallDirOnRev2 = false;
    rev1 = 3;
    holdRev3Dir = true;
    const rev3Poll = poll1();
    await rev3DirGate;

    // Supersede via toggleIgnoredBtn (bumps treeReloadSeq while rev3Poll is fetching pending dir)
    document.getElementById('toggleIgnoredBtn').click();
    releaseRev3Dir();
    await rev3Poll;

    assert.equal(st.watchTreeDirty, true, 'Superseded rev-3 watch reload must preserve watchTreeDirty=true');
    assert.ok(st.pendingTreeDirs.includes('/workspace-a'), 'Superseded rev-3 watch reload must re-queue root');

    // Run retry polls; root must not be skipped
    await poll1();
    await poll1();
    assert.equal(st.watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /new\.md/);
  });

  // 2. P2-2: batched reload must not overwrite newer direct expansion via commit-time seq bump
  let poll2;
  let rev2 = 1;
  let holdWatchDir = false;
  let releaseWatchDir = null;
  let watchDirStarted = null;
  const watchDirGate = new Promise((r) => { watchDirStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll2 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'dir', path: '/workspace-a/dir', isDir: true }] });
          }
          if (dir === '/workspace-a/dir') {
            if (holdWatchDir) {
              holdWatchDir = false;
              watchDirStarted();
              return new Promise((resolve) => {
                releaseWatchDir = () => resolve(Response.json({
                  items: [{ name: 'OLD.md', path: '/workspace-a/dir/OLD.md', isDir: false }],
                }));
              });
            }
            return Response.json({
              items: [{ name: 'NEW.md', path: '/workspace-a/dir/NEW.md', isDir: false }],
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev2 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    st.expandedDirs.add('/workspace-a/dir');
    await poll2(); // baseline rev=1

    rev2 = 2;
    holdWatchDir = true;
    const watchPoll = poll2();
    await watchDirGate;

    // Collapse and re-expand while batched watch dir response is held
    const dirRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    dirRow().click(); // collapse
    dirRow().click(); // re-expand -> NEW.md
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);

    releaseWatchDir();
    await watchPoll;
    assert.equal(st.dirCache.get('/workspace-a/dir')?.[0]?.name, 'NEW.md');
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /OLD\.md/);
  });

  // 3. P2-3: same-root revealFileInTree does not strand unrelated in-flight direct directory expansion
  let poll3;
  let releaseExpand3 = null;
  let expand3Started = null;
  const expand3Gate = new Promise((r) => { expand3Started = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll3 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({
              items: [
                { name: 'dir', path: '/workspace-a/dir', isDir: true },
                { name: 'a.md', path: '/workspace-a/a.md', isDir: false },
              ],
            });
          }
          if (dir === '/workspace-a/dir') {
            expand3Started();
            return new Promise((resolve) => {
              releaseExpand3 = () => resolve(Response.json({
                items: [{ name: 'child.md', path: '/workspace-a/dir/child.md', isDir: false }],
              }));
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev2 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    await poll3(); // baseline rev=1
    await bridge.openFile({ path: '/workspace-a/a.md', name: 'a.md', category: 'markdown', ext: '.md' });

    const dirRow = [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    dirRow.click();
    await expand3Gate;

    // Click Locate for already-cached a.md in same root
    document.getElementById('previewLocateTreeBtn').click();
    await delay(10);

    releaseExpand3();
    await delay(15);
    await poll3();
    await poll3();

    assert.equal(bridge.getState().dirCache.get('/workspace-a/dir')?.[0]?.name, 'child.md');
    assert.match(document.getElementById('treeContainer').textContent, /child\.md/);
  });
});

test('S5 (Round 10 P2-1..P2-3): cached dir re-expand requeue, pending-only retry isolation, and concurrent 503 retry preservation', async (t) => {
  // 1. P2-1: collapsing and re-expanding a CACHED dir while watch reload is in flight must re-queue refresh
  let poll1;
  let rev1 = 1;
  let holdDirWatch = false;
  let releaseDirWatch = null;
  let dirWatchStarted = null;
  const dirWatchGate = new Promise((r) => { dirWatchStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'dir', path: '/workspace-a/dir', isDir: true }] });
          }
          if (dir === '/workspace-a/dir') {
            if (holdDirWatch) {
              holdDirWatch = false;
              dirWatchStarted();
              return new Promise((resolve) => {
                releaseDirWatch = () => resolve(Response.json({
                  items: [{ name: 'NEW.md', path: '/workspace-a/dir/NEW.md', isDir: false }],
                }));
              });
            }
            return Response.json({
              items: [{
                name: rev1 === 1 ? 'OLD.md' : 'NEW.md',
                path: `/workspace-a/dir/${rev1 === 1 ? 'OLD.md' : 'NEW.md'}`,
                isDir: false,
              }],
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll1(); // rev=1
    const dirRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/dir');
    dirRow().click(); // expand & cache OLD.md
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /OLD\.md/);

    rev1 = 2;
    holdDirWatch = true;
    const watchPoll = poll1();
    await dirWatchGate;

    // Collapse and re-expand cached dir while watch reload is holding its response
    dirRow().click();
    dirRow().click();
    releaseDirWatch();
    await watchPoll;

    assert.equal(st.watchTreeDirty, true, 'Superseded cached dir must remain dirty for retry');
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/dir'));

    await poll1(); // unchanged rev=2 recovery
    assert.equal(st.watchTreeDirty, false);
    assert.deepEqual(st.pendingTreeDirs, []);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /OLD\.md/);
  });

  // 2. P2-2: pending-only retry for dir A must not strand unrelated direct expansion of dir B
  let poll2;
  let failA = true;
  let releaseB = null;
  let bStarted = null;
  const bGate = new Promise((r) => { bStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll2 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({
              items: [
                { name: 'A', path: '/workspace-a/A', isDir: true },
                { name: 'B', path: '/workspace-a/B', isDir: true },
              ],
            });
          }
          if (dir === '/workspace-a/A') {
            if (failA) return new Response('err', { status: 503 });
            return Response.json({ items: [{ name: 'a-child.md', path: '/workspace-a/A/a-child.md', isDir: false }] });
          }
          if (dir === '/workspace-a/B') {
            bStarted();
            return new Promise((resolve) => {
              releaseB = () => resolve(Response.json({
                items: [{ name: 'b-child.md', path: '/workspace-a/B/b-child.md', isDir: false }],
              }));
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: 1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll2(); // baseline rev=1
    const rowFor = (name) => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === `/workspace-a/${name}`);

    rowFor('A').click(); // 503 -> queues A
    await delay(15);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/A'));

    rowFor('B').click(); // held
    await bGate;

    failA = false;
    await poll2(); // pending-only retry for A succeeds
    assert.equal(st.dirCache.get('/workspace-a/A')?.[0]?.name, 'a-child.md');

    releaseB();
    await delay(15);
    assert.equal(st.dirCache.get('/workspace-a/B')?.[0]?.name, 'b-child.md');
    assert.match(document.getElementById('treeContainer').textContent, /b-child\.md/);
  });

  // 3. P2-3: batch completion must preserve newly registered 503 retry for dir B outside the batch
  let poll3;
  let rev3 = 1;
  let holdRev2Root = false;
  let releaseRev2Root = null;
  let rev2RootStarted = null;
  const rev2RootGate = new Promise((r) => { rev2RootStarted = r; });
  let failB3 = true;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll3 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            if (holdRev2Root) {
              holdRev2Root = false;
              rev2RootStarted();
              return new Promise((resolve) => {
                releaseRev2Root = () => resolve(Response.json({
                  items: [{ name: 'B', path: '/workspace-a/B', isDir: true }],
                }));
              });
            }
            return Response.json({ items: [{ name: 'B', path: '/workspace-a/B', isDir: true }] });
          }
          if (dir === '/workspace-a/B') {
            if (failB3) return new Response('err', { status: 503 });
            return Response.json({ items: [{ name: 'b-ok.md', path: '/workspace-a/B/b-ok.md', isDir: false }] });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev3 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll3(); // baseline rev=1 (B collapsed)
    const bRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/B');

    rev3 = 2;
    holdRev2Root = true;
    const batchPoll = poll3();
    await rev2RootGate;

    // Expand collapsed B -> 503 -> enters pendingTreeDirs while root batch is in flight
    bRow().click();
    await delay(15);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));

    releaseRev2Root();
    await batchPoll;
    assert.equal(st.watchTreeDirty, true, 'Batch completion must preserve outside-batch pending dir B');
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));

    failB3 = false;
    await poll3(); // unchanged rev=2 recovery
    assert.equal(st.watchTreeDirty, false);
    assert.deepEqual(st.pendingTreeDirs, []);
    assert.match(document.getElementById('treeContainer').textContent, /b-ok\.md/);
  });
});

test('S5 (Round 11 P2-1..P2-4): outside-batch cached re-expand, repeated 503 retry, search-render retry preservation, and non-blocking bounded image stats', async (t) => {
  // 1. P2-1: re-expanding a cached dir B that was collapsed when watch reload started must queue B for refresh
  let poll1;
  let rev1 = 1;
  let holdRev2Root = false;
  let releaseRev2Root = null;
  let rev2RootStarted = null;
  const rev2RootGate = new Promise((r) => { rev2RootStarted = r; });
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            if (holdRev2Root) {
              holdRev2Root = false;
              rev2RootStarted();
              return new Promise((resolve) => {
                releaseRev2Root = () => resolve(Response.json({
                  items: [{ name: 'B', path: '/workspace-a/B', isDir: true }],
                }));
              });
            }
            return Response.json({ items: [{ name: 'B', path: '/workspace-a/B', isDir: true }] });
          }
          if (dir === '/workspace-a/B') {
            return Response.json({
              items: [{
                name: rev1 === 1 ? 'OLD.md' : 'NEW.md',
                path: `/workspace-a/B/${rev1 === 1 ? 'OLD.md' : 'NEW.md'}`,
                isDir: false,
              }],
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll1(); // baseline rev=1
    const bRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/B');
    bRow().click(); // expand & cache OLD.md
    await delay(15);
    bRow().click(); // collapse B

    rev1 = 2;
    holdRev2Root = true;
    const watchPoll = poll1();
    await rev2RootGate;

    // Re-expand cached B while root reload is in flight
    bRow().click();
    assert.match(document.getElementById('treeContainer').textContent, /OLD\.md/);

    releaseRev2Root();
    await watchPoll;
    assert.equal(st.watchTreeDirty, true);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));

    await poll1(); // unchanged rev=2 refreshes B
    assert.equal(st.watchTreeDirty, false);
    assert.deepEqual(st.pendingTreeDirs, []);
    assert.match(document.getElementById('treeContainer').textContent, /NEW\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /OLD\.md/);
  });

  // 2. P2-2: repeated HTTP 503 on pending dir B keeps B in expandedDirs and retryable (while 404 prunes)
  let poll2;
  let rev2 = 1;
  let bStatus = 503;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll2 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'B', path: '/workspace-a/B', isDir: true }] });
          }
          if (dir === '/workspace-a/B') {
            if (bStatus !== 200) return new Response('err', { status: bStatus });
            return Response.json({ items: [{ name: 'b-ok.md', path: '/workspace-a/B/b-ok.md', isDir: false }] });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev2 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll2(); // baseline rev=1
    const bRow = () => [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/B');
    bRow().click(); // first 503
    await delay(15);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));

    await poll2(); // second 503 must NOT drop B
    assert.equal(st.expandedDirs.has('/workspace-a/B'), true);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));
    assert.equal(st.watchTreeDirty, true);

    bStatus = 200;
    await poll2(); // recovers on third attempt
    assert.equal(st.watchTreeDirty, false);
    assert.deepEqual(st.pendingTreeDirs, []);
    assert.match(document.getElementById('treeContainer').textContent, /b-ok\.md/);

    // HTTP 404 on B during watch reload prunes B from expandedDirs
    bStatus = 404;
    rev2 = 2;
    await poll2();
    assert.equal(st.expandedDirs.has('/workspace-a/B'), false, 'HTTP 404 must prune deleted dir from expandedDirs');
    assert.deepEqual(st.pendingTreeDirs, []);
    assert.equal(st.watchTreeDirty, false);
  });

  // 3. P2-3: search renderTree() in progress must not clobber a 503 retry registered during the search
  let poll3;
  let rev3 = 1;
  let holdSearch3 = false;
  let releaseSearch3 = null;
  let search3Started = null;
  const search3Gate = new Promise((r) => { search3Started = r; });
  let failB3 = true;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll3 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            return Response.json({ items: [{ name: 'B', path: '/workspace-a/B', isDir: true }] });
          }
          if (dir === '/workspace-a/B') {
            if (failB3) return new Response('err', { status: 503 });
            return Response.json({ items: [{ name: 'b-after-search.md', path: '/workspace-a/B/b-after-search.md', isDir: false }] });
          }
        }
        if (req.pathname === '/api/workspace/search') {
          if (holdSearch3) {
            holdSearch3 = false;
            search3Started();
            return new Promise((resolve) => {
              releaseSearch3 = () => resolve(Response.json({ items: [] }));
            });
          }
          return Response.json({ items: [] });
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev3 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ window, document, bridge }) => {
    const st = bridge.getState();
    await poll3(); // baseline rev=1
    const sInput = document.getElementById('treeSearchInput');
    sInput.value = 'q';
    sInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await delay(210);

    rev3 = 2;
    holdSearch3 = true;
    const watchPoll = poll3();
    await search3Gate;

    // Clear search while search response is still pending, then click connected B row -> HTTP 503
    document.getElementById('treeSearchClearBtn').click();
    await delay(10);
    const bEl = [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/B');
    assert.ok(bEl && bEl.isConnected, 'B row must be connected before clicking');
    bEl.click();
    await delay(15);

    releaseSearch3();
    await watchPoll;
    assert.equal(st.watchTreeDirty, true, 'Watch reload must not clobber retry queued during async search render');
    assert.ok(st.pendingTreeDirs.includes('/workspace-a/B'));

    failB3 = false;
    await poll3();
    assert.equal(st.watchTreeDirty, false);
    assert.match(document.getElementById('treeContainer').textContent, /b-after-search\.md/);
  });

  // 4. P2-4: 6 stalled image stats share one bounded deadline and do not block overlapping watch polls
  let poll4;
  let watchCalls = 0;
  let statCalls4 = 0;
  let stallStat4 = false;
  let rev4 = 1;
  let overflowSent = false;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      let nextBlobId = 0;
      Object.assign(window, { TextEncoder, TextDecoder, Blob });
      window.URL.createObjectURL = () => `blob:http://127.0.0.1/${++nextBlobId}`;
      window.URL.revokeObjectURL = () => {};
      window.WS_STAT_TIMEOUT_MS = 40;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll4 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/file/raw') {
          const p = req.searchParams.get('path') || '';
          if (p.endsWith('.md')) {
            return new Response([1, 2, 3, 4, 5, 6].map((n) => `![${n}](i${n}.png)`).join('\n'), {
              headers: { 'X-File-Version': 'md1', 'X-File-Mtime': '100' },
            });
          }
          return pngResponse(PNG_A, 'v1');
        }
        if (req.pathname === '/api/file/stat') {
          if (stallStat4) {
            statCalls4 += 1;
            return new Promise(() => {}); // stalled
          }
          return baseFetch(url, opts);
        }
        if (req.pathname === '/api/workspace/watch-state') {
          watchCalls += 1;
          const sendOverflow = rev4 > 1 && !overflowSent;
          if (sendOverflow) overflowSent = true;
          return Response.json({ success: true, root: '/workspace-a', rev: rev4, overflow: sendOverflow });
        }
        return baseFetch(url, opts);
      };
      window.eval(readVendor('marked/lib/marked.umd.js'));
      window.eval(readVendor('dompurify/dist/purify.min.js'));
      for (const script of ['i18n/en-previewers.js', 'previewers/markdown-image-utils.js', 'previewers/markdown-local-images.js', 'previewers/text-viewer.js']) {
        window.eval(readPublic(script));
      }
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: '/workspace-a/imgs.md', name: 'imgs.md', category: 'markdown', ext: '.md' });
    await delay(25);
    await poll4(); // baseline rev=1
    watchCalls = 0;
    stallStat4 = true;

    rev4 = 2;
    const t0 = Date.now();
    const overflowPoll = poll4();
    await delay(10);

    // Overlapping polls while 6 image stats are stalled must NOT be blocked
    await poll4();
    await poll4();
    await poll4();
    assert.ok(watchCalls >= 4, `Expected >=4 watch calls without blocking, got ${watchCalls}`);

    await overflowPoll;
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 200, `6 stalled stats should share ~40ms deadline, took ${elapsed}ms`);
    assert.equal(statCalls4, 4);
    bridge.getActiveController()?.destroy?.();
  });
});

test('S5 (Round 12 P2-1..P2-3): overlapping stat coalescing, O(N) timeout cleanup, and cached-root 503 non-starvation', async (t) => {
  // 1. P2-1: two overlapping overflow notifications stay <= 4 concurrent stats with 0 duplicate simultaneous stats
  let poll1;
  let rev1 = 1;
  let stallStat1 = false;
  let statCount1 = 0;
  let c1RawCount = 0;
  const activeStatPaths = new Map();
  let concurrentStats = 0;
  let maxConcurrentStats = 0;
  let duplicateSimultaneous = 0;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      let nextBlobId = 0;
      Object.assign(window, { TextEncoder, TextDecoder, Blob });
      window.URL.createObjectURL = () => `blob:http://127.0.0.1/${++nextBlobId}`;
      window.URL.revokeObjectURL = () => {};
      window.WS_STAT_TIMEOUT_MS = 25;
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll1 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/file/raw') {
          const p = req.searchParams.get('path') || '';
          if (p.endsWith('.md')) {
            return new Response([1, 2, 3, 4, 5, 6].map((n) => `![${n}](c${n}.png)`).join('\n'), {
              headers: { 'X-File-Version': 'md1', 'X-File-Mtime': '100' },
            });
          }
          if (p.includes('c1.png')) c1RawCount += 1;
          return pngResponse(rev1 >= 3 ? PNG_B : PNG_A, 'v' + rev1);
        }
        if (req.pathname === '/api/file/stat') {
          if (stallStat1) {
            statCount1 += 1;
            const p = req.searchParams.get('path') || '';
            const count = (activeStatPaths.get(p) || 0) + 1;
            if (count > 1) duplicateSimultaneous += 1;
            activeStatPaths.set(p, count);
            concurrentStats += 1;
            maxConcurrentStats = Math.max(maxConcurrentStats, concurrentStats);
            const cleanup = () => {
              const cur = (activeStatPaths.get(p) || 1) - 1;
              if (cur <= 0) activeStatPaths.delete(p);
              else activeStatPaths.set(p, cur);
              concurrentStats -= 1;
            };
            if (statCount1 <= 4) {
              return new Promise((_, reject) => {
                if (opts.signal) {
                  opts.signal.addEventListener('abort', () => {
                    cleanup();
                    reject(new Error('Aborted'));
                  }, { once: true });
                }
              });
            }
            cleanup();
            return Response.json({ exists: true, isFile: true, version: rev1 >= 3 && p.includes('c1.png') ? 'v3' : 'v1' });
          }
          return baseFetch(url, opts);
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev1, overflow: rev1 > 1 });
        }
        return baseFetch(url, opts);
      };
      window.eval(readVendor('marked/lib/marked.umd.js'));
      window.eval(readVendor('dompurify/dist/purify.min.js'));
      for (const script of ['i18n/en-previewers.js', 'previewers/markdown-image-utils.js', 'previewers/markdown-local-images.js', 'previewers/text-viewer.js']) {
        window.eval(readPublic(script));
      }
    },
  }, async ({ bridge }) => {
    await bridge.openFile({ path: '/workspace-a/coal.md', name: 'coal.md', category: 'markdown', ext: '.md' });
    await delay(25);
    await poll1(); // baseline rev=1
    stallStat1 = true;

    rev1 = 2;
    const p1 = poll1();
    await delay(10);
    rev1 = 3;
    const p2 = poll1();
    await Promise.all([p1, p2]);
    await delay(25);

    assert.ok(maxConcurrentStats <= 4, `Expected maxConcurrentStats <= 4 across overlapping overflows, got ${maxConcurrentStats}`);
    assert.equal(duplicateSimultaneous, 0, 'Overlapping overflows must not stat the same path simultaneously');
    assert.ok(statCount1 >= 8, `Queued second overflow must execute, got statCount=${statCount1}`);
    assert.ok(c1RawCount >= 2, `c1.png must refresh via queued second overflow, got c1RawCount=${c1RawCount}`);
    bridge.getActiveController()?.destroy?.();
  });

  // 2. P2-2 + Round 14 P2-3 & Nit-2: 200 mounted images timing out + retry exhaustion finish in O(N) with all 200 refetched and O(1) document.images scans
  const md200 = Array.from({ length: 200 }, (_, i) => `![i${i}](img${i}.png)`).join('\n');
  let raw200Count = 0;
  let initial200Done = false;
  const refetchedPaths200 = new Set();
  const env200 = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('many.md')) return Promise.resolve(new Response(md200));
      if (u.includes('/api/file/stat')) return hangUntilAbort(opts);
      raw200Count += 1;
      if (initial200Done) {
        const p = new URL(u, 'http://127.0.0.1').searchParams.get('path') || u;
        refetchedPaths200.add(p);
      }
      return Promise.resolve(pngResponse(PNG_A, initial200Done ? 'v2' : 'v1'));
    },
  });
  let docImagesReads = 0;
  const origDocImagesDesc = Object.getOwnPropertyDescriptor(env200.window.Document.prototype, 'images');
  Object.defineProperty(env200.window.document, 'images', {
    configurable: true,
    get() {
      docImagesReads += 1;
      return origDocImagesDesc.get.call(this);
    },
  });
  env200.window.WS_STAT_TIMEOUT_MS = 20;
  env200.window.WS_STAT_RETRY_MS = 10;
  const ctrl200 = await env200.window.WSModules.renderTextOrImagePreview({
    file: { name: 'many.md', ext: '.md', path: 'C:/ws/many.md', category: 'markdown', mtimeMs: 1 },
    stageEl: env200.window.document.getElementById('stage'),
    toolbarEl: env200.window.document.getElementById('toolbar'),
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(60);
  assert.equal(env200.window.document.querySelectorAll('#stage img').length, 200, 'All 200 images must be mounted');
  initial200Done = true;
  const tStart200 = Date.now();
  await ctrl200.onWorkspaceFilesChanged({ overflow: true });
  const firstTimeoutMs = Date.now() - tStart200;
  assert.ok(firstTimeoutMs < 250, `200 timed-out images should finish first pass in O(N) < 250ms, took ${firstTimeoutMs}ms`);
  await delay(180); // allow 3 retries + exhaustion invalidation + 200 re-fetches
  const totalElapsed200 = Date.now() - tStart200;
  assert.ok(totalElapsed200 < 4000, `200 images timeout + exhaustion should finish cleanly, took ${totalElapsed200}ms`);
  assert.equal(refetchedPaths200.size, 200, `All 200 distinct paths must refetch after exhaustion, got ${refetchedPaths200.size}`);
  assert.ok(docImagesReads <= 5, `Bulk recovery must avoid quadratic document.images scans, got ${docImagesReads} reads`);
  assert.equal(env200.blobs.size, 200, `Old 200 blob URLs must be revoked after recovery, got ${env200.blobs.size} live blobs`);
  ctrl200.destroy();

  // 3. P2-3: cached root returning HTTP 503 does not starve healthy expanded child B
  let poll3;
  let rev3 = 1;
  let root503 = false;
  await withStudioHarness({
    initialUris: ['file:///workspace-a'],
    beforeApp(window) {
      const interval = window.setInterval.bind(window);
      window.setInterval = (fn, ms) => {
        if (fn.name === 'pollWatchState') { poll3 = fn; return 0; }
        return interval(fn, ms);
      };
      const baseFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const req = new URL(url, window.location.origin);
        if (req.pathname === '/api/workspace/tree') {
          const dir = req.searchParams.get('dir');
          if (dir === '/workspace-a') {
            if (root503) return new Response('err', { status: 503 });
            return Response.json({ items: [{ name: 'B', path: '/workspace-a/B', isDir: true }] });
          }
          if (dir === '/workspace-a/B') {
            return Response.json({
              items: [{
                name: rev3 === 1 ? 'old.md' : 'new.md',
                path: `/workspace-a/B/${rev3 === 1 ? 'old.md' : 'new.md'}`,
                isDir: false,
              }],
            });
          }
        }
        if (req.pathname === '/api/workspace/watch-state') {
          return Response.json({ success: true, root: '/workspace-a', rev: rev3 });
        }
        return baseFetch(url, opts);
      };
    },
  }, async ({ document, bridge }) => {
    const st = bridge.getState();
    await poll3(); // baseline rev=1
    const bRow = [...document.querySelectorAll('#treeContainer .ws-tree-row')].find((r) => r.dataset.path === '/workspace-a/B');
    bRow.click();
    await delay(15);
    assert.match(document.getElementById('treeContainer').textContent, /old\.md/);

    rev3 = 2;
    root503 = true;
    await poll3(); // root returns 503, but child B must still update to new.md
    assert.match(document.getElementById('treeContainer').textContent, /new\.md/);
    assert.doesNotMatch(document.getElementById('treeContainer').textContent, /old\.md/);
    assert.ok(st.pendingTreeDirs.includes('/workspace-a'));
    assert.equal(st.watchTreeDirty, true);

    root503 = false;
    await poll3(); // root recovers on unchanged rev=2
    assert.equal(st.watchTreeDirty, false);
    assert.deepEqual(st.pendingTreeDirs, []);
  });
});

test('S5 (Round 13 P2-1..P2-4): queued overflow snapshot safety, atomic queue handoff, and abort-ignoring stat cap', async (t) => {
  // 1. P2-1 + Round 14 Nit-1: queued overflow must NOT cancel a newer in-flight manual Refresh Images
  for (const unmountMidway of [true, false]) {
    let rawCalls = 0;
    let manualAborted = false;
    let statCountP1 = 0;
    let releaseStat1 = null;
    let stat1Started = null;
    let releaseManualRaw = null;
    let manualRawStarted = null;
    const stat1Gate = new Promise((r) => { stat1Started = r; });
    const manualRawGate = new Promise((r) => { manualRawStarted = r; });
    const env = setupDom(t, {
      fetchImpl: (url, opts = {}) => {
        const u = String(url);
        if (u.includes('doc.md')) return Promise.resolve(new Response('![A](a.png)'));
        if (u.includes('/api/file/stat')) {
          statCountP1 += 1;
          if (statCountP1 === 1) {
            stat1Started();
            return new Promise((resolve) => {
              releaseStat1 = () => resolve(Response.json({ exists: true, isFile: true, version: 'va1' }));
            });
          }
          return Promise.resolve(Response.json({ exists: true, isFile: true, version: 'va2' }));
        }
        rawCalls += 1;
        if (rawCalls === 2) {
          if (opts.signal) {
            opts.signal.addEventListener('abort', () => { manualAborted = true; }, { once: true });
          }
          manualRawStarted();
          return new Promise((resolve) => {
            releaseManualRaw = () => resolve(pngResponse(PNG_B, 'va2'));
          });
        }
        return Promise.resolve(pngResponse(PNG_A, 'va' + rawCalls));
      },
    });
    const stage = env.window.document.getElementById('stage');
    const toolbar = env.window.document.getElementById('toolbar');
    const ctrl = await env.window.WSModules.renderTextOrImagePreview({
      file: { name: 'doc.md', ext: '.md', path: 'C:/ws/doc.md', category: 'markdown', mtimeMs: 1 },
      stageEl: stage,
      toolbarEl: toolbar,
      getWorkspaceRoots: () => ['C:/ws'],
      getWorkspaceGen: () => 1,
      prevState: { mdMode: 'split', autoSave: false },
      onSaveFile: async () => ({ success: true }),
    });
    await delay(20);
    assert.equal(rawCalls, 1);

    const ov1 = ctrl.onWorkspaceFilesChanged({ overflow: true });
    await stat1Gate;
    const ov2 = ctrl.onWorkspaceFilesChanged({ overflow: true }); // queued BEFORE manual refresh

    toolbar.querySelector('[data-action="refresh-local-images"]').click();
    await manualRawGate;
    assert.equal(rawCalls, 2);

    if (unmountMidway) {
      [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Source').click();
      releaseStat1();
      await Promise.all([ov1, ov2]);
      assert.equal(manualAborted, false, 'unmount=true: queued overflow + unmount must not abort manual refresh');
      releaseManualRaw();
      await delay(20);
      [...toolbar.querySelectorAll('button')].find((b) => b.textContent === 'Split View').click();
      await delay(20);
    } else {
      releaseStat1();
      await Promise.all([ov1, ov2]);
      assert.equal(manualAborted, false, 'unmount=false: queued overflow must not abort mid-flight manual refresh');
      releaseManualRaw();
      await delay(20);
    }
    assert.equal(manualAborted, false, `unmount=${unmountMidway}: queued overflow must not abort newer manual refresh`);
    assert.equal(rawCalls, 2, `unmount=${unmountMidway}: must not trigger unnecessary 3rd raw fetch`);
    ctrl.destroy();
  }

  // 2. P2-2: 2-microtask interleaving must never drop a second overflow during queue completion
  let rawCount2 = 0;
  let releaseOldRaw2 = null;
  let oldRawAborted = false;
  const env2 = setupDom(t, {
    fetchImpl: (url, opts = {}) => {
      const u = String(url);
      if (u.includes('doc2.md')) return Promise.resolve(new Response('![A](a.png)'));
      if (u.includes('/api/file/stat')) {
        return Promise.resolve(Response.json({ exists: true, isFile: true, version: 'va-new' }));
      }
      rawCount2 += 1;
      if (rawCount2 === 2) {
        if (opts.signal) opts.signal.addEventListener('abort', () => { oldRawAborted = true; }, { once: true });
        return new Promise((resolve) => {
          releaseOldRaw2 = () => resolve(pngResponse(PNG_A, 'va-old'));
        });
      }
      return Promise.resolve(pngResponse(rawCount2 === 1 ? PNG_A : PNG_B, rawCount2 === 1 ? 'va1' : 'va-new'));
    },
  });
  const stage2 = env2.window.document.getElementById('stage');
  const toolbar2 = env2.window.document.getElementById('toolbar');
  const ctrl2 = await env2.window.WSModules.renderTextOrImagePreview({
    file: { name: 'doc2.md', ext: '.md', path: 'C:/ws/doc2.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage2,
    toolbarEl: toolbar2,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(20);
  const first2 = ctrl2.onWorkspaceFilesChanged({ changedPaths: ['C:/ws/a.png'], overflow: true });
  await Promise.resolve();
  await Promise.resolve();
  const second2 = ctrl2.onWorkspaceFilesChanged({ overflow: true });
  await Promise.all([first2, second2]);
  if (releaseOldRaw2) releaseOldRaw2();
  await delay(20);
  assert.equal(rawCount2, 3);
  assert.equal(oldRawAborted, true);
  ctrl2.destroy();

  // 3. P2-3 + Round 14 P2-2: abort-ignoring stat transport stays <= 4 unsettled stats with 0 simultaneous duplicates across 1, 2, 3, and 6 images
  for (const imgCount of [1, 2, 3, 6]) {
    let concurrentUnsettled = 0;
    let maxUnsettled = 0;
    let dupUnsettled = 0;
    const activeUnsettled = new Map();
    const md = Array.from({ length: imgCount }, (_, i) => `![${i + 1}](s${i + 1}.png)`).join('\n');
    const env3 = setupDom(t, {
      fetchImpl: (url) => {
        const u = String(url);
        if (u.includes('count.md')) return Promise.resolve(new Response(md));
        if (u.includes('/api/file/stat')) {
          const p = new URL(u, 'http://127.0.0.1').searchParams.get('path') || '';
          const c = (activeUnsettled.get(p) || 0) + 1;
          if (c > 1) dupUnsettled += 1;
          activeUnsettled.set(p, c);
          concurrentUnsettled += 1;
          maxUnsettled = Math.max(maxUnsettled, concurrentUnsettled);
          // Deliberately ignore AbortSignal and settle after 80ms
          return delay(80).then(() => {
            const cur = (activeUnsettled.get(p) || 1) - 1;
            if (cur <= 0) activeUnsettled.delete(p);
            else activeUnsettled.set(p, cur);
            concurrentUnsettled -= 1;
            return Response.json({ exists: true, isFile: true, version: 'v1' });
          });
        }
        return Promise.resolve(pngResponse(PNG_A, 'v1'));
      },
    });
    env3.window.WS_STAT_TIMEOUT_MS = 25;
    env3.window.WS_STAT_RETRY_MS = 5000;
    const ctrl3 = await env3.window.WSModules.renderTextOrImagePreview({
      file: { name: 'count.md', ext: '.md', path: 'C:/ws/count.md', category: 'markdown', mtimeMs: 1 },
      stageEl: env3.window.document.getElementById('stage'),
      toolbarEl: env3.window.document.getElementById('toolbar'),
      getWorkspaceRoots: () => ['C:/ws'],
      getWorkspaceGen: () => 1,
      prevState: { mdMode: 'split', autoSave: false },
      onSaveFile: async () => ({ success: true }),
    });
    await delay(25);
    const o1 = ctrl3.onWorkspaceFilesChanged({ overflow: true });
    await delay(10);
    const o2 = ctrl3.onWorkspaceFilesChanged({ overflow: true });
    await Promise.all([o1, o2]);
    await delay(100);
    assert.ok(maxUnsettled <= 4, `imgCount=${imgCount}: abort-ignoring stats must respect <=4 unsettled cap, got ${maxUnsettled}`);
    assert.equal(dupUnsettled, 0, `imgCount=${imgCount}: abort-ignoring stats must not duplicate unsettled path`);
    ctrl3.destroy();
  }
});

test('S5 (Round 14 P2-1): queued overflow does not invalidate a completed manual Refresh Images', async (t) => {
  const md5 = [1, 2, 3, 4, 5].map((n) => `![${n}](i${n}.png)`).join('\n');
  let rawCalls = 0;
  let statCalls = 0;
  let releaseOv1Stat = null;
  let ov1Started = null;
  const ov1Gate = new Promise((r) => { ov1Started = r; });
  const ov2Holders = [];
  let ov2FourStarted = null;
  const ov2FourGate = new Promise((r) => { ov2FourStarted = r; });
  const env = setupDom(t, {
    fetchImpl: (url) => {
      const u = String(url);
      if (u.includes('five.md')) return Promise.resolve(new Response(md5));
      if (u.includes('/api/file/stat')) {
        statCalls += 1;
        if (statCalls === 1) {
          ov1Started();
          return new Promise((resolve) => {
            releaseOv1Stat = () => resolve(Response.json({ exists: true, isFile: true, version: 'v1' }));
          });
        }
        if (statCalls <= 5) {
          return Promise.resolve(Response.json({ exists: true, isFile: true, version: 'v1' }));
        }
        if (statCalls <= 9) {
          return new Promise((resolve) => {
            ov2Holders.push(() => resolve(Response.json({ exists: true, isFile: true, version: 'v1' })));
            if (ov2Holders.length === 4) ov2FourStarted();
          });
        }
        // 5th stat of queued batch fails if ever reached
        return Promise.resolve(new Response('err', { status: 500 }));
      }
      rawCalls += 1;
      if (rawCalls <= 10) {
        return Promise.resolve(pngResponse(rawCalls <= 5 ? PNG_A : PNG_B, rawCalls <= 5 ? 'v1' : 'v2'));
      }
      return Promise.resolve(new Response('err', { status: 500 }));
    },
  });
  const stage = env.window.document.getElementById('stage');
  const toolbar = env.window.document.getElementById('toolbar');
  const ctrl = await env.window.WSModules.renderTextOrImagePreview({
    file: { name: 'five.md', ext: '.md', path: 'C:/ws/five.md', category: 'markdown', mtimeMs: 1 },
    stageEl: stage,
    toolbarEl: toolbar,
    getWorkspaceRoots: () => ['C:/ws'],
    getWorkspaceGen: () => 1,
    prevState: { mdMode: 'split', autoSave: false },
    onSaveFile: async () => ({ success: true }),
  });
  await delay(25);
  assert.equal(rawCalls, 5);
  assert.equal(stage.querySelectorAll('img').length, 5);

  const ov1 = ctrl.onWorkspaceFilesChanged({ overflow: true });
  await ov1Gate;
  const ov2 = ctrl.onWorkspaceFilesChanged({ overflow: true });
  releaseOv1Stat();
  await ov2FourGate;

  // Complete manual Refresh Images for all 5 images while ov2 holds 4 stats
  toolbar.querySelector('[data-action="refresh-local-images"]').click();
  await delay(30);
  assert.equal(rawCalls, 10, 'Manual refresh should hydrate all 5 images');
  assert.equal(stage.querySelectorAll('img').length, 5);

  // Release ov2's 4 held stats; the queued 5th entry must recognize the newer epoch/cache and skip
  for (const rel of ov2Holders) rel();
  await Promise.all([ov1, ov2]);
  await delay(20);
  assert.equal(rawCalls, 10, 'Queued overflow must not issue an 11th raw fetch after completed manual refresh');
  assert.equal(stage.querySelectorAll('img').length, 5, 'All 5 refreshed images must remain hydrated');
  ctrl.destroy();
});
