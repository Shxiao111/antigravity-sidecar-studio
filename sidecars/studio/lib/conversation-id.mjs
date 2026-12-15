import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { CONV_ID_RE, normalizeCase } from './security.mjs';

const UUID_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:lock|pbtxt)$/i;
const FALLBACK_CONV_CACHE_TTL_MS = 2000;
const MAX_FALLBACK_CONV_CACHE_ENTRIES = 16;
const fallbackConvCache = new Map();

export function clearConversationIdCache(appDataDir = '') {
  if (appDataDir) {
    fallbackConvCache.delete(normalizeCase(resolve(String(appDataDir))));
    return;
  }
  fallbackConvCache.clear();
}

export function resolveConversationId(appDataDir, requestedId = '', { bypassCache = false } = {}) {
  const req = String(requestedId || '').trim();
  if (req) {
    if (!CONV_ID_RE.test(req)) {
      return { conversationId: '', source: 'invalid', exists: false };
    }
    const logs = join(appDataDir, 'brain', req, '.system_generated', 'logs', 'transcript.jsonl');
    const dir = join(appDataDir, 'brain', req);
    return {
      conversationId: req,
      source: 'host',
      exists: existsSync(logs) || existsSync(dir),
    };
  }

  if (process.env.ANTIGRAVITY_DISABLE_CONV_DISCOVERY === '1') {
    return { conversationId: '', source: 'none', exists: false };
  }

  const cacheKey = normalizeCase(resolve(String(appDataDir || '')));
  const nowMono = performance.now();
  if (!bypassCache) {
    const cached = fallbackConvCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMono) {
      return { ...cached.value };
    }
  }

  const candidates = [];
  for (const [sub, ext, priority] of [
    ['presence', '.lock', 2],
    ['annotations', '.pbtxt', 1],
  ]) {
    const dir = join(appDataDir, sub);
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(ext)) continue;
        const m = UUID_FILE_RE.exec(entry);
        if (!m) continue;
        try {
          const st = statSync(join(dir, entry));
          candidates.push({ id: m[1], mtimeMs: st.mtimeMs, priority });
        } catch {}
      }
    } catch {}
  }

  const brainRoot = join(appDataDir, 'brain');
  if (existsSync(brainRoot)) {
    try {
      for (const id of readdirSync(brainRoot)) {
        if (!CONV_ID_RE.test(id)) continue;
        const tPath = join(brainRoot, id, '.system_generated', 'logs', 'transcript.jsonl');
        if (!existsSync(tPath)) continue;
        try {
          const st = statSync(tPath);
          candidates.push({ id, mtimeMs: st.mtimeMs, priority: 3 });
        } catch {}
      }
    } catch {}
  }

  const result = candidates.length
    ? (() => {
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.priority - a.priority);
        return { conversationId: candidates[0].id, source: 'fallback', exists: true };
      })()
    : { conversationId: '', source: 'none', exists: false };

  fallbackConvCache.delete(cacheKey);
  fallbackConvCache.set(cacheKey, { value: result, expiresAt: nowMono + FALLBACK_CONV_CACHE_TTL_MS });
  while (fallbackConvCache.size > MAX_FALLBACK_CONV_CACHE_ENTRIES) {
    const oldestKey = fallbackConvCache.keys().next().value;
    fallbackConvCache.delete(oldestKey);
  }
  return { ...result };
}
