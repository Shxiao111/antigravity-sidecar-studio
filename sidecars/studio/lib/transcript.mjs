import {
  existsSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { clearConversationIdCache, resolveConversationId } from './conversation-id.mjs';
import {
  CONV_ID_RE,
  isUnderRoot,
  localPathToUri,
  normalizeCase,
  uriToLocalPath,
} from './security.mjs';
import {
  getCachedTranscriptObjects,
  getFullStepOffsets,
  MAX_FULL_STEP_INDEX_BYTES,
  parseJsonlLines,
  readFileSlice,
  scanFullStepStreaming,
} from './transcript-jsonl.mjs';
import { classifyFile, isPreviewableCategory, isPreviewableDocOrMedia } from './workspace.mjs';

export { clearConversationIdCache, parseJsonlLines, resolveConversationId };

const WIN_PATH_RE = /([A-Za-z]:\\[^\s"'`<>|*?]+?\.[A-Za-z0-9]{1,10})/g;
const UNIX_OR_URI_PATH_RE = /file:\/\/\/[^\s"'`<>)]+/gi;
const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'save_file',
]);

export function unquoteArg(val) {
  if (typeof val !== 'string') return val == null ? '' : String(val);
  const s = val.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function getTranscriptFile(appDataDir, convId, full = false) {
  if (!CONV_ID_RE.test(String(convId || ''))) return '';
  const brainRoot = join(appDataDir, 'brain');
  const convDir = join(brainRoot, convId);
  const target = join(
    convDir,
    '.system_generated',
    'logs',
    full ? 'transcript_full.jsonl' : 'transcript.jsonl'
  );
  try {
    if (existsSync(brainRoot) && existsSync(convDir)) {
      const realBrain = realpathSync(brainRoot);
      const realConv = realpathSync(convDir);
      if (!isUnderRoot(realConv, realBrain)) return '';
      if (existsSync(target)) {
        const realTarget = realpathSync(target);
        if (!isUnderRoot(realTarget, realConv)) return '';
      }
    }
  } catch {
    return '';
  }
  return target;
}

function resolveCandidateFile(rawCandidate, ctx) {
  const { workspaceRoots = [], security, appDataDir, convId, resolvedCache } = ctx;
  if (!rawCandidate || typeof rawCandidate !== 'string') return null;
  let cleaned = rawCandidate.trim().replace(/^["'`(<]+|[>"'`),.;:!?]+$/g, '');
  if (!cleaned || cleaned.length > 512) return null;

  if (resolvedCache && resolvedCache.has(cleaned)) {
    return resolvedCache.get(cleaned);
  }

  const tryPaths = [];
  if (/^file:\/\//i.test(cleaned)) {
    const local = uriToLocalPath(cleaned);
    if (local) tryPaths.push(local);
  } else if (isAbsolute(cleaned)) {
    tryPaths.push(resolve(cleaned));
  } else {
    for (const root of workspaceRoots) {
      tryPaths.push(resolve(root, cleaned));
    }
  }

  let resolved = null;
  for (const cand of tryPaths) {
    try {
      resolved = security.assertAllowedPath(cand, {
        appDataDir,
        convId,
        mustExist: true,
        expectFile: true,
      });
      break;
    } catch {
      // Not allowed or missing
    }
  }
  if (resolvedCache) resolvedCache.set(cleaned, resolved);
  return resolved;
}

function buildFileMeta(absPath, workspaceRoots, metaCache = null) {
  const cacheKey = metaCache ? normalizeCase(absPath) : '';
  if (metaCache && metaCache.has(cacheKey)) {
    return metaCache.get(cacheKey);
  }
  let st;
  try {
    st = statSync(absPath);
  } catch {
    if (metaCache) metaCache.set(cacheKey, null);
    return null;
  }
  const name = basename(absPath);
  const category = classifyFile(name);
  let relPath = name;
  for (const root of workspaceRoots) {
    const rel = relative(root, absPath);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      relPath = rel.replace(/\\/g, '/');
      break;
    }
  }
  const meta = {
    name,
    path: absPath,
    relPath,
    ext: extname(name).toLowerCase(),
    category,
    isDoc: isPreviewableCategory(category),
    size: st.size,
    mtimeMs: st.mtimeMs,
    uri: localPathToUri(absPath),
  };
  if (metaCache) metaCache.set(cacheKey, meta);
  return meta;
}

function summarizeToolCall(tc) {
  const name = tc?.name || '';
  const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
  const explicit = unquoteArg(args.toolSummary) || unquoteArg(args.toolAction);
  if (explicit) return explicit;
  const target = unquoteArg(args.Path || args.AbsolutePath || args.TargetFile || args.DirectoryPath);
  if (target) return `${name}: ${basename(target)}`;
  const cmd = unquoteArg(args.CommandLine);
  if (cmd) return `${name}: ${cmd.slice(0, 72)}${cmd.length > 72 ? '…' : ''}`;
  const query = unquoteArg(args.Query || args.query);
  if (query) return `${name}: ${query}`;
  return name;
}

function extractThinkingHeading(thinking) {
  if (typeof thinking !== 'string' || !thinking) return '';
  const matches = [...thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{2,96})\*\*\s*(?=\n|$)/g)];
  return matches.length ? matches[matches.length - 1][1].trim() : '';
}

function extractPathsFromText(text) {
  if (typeof text !== 'string' || !text) return [];
  const found = [];
  for (const m of text.matchAll(UNIX_OR_URI_PATH_RE)) found.push(m[0]);
  for (const m of text.matchAll(WIN_PATH_RE)) found.push(m[1]);
  // Quoted doc filenames/relative paths
  const relDocRe = /["'`]([^"'`\r\n]{1,220}\.(?:docx|xlsx|xls|csv|pptx|pdf|md|html?|mp4))["'`]/gi;
  for (const m of text.matchAll(relDocRe)) found.push(m[1]);
  return found;
}

function extractFilesFromStep(step, ctx) {
  const seen = new Map();
  const addRaw = (raw, sourceTool = '') => {
    const resolved = resolveCandidateFile(raw, ctx);
    if (!resolved) return;
    const key = normalizeCase(resolved);
    if (!seen.has(key)) {
      const meta = buildFileMeta(resolved, ctx.workspaceRoots, ctx.metaCache);
      if (meta) seen.set(key, { ...meta, sourceTool });
    }
  };

  if (Array.isArray(step.tool_calls)) {
    for (const tc of step.tool_calls) {
      const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
      for (const k of ['Path', 'AbsolutePath', 'TargetFile', 'FilePath', 'OutputPath']) {
        if (args[k]) addRaw(unquoteArg(args[k]), tc.name || '');
      }
      if (args.CommandLine) {
        const cmd = unquoteArg(args.CommandLine);
        for (const p of extractPathsFromText(cmd)) {
          if (isPreviewableDocOrMedia(p)) addRaw(p, tc.name || '');
        }
      }
    }
  }

  if (Array.isArray(step.media)) {
    for (const m of step.media) {
      if (m?.uri) addRaw(m.uri, 'media');
    }
  }

  for (const p of extractPathsFromText(step.content || '')) {
    if (isPreviewableDocOrMedia(p) || /\\/.test(p)) addRaw(p, 'content');
  }

  return Array.from(seen.values());
}

function classifyStepKind(step) {
  const t = String(step.type || '');
  const st = String(step.status || '');
  if (t === 'ERROR_MESSAGE' || st === 'ERROR') return 'error';
  if (t === 'USER_INPUT') return 'user';
  if (t === 'PLANNER_RESPONSE') return 'assistant';
  if (t === 'GENERIC' || t === 'TOOL_RESULT') return 'tool_result';
  return 'system';
}

function formatNormalizedStep(step, lineIndex, ctx) {
  const toolCalls = Array.isArray(step.tool_calls)
    ? step.tool_calls.map((tc) => {
        const cleanedArgs = {};
        if (tc?.args && typeof tc.args === 'object') {
          for (const [k, v] of Object.entries(tc.args)) {
            cleanedArgs[k] = typeof v === 'string' ? unquoteArg(v) : v;
          }
        }
        return {
          id: tc?.id || '',
          name: tc?.name || '',
          summary: summarizeToolCall(tc),
          args: cleanedArgs,
        };
      })
    : [];

  const truncatedFields = Array.isArray(step.truncated_fields) ? step.truncated_fields : [];
  return {
    lineIndex,
    step_index: Number.isFinite(step.step_index) ? step.step_index : lineIndex,
    source: String(step.source || ''),
    type: String(step.type || ''),
    status: String(step.status || ''),
    created_at: String(step.created_at || ''),
    kind: classifyStepKind(step),
    content: typeof step.content === 'string' ? step.content : '',
    thinking: typeof step.thinking === 'string' ? step.thinking : '',
    thinkingHeading: extractThinkingHeading(step.thinking),
    tool_calls: toolCalls,
    error: typeof step.error === 'string' ? step.error : '',
    media: Array.isArray(step.media) ? step.media : [],
    truncated_fields: truncatedFields,
    hasFull: truncatedFields.length > 0,
    files: extractFilesFromStep(step, ctx),
  };
}



export function readTranscriptSteps(
  appDataDir,
  requestedId,
  { afterLine = 0, prevSig = '', force = false, security, workspaceRoots = [] } = {}
) {
  const { conversationId, source } = resolveConversationId(appDataDir, requestedId);
  if (!conversationId) {
    return {
      conversationId: '',
      source,
      exists: false,
      sig: '',
      totalLines: 0,
      reset: true,
      steps: [],
    };
  }

  const file = getTranscriptFile(appDataDir, conversationId, false);
  if (!file || !existsSync(file)) {
    return {
      conversationId,
      source,
      exists: false,
      sig: '',
      totalLines: 0,
      reset: true,
      steps: [],
    };
  }

  let st;
  try {
    st = statSync(file);
  } catch {
    return {
      conversationId,
      source,
      exists: false,
      sig: '',
      totalLines: 0,
      reset: true,
      steps: [],
    };
  }

  const sig = `${conversationId}:${Math.round(st.mtimeMs * 1000)}:${st.size}`;
  const prevConvFromSig =
    typeof prevSig === 'string' && prevSig.includes(':')
      ? prevSig.slice(0, prevSig.indexOf(':'))
      : '';
  const convChanged = Boolean(prevConvFromSig && prevConvFromSig !== conversationId);

  if (!force && prevSig && prevSig === sig) {
    return {
      conversationId,
      source,
      exists: true,
      unchanged: true,
      sig,
    };
  }

  let parsedObjects = null;
  try {
    const bypassCache = force === true || (afterLine === 0 && !prevSig);
    parsedObjects = getCachedTranscriptObjects(appDataDir, conversationId, file, st, { bypassCache });
  } catch {
    return {
      conversationId,
      source,
      exists: false,
      sig: '',
      totalLines: 0,
      reset: true,
      steps: [],
    };
  }

  const ctx = {
    workspaceRoots,
    security,
    appDataDir,
    convId: conversationId,
    resolvedCache: new Map(),
    metaCache: new Map(),
  };
  const startFrom = !convChanged && Number.isFinite(afterLine) && afterLine > 0 ? afterLine : 0;
  const reset = startFrom === 0 || parsedObjects.length < startFrom || convChanged;
  const slice = reset ? parsedObjects : parsedObjects.slice(startFrom);
  const steps = slice.map((obj, idx) =>
    formatNormalizedStep(obj, reset ? idx : startFrom + idx, ctx)
  );

  return {
    conversationId,
    source,
    exists: true,
    unchanged: false,
    sig,
    totalLines: parsedObjects.length,
    reset,
    steps,
  };
}



export async function readFullTranscriptStep(appDataDir, requestedId, stepIndex) {
  const { conversationId } = resolveConversationId(appDataDir, requestedId);
  if (!conversationId) return null;
  const targetIdx = Number(stepIndex);
  if (!Number.isFinite(targetIdx) || targetIdx < 0) return null;

  for (const useFull of [true, false]) {
    const path = getTranscriptFile(appDataDir, conversationId, useFull);
    if (!path || !existsSync(path)) continue;
    try {
      const st = statSync(path);
      if (st.size > MAX_FULL_STEP_INDEX_BYTES) {
        const hit = await scanFullStepStreaming(path, conversationId, useFull, targetIdx);
        if (hit) return hit;
        continue;
      }
      const offsets = getFullStepOffsets(path, st);
      const span = offsets.get(targetIdx);
      if (!span) continue;
      const line = readFileSlice(path, span.start, span.end).toString('utf8');
      const obj = JSON.parse(line);
      const idx = Number.isFinite(obj?.step_index) ? obj.step_index : targetIdx;
      if (idx === targetIdx) {
        return {
          conversationId,
          fromFullFile: useFull,
          step_index: idx,
          content: typeof obj.content === 'string' ? obj.content : '',
          thinking: typeof obj.thinking === 'string' ? obj.thinking : '',
          tool_calls: Array.isArray(obj.tool_calls) ? obj.tool_calls : [],
          error: typeof obj.error === 'string' ? obj.error : '',
        };
      }
    } catch {
      const hit = await scanFullStepStreaming(path, conversationId, useFull, targetIdx);
      if (hit) return hit;
    }
  }

  return null;
}

const producedCache = new Map(); // key -> { sig, docs }

export function extractProducedDocs(
  appDataDir,
  requestedId,
  { security, workspaceRoots = [] } = {}
) {
  const { conversationId, source } = resolveConversationId(appDataDir, requestedId);
  if (!conversationId) {
    return { conversationId: '', source, docs: [] };
  }

  const file = getTranscriptFile(appDataDir, conversationId, false);
  const brainDir = security.getBrainConvDir(appDataDir, conversationId);
  let brainSig = '0';
  if (brainDir) {
    try {
      brainSig = String(Math.round(statSync(brainDir).mtimeMs * 1000));
    } catch {}
  }
  const rootsSig = workspaceRoots.map((r) => normalizeCase(r)).join('|');
  const cacheKey = `${appDataDir}::${conversationId}`;
  let sig = `none|${brainSig}|${rootsSig}`;
  let parsedObjects = [];
  if (file && existsSync(file)) {
    try {
      const st = statSync(file);
      sig = `${Math.round(st.mtimeMs * 1000)}:${st.size}|${brainSig}|${rootsSig}`;
      const hit = producedCache.get(cacheKey);
      if (hit && hit.sig === sig) {
        const refreshed = [];
        for (const doc of hit.docs) {
          try {
            const dst = statSync(doc.path);
            if (dst.isFile()) {
              refreshed.push({ ...doc, size: dst.size, mtimeMs: dst.mtimeMs });
            }
          } catch {}
        }
        return { conversationId, source, docs: refreshed };
      }
      parsedObjects = getCachedTranscriptObjects(appDataDir, conversationId, file, st, {
        bypassCache: false,
      });
    } catch {}
  }

  const found = new Map(); // normalizedPath -> docInfo
  const ctx = {
    workspaceRoots,
    security,
    appDataDir,
    convId: conversationId,
    resolvedCache: new Map(),
    metaCache: new Map(),
  };

  const upsertDoc = (absPath, { tool = '', createdAt = '', stepIndex = 0, priority = 1 }) => {
    const key = normalizeCase(absPath);
    const meta = buildFileMeta(absPath, workspaceRoots, ctx.metaCache);
    if (!meta) return;
    const prev = found.get(key);
    if (!prev || priority >= prev.priority || meta.mtimeMs > prev.mtimeMs) {
      found.set(key, {
        ...meta,
        sourceTool: tool || prev?.sourceTool || '',
        createdAt: createdAt || prev?.createdAt || '',
        stepIndex: Math.max(stepIndex, prev?.stepIndex || 0),
        priority: Math.max(priority, prev?.priority || 0),
      });
    }
  };

  for (let i = 0; i < parsedObjects.length; i++) {
    const step = parsedObjects[i];
    if (!step || typeof step !== 'object') continue;
    const stepIndex = Number.isFinite(step.step_index) ? step.step_index : i;
    const createdAt = String(step.created_at || '');

    if (Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        const toolName = String(tc?.name || '');
        const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
        const isWrite = WRITE_TOOLS.has(toolName);
        for (const k of ['Path', 'AbsolutePath', 'TargetFile', 'FilePath', 'OutputPath']) {
          if (!args[k]) continue;
          const resolved = resolveCandidateFile(unquoteArg(args[k]), ctx);
          if (!resolved) continue;
          if (isWrite || isPreviewableDocOrMedia(resolved)) {
            upsertDoc(resolved, {
              tool: toolName,
              createdAt,
              stepIndex,
              priority: isWrite ? 3 : 1,
            });
          }
        }
        if (toolName === 'run_command' && args.CommandLine) {
          const cmd = unquoteArg(args.CommandLine);
          for (const p of extractPathsFromText(cmd)) {
            if (!isPreviewableDocOrMedia(p)) continue;
            const resolved = resolveCandidateFile(p, ctx);
            if (resolved) {
              upsertDoc(resolved, {
                tool: 'run_command',
                createdAt,
                stepIndex,
                priority: 2,
              });
            }
          }
        }
      }
    }

    if (step.type === 'PLANNER_RESPONSE' && typeof step.content === 'string') {
      for (const p of extractPathsFromText(step.content)) {
        if (!isPreviewableDocOrMedia(p)) continue;
        const resolved = resolveCandidateFile(p, ctx);
        if (resolved) {
          upsertDoc(resolved, {
            tool: 'reply',
            createdAt,
            stepIndex,
            priority: 2,
          });
        }
      }
    }
  }

  // Also include user-facing files in brain/<convId>/ (skip .system_generated)
  if (brainDir) {
    try {
      for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = join(brainDir, entry.name);
        if (entry.isFile() && isPreviewableDocOrMedia(entry.name)) {
          if (security.isAllowedPath(full, { appDataDir, convId: conversationId })) {
            upsertDoc(full, { tool: 'artifact', stepIndex: 0, priority: 2 });
          }
        }
      }
    } catch {}
  }

  const docs = Array.from(found.values()).sort((a, b) => {
    if (a.isDoc !== b.isDoc) return a.isDoc ? -1 : 1;
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.stepIndex - a.stepIndex;
  });

  if (producedCache.size > 20) producedCache.clear();
  producedCache.set(cacheKey, { sig, docs });
  return { conversationId, source, docs };
}
