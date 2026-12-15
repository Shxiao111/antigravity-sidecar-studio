import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { clearConversationIdCache, resolveConversationId } from '../lib/transcript.mjs';
import { isIgnoredWatchPath } from '../lib/workspace.mjs';
import { createStudioServer, loadSdk } from '../server.mjs';

test('resolveConversationId caches fallback discovery, normalizes keys, and respects bypass/disable flags', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-conv-cache-'));
  const prevDisable = process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY;
  try {
    delete process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY;
    clearConversationIdCache();

    const convA = 'aaaaaaaa-1111-2222-3333-444444444444';
    const convB = 'bbbbbbbb-1111-2222-3333-444444444444';
    const logsA = join(tmp, 'brain', convA, '.system_generated', 'logs');
    mkdirSync(logsA, { recursive: true });
    writeFileSync(join(logsA, 'transcript.jsonl'), '{}\n', 'utf8');

    const first = resolveConversationId(tmp, '');
    assert.equal(first.conversationId, convA);
    assert.equal(first.source, 'fallback');

    const logsB = join(tmp, 'brain', convB, '.system_generated', 'logs');
    mkdirSync(logsB, { recursive: true });
    const tB = join(logsB, 'transcript.jsonl');
    writeFileSync(tB, '{}\n', 'utf8');
    const future = new Date(Date.now() + 5000);
    utimesSync(tB, future, future);

    // Trailing separator resolves to the same normalized cache entry
    const warm = resolveConversationId(`${tmp}/`, '');
    assert.equal(warm.conversationId, convA, 'Normalized path should hit TTL cache');

    // Explicit bypassCache refreshes immediately without waiting for TTL
    const bypassed = resolveConversationId(tmp, '', { bypassCache: true });
    assert.equal(bypassed.conversationId, convB);

    // Disable flag always bypasses cache
    process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY = '1';
    const disabled = resolveConversationId(tmp, '');
    assert.equal(disabled.conversationId, '');
    assert.equal(disabled.source, 'none');

    // Scoped clearConversationIdCache(dirA) clears only dirA without evicting dirB
    delete process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY;
    const tmpB = mkdtempSync(join(tmpdir(), 'ws-conv-cache-b-'));
    try {
      const convC = 'cccccccc-1111-2222-3333-444444444444';
      const convD = 'dddddddd-1111-2222-3333-444444444444';
      const logsC = join(tmpB, 'brain', convC, '.system_generated', 'logs');
      mkdirSync(logsC, { recursive: true });
      writeFileSync(join(logsC, 'transcript.jsonl'), '{}\n', 'utf8');
      assert.equal(resolveConversationId(tmpB, '').conversationId, convC);

      const logsD = join(tmpB, 'brain', convD, '.system_generated', 'logs');
      mkdirSync(logsD, { recursive: true });
      const tD = join(logsD, 'transcript.jsonl');
      writeFileSync(tD, '{}\n', 'utf8');
      const futureD = new Date(Date.now() + 5000);
      utimesSync(tD, futureD, futureD);

      clearConversationIdCache(tmp);
      assert.equal(
        resolveConversationId(tmpB, '').conversationId,
        convC,
        'Clearing dirA cache must not evict dirB cache'
      );
      clearConversationIdCache(tmpB);
      assert.equal(
        resolveConversationId(tmpB, '').conversationId,
        convD,
        'Clearing dirB cache must refresh dirB discovery'
      );
    } finally {
      rmSync(tmpB, { recursive: true, force: true });
    }
  } finally {
    if (prevDisable === undefined) delete process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY;
    else process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY = prevDisable;
    clearConversationIdCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('isIgnoredWatchPath filters ignored directory segments and Office temp files', () => {
  assert.equal(isIgnoredWatchPath('.git/objects/ab/cdef'), true);
  assert.equal(isIgnoredWatchPath('pkg\\node_modules\\foo\\index.js'), true);
  assert.equal(isIgnoredWatchPath('docs/~$report.docx'), true);
  assert.equal(isIgnoredWatchPath('a/.cache/blob'), true);
  assert.equal(isIgnoredWatchPath('dist/app.js'), true);

  assert.equal(isIgnoredWatchPath('src/index.js'), false);
  assert.equal(isIgnoredWatchPath('docs/report.pdf'), false);
  assert.equal(isIgnoredWatchPath('my-dist-notes.md'), false);
  assert.equal(isIgnoredWatchPath(''), false);
});

test('/api/workspace/tree skips brain discovery and /api/file/stat cache stays consistent across save/save-as/external edits', async () => {
  const { SidecarApp, Response: ResponseClass } = await loadSdk();
  const tmp = mkdtempSync(join(tmpdir(), 'ws-stat-cache-'));
  const prevEnv = {
    ANTIGRAVITY_LS_ADDRESS: process.env.ANTIGRAVITY_LS_ADDRESS,
    ANTIGRAVITY_CSRF_TOKEN: process.env.ANTIGRAVITY_CSRF_TOKEN,
    ANTIGRAVITY_SIDECAR_WEB_PORT: process.env.ANTIGRAVITY_SIDECAR_WEB_PORT,
    ANTIGRAVITY_SIDECAR_UI_TOKEN: process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN,
    ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
  };
  let studio = null;
  let httpServer = null;

  try {
    clearConversationIdCache();
    const ws = join(tmp, 'ws');
    const appDataDir = join(tmp, 'app-data');
    const dataDir = join(tmp, 'data');
    const convA = 'aaaaaaaa-1111-2222-3333-444444444444';
    const convB = 'bbbbbbbb-1111-2222-3333-444444444444';
    mkdirSync(ws, { recursive: true });
    mkdirSync(join(appDataDir, 'brain', convA, '.system_generated', 'logs'), { recursive: true });
    writeFileSync(join(appDataDir, 'brain', convA, '.system_generated', 'logs', 'transcript.jsonl'), '{}\n', 'utf8');

    const filePath = join(ws, 'doc.md');
    writeFileSync(filePath, 'hello world v1\n', 'utf8');
    const oldTime = new Date(Date.now() - 10_000);
    utimesSync(filePath, oldTime, oldTime);

    const token = 'ws-stat-test-token';
    process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:59999';
    process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;

    studio = createStudioServer({
      SidecarApp,
      Response: ResponseClass,
      appDataDir,
      dataDir,
      cacheDir: join(tmp, 'cache'),
    });

    httpServer = await studio.app.run();
    const base = `http://127.0.0.1:${httpServer.address().port}`;
    const headers = { 'X-Sidecar-Token': token };

    const reg = await (
      await fetch(`${base}/api/workspace/register`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceUris: [pathToFileURL(ws).href] }),
      })
    ).json();
    assert.equal(reg.success, true);

    // /api/workspace/tree must NOT call resolveConversationId / warm fallbackConvCache
    const tree = await (
      await fetch(`${base}/api/workspace/tree?root=${encodeURIComponent(ws)}`, { headers })
    ).json();
    assert.equal(tree.success, true);
    mkdirSync(join(appDataDir, 'brain', convB, '.system_generated', 'logs'), { recursive: true });
    const tB = join(appDataDir, 'brain', convB, '.system_generated', 'logs', 'transcript.jsonl');
    writeFileSync(tB, '{}\n', 'utf8');
    const future = new Date(Date.now() + 5000);
    utimesSync(tB, future, future);
    assert.equal(
      resolveConversationId(appDataDir, '').conversationId,
      convB,
      '/api/workspace/tree must not warm fallbackConvCache with convA'
    );

    const rawResp = await fetch(`${base}/api/file/raw?path=${encodeURIComponent(filePath)}`, { headers });
    assert.equal(rawResp.status, 200);
    const rawVersion = rawResp.headers.get('x-file-version');

    const stat1 = await (await fetch(`${base}/api/file/stat?path=${encodeURIComponent(filePath)}`, { headers })).json();
    assert.equal(stat1.version, rawVersion);

    // Successful /api/file/save updates version cleanly
    const saveRes = await (
      await fetch(`${base}/api/file/save`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          encoding: 'utf8',
          content: 'hello world v2\n',
          baseVersion: rawVersion,
          baseMtimeMs: stat1.mtimeMs,
        }),
      })
    ).json();
    assert.equal(saveRes.success, true);
    assert.notEqual(saveRes.version, rawVersion);

    const statAfterSave = await (
      await fetch(`${base}/api/file/stat?path=${encodeURIComponent(filePath)}`, { headers })
    ).json();
    assert.equal(statAfterSave.version, saveRes.version);

    // Stale save still returns 409 conflict
    const conflictResp = await fetch(`${base}/api/file/save`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: filePath,
        encoding: 'utf8',
        content: 'stale overwrite',
        baseVersion: rawVersion,
        baseMtimeMs: stat1.mtimeMs,
      }),
    });
    assert.equal(conflictResp.status, 409);

    // Same-second in-place edit with identical byte length & preserved mtime still bypasses racy cache
    const beforeMtime = statSync(filePath).mtimeMs;
    writeFileSync(filePath, 'hello world v3\n', 'utf8');
    utimesSync(filePath, new Date(beforeMtime), new Date(beforeMtime));
    const statAfterRacyEdit = await (
      await fetch(`${base}/api/file/stat?path=${encodeURIComponent(filePath)}`, { headers })
    ).json();
    assert.notEqual(statAfterRacyEdit.version, saveRes.version);
  } finally {
    if (studio) studio.watcher.closeAll();
    if (httpServer) {
      httpServer.closeAllConnections?.();
      await new Promise((r) => httpServer.close(r));
    }
    clearConversationIdCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
