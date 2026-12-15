import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';

import { MAX_ANNOTATION_SNAPSHOTS } from '../lib/annotation-snapshots.mjs';
import {
  EMU_PER_INCH,
  formatSpatialGrounding,
  hitTestSlideElements,
  projectNormToInches,
} from '../lib/region-geometry.mjs';
import { createStudioServer, loadSdk } from '../server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');

const VALID_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4H+DwHwAGcAKPWYT7MwAAAABJRU5ErkJggg==';
const VALID_PNG_BYTES = Buffer.from(VALID_PNG_B64, 'base64');

test('i18n parity: zh-CN-previewers.js and en-previewers.js have identical keys', () => {
  const dicts = {};
  const win = { WSI18n: { register: (lang, obj) => { dicts[lang] = obj; } } };
  new Function('window', readFileSync(join(PUBLIC_DIR, 'i18n/zh-CN-previewers.js'), 'utf8'))(win);
  new Function('window', readFileSync(join(PUBLIC_DIR, 'i18n/en-previewers.js'), 'utf8'))(win);
  assert.deepEqual(
    Object.keys(dicts['zh-CN']).sort(),
    Object.keys(dicts.en).sort(),
    'zh-CN-previewers.js and en-previewers.js must have 1:1 key parity'
  );
});

test('OOXML parsing extracts cNvPr, layout xfrm fallback, Chart/SmartArt graphicFrame, and scaled grpSp', async () => {
  const zip = new JSZip();
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`
  );
  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Layout Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="257175"/><a:ext cx="8229600" cy="1028700"/></a:xfrm></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`
  );
  const longTitle = '这是一个非常长超过四十个字的幻灯片主标题用于验证文本摘录自动截断不超过四十个字符的精确行为测试';
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${longTitle}</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="Revenue Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="1543050"/><a:ext cx="3657600" cy="2571750"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></p:graphicFrame><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="Workflow SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="5029200" y="1543050"/><a:ext cx="3657600" cy="1285875"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds/></a:graphicData></a:graphic></p:graphicFrame><p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="Outer Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="4572000" y="3086100"/><a:ext cx="3657600" cy="1543050"/><a:chOff x="100000" y="200000"/><a:chExt cx="1828800" cy="3086100"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="21" name="Grouped KPI Callout"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="100000" y="200000"/><a:ext cx="914400" cy="1543050"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Q4 Growth +38%</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp></p:spTree></p:cSld></p:sld>`
  );
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/', runScripts: 'dangerously' });
  const { window: win } = dom;
  win.JSZip = JSZip;
  win.URL.createObjectURL = () => 'blob:mock';
  win.URL.revokeObjectURL = () => {};
  for (const rel of ['shared.js', 'region-geometry.js', 'previewers/pptx-region-bridge.js', 'previewers/pptx-viewer.js']) {
    const s = win.document.createElement('script');
    s.textContent = readFileSync(join(PUBLIC_DIR, rel), 'utf8');
    win.document.head.appendChild(s);
  }
  const parsed = await win.WSModules.parsePptxBuffer(await zip.generateAsync({ type: 'arraybuffer' }));
  const byId = new Map(parsed.slides[0].elements.map((el) => [el.shapeId, el]));
  assert.equal(byId.get('2')?.placeholderType, 'title');
  assert.equal(byId.get('2')?.x, 457200);
  assert.equal(byId.get('10')?.kind, 'chart');
  assert.equal(byId.get('11')?.kind, 'smartart');
  assert.equal(byId.get('21')?.cx, 1828800);
  assert.equal(byId.get('21')?.cy, 771525);
  const hitsAll = hitTestSlideElements({ x: 0, y: 0, w: 1, h: 1 }, parsed.slides[0].elements, parsed.slideCx, parsed.slideCy);
  assert.equal(hitsAll.length, 4);
  for (let i = 1; i < hitsAll.length; i++) assert.ok(hitsAll[i - 1].overlapArea >= hitsAll[i].overlapArea);
  assert.ok(Array.from(hitsAll.find((h) => h.shapeId === '2').excerpt).length <= 40);
  const blankText = formatSpatialGrounding({ slideIndex: 0, region: { x: 0, y: 0.9, w: 0.05, h: 0.08 }, slideCx: parsed.slideCx, slideCy: parsed.slideCy, hits: [], lang: 'zh-CN' });
  assert.match(blankText, /空白\/背景区域/);
  assert.match(blankText, /10\.00"×5\.63"/);
  const inches = projectNormToInches({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, 10 * EMU_PER_INCH, 5 * EMU_PER_INCH);
  assert.ok(Math.abs(inches.xIn - 1.0) < 1e-9 && Math.abs(inches.wIn - 5.0) < 1e-9);
});

