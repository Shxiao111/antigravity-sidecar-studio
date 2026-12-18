import { existsSync, lstatSync, readdirSync, realpathSync, statSync, watch } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { isUnderRoot, localPathToUri, normalizeCase } from './security.mjs';

export const DEFAULT_IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  '.idea',
  '.vscode',
  '.DS_Store',
  'Thumbs.db',
  '.pytest_cache',
  '.mypy_cache',
]);

const OFFICE_TEMP_RE = /^~\$/;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
const VIDEO_EXTS = new Set(['.mp4']);
const CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.json', '.jsonl',
  '.css', '.scss', '.less', '.xml', '.yaml', '.yml',
  '.toml', '.ini', '.conf', '.sh', '.bash', '.ps1', '.bat', '.cmd',
  '.sql', '.java', '.go', '.rs', '.c', '.cpp', '.h', '.hpp', '.cs',
  '.rb', '.php', '.vue', '.svelte', '.tex', '.bib', '.txt', '.log', '.env',
]);

export function classifyFile(filename) {
  const ext = extname(filename || '').toLowerCase();
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') return 'xlsx';
  if (ext === '.pptx') return 'pptx';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.md' || ext === '.mdx' || ext === '.markdown') return 'markdown';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (CODE_EXTS.has(ext) || !ext) return 'code';
  return 'other';
}

export function isDocumentCategory(cat) {
  return cat === 'docx' || cat === 'xlsx' || cat === 'pptx' || cat === 'pdf' || cat === 'markdown' || cat === 'html';
}

export function isPreviewableCategory(cat) {
  return isDocumentCategory(cat) || cat === 'image' || cat === 'video';
}

export function isPreviewableDocOrMedia(filename) {
  return isPreviewableCategory(classifyFile(filename));
}

export function isIgnoredName(name) {
  if (!name) return false;
  if (DEFAULT_IGNORED_NAMES.has(name)) return true;
  if (OFFICE_TEMP_RE.test(name)) return true;
  return false;
}

export function isIgnoredWatchPath(relPath) {
  if (!relPath) return false;
  for (const seg of String(relPath).split(/[/\\]+/)) {
    if (seg && isIgnoredName(seg)) return true;
  }
  return false;
}

const NAME_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function sortEntries(a, b) {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return NAME_COLLATOR.compare(a.name, b.name);
}

export function listDirectory(rootPath, dirPath, { showIgnored = false } = {}) {
  let rootReal = rootPath;
  try {
    rootReal = realpathSync(rootPath);
  } catch {}
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    const ignored = isIgnoredName(entry.name);
    if (!showIgnored && ignored) continue;

    const fullPath = join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    let size = 0;
    let mtimeMs = 0;
    try {
      const lst = lstatSync(fullPath);
      if (lst.isSymbolicLink()) {
        const realTarget = realpathSync(fullPath);
        if (!isUnderRoot(realTarget, rootReal)) continue;
        const st = statSync(realTarget);
        isDir = st.isDirectory();
        size = st.size;
        mtimeMs = st.mtimeMs;
      } else {
        isDir = lst.isDirectory();
        size = lst.size;
        mtimeMs = lst.mtimeMs;
      }
    } catch {
      continue;
    }

    const relPath = relative(rootPath, fullPath).replace(/\\/g, '/');
    const ext = isDir ? '' : extname(entry.name).toLowerCase();
    items.push({
      name: entry.name,
      path: fullPath,
      relPath: relPath || entry.name,
      isDir,
      ext,
      category: isDir ? 'dir' : classifyFile(entry.name),
      size,
      mtimeMs,
      uri: localPathToUri(fullPath),
      ignored,
    });
  }
  items.sort(sortEntries);
  return items;
}

export function fuzzyScore(textLower, queryLower) {
  if (!queryLower) return 1;
  const idx = textLower.indexOf(queryLower);
  if (idx !== -1) {
    // Substring match: earlier index & shorter target score higher (range [400, 1000])
    return 1000 - Math.min(idx * 4, 400) - Math.min(textLower.length, 200);
  }
  // Subsequence match: strictly below any substring match (range [1, 399])
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let i = 0; i < textLower.length && qi < queryLower.length; i++) {
    if (textLower[i] === queryLower[qi]) {
      qi++;
      consecutive++;
      score += 10 + consecutive * 4;
    } else {
      consecutive = 0;
    }
  }
  return qi === queryLower.length ? Math.min(score, 399) : 0;
}

