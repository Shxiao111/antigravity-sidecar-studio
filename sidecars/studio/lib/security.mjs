import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CONV_ID_RE = /^[0-9a-f-]{8,64}$/i;
export const CACHE_KEY_RE = /^[a-f0-9]{16,64}$/i;
export const ALLOWED_EXTERNAL_PREVIEW_EXTS = new Set([
  '.md', '.markdown', '.txt', '.html', '.htm',
  '.docx', '.xlsx', '.xls', '.csv', '.pptx', '.pdf',
  '.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif', '.bmp', '.ico',
  '.mp4',
]);
export const MAX_EXTERNAL_PREVIEW_FILES = 32;
const IS_WIN = process.platform === 'win32';
const SYSTEM_GENERATED = '.system_generated';
const SENSITIVE_PREVIEW_SEGMENTS = new Set([SYSTEM_GENERATED, '.ssh', '.gnupg', '.aws', '.kube']);

export function resolveAppDataDir() {
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execDataDir) {
    for (let d = execDataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        return dirname(d);
      }
    }
  }
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  return resolve(geminiDir, process.env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
}

export function normalizeCase(p) {
  return IS_WIN ? p.toLowerCase() : p;
}

export function normalizeWinDevicePrefix(p) {
  if (!IS_WIN || typeof p !== 'string') return p;
  if (/^\\\\\?\\UNC\\/i.test(p)) return '\\\\' + p.slice(8);
  if (/^\\\\\?\\[A-Za-z]:[\\/]/i.test(p)) return p.slice(4);
  if (/^\\\\[.?]\\/.test(p)) return '';
  return p;
}

export function uriToLocalPath(input) {
  if (typeof input !== 'string') return '';
  let s = input.trim();
  if (!s) return '';
  if (s.includes('\0') || s.length > 4096) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      s = fileURLToPath(s);
    } catch {
      return '';
    }
  }
  s = normalizeWinDevicePrefix(s);
  if (!s) return '';
  try {
    const resolved = resolve(s);
    return normalizeWinDevicePrefix(resolved);
  } catch {
    return '';
  }
}

export function localPathToUri(p) {
  try {
    return pathToFileURL(p).href;
  } catch {
    return '';
  }
}

export function isUnderRoot(targetReal, rootReal) {
  const t = normalizeCase(targetReal);
  const r = normalizeCase(rootReal);
  if (t === r) return true;
  const prefix = r.endsWith(sep) ? r : r + sep;
  return t.startsWith(prefix);
}

export function makeHttpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

function tryRealPath(path) {
  if (!path) return '';
  try {
    return normalizeWinDevicePrefix(realpathSync(path));
  } catch {
    return '';
  }
}

function resolveWithExistingAncestor(localPath) {
  if (!localPath) return '';
  const trailing = [];
  let cur = localPath;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return '';
    trailing.push(basename(cur));
    cur = parent;
  }
  const ancestorReal = tryRealPath(cur);
  if (!ancestorReal) return '';
  if (trailing.length === 0) return ancestorReal;
  return join(ancestorReal, ...trailing.reverse());
}

function pathSegments(path) {
  return path.split(/[/\\]+/).filter(Boolean);
}

function normalizedSegment(segment) {
  const lower = segment.toLowerCase();
  return IS_WIN ? lower.replace(/[. ]+$/, '') : lower;
}

function getBrainRoots(appDataDir) {
  const local = appDataDir ? resolve(appDataDir, 'brain') : '';
  return { local, real: tryRealPath(local) };
}

function isInBrain(path, brainRoots) {
  return [brainRoots.local, brainRoots.real].some((root) => root && isUnderRoot(path, root));
}

function isBrainSystemGeneratedPath(path, convDir) {
  if (!convDir) return false;
  if (isUnderRoot(path, convDir) && pathSegments(relative(convDir, path))
    .some((segment) => normalizedSegment(segment) === SYSTEM_GENERATED)) {
    return true;
  }
  const sysGenReal = tryRealPath(join(convDir, SYSTEM_GENERATED));
  return Boolean(sysGenReal && isUnderRoot(path, sysGenReal));
}

function externalPreviewLocalPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const input = rawPath.trim();
  if (!isAbsolute(input) && !/^file:\/\//i.test(input)) return '';
  const local = uriToLocalPath(rawPath);
  if (!local || /^\\\\[.?]\\/.test(local)) return '';
  return isAbsolute(local) && !local.includes('\0') && local.length <= 4096 ? local : '';
}

const SYSTEM_ROOTS = (() => {
  if (!IS_WIN) return ['/etc', '/private/etc', '/proc', '/sys', '/dev'];
  const sysRoot = resolve(process.env.SystemRoot || 'C:\\Windows');
  const real = tryRealPath(sysRoot);
  return real && real !== sysRoot ? [sysRoot, real] : [sysRoot];
})();

function isBlockedExternalPreviewPath(absPath, appDataDir = '') {
  const normAbs = normalizeWinDevicePrefix(absPath);
  if (!normAbs) return true;
  if (SYSTEM_ROOTS.some((root) => root && isUnderRoot(normAbs, root))) return true;
  if (IS_WIN && /^\\\\(?:localhost|127\.0\.0\.1)\\(?:admin\$|[a-z]\$\\windows(?:\\|$))/i.test(normAbs)) {
    return true;
  }

  const brainRoots = getBrainRoots(appDataDir);
  const brainRoot = [brainRoots.local, brainRoots.real]
    .find((root) => root && isUnderRoot(normAbs, root));
  const sensitivePath = brainRoot ? relative(brainRoot, normAbs) : normAbs;
  if (pathSegments(sensitivePath).some((segment) => SENSITIVE_PREVIEW_SEGMENTS.has(normalizedSegment(segment)))) {
    return true;
  }
  if (sensitivePath !== normAbs
    && pathSegments(normAbs).some((segment) => SENSITIVE_PREVIEW_SEGMENTS.has(normalizedSegment(segment)))) {
    return true;
  }
  return false;
}

function parseEnvWorkspaceList() {
  const out = [];
  for (const key of [
    'ANTIGRAVITY_WORKSPACE_ROOTS',
    'ANTIGRAVITY_WORKSPACE_DIR',
    'ANTIGRAVITY_PROJECT_ROOT',
  ]) {
    const raw = process.env[key];
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (key === 'ANTIGRAVITY_WORKSPACE_ROOTS' && trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) {
          out.push(...arr);
          continue;
        }
      } catch {}
    }
    const parts = trimmed.split(/[;\r\n,]+/);
    for (const p of parts) {
      const s = p.trim();
      if (s) out.push(s);
    }
  }
  return out;
}

export class SecurityManager {
  #roots = new Map(); // normalizedRealPath -> { path, uri, name }
  #hostLockedRoots = new Map(); // normalizedRealPath -> { path, uri, name }
  #previewFiles = new Map(); // normalizedRealPath -> realPath
  #cachedRootPaths = [];
  #generation = 0;

  constructor({ hostWorkspaceUris } = {}) {
    const envUris = Array.isArray(hostWorkspaceUris) ? hostWorkspaceUris : parseEnvWorkspaceList();
    for (const raw of envUris) {
      const local = uriToLocalPath(raw);
      if (!local || !isAbsolute(local)) continue;
      try {
        if (!existsSync(local)) continue;
        const real = realpathSync(local);
        if (!statSync(real).isDirectory()) continue;
        const key = normalizeCase(real);
        if (!this.#hostLockedRoots.has(key)) {
          const entry = {
            path: real,
            uri: localPathToUri(real),
            name: basename(real) || real,
          };
          this.#hostLockedRoots.set(key, entry);
          this.#roots.set(key, entry);
        }
      } catch {}
    }
    if (this.#roots.size > 0) {
      this.#generation = 1;
    }
    this.#cachedRootPaths = Array.from(this.#roots.values(), (r) => r.path);
  }

  getGeneration() {
    return this.#generation;
  }

  hasHostLockedRoots() {
    return this.#hostLockedRoots.size > 0;
  }

