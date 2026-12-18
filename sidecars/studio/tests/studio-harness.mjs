import { readFileSync } from 'node:fs';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const publicDir = new URL('../public/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');

export async function withStudioHarness(options, verify) {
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
      if (path === '/api/workspace/watch-state') return reply({ success: true, root: parsed.searchParams.get('root') || 'C:/ws', rev: 1 });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const iconScripts = Array.from(document.head.querySelectorAll('script[src^="/icons"]'), (s) =>
      s.getAttribute('src').slice(1)
    );
    for (const name of ['i18n.js', 'shared.js', ...iconScripts, 'compact-chrome.js', 'tab-sessions-ui.js']) {
      evaluate(readPublic(name), name);
    }
    options.beforeApp?.(window);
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