export function searchWorkspace(
  rootPath,
  query,
  { showIgnored = false, limit = 100, maxVisited = 8000 } = {}
) {
  const q = String(query || '').trim().toLowerCase();
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!q) return { items: [], truncated: false, scanned: 0 };

  let rootReal = rootPath;
  try {
    rootReal = realpathSync(rootPath);
  } catch {}

  const matches = [];
  const queue = [{ dir: rootPath, dirReal: rootReal, relPrefix: '' }];
  let qHead = 0;
  const visitedDirs = new Set([normalizeCase(rootReal)]);
  let scanned = 0;
  let truncated = false;

  while (qHead < queue.length) {
    const node = queue[qHead++];
    let entries;
    try {
      entries = readdirSync(node.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (scanned >= maxVisited) {
        truncated = true;
        break;
      }
      const ignored = isIgnoredName(entry.name);
      if (!showIgnored && ignored) continue;

      const fullPath = join(node.dir, entry.name);
      const isSym = entry.isSymbolicLink();
      let isDir = entry.isDirectory();
      let size = 0;
      let mtimeMs = 0;
      let realTarget = '';
      let statResolved = false;

      if (isSym) {
        try {
          realTarget = realpathSync(fullPath);
          if (!isUnderRoot(realTarget, rootReal)) continue;
          const st = statSync(realTarget);
          isDir = st.isDirectory();
          size = st.size;
          mtimeMs = st.mtimeMs;
          statResolved = true;
        } catch {
          continue;
        }
      }
      scanned++;

      const relPath = node.relPrefix ? `${node.relPrefix}/${entry.name}` : entry.name;
      const nameScore = fuzzyScore(entry.name.toLowerCase(), q);
      const pathScore = fuzzyScore(relPath.toLowerCase(), q);
      const score = Math.max(nameScore * 2, pathScore);

      if (score > 0) {
        if (!statResolved) {
          try {
            const lst = lstatSync(fullPath);
            isDir = lst.isDirectory();
            size = lst.size;
            mtimeMs = lst.mtimeMs;
          } catch {
            continue;
          }
        }
        matches.push({
          score,
          name: entry.name,
          path: fullPath,
          relPath,
          isDir,
          ext: isDir ? '' : extname(entry.name).toLowerCase(),
          category: isDir ? 'dir' : classifyFile(entry.name),
          size,
          mtimeMs,
          uri: localPathToUri(fullPath),
          ignored,
        });
      }

      if (isDir) {
        try {
          const dirReal = isSym ? realTarget : join(node.dirReal, entry.name);
          if (!isSym || isUnderRoot(dirReal, rootReal)) {
            const dKey = normalizeCase(dirReal);
            if (!visitedDirs.has(dKey)) {
              visitedDirs.add(dKey);
              queue.push({ dir: fullPath, dirReal, relPrefix: relPath });
            }
          }
        } catch {}
      }
    }
    if (truncated) break;
  }

  matches.sort((a, b) => b.score - a.score || sortEntries(a, b));
  const capped = matches.slice(0, safeLimit).map(({ score: _s, ...item }) => item);
  return {
    items: capped,
    totalMatches: matches.length,
    truncated: truncated || matches.length > safeLimit,
    scanned,
  };
}

export class WorkspaceWatcher {
  #watchers = new Map(); // normalizedRoot -> { rootPath, watcher, rev, lastChangedAt, timer, retryTimer, active, retries, degraded }

  syncRoots(rootPaths = []) {
    const wanted = new Map();
    for (const p of rootPaths) {
      if (typeof p === 'string' && existsSync(p)) {
        wanted.set(normalizeCase(p), p);
      }
    }

    for (const [key, entry] of this.#watchers.entries()) {
      if (!wanted.has(key)) {
        this.#stopEntry(entry);
        this.#watchers.delete(key);
      }
    }

    for (const [key, rootPath] of wanted.entries()) {
      const existing = this.#watchers.get(key);
      if (!existing) {
        this.#startEntry(key, rootPath, 0);
      } else if (!existing.active && !existing.retryTimer && existing.retries < 3) {
        existing.degraded = false;
        this.#scheduleRetry(key, existing);
      }
    }
  }

