import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const publicDir = new URL('../public/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');

async function withStudioHarness(options, verify) {
  const {
    deepLink = '',
    initialUris = ['file:///workspace-a'],
    rootsByUri = {
      'file:///workspace-a': [{ path: '/workspace-a', name: 'workspace-a' }],
      'file:///workspace-b': [{ path: '/workspace-b', name: 'workspace-b' }],
    },
    treeByRoot = {},
    producedDocs = [],
    persistedTabsByWorkspace = {},
    deferFirstTabsGet = false,
    dirtyController = false,
  } = options;

  const dom = new JSDOM(readPublic('index.html'), {
    url: `http://127.0.0.1/${deepLink ? `?file=${encodeURIComponent(deepLink)}` : ''}`,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const { document } = window;
    const evaluate = (code, filename) => runInContext(code, context, { filename });
    const get = (id) => document.getElementById(id);

    let workspaceChangeCb = null;
    let currentWsKey = '';
    let workspaceGen = 0;
    let currentProduced = producedDocs.map((d) => ({ ...d }));
    const savedTabPosts = [];
    const previewOpens = [];
    let isDirty = dirtyController;

    let releaseFirstTabsGet = null;
    let firstTabsGetPending = deferFirstTabsGet;
    const firstTabsGetPromise = deferFirstTabsGet
      ? new Promise((resolve) => {
          releaseFirstTabsGet = resolve;
        })
      : Promise.resolve();

    const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

    window.innerWidth = 1024;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.ResizeObserver = class { observe() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.sidecar = {
      getWorkspaceUris: async () => initialUris,
      onWorkspaceChange: (cb) => {
        workspaceChangeCb = cb;
      },
    };
    window.WSModules = {
      createTrajectoryController: () => ({ setVisible() {}, destroy() {} }),
      renderTextOrImagePreview: async ({ file }) => {
        previewOpens.push(file.path);
        return {
          isDirty: () => isDirty,
          destroy() {},
        };
      },
    };

    window.fetch = async (url, opts = {}) => {
      const parsed = new URL(url, window.location.origin);
      const path = parsed.pathname;
      const method = (opts.method || 'GET').toUpperCase();

      if (path === '/api/health') return reply({ success: true, vendorReady: false, generation: workspaceGen });
      if (path === '/api/update/status') return reply({ success: true, autoCheck: false });
      if (path === '/api/ui/prefs') return reply({ success: true, prefs: {} });
      if (path === '/api/workspace/register') {
        const body = JSON.parse(opts.body || '{}');
        const uris = body.workspaceUris || [];
        const roots = uris.flatMap((u) => rootsByUri[u] || []);
        currentWsKey = roots.map((r) => r.path).sort().join('\n');
        workspaceGen += 1;
        return reply({ success: true, roots, generation: workspaceGen, applied: true });
      }
      if (path === '/api/workspace/tree') {
        const root = parsed.searchParams.get('root') || '';
        return reply({ success: true, items: treeByRoot[root] || [] });
      }
      if (path === '/api/workspace/tabs' && method === 'GET') {
        if (firstTabsGetPending) {
          firstTabsGetPending = false;
          await firstTabsGetPromise;
        }
        const entry = persistedTabsByWorkspace[currentWsKey] || { tabs: [], activePath: '', found: false };
        return reply({
          success: true,
          workspaceKey: currentWsKey,
          tabs: (entry.tabs || []).map((t) => ({ ...t })),
          activePath: entry.activePath || '',
          found: Boolean(entry.found),
        });
      }
      if (path === '/api/workspace/tabs' && method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        savedTabPosts.push({ workspaceKey: currentWsKey, ...body });
        persistedTabsByWorkspace[currentWsKey] = {
          tabs: (body.tabs || []).map((p) => {
            const name = p.split('/').pop();
            return { path: p, name, relPath: name, ext: '.md', category: 'markdown', isDoc: true };
          }),
          activePath: body.activePath || '',
          found: true,
        };
        return reply({ success: true, saved: true, workspaceKey: currentWsKey, ...body });
      }
      if (path === '/api/doc/produced') {
        return reply({ success: true, conversationId: 'conv-1', docs: currentProduced.map((d) => ({ ...d })) });
      }
      if (path === '/api/file/stat') {
        const p = parsed.searchParams.get('path') || '';
        return reply({ success: true, exists: true, path: p, name: p.split('/').pop(), category: 'markdown', mtimeMs: 100, size: 12, version: 'v1', accessScope: 'workspace' });
      }
      if (path === '/api/file/read') {
        return reply({ success: true, content: '# Hello', mtimeMs: 100, size: 7, version: 'v1', accessScope: 'workspace' });
      }
      if (path === '/api/workspace/watch-state') return reply({ success: true, rev: 1 });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const iconScripts = Array.from(document.head.querySelectorAll('script[src^="/icons"]'), (s) =>
      s.getAttribute('src').slice(1)
    );
    for (const name of ['i18n.js', 'shared.js', ...iconScripts, 'compact-chrome.js', 'tab-sessions-ui.js']) {
      evaluate(readPublic(name), name);
    }
    evaluate(readPublic('app.js'), 'app.js');

    const flush = async (ms = 20) => {
      await delay(ms);
      await setImmediate();
    };
    await flush(30);

    await verify({
      window,
      document,
      get,
      bridge: window.WSStudioBridge,
      savedTabPosts,
      previewOpens,
      flush,
      setProducedDocs(next) {
        currentProduced = next.map((d) => ({ ...d }));
      },
      setDirty(next) {
        isDirty = Boolean(next);
      },
      releaseFirstTabsGet() {
        releaseFirstTabsGet?.();
      },
      async triggerWorkspaceChange(uris) {
        workspaceChangeCb?.(uris);
        await flush(30);
      },
      async triggerRefresh() {
        get('globalRefreshBtn').click();
        await flush(30);
      },
    });

    window.dispatchEvent(new window.Event('pagehide'));
  } finally {
    window.close();
  }
}

test('Issue #10 regression: produced docs never auto-fill tabs or auto-open, and closed tabs never resurrect on file edits', async () => {
  const doc1 = { path: '/workspace-a/spec.md', name: 'spec.md', relPath: 'spec.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 1000 };
  const doc2 = { path: '/workspace-a/app.js', name: 'app.js', relPath: 'app.js', ext: '.js', category: 'code', isDoc: false, mtimeMs: 1000 };

  await withStudioHarness(
    {
      treeByRoot: { '/workspace-a': [doc1, doc2] },
      producedDocs: [doc1, doc2],
    },
    async ({ get, bridge, setProducedDocs, triggerRefresh, savedTabPosts, flush }) => {
      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      assert.ok(get('previewStage').querySelector('#previewEmptyState'));
      assert.ok(get('welcomeRecentDocs').textContent.includes('spec.md'));
      assert.equal(get('producedDocsCountText').textContent, '2');
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), true);

      await bridge.openFile(doc1);
      await flush(30);
      assert.equal(bridge.getOpenTabs().length, 1);
      assert.equal(bridge.getState().activeFile.path, doc1.path);

      get('producedList').querySelector('.ws-tab-close').click();
      await flush(320);
      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      const lastPost = savedTabPosts[savedTabPosts.length - 1];
      assert.deepEqual(lastPost.tabs, []);
      assert.equal(lastPost.activePath, '');

      const doc3 = { path: '/workspace-a/report.md', name: 'report.md', relPath: 'report.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 5000 };
      setProducedDocs([{ ...doc1, mtimeMs: 4000 }, doc2, doc3]);
      await triggerRefresh();

      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      assert.equal(get('producedDocsCountText').textContent, '3');
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), false);

      get('producedDrawerBtn').click();
      await flush(20);
      assert.equal(get('producedDocsPopover').classList.contains('is-hidden'), false);
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), true);

      const docOnlyNames = Array.from(
        get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-name'),
        (el) => el.textContent
      );
      assert.deepEqual(docOnlyNames, ['spec.md', 'report.md']);

      get('producedFilterBtn').click();
      const allNames = Array.from(
        get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-name'),
        (el) => el.textContent
      );
      assert.deepEqual(allNames, ['spec.md', 'app.js', 'report.md']);

      get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-item')[2].click();
      await flush(30);
      assert.equal(get('producedDocsPopover').classList.contains('is-hidden'), true);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['report.md']
      );
      assert.equal(bridge.getState().activeFile.path, doc3.path);
    }
  );
});

