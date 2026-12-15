import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

import { getVendorManifest } from '../lib/static-registry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');

function loadPublicScript(win, relPath) {
  const code = readFileSync(join(PUBLIC_DIR, relPath), 'utf8');
  const script = win.document.createElement('script');
  script.textContent = code;
  win.document.head.appendChild(script);
}

function deferred() {
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

function flushMicrotasks(n = 24) {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => {});
  return p;
}

function installFakeTimers(win) {
  let nextId = 1;
  const timers = new Map();
  win.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };
  win.clearTimeout = (id) => {
    timers.delete(id);
  };
  win.requestAnimationFrame = (fn) => win.setTimeout(fn, 0);
  win.cancelAnimationFrame = (id) => win.clearTimeout(id);
  return {
    count: () => timers.size,
    flushAll: () => {
      const batch = Array.from(timers.entries());
      timers.clear();
      for (const [, t] of batch) t.fn();
    },
  };
}

test('PDF.js worker is not preloaded on main thread (avoids fake-worker fallback)', () => {
  const indexHtml = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, /<script\s+src="\/vendor\/pdfjs\/pdf\.min\.js"><\/script>/);
  assert.doesNotMatch(
    indexHtml,
    /<script\b[^>]*pdf\.worker\.min\.js[^>]*>/i,
    'Loading pdf.worker.min.js via <script> sets globalThis.pdfjsWorker and forces main-thread fake worker'
  );
  assert.match(indexHtml, /worker-src\s+'self'\s+blob:/);

  const { vendorFiles } = getVendorManifest(STUDIO_DIR);
  const routes = new Map(vendorFiles);
  assert.ok(routes.has('/vendor/pdfjs/pdf.worker.min.js'));

  const pdfWorkerSrc = readFileSync(routes.get('/vendor/pdfjs/pdf.worker.min.js'), 'utf8');
  const vmWithWorker = { self: null, globalThis: null };
  vmWithWorker.self = vmWithWorker;
  vmWithWorker.globalThis = vmWithWorker;
  runInNewContext(pdfWorkerSrc, vmWithWorker);
  assert.equal(typeof vmWithWorker.pdfjsWorker?.WorkerMessageHandler, 'function');

  const pdfViewerSrc = readFileSync(join(PUBLIC_DIR, 'previewers', 'pdf-viewer.js'), 'utf8');
  assert.match(pdfViewerSrc, /GlobalWorkerOptions\.workerSrc\s*=\s*'\/vendor\/pdfjs\/pdf\.worker\.min\.js'/);
});