  #startEntry(key, rootPath, retries = 0) {
    const entry = {
      rootPath,
      watcher: null,
      rev: 1,
      lastChangedAt: Date.now(),
      timer: null,
      retryTimer: null,
      active: false,
      retries,
      degraded: false,
      pendingPaths: new Set(),
      pendingOverflow: false,
      needsOverflowOnRecover: false,
      history: [],
    };
    this.#watchers.set(key, entry);
    this.#attachWatcher(key, entry);
  }

  #attachWatcher(key, entry) {
    if (this.#watchers.get(key) !== entry || entry.degraded) return;
    this.#closeWatcherOnly(entry);
    try {
      const w = watch(entry.rootPath, { recursive: true }, (_eventType, filename) => {
        if (filename) {
          const rel = String(filename);
          if (isIgnoredWatchPath(rel)) return;
          if (!entry.pendingOverflow) {
            if (entry.pendingPaths.size >= 256) {
              entry.pendingOverflow = true;
            } else {
              entry.pendingPaths.add(resolve(entry.rootPath, rel));
            }
          }
        } else {
          entry.pendingOverflow = true;
        }
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.timer = null;
          entry.rev += 1;
          entry.lastChangedAt = Date.now();
          entry.history.push({
            rev: entry.rev,
            paths: [...entry.pendingPaths],
            overflow: entry.pendingOverflow,
          });
          if (entry.history.length > 64) {
            entry.history.splice(0, entry.history.length - 64);
          }
          entry.pendingPaths.clear();
          entry.pendingOverflow = false;
        }, 150);
      });
      w.on('error', () => {
        if (this.#watchers.get(key) !== entry) return;
        entry.active = false;
        entry.needsOverflowOnRecover = true;
        this.#closeWatcherOnly(entry);
        this.#scheduleRetry(key, entry);
      });
      entry.watcher = w;
      entry.active = true;
      if (entry.needsOverflowOnRecover) {
        entry.needsOverflowOnRecover = false;
        entry.rev += 1;
        entry.lastChangedAt = Date.now();
        entry.history.push({ rev: entry.rev, paths: [], overflow: true });
        if (entry.history.length > 64) {
          entry.history.splice(0, entry.history.length - 64);
        }
      }
    } catch {
      entry.active = false;
      entry.needsOverflowOnRecover = true;
      this.#scheduleRetry(key, entry);
    }
  }

  #scheduleRetry(key, entry) {
    if (this.#watchers.get(key) !== entry || entry.retryTimer) return;
    if (entry.retries >= 3) {
      entry.degraded = true;
      return;
    }
    entry.retries += 1;
    const delay = 1000 * Math.pow(2, entry.retries - 1);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      if (this.#watchers.get(key) === entry) {
        this.#attachWatcher(key, entry);
      }
    }, delay);
    entry.retryTimer.unref?.();
  }

  #closeWatcherOnly(entry) {
    try {
      entry.watcher?.close();
    } catch {
      // Ignore close error
    }
    entry.watcher = null;
  }

  #stopEntry(entry) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    entry.degraded = true;
    entry.active = false;
    this.#closeWatcherOnly(entry);
  }

  getState(rootPath, { sinceRev = 0 } = {}) {
    const key = normalizeCase(rootPath);
    const entry = this.#watchers.get(key);
    if (!entry) {
      return {
        rev: 0,
        lastChangedAt: 0,
        active: false,
        degraded: false,
        changedPaths: [],
        overflow: false,
      };
    }
    if (!entry.active && !entry.retryTimer && !entry.degraded && entry.retries < 3) {
      this.#scheduleRetry(key, entry);
    }
    const baseRev = Number.isInteger(sinceRev) && sinceRev > 0 ? sinceRev : 0;
    let overflow = baseRev > entry.rev;
    const changed = new Set();
    if (baseRev > 0 && baseRev < entry.rev) {
      if (!entry.history.length || entry.history[0].rev > baseRev + 1) {
        overflow = true;
      } else {
        for (const h of entry.history) {
          if (h.rev <= baseRev) continue;
          if (h.overflow) overflow = true;
          for (const p of h.paths) changed.add(p);
        }
      }
    }
    return {
      rev: entry.rev,
      lastChangedAt: entry.lastChangedAt,
      active: entry.active,
      degraded: entry.degraded,
      changedPaths: [...changed],
      overflow,
    };
  }

  closeAll() {
    for (const entry of this.#watchers.values()) {
      this.#stopEntry(entry);
    }
    this.#watchers.clear();
  }
}
