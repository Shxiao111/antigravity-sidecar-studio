import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  buildWorkspaceKey,
  MAX_TABS_PER_WORKSPACE,
  MAX_WORKSPACES,
  TabSessionStore,
} from '../lib/tab-sessions.mjs';
import { createStudioServer, loadSdk } from '../server.mjs';

test('TabSessionStore normalizes workspace keys, deduplicates, caps tabs/workspaces, and recovers from corrupt JSON', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-tab-store-'));
  try {
    const store = new TabSessionStore({ dataDir: tmp, maxTabs: 3, maxWorkspaces: 2 });

    const k1 = buildWorkspaceKey(['/ws/b/', '/ws/a']);
    const k2 = buildWorkspaceKey(['/ws/a/', '/ws/b']);
    assert.equal(k1, k2);
    assert.equal(buildWorkspaceKey([]), '');

    const saved = store.save(['/ws/b', '/ws/a'], {
      tabs: ['/ws/a/1.md', '/ws/a/1.md', '/ws/a/2.md', '/ws/a/3.md', '/ws/a/4.md'],
      activePath: '/ws/a/2.md',
    });
    assert.deepEqual(saved.tabs, ['/ws/a/1.md', '/ws/a/2.md', '/ws/a/3.md']);
    assert.equal(saved.activePath, '/ws/a/2.md');

    const loaded = store.get(['/ws/a', '/ws/b']);
    assert.equal(loaded.found, true);
    assert.deepEqual(loaded.tabs, ['/ws/a/1.md', '/ws/a/2.md', '/ws/a/3.md']);
    assert.equal(loaded.activePath, '/ws/a/2.md');

    // Active path not in surviving tabs is cleared.
    const savedOutsideActive = store.save(['/ws/a', '/ws/b'], {
      tabs: ['/ws/a/1.md'],
      activePath: '/ws/a/99.md',
    });
    assert.equal(savedOutsideActive.activePath, '');

    // LRU eviction caps workspaces at maxWorkspaces (2).
    store.save(['/ws/two'], { tabs: ['/ws/two/a.md'], activePath: '/ws/two/a.md' });
    store.save(['/ws/three'], { tabs: ['/ws/three/a.md'], activePath: '/ws/three/a.md' });
    const rawJson = JSON.parse(readFileSync(store.getFilePath(), 'utf8'));
    assert.equal(Object.keys(rawJson.workspaces).length, 2);
    assert.equal(store.get(['/ws/three']).found, true);

    // Corrupt file recovers safely.
    writeFileSync(store.getFilePath(), '{not-valid-json', 'utf8');
    assert.equal(store.get(['/ws/three']).found, false);
    assert.deepEqual(store.get(['/ws/three']).tabs, []);

    assert.equal(MAX_TABS_PER_WORKSPACE, 30);
    assert.equal(MAX_WORKSPACES, 30);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('/api/workspace/tabs persists workspace-only files, filters external/brain/deleted files, and isolates workspaces', async () => {
  const { SidecarApp, Response: ResponseClass } = await loadSdk();
  const tmp = mkdtempSync(join(tmpdir(), 'ws-tab-api-'));
  const wsA = join(tmp, 'ws-a');
  const wsB = join(tmp, 'ws-b');
  const outsideDir = join(tmp, 'outside');
  const appDataDir = join(tmp, 'app-data');
  const convId = '11111111-2222-3333-4444-555555555555';
  const brainConvDir = join(appDataDir, 'brain', convId);
  const dataDir = join(tmp, 'data');

  mkdirSync(wsA, { recursive: true });
  mkdirSync(wsB, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(brainConvDir, { recursive: true });

  const fileA1 = join(wsA, 'alpha.md');
  const fileA2 = join(wsA, 'beta.md');
  const fileB1 = join(wsB, 'gamma.md');
  const outsideFile = join(outsideDir, 'secret.md');
  const brainFile = join(brainConvDir, 'plan.md');
  writeFileSync(fileA1, '# Alpha\n', 'utf8');
  writeFileSync(fileA2, '# Beta\n', 'utf8');
  writeFileSync(fileB1, '# Gamma\n', 'utf8');
  writeFileSync(outsideFile, '# Outside\n', 'utf8');
  writeFileSync(brainFile, '# Brain\n', 'utf8');

  const token = 'ws-tab-test-token';
  const prevEnv = {
    ANTIGRAVITY_LS_ADDRESS: process.env.ANTIGRAVITY_LS_ADDRESS,
    ANTIGRAVITY_CSRF_TOKEN: process.env.ANTIGRAVITY_CSRF_TOKEN,
    ANTIGRAVITY_SIDECAR_WEB_PORT: process.env.ANTIGRAVITY_SIDECAR_WEB_PORT,
    ANTIGRAVITY_SIDECAR_UI_TOKEN: process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN,
    ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
  };
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:59999';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;
  process.env.ANTIGRAVITY_CONVERSATION_ID = convId;

  const studio = createStudioServer({
    SidecarApp,
    Response: ResponseClass,
    appDataDir,
    dataDir,
    cacheDir: join(tmp, 'cache'),
  });

  let httpServer;
  try {
    httpServer = await studio.app.run();
    const base = `http://127.0.0.1:${httpServer.address().port}`;
    const authHeaders = { 'X-Sidecar-Token': token };
    const getApi = (path) => fetch(`${base}${path}`, { headers: authHeaders });
    const post = (path, body) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // Register workspace A.
    const regA = await (await post('/api/workspace/register', { workspaceUris: [pathToFileURL(wsA).href] })).json();
    assert.equal(regA.success, true);
    const genA = regA.generation;

    // Invalid payload returns 400.
    const badRes = await post('/api/workspace/tabs', { tabs: 'not-array', workspaceGen: genA });
    assert.equal(badRes.status, 400);

    // Save tabs mixing workspace, outside, and brain files -> only workspace files persist.
    const saveA = await (
      await post('/api/workspace/tabs', {
        tabs: [fileA1, outsideFile, brainFile, fileA2],
        activePath: fileA2,
        workspaceGen: genA,
      })
    ).json();
    assert.equal(saveA.success, true);
    assert.equal(saveA.tabs.length, 2);
    assert.ok(saveA.tabs.every((p) => !p.includes('secret.md') && !p.includes('plan.md')));
    assert.ok(saveA.activePath.endsWith('beta.md'));

    // GET restores both tabs and activePath.
    const getA1 = await (await getApi(`/api/workspace/tabs?workspaceGen=${genA}`)).json();
    assert.equal(getA1.success, true);
    assert.equal(getA1.found, true);
    assert.deepEqual(
      getA1.tabs.map((t) => t.name),
      ['alpha.md', 'beta.md']
    );
    assert.ok(getA1.activePath.endsWith('beta.md'));

    // Delete active file (beta.md) -> GET skips it and falls back activePath to alpha.md.
    unlinkSync(fileA2);
    const getA2 = await (await getApi(`/api/workspace/tabs?workspaceGen=${genA}`)).json();
    assert.deepEqual(
      getA2.tabs.map((t) => t.name),
      ['alpha.md']
    );
    assert.ok(getA2.activePath.endsWith('alpha.md'));

    // Switch to workspace B -> isolated empty session.
    const regB = await (await post('/api/workspace/register', { workspaceUris: [pathToFileURL(wsB).href] })).json();
    const genB = regB.generation;
    const getB0 = await (await getApi(`/api/workspace/tabs?workspaceGen=${genB}`)).json();
    assert.equal(getB0.found, false);
    assert.deepEqual(getB0.tabs, []);

    // Stale workspaceGen is rejected with 409.
    const staleGet = await getApi(`/api/workspace/tabs?workspaceGen=${genA}`);
    assert.equal(staleGet.status, 409);

    // Save workspace B tab and verify A stays intact on switch back.
    await post('/api/workspace/tabs', { tabs: [fileB1], activePath: fileB1, workspaceGen: genB });
    const regA2 = await (await post('/api/workspace/register', { workspaceUris: [pathToFileURL(wsA).href] })).json();
    const getARestored = await (
      await getApi(`/api/workspace/tabs?workspaceGen=${regA2.generation}`)
    ).json();
    assert.deepEqual(
      getARestored.tabs.map((t) => t.name),
      ['alpha.md']
    );
  } finally {
    if (httpServer) await new Promise((r) => httpServer.close(r));
    studio.watcher.closeAll();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
