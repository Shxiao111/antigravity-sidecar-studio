import assert from 'node:assert/strict';
import test from 'node:test';
import { withStudioHarness } from './studio-harness.mjs';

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
