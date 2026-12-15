import { randomBytes } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, relative, resolve } from 'node:path';
import { decodeBase64Payload } from './http-helpers.mjs';
import { CONV_ID_RE, isUnderRoot, makeHttpError } from './security.mjs';

export const MAX_ANNOTATION_SNAPSHOT_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_ANNOTATION_SNAPSHOTS = 40;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let snapshotSeq = 0;

export function validatePngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw makeHttpError(400, 'Invalid PNG image payload (bad PNG signature)');
  }
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrLen !== 13 || ihdrType !== 'IHDR') {
    throw makeHttpError(400, 'Invalid PNG image payload (missing IHDR)');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 32767 || height > 32767) {
    throw makeHttpError(400, 'Invalid PNG image dimensions');
  }
  return { width, height };
}

export function sanitizeSnapshotStem(sourcePath) {
  const rawName = basename(String(sourcePath || ''));
  const ext = extname(rawName);
  const stem = ext ? rawName.slice(0, -ext.length) : rawName;
  const cleaned = stem
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || 'slide';
}

function ensureSafeSubdir(rootReal, segments) {
  let cur = rootReal;
  for (const seg of segments) {
    const next = join(cur, seg);
    const st = lstatSync(next, { throwIfNoEntry: false });
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw makeHttpError(403, 'Annotation snapshot directory is not a safe directory');
      }
    } else {
      mkdirSync(next);
    }
    const nextReal = realpathSync(next);
    if (!isUnderRoot(nextReal, rootReal)) {
      throw makeHttpError(403, 'Annotation snapshot directory escapes allowed root');
    }
    cur = nextReal;
  }
  return cur;
}

export function resolveSnapshotDirectory({
  appDataDir = '',
  cacheDir = '',
  security,
  hostConvId = '',
  requestedConvId = '',
} = {}) {
  const hostConv = typeof hostConvId === 'string' ? hostConvId.trim() : '';
  const reqConv = typeof requestedConvId === 'string' ? requestedConvId.trim() : '';

  if (reqConv && !CONV_ID_RE.test(reqConv)) {
    throw makeHttpError(400, 'Invalid conversationId');
  }
  if (hostConv && reqConv && reqConv !== hostConv) {
    throw makeHttpError(403, 'Access denied: cross-conversation annotation snapshot is forbidden');
  }

  const targetConvId = hostConv || reqConv;
  if (targetConvId && appDataDir && security?.getBrainConvDir) {
    const brainDir = security.getBrainConvDir(appDataDir, targetConvId);
    if (brainDir) {
      const targetDir = ensureSafeSubdir(brainDir, ['scratch', 'sidecar-annotations']);
      return {
        targetDir,
        baseRoot: brainDir,
        scope: 'brain-scratch',
        convId: targetConvId,
      };
    }
  }

  const resolvedCache = cacheDir ? resolve(cacheDir) : join(tmpdir(), 'sidecar-studio-cache');
  mkdirSync(resolvedCache, { recursive: true });
  const cacheReal = realpathSync(resolvedCache);
  const targetDir = ensureSafeSubdir(cacheReal, ['annotations']);
  return {
    targetDir,
    baseRoot: cacheReal,
    scope: 'cache',
    convId: targetConvId,
  };
}

export function pruneSnapshotDirLru(targetDir, maxKeep = MAX_ANNOTATION_SNAPSHOTS) {
  const cap = Number.isInteger(maxKeep) && maxKeep >= 0 ? maxKeep : MAX_ANNOTATION_SNAPSHOTS;
  const entries = [];
  for (const name of readdirSync(targetDir)) {
    if (!name.toLowerCase().endsWith('.png') || name.endsWith('.ws-tmp')) continue;
    const full = join(targetDir, name);
    try {
      const st = lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      entries.push({ name, full, mtimeMs: st.mtimeMs });
    } catch {}
  }
  if (entries.length <= cap) return 0;

  entries.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.name < b.name ? 1 : a.name > b.name ? -1 : 0;
  });

  let pruned = 0;
  for (let i = cap; i < entries.length; i++) {
    try {
      unlinkSync(entries[i].full);
      pruned += 1;
    } catch {}
  }
  return pruned;
}

export function saveAnnotationSnapshot({
  sourcePath,
  slideIndex,
  content,
  appDataDir,
  cacheDir,
  security,
  hostConvId = '',
  requestedConvId = '',
  maxKeep = MAX_ANNOTATION_SNAPSHOTS,
} = {}) {
  const parsedSlideIndex = Number(slideIndex);
  if (!Number.isInteger(parsedSlideIndex) || parsedSlideIndex < 0 || parsedSlideIndex >= 10000) {
    throw makeHttpError(400, 'Invalid slideIndex (expected non-negative integer)');
  }

  const buf = decodeBase64Payload(content, MAX_ANNOTATION_SNAPSHOT_BYTES);
  const { width, height } = validatePngBuffer(buf);

  const dirInfo = resolveSnapshotDirectory({
    appDataDir,
    cacheDir,
    security,
    hostConvId,
    requestedConvId,
  });

  const stem = sanitizeSnapshotStem(sourcePath);
  snapshotSeq = (snapshotSeq + 1) % 1000000;
  const seqStr = String(snapshotSeq).padStart(6, '0');
  const stamp = String(Date.now()).padStart(14, '0');
  const rand = randomBytes(4).toString('hex');
  const name = `${stamp}_${seqStr}_${stem}_s${parsedSlideIndex + 1}_${rand}.png`;
  const targetPath = join(dirInfo.targetDir, name);

  if (!isUnderRoot(targetPath, dirInfo.targetDir)) {
    throw makeHttpError(403, 'Resolved snapshot path escapes target directory');
  }

  const tmpPath = `${targetPath}.${process.pid}.${rand}.ws-tmp`;
  let ownsTemp = false;
  try {
    const fd = openSync(tmpPath, 'wx');
    ownsTemp = true;
    try {
      writeFileSync(fd, buf);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
    ownsTemp = false;
  } finally {
    if (ownsTemp) {
      try { unlinkSync(tmpPath); } catch {}
    }
  }

  const pruned = pruneSnapshotDirLru(dirInfo.targetDir, maxKeep);
  const relPath = relative(dirInfo.baseRoot, targetPath).replace(/\\/g, '/');

  return {
    path: targetPath,
    relPath,
    name,
    size: buf.length,
    width,
    height,
    slideIndex: parsedSlideIndex,
    scope: dirInfo.scope,
    pruned,
  };
}