test('pdf-viewer serializes page renders, avoids spurious ResizeObserver rebuilds, and resyncs fit/custom dimensions', async () => {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toolbar"></div><div id="stage"></div></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'dangerously',
  });
  let ctrl = null;
  try {
    const { window: win } = dom;
    const timers = installFakeTimers(win);
    let stageW = 800;
    let stageH = 600;
    const stageEl = win.document.getElementById('stage');
    const toolbarEl = win.document.getElementById('toolbar');
    Object.defineProperty(stageEl, 'clientWidth', { get: () => stageW, configurable: true });
    Object.defineProperty(stageEl, 'clientHeight', { get: () => stageH, configurable: true });
    win.HTMLCanvasElement.prototype.getContext = () => ({});
    win.HTMLElement.prototype.scrollIntoView = () => {};

    let inFlight = 0;
    let maxInFlight = 0;
    const startedPages = [];
    const pendingRenders = [];
    const ioInstances = [];
    const roInstances = [];

    win.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
        this.observed = [];
        ioInstances.push(this);
      }
      observe(el) { this.observed.push(el); }
      disconnect() { this.disconnected = true; }
      triggerAll() { this.cb(this.observed.map((target) => ({ isIntersecting: true, target }))); }
    };
    win.ResizeObserver = class {
      constructor(cb) { this.cb = cb; roInstances.push(this); }
      observe() { this.cb(); }
      disconnect() { this.disconnected = true; }
      trigger() { this.cb(); }
    };
    win.WSShared = {
      apiFetch: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }),
      createHttpError: async () => new Error('http'),
      escapeHtml: (s) => String(s),
    };
    win.pdfjsLib = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 3,
          getOutline: async () => null,
          getPage: async (pageNum) => ({
            getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
            render: () => {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              startedPages.push(pageNum);
              const d = deferred();
              const entry = {
                pageNum,
                finish: () => { inFlight -= 1; d.resolve(); },
                cancel: () => {
                  if (entry.cancelled) return;
                  entry.cancelled = true;
                  inFlight -= 1;
                  const err = new Error('cancelled');
                  err.name = 'RenderingCancelledException';
                  d.reject(err);
                },
                cancelled: false,
              };
              pendingRenders.push(entry);
              return { cancel: entry.cancel, promise: d.promise };
            },
            getTextContent: async () => ({ items: [] }),
          }),
          destroy: async () => {},
        }),
        destroy: async () => {},
      }),
      renderTextLayer: () => ({ cancel: () => {}, promise: Promise.resolve() }),
    };

    loadPublicScript(win, 'previewers/pdf-viewer.js');
    ctrl = await win.WSModules.mountPdfUrl({
      url: '/api/file/raw?path=test.pdf',
      stageEl,
      toolbarEl,
      mode: 'document',
    });

    assert.equal(ioInstances.length, 1);
    assert.equal(timers.count(), 0, 'Initial ResizeObserver callback must not schedule rebuild');

    // Trigger all 3 pages at once: page 1 starts first; latest visible page (3) runs before 2
    ioInstances[0].triggerAll();
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1], 'Other pages must wait until Page 1 completes');
    assert.equal(maxInFlight, 1);

    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1, 3]);

    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1, 3, 2]);

    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.equal(maxInFlight, 1);

    // Vertical-only resize in document mode must NOT schedule rebuild
    stageH = 920;
    roInstances[0].trigger();
    assert.equal(timers.count(), 0);

    // Switch fit -> custom -> shrink to 500 -> switch back to fit -> widen back to 800
    const zoomLabelBtn = toolbarEl.querySelectorAll('button')[3];
    zoomLabelBtn.click(); // fit -> custom (100%)
    await flushMicrotasks();
    assert.equal(ioInstances.length, 2);
    stageW = 500;
    roInstances[0].trigger();
    assert.equal(timers.count(), 0);
    zoomLabelBtn.click(); // custom -> fit (snapshots 500px)
    await flushMicrotasks();
    assert.equal(ioInstances.length, 3);

    stageW = 800;
    roInstances[0].trigger();
    assert.equal(timers.count(), 1, 'Widening back to 800 after custom->fit resync must schedule rebuild');
    timers.flushAll();
    await flushMicrotasks();
    assert.equal(ioInstances.length, 4);

    // Fast scroll: page 1 starts -> page 2 enters then leaves -> page 3 enters -> page 1 finishes -> page 3 runs first; page 2 renders when re-entering
    startedPages.length = 0;
    const ioFast = ioInstances[3];
    const [p1Box, p2Box, p3Box] = ioFast.observed;
    ioFast.cb([{ isIntersecting: true, target: p1Box }]);
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1]);

    ioFast.cb([{ isIntersecting: true, target: p2Box }]);
    ioFast.cb([{ isIntersecting: false, target: p2Box }]);
    ioFast.cb([{ isIntersecting: true, target: p3Box }]);
    assert.equal(p2Box.dataset.queued, undefined, 'Offscreen queued page must be unqueued');
    assert.equal(p2Box.dataset.rendered, '0', 'Offscreen unqueued page must reset rendered flag');

    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1, 3], 'Visible page 3 must preempt skipped offscreen page 2');

    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1, 3]);

    // Re-entering page 2 later must render it cleanly
    ioFast.cb([{ isIntersecting: true, target: p2Box }]);
    await flushMicrotasks();
    assert.deepEqual(startedPages, [1, 3, 2]);
    pendingRenders.shift().finish();
    await flushMicrotasks();
    assert.equal(maxInFlight, 1);
  } finally {
    ctrl?.destroy();
    dom.window.close();
  }
});