test('POST /api/annotation/snapshot enforces auth, workspaceGen, CONV_ID_RE, cross-conv isolation, path traversal, PNG check, and LRU 40 cleanup', async () => {
  const { SidecarApp, Response: ResponseClass } = await loadSdk();
  const tmp = mkdtempSync(join(tmpdir(), 'ws-annot-snap-'));
  const wsDir = join(tmp, 'workspace');
  const outsideDir = join(tmp, 'outside');
  const appDataDir = join(tmp, 'app-data');
  const cacheDir = join(tmp, 'cache');
  const convA = 'aaaaaaaa-1111-4111-8111-111111111111';
  const convB = 'bbbbbbbb-2222-4222-8222-222222222222';
  const brainA = join(appDataDir, 'brain', convA);
  const brainB = join(appDataDir, 'brain', convB);

  mkdirSync(wsDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(brainA, { recursive: true });
  mkdirSync(brainB, { recursive: true });

  const pptxFile = join(wsDir, 'Quarterly Deck.pptx');
  const outsidePptx = join(outsideDir, 'secret.pptx');
  const brainBPptx = join(brainB, 'other-conv.pptx');
  writeFileSync(pptxFile, Buffer.from('PK\x03\x04dummy-pptx'));
  writeFileSync(outsidePptx, Buffer.from('PK\x03\x04secret-pptx'));
  writeFileSync(brainBPptx, Buffer.from('PK\x03\x04other-conv-pptx'));

  const token = 'ws-annot-test-token';
  const prevEnv = {
    ANTIGRAVITY_LS_ADDRESS: process.env.ANTIGRAVITY_LS_ADDRESS,
    ANTIGRAVITY_CSRF_TOKEN: process.env.ANTIGRAVITY_CSRF_TOKEN,
    ANTIGRAVITY_SIDECAR_WEB_PORT: process.env.ANTIGRAVITY_SIDECAR_WEB_PORT,
    ANTIGRAVITY_SIDECAR_UI_TOKEN: process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN,
    ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
  };

  async function startTestServer(hostConvId) {
    process.env.ANTIGRAVITY_LS_ADDRESS = 'http://127.0.0.1:1';
    process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;
    if (hostConvId) process.env.ANTIGRAVITY_CONVERSATION_ID = hostConvId;
    else delete process.env.ANTIGRAVITY_CONVERSATION_ID;

    const studio = createStudioServer({
      SidecarApp,
      Response: ResponseClass,
      appDataDir,
      cacheDir,
      dataDir: join(tmp, 'data'),
    });
    const httpServer = await studio.app.run();
    const { port } = httpServer.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const regResp = await fetch(`${baseUrl}/api/workspace/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ workspaceUris: [pathToFileURL(wsDir).href] }),
    });
    const regJson = await regResp.json();
    return { studio, httpServer, baseUrl, workspaceGen: regJson.generation };
  }

  try {
    const srvA = await startTestServer(convA);
    try {
      const postSnap = (body, useToken = true) =>
        fetch(`${srvA.baseUrl}/api/annotation/snapshot`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(useToken ? { 'X-Sidecar-Token': token } : {}),
          },
          body: JSON.stringify(body),
        });

      const noAuth = await postSnap(
        { sourcePath: pptxFile, slideIndex: 0, content: VALID_PNG_B64, workspaceGen: srvA.workspaceGen },
        false
      );
      assert.ok([401, 403].includes(noAuth.status), `Expected 401/403 without token, got ${noAuth.status}`);

      const staleGen = await postSnap({
        sourcePath: pptxFile,
        slideIndex: 0,
        content: VALID_PNG_B64,
        workspaceGen: srvA.workspaceGen - 1,
      });
      assert.equal(staleGen.status, 409);

      const badConv = await postSnap({
        sourcePath: pptxFile,
        slideIndex: 0,
        content: VALID_PNG_B64,
        conversationId: '../escape',
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(badConv.status, 400);

      const crossConvId = await postSnap({
        sourcePath: pptxFile,
        slideIndex: 0,
        content: VALID_PNG_B64,
        conversationId: convB,
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(crossConvId.status, 403);

      const crossConvSource = await postSnap({
        sourcePath: brainBPptx,
        slideIndex: 0,
        content: VALID_PNG_B64,
        conversationId: convA,
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(crossConvSource.status, 403);

      const outsideRes = await postSnap({
        sourcePath: outsidePptx,
        slideIndex: 0,
        content: VALID_PNG_B64,
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(outsideRes.status, 403);

      const badSlide = await postSnap({
        sourcePath: pptxFile,
        slideIndex: -1,
        content: VALID_PNG_B64,
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(badSlide.status, 400);

      const badPng = await postSnap({
        sourcePath: pptxFile,
        slideIndex: 0,
        content: Buffer.from('not-a-png-file-at-all-1234567890').toString('base64'),
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(badPng.status, 400);

      const okRes = await postSnap({
        sourcePath: pptxFile,
        slideIndex: 2,
        content: VALID_PNG_B64,
        conversationId: convA,
        workspaceGen: srvA.workspaceGen,
      });
      assert.equal(okRes.status, 200);
      const okJson = await okRes.json();
      assert.equal(okJson.success, true);
      assert.equal(okJson.scope, 'brain-scratch');
      assert.equal(okJson.slideIndex, 2);
      const expectedDir = realpathSync(join(brainA, 'scratch', 'sidecar-annotations'));
      assert.equal(dirname(okJson.path), expectedDir);
      assert.deepEqual(readFileSync(okJson.path), VALID_PNG_BYTES);
      assert.deepEqual(readdirSync(wsDir), ['Quarterly Deck.pptx'], 'Must never pollute user PPTX directory');

      const createdPaths = [okJson.path];
      for (let i = 0; i < 44; i++) {
        const r = await postSnap({
          sourcePath: pptxFile,
          slideIndex: i % 5,
          content: VALID_PNG_B64,
          conversationId: convA,
          workspaceGen: srvA.workspaceGen,
        });
        assert.equal(r.status, 200);
        const j = await r.json();
        createdPaths.push(j.path);
      }
      const surviving = readdirSync(expectedDir).filter((f) => f.endsWith('.png'));
      assert.equal(surviving.length, MAX_ANNOTATION_SNAPSHOTS);
      for (let i = 0; i < 5; i++) {
        assert.equal(existsSync(createdPaths[i]), false, `Oldest snapshot #${i} should be evicted`);
      }
      for (let i = 5; i < createdPaths.length; i++) {
        assert.equal(existsSync(createdPaths[i]), true, `Recent snapshot #${i} should be retained`);
      }
    } finally {
      srvA.studio.watcher.closeAll();
      await new Promise((r) => srvA.httpServer.close(r));
    }

    const srvStandalone = await startTestServer('');
    try {
      const res = await fetch(`${srvStandalone.baseUrl}/api/annotation/snapshot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({
          sourcePath: pptxFile,
          slideIndex: 0,
          content: VALID_PNG_B64,
          workspaceGen: srvStandalone.workspaceGen,
        }),
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.success, true);
      assert.equal(json.scope, 'cache');
      const expectedCacheAnnotDir = realpathSync(join(cacheDir, 'annotations'));
      assert.equal(dirname(json.path), expectedCacheAnnotDir);
      assert.deepEqual(readFileSync(json.path), VALID_PNG_BYTES);
    } finally {
      srvStandalone.studio.watcher.closeAll();
      await new Promise((r) => srvStandalone.httpServer.close(r));
    }
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
