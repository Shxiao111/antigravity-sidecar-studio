import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';

import { makeHttpError } from './security.mjs';
import { classifyFile, isPreviewableCategory } from './workspace.mjs';

export const TAB_SESSIONS_VERSION = 1;
export const MAX_TABS_PER_WORKSPACE = 30;
export const MAX_WORKSPACES = 30;

const IS_WIN = process.platform === 'win32';

export function normalizeTabPathKey(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let normalized = rawPath.trim().replace(/\\/g, '/');
  if (!normalized) return '';
  if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  const caseInsensitive = IS_WIN || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//');
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

export function buildWorkspaceKey(rootPaths) {
  if (!Array.isArray(rootPaths) || rootPaths.length === 0) return '';
  const keys = new Set();
  for (const raw of rootPaths) {
    const key = normalizeTabPathKey(typeof raw === 'string' ? raw : raw?.path);
    if (key) keys.add(key);
  }
  if (!keys.size) return '';
  return Array.from(keys).sort().join('\n');
}

function isValidPathString(value) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 4096 &&
    !value.includes('\0')
  );
}

export function normalizeTabList(tabs, maxTabs = MAX_TABS_PER_WORKSPACE) {
  if (!Array.isArray(tabs)) return [];
  const cap = Number.isInteger(maxTabs) && maxTabs > 0 ? maxTabs : MAX_TABS_PER_WORKSPACE;
  const out = [];
  const seen = new Set();
  for (const item of tabs) {
    if (!isValidPathString(item)) continue;
    const trimmed = item.trim();
    const key = normalizeTabPathKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= cap) break;
  }
  return out;
}

function normalizeWorkspaceEntry(raw, maxTabs) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tabs = normalizeTabList(raw.tabs, maxTabs);
  let activePath = '';
  if (isValidPathString(raw.activePath)) {
    const activeKey = normalizeTabPathKey(raw.activePath);
    const matched = tabs.find((tab) => normalizeTabPathKey(tab) === activeKey);
    if (matched) activePath = matched;
  }
  const updatedAt =
    Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) >= 0
      ? Math.floor(Number(raw.updatedAt))
      : 0;
  return { tabs, activePath, updatedAt };
}

function normalizeStoredSessions(raw, { maxTabs, maxWorkspaces }) {
  const empty = { version: TAB_SESSIONS_VERSION, workspaces: {} };
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
    const rawWorkspaces = raw.workspaces;
    if (!rawWorkspaces || typeof rawWorkspaces !== 'object' || Array.isArray(rawWorkspaces)) {
      return empty;
    }
    const entries = [];
    for (const [key, value] of Object.entries(rawWorkspaces)) {
      if (typeof key !== 'string' || !key.trim()) continue;
      const entry = normalizeWorkspaceEntry(value, maxTabs);
      if (!entry) continue;
      entries.push([key, entry]);
    }
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed = entries.slice(0, maxWorkspaces);
    const workspaces = Object.create(null);
    for (const [key, entry] of trimmed) {
      workspaces[key] = entry;
    }
    return { version: TAB_SESSIONS_VERSION, workspaces };
  } catch {
    return empty;
  }
}

export class TabSessionStore {
  #dataDir;
  #filePath;
  #maxTabs;
  #maxWorkspaces;

  constructor({
    dataDir,
    maxTabs = MAX_TABS_PER_WORKSPACE,
    maxWorkspaces = MAX_WORKSPACES,
  } = {}) {
    this.#dataDir = resolve(dataDir || join(tmpdir(), 'sidecar-studio-data'));
    this.#filePath = join(this.#dataDir, 'tab-sessions.json');
    this.#maxTabs = Number.isInteger(maxTabs) && maxTabs > 0 ? maxTabs : MAX_TABS_PER_WORKSPACE;
    this.#maxWorkspaces =
      Number.isInteger(maxWorkspaces) && maxWorkspaces > 0 ? maxWorkspaces : MAX_WORKSPACES;
  }

  getFilePath() {
    return this.#filePath;
  }