test('pdf-viewer slide mode handles height resize, cancels stale thumbnail loop, and destroys worker on load error', async () => {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toolbar"></div><div id="stage"></div></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'dangerously',
  });
  let ctrl = null;
  try {
    const { window: win } = dom;
    const timers = installFakeTimers(win);
    let stageW = 800;
    let stageH = 600;
    const stageEl = win.document.getElementById('stage');
    const toolbarEl = win.document.getElementById('toolbar');
    Object.defineProperty(stageEl, 'clientWidth', { get: () => stageW, configurable: true });
    Object.defineProperty(stageEl, 'clientHeight', { get: () => stageH, configurable: true });
    win.HTMLCanvasElement.prototype.getContext = () => ({});
    win.HTMLElement.prototype.scrollIntoView = () => {};

    const roInstances = [];
    win.IntersectionObserver = class { observe() {} disconnect() {} };
    win.ResizeObserver = class {
      constructor(cb) { this.cb = cb; roInstances.push(this); }
      observe() { this.cb(); }
      disconnect() {}
      trigger() { this.cb(); }
    };
    win.WSShared = {
      apiFetch: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }),
      createHttpError: async () => new Error('http'),
      escapeHtml: (s) => String(s),
    };

    let loadingDestroyed = false;
    win.pdfjsLib = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.reject(new Error('bad pdf')),
        destroy: async () => { loadingDestroyed = true; },
      }),
    };
    loadPublicScript(win, 'previewers/pdf-viewer.js');
    await assert.rejects(
      () => win.WSModules.mountPdfUrl({ url: '/api/file/raw?path=bad.pdf', stageEl, toolbarEl, mode: 'slide' }),
      /bad pdf/
    );
    assert.equal(loadingDestroyed, true, 'Failed PDF load must destroy loadingTask/Web Worker');

    let slideRenderCount = 0;
    let thumbCancelled = 0;
    let thumbPageRequests = 0;
    const thumbGate = deferred();
    win.pdfjsLib = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 3,
          getOutline: async () => null,
          getPage: async (p) => ({
            getViewport: ({ scale }) => ({ width: 960 * scale, height: 540 * scale }),
            render: ({ viewport }) => {
              const isThumb = viewport.width <= 120;
              if (!isThumb) {
                slideRenderCount += 1;
                return { cancel: () => {}, promise: Promise.resolve() };
              }
              thumbPageRequests += 1;
              return {
                cancel: () => {
                  thumbCancelled += 1;
                  const err = new Error('cancelled');
                  err.name = 'RenderingCancelledException';
                  thumbGate.reject(err);
                },
                promise: thumbPageRequests === 1 ? thumbGate.promise : Promise.resolve(),
              };
            },
            getTextContent: async () => ({ items: [] }),
          }),
          destroy: async () => {},
        }),
        destroy: async () => {},
      }),
      renderTextLayer: () => ({ cancel: () => {}, promise: Promise.resolve() }),
    };

    ctrl = await win.WSModules.mountPdfUrl({ url: '/api/file/raw?path=deck.pdf', stageEl, toolbarEl, mode: 'slide' });
    await flushMicrotasks();
    assert.equal(slideRenderCount, 1);
    assert.equal(thumbPageRequests, 1);

    // Height-only resize in single-slide mode MUST re-render active slide
    stageH = 420;
    roInstances[0].trigger();
    assert.equal(timers.count(), 1);
    timers.flushAll();
    await flushMicrotasks();
    assert.equal(slideRenderCount, 2);

    // Destroy cancels in-flight thumbnail and stops loop from rendering remaining thumbnails
    ctrl.destroy();
    await flushMicrotasks();
    assert.equal(thumbCancelled, 1);
    assert.equal(thumbPageRequests, 1);
  } finally {
    ctrl?.destroy();
    dom.window.close();
  }
});