test('Deep-link ?file= preserves restored workspace tabs and activates the deep-link target', async () => {
  const a = { path: '/workspace-a/a.md', name: 'a.md', relPath: 'a.md', ext: '.md', category: 'markdown', isDoc: true };
  const b = { path: '/workspace-a/b.md', name: 'b.md', relPath: 'b.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      deepLink: '/workspace-a/c.md',
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [a, b], activePath: a.path, found: true },
      },
    },
    async ({ bridge, previewOpens }) => {
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['a.md', 'b.md', 'c.md']
      );
      assert.equal(bridge.getState().activeFile.path, '/workspace-a/c.md');
      assert.deepEqual(previewOpens, ['/workspace-a/c.md']);
    }
  );
});

test('Hydration race protection: early manual open before GET /api/workspace/tabs resolves merges safely without clobbering', async () => {
  const savedA = { path: '/workspace-a/saved.md', name: 'saved.md', relPath: 'saved.md', ext: '.md', category: 'markdown', isDoc: true };
  const earlyB = { path: '/workspace-a/early.md', name: 'early.md', relPath: 'early.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      deferFirstTabsGet: true,
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [savedA], activePath: savedA.path, found: true },
      },
    },
    async ({ bridge, releaseFirstTabsGet, savedTabPosts, flush }) => {
      await bridge.openFile(earlyB);
      await flush(300);
      assert.equal(savedTabPosts.length, 0);

      releaseFirstTabsGet();
      await flush(320);

      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['saved.md', 'early.md']
      );
      assert.equal(bridge.getState().activeFile.path, earlyB.path);
      assert.equal(savedTabPosts.length, 1);
      assert.deepEqual(savedTabPosts[0].tabs, [savedA.path, earlyB.path]);
      assert.equal(savedTabPosts[0].activePath, earlyB.path);
    }
  );
});

test('Workspace switch loads target workspace tabs cleanly and protects unsaved dirty edits', async () => {
  const a1 = { path: '/workspace-a/a1.md', name: 'a1.md', relPath: 'a1.md', ext: '.md', category: 'markdown', isDoc: true };
  const b1 = { path: '/workspace-b/b1.md', name: 'b1.md', relPath: 'b1.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [a1], activePath: a1.path, found: true },
        '/workspace-b': { tabs: [b1], activePath: b1.path, found: true },
      },
    },
    async ({ bridge, triggerWorkspaceChange, setDirty }) => {
      assert.equal(bridge.getState().activeFile.path, a1.path);

      await triggerWorkspaceChange(['file:///workspace-b']);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['b1.md']
      );
      assert.equal(bridge.getState().activeFile.path, b1.path);

      setDirty(true);
      await triggerWorkspaceChange(['file:///workspace-a']);
      assert.equal(bridge.getState().activeFile.path, b1.path);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['b1.md', 'a1.md']
      );
    }
  );
});