  #loadAll() {
    if (!existsSync(this.#filePath)) {
      return { version: TAB_SESSIONS_VERSION, workspaces: Object.create(null) };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.#filePath, 'utf8'));
      return normalizeStoredSessions(parsed, {
        maxTabs: this.#maxTabs,
        maxWorkspaces: this.#maxWorkspaces,
      });
    } catch {
      return { version: TAB_SESSIONS_VERSION, workspaces: Object.create(null) };
    }
  }

  get(rootPaths) {
    const workspaceKey = buildWorkspaceKey(rootPaths);
    if (!workspaceKey) {
      return { workspaceKey: '', tabs: [], activePath: '', updatedAt: 0, found: false };
    }
    const store = this.#loadAll();
    const entry = Object.hasOwn(store.workspaces, workspaceKey)
      ? store.workspaces[workspaceKey]
      : null;
    if (!entry) {
      return { workspaceKey, tabs: [], activePath: '', updatedAt: 0, found: false };
    }
    return {
      workspaceKey,
      tabs: [...entry.tabs],
      activePath: entry.activePath || '',
      updatedAt: entry.updatedAt || 0,
      found: true,
    };
  }

  save(rootPaths, payload = {}) {
    const workspaceKey = buildWorkspaceKey(rootPaths);
    if (!workspaceKey) {
      throw makeHttpError(400, 'Cannot persist tabs without a registered workspace');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw makeHttpError(400, 'Invalid tab session payload: expected a JSON object');
    }
    if (!Array.isArray(payload.tabs)) {
      throw makeHttpError(400, 'Invalid tab session payload: tabs must be an array');
    }
    if (
      payload.activePath !== undefined &&
      payload.activePath !== null &&
      typeof payload.activePath !== 'string'
    ) {
      throw makeHttpError(400, 'Invalid tab session payload: activePath must be a string');
    }

    const tabs = normalizeTabList(payload.tabs, this.#maxTabs);
    let activePath = '';
    if (isValidPathString(payload.activePath)) {
      const activeKey = normalizeTabPathKey(payload.activePath);
      const matched = tabs.find((tab) => normalizeTabPathKey(tab) === activeKey);
      if (matched) activePath = matched;
    }

    const updatedAt = Date.now();
    const store = this.#loadAll();
    store.workspaces[workspaceKey] = { tabs, activePath, updatedAt };

    const entries = Object.entries(store.workspaces).sort((a, b) => {
      if (a[0] === workspaceKey) return -1;
      if (b[0] === workspaceKey) return 1;
      return b[1].updatedAt - a[1].updatedAt;
    });
    const pruned = {};
    for (const [key, entry] of entries.slice(0, this.#maxWorkspaces)) {
      pruned[key] = entry;
    }

    mkdirSync(this.#dataDir, { recursive: true });
    const tmpPath = `${this.#filePath}.${process.pid}.${updatedAt}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(
        tmpPath,
        `${JSON.stringify({ version: TAB_SESSIONS_VERSION, workspaces: pruned }, null, 2)}\n`,
        'utf8'
      );
      renameSync(tmpPath, this.#filePath);
    } finally {
      rmSync(tmpPath, { force: true });
    }

    return {
      workspaceKey,
      tabs: [...tabs],
      activePath,
      updatedAt,
    };
  }
}

export function registerWorkspaceTabsRoutes({
  app,
  ResponseClass,
  security,
  tabSessions,
  appDataDir,
  assertWorkspaceGen,
  jsonResponse,
  handleApiError,
}) {
  const resolveWorkspaceTabFile = (rawPath) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    try {
      const resolved = security.assertAllowedPath(rawPath, {
        appDataDir,
        allowBrain: false,
        allowCrossConvBrain: false,
        allowExternalPreview: false,
        mustExist: true,
        expectFile: true,
      });
      const scope = security.classifyAccessScope(resolved, { appDataDir });
      if (scope?.accessScope !== 'workspace') return null;
      return resolved;
    } catch {
      return null;
    }
  };

  const buildWorkspaceTabMeta = (absPath, rootPaths) => {
    try {
      const st = statSync(absPath);
      if (!st.isFile()) return null;
      const name = basename(absPath);
      const ext = extname(name).toLowerCase();
      const category = classifyFile(name);
      let relPath = name;
      let bestRootLen = -1;
      for (const root of rootPaths) {
        const rel = relative(root, absPath);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel) && root.length > bestRootLen) {
          bestRootLen = root.length;
          relPath = rel.replace(/\\/g, '/');
        }
      }
      return {
        name,
        path: absPath,
        relPath,
        ext,
        category,
        isDoc: isPreviewableCategory(category),
        size: st.size,
        mtimeMs: st.mtimeMs,
        accessScope: 'workspace',
        canSave: true,
        canSaveAs: true,
        canOpenLocal: true,
        readOnly: false,
      };
    } catch {
      return null;
    }
  };

  // GET /api/workspace/tabs?workspaceGen=...
  app.api(
    '/api/workspace/tabs',
    (data) => {
      try {
        assertWorkspaceGen(data);
        const rootPaths = security.getRootPaths();
        if (!rootPaths.length) {
          return jsonResponse(ResponseClass, {
            success: true,
            workspaceKey: '',
            tabs: [],
            activePath: '',
            found: false,
          });
        }
        const stored = tabSessions.get(rootPaths);
        const survivingTabs = [];
        const seenKeys = new Set();
        for (const rawPath of stored.tabs) {
          const resolved = resolveWorkspaceTabFile(rawPath);
          if (!resolved) continue;
          const key = normalizeTabPathKey(resolved);
          if (!key || seenKeys.has(key)) continue;
          const meta = buildWorkspaceTabMeta(resolved, rootPaths);
          if (!meta) continue;
          seenKeys.add(key);
          survivingTabs.push(meta);
        }
        let resolvedActivePath = '';
        if (stored.activePath) {
          const activeResolved = resolveWorkspaceTabFile(stored.activePath);
          const activeKey = activeResolved ? normalizeTabPathKey(activeResolved) : '';
          const matched = activeKey
            ? survivingTabs.find((tab) => normalizeTabPathKey(tab.path) === activeKey)
            : null;
          if (matched) resolvedActivePath = matched.path;
        }
        if (!resolvedActivePath && survivingTabs.length > 0) {
          resolvedActivePath = survivingTabs[0].path;
        }
        return jsonResponse(ResponseClass, {
          success: true,
          workspaceKey: stored.workspaceKey,
          tabs: survivingTabs,
          activePath: resolvedActivePath,
          found: stored.found,
        });
      } catch (err) {
        return handleApiError(ResponseClass, err);
      }
    },
    'GET'
  );

  // POST /api/workspace/tabs
  app.api(
    '/api/workspace/tabs',
    (data) => {
      try {
        assertWorkspaceGen(data);
        if (!Array.isArray(data?.tabs)) {
          return jsonResponse(
            ResponseClass,
            { success: false, error: 'Invalid tab session payload: tabs must be an array' },
            400
          );
        }
        if (
          data?.activePath !== undefined &&
          data?.activePath !== null &&
          typeof data.activePath !== 'string'
        ) {
          return jsonResponse(
            ResponseClass,
            { success: false, error: 'Invalid tab session payload: activePath must be a string' },
            400
          );
        }
        const rootPaths = security.getRootPaths();
        if (!rootPaths.length) {
          return jsonResponse(ResponseClass, {
            success: true,
            saved: false,
            workspaceKey: '',
            tabs: [],
            activePath: '',
          });
        }
        const validTabs = [];
        const seenKeys = new Set();
        for (const rawPath of data.tabs) {
          const resolved = resolveWorkspaceTabFile(rawPath);
          if (!resolved) continue;
          const key = normalizeTabPathKey(resolved);
          if (!key || seenKeys.has(key)) continue;
          seenKeys.add(key);
          validTabs.push(resolved);
        }
        let validActivePath = '';
        if (typeof data.activePath === 'string' && data.activePath.trim()) {
          const resolvedActive = resolveWorkspaceTabFile(data.activePath);
          const activeKey = resolvedActive ? normalizeTabPathKey(resolvedActive) : '';
          if (activeKey && seenKeys.has(activeKey)) {
            validActivePath = resolvedActive;
          }
        }
        const saved = tabSessions.save(rootPaths, {
          tabs: validTabs,
          activePath: validActivePath,
        });
        return jsonResponse(ResponseClass, {
          success: true,
          saved: true,
          ...saved,
        });
      } catch (err) {
        return handleApiError(ResponseClass, err);
      }
    },
    'POST'
  );
}