test('trajectory-view lazy-loads, handles conv switch + scrollToStep, clears missing pendingScrollStep, and respects hide/destroy', async () => {
  const dom = new JSDOM(
    `<!DOCTYPE html><html><body>
      <div id="trajList"></div><div id="trajConvLabel"></div><span id="trajStepBadge"></span>
      <input id="trajFollowToggle" type="checkbox" checked />
      <div id="trajFilterChips"></div><input id="trajSearchInput" /><button id="trajRefreshBtn"></button>
    </body></html>`,
    { url: 'http://127.0.0.1/', runScripts: 'dangerously' }
  );
  let ctrl = null;
  try {
    const { window: win } = dom;
    const timers = installFakeTimers(win);
    win.HTMLElement.prototype.scrollIntoView = function () { this.dataset.scrolled = '1'; };

    let activeConv = '11111111-2222-3333-4444-555555555555';
    const fetchQueue = [];
    win.WSShared = {
      apiFetch: (url) => {
        const d = deferred();
        fetchQueue.push({ url, d });
        return d.promise;
      },
      escapeHtml: (s) => String(s),
    };

    loadPublicScript(win, 'trajectory-view.js');
    ctrl = win.WSModules.createTrajectoryController({
      listEl: win.document.getElementById('trajList'),
      convLabelEl: win.document.getElementById('trajConvLabel'),
      badgeEl: win.document.getElementById('trajStepBadge'),
      followToggleEl: win.document.getElementById('trajFollowToggle'),
      filterChipsEl: win.document.getElementById('trajFilterChips'),
      searchInputEl: win.document.getElementById('trajSearchInput'),
      refreshBtnEl: win.document.getElementById('trajRefreshBtn'),
      getConversationId: () => activeConv,
    });

    assert.equal(fetchQueue.length, 0, 'Hidden trajectory controller must not fetch on creation');

    // Provenance jump: setVisible(true) + scrollToStep(2) -> single fetch + scroll/flash
    ctrl.setVisible(true);
    ctrl.scrollToStep(2);
    assert.equal(fetchQueue.length, 1);
    fetchQueue.shift().d.resolve({
      ok: true,
      json: async () => ({
        success: true,
        conversationId: activeConv,
        source: 'host',
        sig: 's1',
        reset: true,
        steps: [
          { step_index: 0, role: 'user', content: 'convA 0' },
          { step_index: 2, role: 'assistant', content: 'convA 2' },
        ],
      }),
    });
    await flushMicrotasks();
    assert.equal(win.document.querySelector('[data-step-index="2"]')?.dataset.scrolled, '1');
    assert.equal(fetchQueue.length, 0, 'Initial lazy-load jump must NOT trigger a duplicate second fetch');

    // Switch conversation -> scrollToStep(2) must NOT match stale convA card; must fetch convB and scroll new card
    activeConv = '22222222-2222-3333-4444-555555555555';
    ctrl.scrollToStep(2);
    assert.equal(fetchQueue.length, 1);
    assert.match(fetchQueue[0].url, /22222222-2222-3333-4444-555555555555/);
    fetchQueue.shift().d.resolve({
      ok: true,
      json: async () => ({
        success: true,
        conversationId: activeConv,
        source: 'host',
        sig: 's2',
        reset: true,
        steps: [{ step_index: 2, role: 'assistant', content: 'convB 2' }],
      }),
    });
    await flushMicrotasks();
    const convBCard = win.document.querySelector('[data-step-index="2"]');
    assert.match(convBCard.textContent, /convB 2/);
    assert.equal(convBCard.dataset.scrolled, '1');

    // Hiding mid-chunk (>120 steps) marks needsRender so returning renders remaining steps even on unchanged response
    const manySteps = Array.from({ length: 130 }, (_, i) => ({ step_index: i, role: 'assistant', content: `s${i}` }));
    ctrl.refresh({ force: true });
    fetchQueue.shift().d.resolve({
      ok: true,
      json: async () => ({ success: true, conversationId: activeConv, source: 'host', sig: 's3', reset: true, steps: manySteps }),
    });
    await flushMicrotasks();
    assert.equal(win.document.querySelectorAll('[data-step-index]').length, 120);
    ctrl.setVisible(false);
    ctrl.setVisible(true);
    fetchQueue.shift().d.resolve({
      ok: true,
      json: async () => ({ success: true, conversationId: activeConv, source: 'host', sig: 's3', unchanged: true }),
    });
    await flushMicrotasks();
    timers.flushAll();
    assert.equal(win.document.querySelectorAll('[data-step-index]').length, 130);

    // Overlapping force refresh while hidden + destroy must not re-fire
    const p1 = ctrl.refresh();
    const p2 = ctrl.refresh({ force: true });
    ctrl.destroy();
    fetchQueue.shift().d.resolve({ ok: true, json: async () => ({ success: true, steps: [] }) });
    await Promise.all([p1, p2]);
    await flushMicrotasks();
    assert.equal(fetchQueue.length, 0, 'destroy() must suppress queued force refresh');
  } finally {
    ctrl?.destroy();
    dom.window.close();
  }
});
