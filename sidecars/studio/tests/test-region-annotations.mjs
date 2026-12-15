import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');

const VALID_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4H+DwHwAGcAKPWYT7MwAAAABJRU5ErkJggg==';

function loadScript(win, relPath) {
  const code = readFileSync(join(PUBLIC_DIR, relPath), 'utf8');
  const script = win.document.createElement('script');
  script.textContent = code;
  win.document.head.appendChild(script);
}

async function buildRichPptxBuffer() {
  const zip = new JSZip();
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst>
        <p:sldId id="256" r:id="rId1"/>
        <p:sldId id="257" r:id="rId2"/>
      </p:sldIdLst>
      <p:sldSz cx="9144000" cy="5143500"/>
    </p:presentation>`
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
    </Relationships>`
  );
  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="1" name="Layout Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="457200" y="257175"/><a:ext cx="8229600" cy="1028700"/></a:xfrm></p:spPr>
        </p:sp>
      </p:spTree></p:cSld>
    </p:sldLayout>`
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
    </Relationships>`
  );
  const longTitle = '这是一个非常长超过四十个字的幻灯片主标题用于验证文本摘录自动截断不超过四十个字符的精确行为测试';
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"
      xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:cSld><p:spTree>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:spPr/>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>${longTitle}</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="10" name="Revenue Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="914400" y="1543050"/><a:ext cx="3657600" cy="2571750"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic>
        </p:graphicFrame>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="11" name="Workflow SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="5029200" y="1543050"/><a:ext cx="3657600" cy="1285875"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds/></a:graphicData></a:graphic>
        </p:graphicFrame>
        <p:grpSp>
          <p:nvGrpSpPr><p:cNvPr id="20" name="Outer Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr><a:xfrm><a:off x="4572000" y="3086100"/><a:ext cx="3657600" cy="1543050"/><a:chOff x="100000" y="200000"/><a:chExt cx="1828800" cy="3086100"/></a:xfrm></p:grpSpPr>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="21" name="Grouped KPI Callout"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="100000" y="200000"/><a:ext cx="914400" cy="1543050"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>Q4 Growth +38%</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:grpSp>
      </p:spTree></p:cSld>
    </p:sld>`
  );
  zip.file(
    'ppt/slides/slide2.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="30" name="Slide 2 Note"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="914400" y="1028700"/><a:ext cx="7315200" cy="2057400"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>Second slide body content</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:spTree></p:cSld>
    </p:sld>`
  );
  return zip.generateAsync({ type: 'arraybuffer' });
}