  registerWorkspaceUris(uris = [], { generation } = {}) {
    if (generation != null) {
      const genNum = Number(generation);
      if (!Number.isInteger(genNum) || genNum < this.#generation) {
        return {
          applied: false,
          generation: this.#generation,
          roots: this.getRoots(),
        };
      }
    }

    const next = new Map();
    const list = Array.isArray(uris) ? uris : [];
    const lockedList = Array.from(this.#hostLockedRoots.values());

    for (const raw of list) {
      const local = uriToLocalPath(raw);
      if (!local || !isAbsolute(local)) continue;
      try {
        if (!existsSync(local)) continue;
        const real = realpathSync(local);
        const st = statSync(real);
        if (!st.isDirectory()) continue;
        if (lockedList.length > 0 && !lockedList.some((hr) => isUnderRoot(real, hr.path))) {
          continue;
        }
        const key = normalizeCase(real);
        if (!next.has(key)) {
          next.set(key, {
            path: real,
            uri: localPathToUri(real),
            name: basename(real) || real,
          });
        }
      } catch {
        // Ignore unreadable/missing workspace folder
      }
    }
    this.#roots = next;
    this.#cachedRootPaths = Array.from(next.values(), (r) => r.path);
    this.#generation += 1;
    return {
      applied: true,
      generation: this.#generation,
      roots: this.getRoots(),
    };
  }

  getRoots() {
    return Array.from(this.#roots.values());
  }

  getAllowedRoots() {
    return this.getRoots();
  }

  getRootPaths() {
    return this.#cachedRootPaths.slice();
  }

  getBrainConvDir(appDataDir, convId) {
    if (!appDataDir || !convId || !CONV_ID_RE.test(String(convId).trim())) {
      return null;
    }
    const brainRootPath = join(appDataDir, 'brain');
    const candidate = join(brainRootPath, String(convId).trim());
    try {
      if (!existsSync(brainRootPath) || !existsSync(candidate)) return null;
      const brainRootReal = realpathSync(brainRootPath);
      const real = realpathSync(candidate);
      if (normalizeCase(real) === normalizeCase(brainRootReal) || !isUnderRoot(real, brainRootReal)) return null;
      return statSync(real).isDirectory() ? real : null;
    } catch {
      return null;
    }
  }

  isAllowedCrossConvBrainPath(absOrRealPath, appDataDir, { mustExist = true } = {}) {
    if (!appDataDir || !absOrRealPath) return false;
    const { local, real } = getBrainRoots(appDataDir);
    if (!real) return false;
    const matchedRoot = isUnderRoot(absOrRealPath, real) ? real : local;
    if ((mustExist && matchedRoot !== real) || !isUnderRoot(absOrRealPath, matchedRoot)) return false;
    const rel = relative(matchedRoot, absOrRealPath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
    const [convId, ...artifactParts] = pathSegments(rel);
    if (!CONV_ID_RE.test(convId) || !artifactParts.length) return false;
    if (artifactParts.some((segment) => normalizedSegment(segment) === SYSTEM_GENERATED)) return false;

    const convDirReal = this.getBrainConvDir(appDataDir, convId);
    if (!convDirReal || (mustExist && !isUnderRoot(absOrRealPath, convDirReal))) return false;
    return !isBrainSystemGeneratedPath(absOrRealPath, convDirReal);
  }

  canRequestExternalPreview(rawPath, { appDataDir = '' } = {}) {
    if (this.hasHostLockedRoots()) return false;
    const local = externalPreviewLocalPath(rawPath);
    // Never resolve or stat the requested file when building a denial for an unauthenticated GET.
    return Boolean(local && ALLOWED_EXTERNAL_PREVIEW_EXTS.has(extname(local).toLowerCase())
      && !isBlockedExternalPreviewPath(local, appDataDir));
  }

  allowPreviewFile(rawPath, { appDataDir = '' } = {}) {
    const denied = (message) => makeHttpError(403, message, {
      code: 'ACCESS_DENIED', canRequestExternalPreview: false,
    });
    if (this.hasHostLockedRoots()) {
      throw denied('External preview is disabled when workspace roots are host-locked');
    }
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw makeHttpError(400, 'Missing path parameter');
    }
    if (rawPath.includes('\0') || rawPath.length > 4096) {
      throw denied('Invalid path characters or length');
    }
    const local = externalPreviewLocalPath(rawPath);
    if (!local) throw denied('Path must be an absolute local path or file URI');
    const sensitiveError = 'Access denied: sensitive system or internal path cannot be previewed';
    if (isBlockedExternalPreviewPath(local, appDataDir)) throw denied(sensitiveError);
    if (!existsSync(local)) {
      throw makeHttpError(404, 'File not found', { code: 'NOT_FOUND', canRequestExternalPreview: false });
    }
    const real = tryRealPath(local);
    if (!real) throw denied('Failed to resolve path');
    let stat;
    try {
      stat = statSync(real);
    } catch {
      throw denied('Unable to inspect file');
    }
    if (!stat.isFile()) throw makeHttpError(400, 'Expected a regular file');
    if (!ALLOWED_EXTERNAL_PREVIEW_EXTS.has(extname(real).toLowerCase())) {
      throw denied('Access denied: unsupported file type for external read-only preview');
    }
    if (isBlockedExternalPreviewPath(real, appDataDir)) throw denied(sensitiveError);

    const key = normalizeCase(real);
    this.#previewFiles.delete(key);
    this.#previewFiles.set(key, real);
    if (this.#previewFiles.size > MAX_EXTERNAL_PREVIEW_FILES) {
      this.#previewFiles.delete(this.#previewFiles.keys().next().value);
    }
    return { path: real };
  }

  isPreviewFileAllowed(absOrRealPath) {
    return typeof absOrRealPath === 'string' && this.#previewFiles.has(normalizeCase(absOrRealPath));
  }

  getPreviewFilePaths() {
    return Array.from(this.#previewFiles.values());
  }

  assertAllowedRoot(rawRoot) {
    const local = uriToLocalPath(rawRoot);
    if (!local || !isAbsolute(local)) {
      throw makeHttpError(403, 'Invalid or unregistered workspace root');
    }
    let real;
    try {
      real = realpathSync(local);
    } catch {
      throw makeHttpError(403, 'Workspace root does not exist');
    }
    const entry = this.#roots.get(normalizeCase(real));
    if (!entry) {
      throw makeHttpError(403, 'Workspace root is not registered');
    }
    return entry.path;
  }

  assertAllowedPath(
    rawPath,
    {
      appDataDir = '',
      convId = '',
      mustExist = true,
      expectDir = false,
      expectFile = false,
      allowBrain = true,
      allowCrossConvBrain = false,
      allowExternalPreview = false,
      allowBrainSystemGenerated = allowBrain,
    } = {}
  ) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw makeHttpError(400, 'Missing path parameter');
    }
    if (rawPath.includes('\0') || rawPath.length > 4096) {
      throw makeHttpError(403, 'Invalid path characters or length');
    }
    const local = uriToLocalPath(rawPath);
    if (!local || !isAbsolute(local)) {
      throw makeHttpError(403, 'Path must be an absolute local path or file URI');
    }

    const roots = this.getRootPaths();
    const brainRoots = getBrainRoots(appDataDir);
    const activeBrainDir = this.getBrainConvDir(appDataDir, convId);
    const activeBrainLocal = activeBrainDir && join(brainRoots.local, String(convId).trim());
    if (allowBrain && activeBrainDir) roots.push(activeBrainDir);

    const isOtherConvBrain = (path) => isInBrain(path, brainRoots) && !(activeBrainDir
      && (isUnderRoot(path, activeBrainDir) || isUnderRoot(path, activeBrainLocal)));
    const localIsOtherConvBrain = isOtherConvBrain(local);
    const isTargetAllowed = (candidate, targetMustExist) => {
      const isOtherBrain = isOtherConvBrain(candidate);
      // Workspace registrations and external grants cannot enlarge the cross-conversation boundary.
      if (localIsOtherConvBrain || isOtherBrain) {
        return allowCrossConvBrain && isOtherBrain
          && (!localIsOtherConvBrain || this.isAllowedCrossConvBrainPath(local, appDataDir, { mustExist: false }))
          && this.isAllowedCrossConvBrainPath(candidate, appDataDir, { mustExist: targetMustExist });
      }
      if (!allowBrainSystemGenerated && (isBrainSystemGeneratedPath(local, activeBrainLocal)
        || isBrainSystemGeneratedPath(candidate, activeBrainDir))) return false;
      return roots.some((root) => isUnderRoot(candidate, root))
        || (allowExternalPreview && this.isPreviewFileAllowed(candidate));
    };
    const buildOutsideError = () => {
      const canRequest = Boolean(allowExternalPreview && !localIsOtherConvBrain
        && this.canRequestExternalPreview(rawPath, { appDataDir }));
      return makeHttpError(403, 'Access denied: path outside allowed workspace or conversation brain', {
        code: canRequest ? 'OUTSIDE_WORKSPACE' : 'ACCESS_DENIED',
        canRequestExternalPreview: canRequest,
      });
    };

    if (
      IS_WIN &&
      /^\\\\/.test(local) &&
      !roots.some((root) => isUnderRoot(local, root)) &&
      !(allowExternalPreview && this.isPreviewFileAllowed(local))
    ) {
      throw buildOutsideError();
    }

    const exists = existsSync(local);
    const real = exists ? tryRealPath(local) : resolveWithExistingAncestor(local);
    if (!real || !isTargetAllowed(real, exists)) throw buildOutsideError();
    if (mustExist && !exists) {
      throw makeHttpError(404, 'File or directory not found', { code: 'NOT_FOUND', canRequestExternalPreview: false });
    }

    if (mustExist) {
      let st;
      try {
        st = statSync(real);
      } catch {
        throw makeHttpError(404, 'Unable to stat path');
      }
      if (expectDir && !st.isDirectory()) {
        throw makeHttpError(400, 'Expected a directory');
      }
      if (expectFile && !st.isFile()) {
        throw makeHttpError(400, 'Expected a regular file');
      }
    }

    return real;
  }

  classifyAccessScope(realPath, {
    appDataDir = '', convId = '', allowCrossConvBrain = false, allowExternalPreview = false,
  } = {}) {
    const activeBrainDir = this.getBrainConvDir(appDataDir, convId);
    const inActiveBrain = Boolean(activeBrainDir && isUnderRoot(realPath, activeBrainDir));
    const isOtherConvBrain = !inActiveBrain && isInBrain(realPath, getBrainRoots(appDataDir));
    const isSysGen = inActiveBrain && isBrainSystemGeneratedPath(realPath, activeBrainDir);
    if (!isOtherConvBrain && !isSysGen && this.getRootPaths().some((root) => isUnderRoot(realPath, root))) {
      return { accessScope: 'workspace', canSave: true, canSaveAs: true, canOpenLocal: true, readOnly: false };
    }
    if (inActiveBrain) {
      return { accessScope: 'brain', canSave: false, canSaveAs: !isSysGen, canOpenLocal: !isSysGen, readOnly: true };
    }
    const readOnly = { canSave: false, canSaveAs: false, canOpenLocal: false, readOnly: true };
    if (isOtherConvBrain) {
      return allowCrossConvBrain && this.isAllowedCrossConvBrainPath(realPath, appDataDir, { mustExist: false })
        ? { accessScope: 'cross-conv-brain', ...readOnly }
        : null;
    }
    if (allowExternalPreview && this.isPreviewFileAllowed(realPath)) {
      return { accessScope: 'external-preview', ...readOnly };
    }
    return null;
  }

  isAllowedPath(rawPath, opts) {
    try {
      this.assertAllowedPath(rawPath, opts);
      return true;
    } catch {
      return false;
    }
  }

  isValidCacheKey(key) {
    return typeof key === 'string' && CACHE_KEY_RE.test(key);
  }
}