test('RegionAnnotator handles drag/click/translate, Esc cancel, queue sync, lazy SoM grouping, and text-only fallback', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"><div id="surface"></div></div></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'dangerously',
  });
  const { window: win } = dom;
  const { document } = win;

  const drawOps = [];
  win.HTMLCanvasElement.prototype.getContext = function () {
    return {
      drawImage: () => drawOps.push('drawImage'),
      save: () => {}, restore: () => {}, beginPath: () => {},
      arc: () => drawOps.push('arc'), moveTo: () => {}, lineTo: () => {},
      quadraticCurveTo: () => {}, closePath: () => {}, fill: () => {}, stroke: () => {},
      fillRect: () => drawOps.push('fillRect'), strokeRect: () => drawOps.push('strokeRect'),
      measureText: (txt) => ({ width: txt.length * 8 }),
      fillText: (txt) => drawOps.push(`label:${txt}`),
    };
  };
  win.HTMLCanvasElement.prototype.toDataURL = () => `data:image/png;base64,${VALID_PNG_B64}`;

  const uploadCalls = [];
  win.WSShared = {
    escapeHtml: (s) => String(s ?? ''),
    apiFetch: async (url, opts) => {
      const b = JSON.parse(opts.body);
      uploadCalls.push({ url, body: b });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          path: `/brain/conv-1/scratch/sidecar-annotations/deck_s${b.slideIndex + 1}.png`,
          relPath: `scratch/sidecar-annotations/deck_s${b.slideIndex + 1}.png`,
          name: `deck_s${b.slideIndex + 1}.png`,
        }),
      };
    },
  };

  loadScript(win, 'region-geometry.js');
  loadScript(win, 'region-som.js');
  loadScript(win, 'region-popover.js');
  loadScript(win, 'region-annotator.js');

  const stageEl = document.getElementById('stage');
  const surfaceEl = document.getElementById('surface');
  surfaceEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 });

  const staged = [];
  const filePath = '/ws/deck.pptx';
  const ctrl = win.WSRegionAnnotator.createOverlayController({
    filePath,
    stageEl,
    getAnnotationsForSlide: (idx) =>
      staged
        .map((item, i) => ({ item, number: i + 1 }))
        .filter(({ item }) => item.anchor.slideIndex === idx)
        .map(({ item, number }) => ({ id: item.id, number, region: item.anchor.region, comment: item.comment, slideIndex: idx })),
    getHitSummary: () => ({ hits: [{ shapeId: '2', name: 'Title 1', kind: 'shape', excerpt: 'Hello' }] }),
    onStageNew: ({ slideIndex, region, comment }) => {
      staged.push({ id: `id-${staged.length + 1}`, file: { path: filePath, name: 'deck.pptx' }, comment, anchor: { kind: 'pptx-region', slideIndex, region } });
    },
    onUpdateExisting: ({ id, region, comment }) => {
      const target = staged.find((x) => x.id === id);
      if (target) { target.anchor.region = region; target.comment = comment; }
    },
    onDeleteExisting: ({ id }) => {
      const idx = staged.findIndex((x) => x.id === id);
      if (idx >= 0) staged.splice(idx, 1);
    },
  });

  const overlay = ctrl.mountSurface(surfaceEl, { slideIndex: 0 });
  overlay.getBoundingClientRect = surfaceEl.getBoundingClientRect;
  ctrl.setActive(true);
  assert.ok(stageEl.classList.contains('ws-region-annotating'));

  const makePointer = (type, x, y) => {
    const ev = new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    ev.pointerId = 1;
    return ev;
  };
  overlay.dispatchEvent(makePointer('pointerdown', 40, 20));
  overlay.dispatchEvent(makePointer('pointermove', 200, 120));
  overlay.dispatchEvent(makePointer('pointerup', 200, 120));

  const pop = document.querySelector('.ws-region-popover');
  assert.ok(pop);
  pop.querySelector('.ws-region-popover-input').value = 'Make title bolder';
  pop.querySelector('.ws-region-btn-stage').click();
  assert.equal(staged.length, 1);
  assert.ok(Math.abs(staged[0].anchor.region.x - 0.1) < 1e-6 && Math.abs(staged[0].anchor.region.w - 0.4) < 1e-6);

  overlay.dispatchEvent(makePointer('pointerdown', 300, 100));
  overlay.dispatchEvent(makePointer('pointerup', 302, 101));
  const pop2 = document.querySelector('.ws-region-popover');
  pop2.querySelector('.ws-region-popover-input').value = 'Check footer icon';
  pop2.querySelector('.ws-region-btn-stage').click();
  assert.equal(staged.length, 2);
  assert.equal(staged[1].anchor.region.isPoint, true);

  win.WSRegionAnnotator.clearAllBaseCanvasCache();
  assert.equal((await win.WSRegionAnnotator.materializeSnapshots(staged, { conversationId: 'conv-1' })).size, 0);
  assert.equal(uploadCalls.length, 0);

  const mockPdfCanvas = document.createElement('canvas');
  mockPdfCanvas.width = 1280;
  mockPdfCanvas.height = 720;
  assert.equal(win.WSRegionAnnotator.captureBaseCanvas(filePath, 0, mockPdfCanvas), true);

  drawOps.length = 0;
  const snapMap = await win.WSRegionAnnotator.materializeSnapshots(staged, { conversationId: 'conv-1', workspaceGen: 1 });
  assert.equal(snapMap.size, 1);
  assert.equal(uploadCalls.length, 1);
  assert.ok(drawOps.includes('label:#1') && drawOps.includes('label:#2'));
  assert.deepEqual(Array.from(snapMap.get(win.WSRegionAnnotator.makeSlideCacheKey(filePath, 0)).numbers), [1, 2]);

  const box1 = overlay.querySelector('.ws-region-box[data-annotation-id="id-1"]');
  box1.dispatchEvent(makePointer('pointerdown', 60, 40));
  box1.dispatchEvent(makePointer('pointermove', 100, 60));
  box1.dispatchEvent(makePointer('pointerup', 100, 60));
  assert.ok(Math.abs(staged[0].anchor.region.x - 0.2) < 1e-6 && Math.abs(staged[0].anchor.region.y - 0.2) < 1e-6);

  const box1After = overlay.querySelector('.ws-region-box[data-annotation-id="id-1"]');
  box1After.dispatchEvent(makePointer('pointerdown', 100, 60));
  box1After.dispatchEvent(makePointer('pointerup', 101, 60));
  const editPop = document.querySelector('.ws-region-popover');
  editPop.querySelector('.ws-region-popover-input').value = 'Updated title note';
  editPop.querySelector('.ws-region-btn-stage').click();
  assert.equal(staged[0].comment, 'Updated title note');

  staged.shift();
  ctrl.sync();
  assert.equal(overlay.querySelectorAll('.ws-region-box').length, 1);
  assert.equal(overlay.querySelector('.ws-region-badge').textContent, '#1');

  ctrl.highlightAnnotation(staged[0].id, 0);
  assert.ok(overlay.querySelector('.ws-region-box').classList.contains('is-highlighted'));

  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ctrl.isActive(), false);
  ctrl.destroy();
});

test('PPTX viewer enforces annotate/edit mutual exclusion, PDF/OOXML switch parity, and jumpToAnchor highlight', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="toolbar"></div><div id="stage"></div></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'dangerously',
  });
  const { window: win } = dom;
  const { document } = win;
  win.JSZip = JSZip;
  win.URL.createObjectURL = () => 'blob:mock';
  win.URL.revokeObjectURL = () => {};
  win.ResizeObserver = class { observe() {} disconnect() {} };
  win.requestAnimationFrame = (fn) => { fn(); return 1; };
  win.cancelAnimationFrame = () => {};
  win.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} });

  const pptxBuf = await buildRichPptxBuffer();
  win.WSShared = {
    escapeHtml: (s) => String(s ?? ''),
    readEditableDomText: (el) => el.textContent || '',
    createHttpError: async (_r, msg) => new Error(msg),
    apiFetch: async (url) => {
      if (String(url).startsWith('/api/file/raw')) return { ok: true, status: 200, arrayBuffer: async () => pptxBuf };
      if (String(url).startsWith('/api/doc/convert')) {
        return { ok: true, status: 200, json: async () => ({ mode: 'pdf', engine: 'powerpoint', pdfUrl: '/api/doc/cache-pdf?key=mock' }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    },
  };

  const staged = [];
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(staged); };
  win.WSStudioBridge = {
    getStagedComments: () => staged,
    stageComment: (input) => { const item = { id: `st-${staged.length + 1}`, ...input }; staged.push(item); notify(); return item; },
    updateStagedComment: (id, patch) => { const t = staged.find((x) => x.id === id); if (t) Object.assign(t, patch); notify(); return t; },
    removeStagedComment: (id) => { const i = staged.findIndex((x) => x.id === id); if (i >= 0) staged.splice(i, 1); notify(); },
    onStagedCommentsChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };

  win.localStorage.setItem('ws-studio-language', 'en');
  loadScript(win, 'i18n.js');
  loadScript(win, 'i18n/en.js');
  loadScript(win, 'i18n/en-previewers.js');
  loadScript(win, 'i18n/en-v2.js');
  loadScript(win, 'region-geometry.js');
  loadScript(win, 'region-som.js');
  loadScript(win, 'region-popover.js');
  loadScript(win, 'region-annotator.js');
  loadScript(win, 'previewers/pptx-region-bridge.js');

  let pdfCurrentPage = 1;
  win.WSModules = {
    mountPdfUrl: async ({ stageEl, toolbarEl, extraToolbarRight, prevState, onSlideChange, onPageRendered }) => {
      toolbarEl.innerHTML = '';
      if (extraToolbarRight) toolbarEl.appendChild(extraToolbarRight);
      stageEl.innerHTML = '';
      const pageBox = document.createElement('div');
      pageBox.className = 'page';
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 540;
      pageBox.appendChild(canvas);
      stageEl.appendChild(pageBox);
      const renderPage = (p) => {
        pdfCurrentPage = p;
        pageBox.dataset.pageNumber = String(p);
        onSlideChange?.(p - 1);
        onPageRendered?.({ pageNum: p, slideIndex: p - 1, pageBox, canvas, widthPx: 960, heightPx: 540, scale: 1 });
      };
      renderPage(prevState?.page || 1);
      return { goToPage: (p) => renderPage(p), getRenderedPageBox: (p) => (p === pdfCurrentPage ? pageBox : null), destroy: () => {} };
    },
  };
  loadScript(win, 'previewers/pptx-viewer.js');

  const toolbarEl = document.getElementById('toolbar');
  const stageEl = document.getElementById('stage');
  const file = { path: '/ws/deck.pptx', name: 'deck.pptx', relPath: 'deck.pptx', mtimeMs: 100 };

  const pptxCtrl = await win.WSModules.renderPptxPreview({
    file, stageEl, toolbarEl, conversationId: 'conv-1', getWorkspaceGen: () => 1,
    prevState: { userLockedMode: 'ooxml' }, onSaveFile: async () => ({ success: true }), onSendToAgent: async () => true,
  });

  const findBtn = (label) => Array.from(toolbarEl.querySelectorAll('button')).find((b) => b.textContent.trim() === label);
  findBtn('Annotate').click();
  assert.equal(pptxCtrl.getState().annotateMode, true);
  assert.equal(pptxCtrl.getState().editMode, false);

  findBtn('Edit').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pptxCtrl.getState().editMode, true);
  assert.equal(pptxCtrl.getState().annotateMode, false);

  findBtn('Annotate').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pptxCtrl.getState().annotateMode, true);
  assert.equal(pptxCtrl.getState().editMode, false);

  const s2Item = win.WSStudioBridge.stageComment({
    file, text: 'Slide 2 region', comment: 'Fix alignment', locationLabel: 'Slide 2',
    anchor: { kind: 'pptx-region', slideIndex: 1, region: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } },
  });

  await new Promise((r) => setTimeout(r, 20));
  findBtn('High-Fidelity PDF').click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(pdfCurrentPage, 1);
  pptxCtrl.jumpToAnchor({ slideIndex: 1, annotationId: s2Item.id });
  assert.equal(pdfCurrentPage, 2);
  const highlighted = stageEl.querySelector(`.ws-region-box[data-annotation-id="${s2Item.id}"]`);
  assert.ok(highlighted && highlighted.classList.contains('is-highlighted'));
  assert.ok(win.WSRegionAnnotator.getBaseCanvas(file.path, 1));
  pptxCtrl.destroy();
});
