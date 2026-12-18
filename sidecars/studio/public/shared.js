(function (global) {
  'use strict';

  const EXT_CATEGORY_MAP = Object.freeze({
    '.docx': 'docx',
    '.xlsx': 'xlsx',
    '.xls': 'xlsx',
    '.csv': 'xlsx',
    '.pptx': 'pptx',
    '.pdf': 'pdf',
    '.mp4': 'video',
    '.md': 'markdown',
    '.mdx': 'markdown',
    '.markdown': 'markdown',
    '.html': 'html',
    '.htm': 'html',
    '.png': 'image',
    '.jpg': 'image',
    '.jpeg': 'image',
    '.webp': 'image',
    '.svg': 'image',
    '.gif': 'image',
    '.bmp': 'image',
    '.ico': 'image',
  });

  const IMAGE_MIMES = Object.freeze({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
  });

  function apiFetch(url, options) {
    const f = global.sidecar && typeof global.sidecar.fetch === 'function'
      ? global.sidecar.fetch.bind(global.sidecar)
      : global.fetch.bind(global);
    return f(url, options);
  }

  async function createHttpError(resp, prefix) {
    let detail = '';
    let payload = null;
    try {
      const raw = (await resp.text()).trim();
      if (raw.startsWith('{')) {
        payload = JSON.parse(raw);
        if (typeof payload?.error === 'string' && payload.error.trim()) {
          detail = payload.error.trim();
        }
      } else if (raw && raw.length <= 300) {
        detail = raw;
      }
    } catch {}
    const err = new Error(
      detail ? `${prefix}: HTTP ${resp.status} (${detail})` : `${prefix}: HTTP ${resp.status}`
    );
    err.status = resp.status;
    if (payload?.code) err.code = payload.code;
    if (typeof payload?.canRequestExternalPreview === 'boolean') {
      err.canRequestExternalPreview = payload.canRequestExternalPreview;
    }
    if (detail) err.serverError = detail;
    return err;
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function readEditableDomText(root) {
    let out = '';
    function walk(node, isBlockStart) {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      const isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
      if (isBlock && !isBlockStart && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        walk(node.childNodes[i], false);
      }
    }
    walk(root, true);
    return out.replace(/\r\n/g, '\n');
  }

  function classifyClientExt(ext, fallback = 'other') {
    const norm = String(ext || '').trim().toLowerCase();
    return EXT_CATEGORY_MAP[norm] || fallback;
  }

  function trimTruncatedUtf8Tail(u8) {
    if (!u8 || u8.length === 0) return u8;
    const len = u8.length;
    let i = len - 1;
    let contCount = 0;
    while (i >= 0 && contCount < 3 && (u8[i] & 0xc0) === 0x80) {
      contCount += 1;
      i -= 1;
    }
    if (i < 0) return u8;
    const lead = u8[i];
    if ((lead & 0x80) === 0) return u8;
    let expectedLen = 0;
    if ((lead & 0xe0) === 0xc0) expectedLen = 2;
    else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
    else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
    else return u8;
    const actualLen = len - i;
    return actualLen < expectedLen ? u8.subarray(0, i) : u8;
  }

  function decodeFallbackText(u8, encodingLabel) {
    const tries = encodingLabel
      ? [encodingLabel, 'utf-8']
      : ['gb18030', 'utf-8'];
    for (const label of tries) {
      try {
        return {
          text: new TextDecoder(label).decode(u8),
          usedLabel: label,
        };
      } catch {}
    }
    return { text: '', usedLabel: 'utf8-lossy' };
  }

  function decodeTextBytes(buf, { truncated = false } = {}) {
    const u8 = buf instanceof Uint8Array
      ? buf
      : ArrayBuffer.isView(buf)
        ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        : new Uint8Array(buf || 0);
    if (
      u8.length >= 4 &&
      ((u8[0] === 0xff && u8[1] === 0xfe && u8[2] === 0x00 && u8[3] === 0x00) ||
        (u8[0] === 0x00 && u8[1] === 0x00 && u8[2] === 0xfe && u8[3] === 0xff))
    ) {
      const enc = u8[0] === 0xff ? 'utf-32le' : 'utf-32be';
      const { text } = decodeFallbackText(u8, 'utf-8');
      return {
        text,
        encoding: enc,
        hasBom: false,
        isValidUtf8: false,
        editable: false,
        unsupportedEncoding: true,
      };
    }

    if (
      u8.length >= 2 &&
      ((u8[0] === 0xff && u8[1] === 0xfe) || (u8[0] === 0xfe && u8[1] === 0xff))
    ) {
      const enc = u8[0] === 0xff ? 'utf-16le' : 'utf-16be';
      const { text } = decodeFallbackText(u8, enc);
      return {
        text,
        encoding: enc,
        hasBom: false,
        isValidUtf8: false,
        editable: false,
        unsupportedEncoding: true,
      };
    }

    const hasBom = u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf;
    const checkBytes = truncated ? trimTruncatedUtf8Tail(u8) : u8;
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(checkBytes);
      return {
        text,
        encoding: 'utf8',
        hasBom,
        isValidUtf8: true,
        editable: !truncated,
        unsupportedEncoding: false,
      };
    } catch {
      const { text, usedLabel } = decodeFallbackText(u8, null);
      return {
        text,
        encoding: usedLabel === 'gb18030' ? 'gb18030' : 'utf8-lossy',
        hasBom: false,
        isValidUtf8: false,
        editable: false,
        unsupportedEncoding: true,
      };
    }
  }

  function createTextFormatState(rawText, { hasBom } = {}) {
    const str = String(rawText ?? '');
    const bom = typeof hasBom === 'boolean' ? hasBom : str.startsWith('\uFEFF');
    const body = bom && str.startsWith('\uFEFF') ? str.slice(1) : str;
    let crlfCount = 0;
    let lfCount = 0;
    let crCount = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === '\r') {
        if (body[i + 1] === '\n') {
          crlfCount += 1;
          i += 1;
        } else {
          crCount += 1;
        }
      } else if (ch === '\n') {
        lfCount += 1;
      }
    }
    let defaultEol = '\n';
    if (crlfCount > 0 && crlfCount >= lfCount && crlfCount >= crCount) defaultEol = '\r\n';
    else if (lfCount > 0 && lfCount >= crCount) defaultEol = '\n';
    else if (crCount > 0) defaultEol = '\r';
    return {
      hasBom: bom,
      defaultEol,
      initialRaw: str,
      initialNorm: toTextareaValue(str, { hasBom: bom }),
    };
  }

  function safeJoinRawText(left, right) {
    const a = String(left ?? '');
    const b = String(right ?? '');
    return a.endsWith('\r') && b.startsWith('\n') ? `${a}\n${b}` : a + b;
  }

  function toTextareaValue(rawText, formatState) {
    let str = String(rawText ?? '');
    if (formatState?.hasBom && str.startsWith('\uFEFF')) {
      str = str.slice(1);
    }
    return str.replace(/\r\n?/g, '\n');
  }

  // Only CRLF changes length. Map increasing normalized boundaries back to
  // raw offsets so slices retain even lone CR and mixed delimiters verbatim.
  function normalizeTextWithOffsets(source) {
    const crlfOffsets = [];
    const normalized = source.replace(/\r\n?/g, (ending, offset) => {
      if (ending.length === 2) crlfOffsets.push(offset - crlfOffsets.length);
      return '\n';
    });
    let crlfIndex = 0;
    function sourceOffset(offset) {
      while (crlfOffsets[crlfIndex] < offset) crlfIndex += 1;
      return offset + crlfIndex;
    }
    return { normalized, sourceOffset };
  }

  const MAX_UNDO_ENTRIES = 64;
  const MAX_UNDO_CHARS = 8 * 1024 * 1024;

  function ensureHistoryState(formatState) {
    if (!formatState || typeof formatState !== 'object') return null;
    if (!formatState._undoRawByNorm) {
      formatState._undoRawByNorm = new Map();
      formatState._undoChars = 0;
    }
    if (!Array.isArray(formatState._undoStack)) formatState._undoStack = [];
    if (!Array.isArray(formatState._redoStack)) formatState._redoStack = [];
    if (!Number.isFinite(formatState._historyChars)) formatState._historyChars = 0;
    return formatState;
  }

  function trimHistoryStacks(formatState, protectedStack) {
    const otherStack = protectedStack === '_undoStack' ? '_redoStack' : '_undoStack';
    while (formatState[protectedStack].length > MAX_UNDO_ENTRIES) {
      const dropped = formatState[protectedStack].shift();
      if (dropped) formatState._historyChars -= dropped.raw.length;
    }
    while (formatState._historyChars > MAX_UNDO_CHARS) {
      if (formatState[otherStack].length > 0) {
        const dropped = formatState[otherStack].shift();
        if (dropped) formatState._historyChars -= dropped.raw.length;
      } else if (formatState[protectedStack].length > 1) {
        const dropped = formatState[protectedStack].shift();
        if (dropped) formatState._historyChars -= dropped.raw.length;
      } else {
        break;
      }
    }
  }

  function pushHistoryStack(formatState, stackName, normKey, rawVal) {
    if (!ensureHistoryState(formatState)) return;
    formatState[stackName].push({ norm: normKey, raw: rawVal });
    formatState._historyChars += rawVal.length;
    trimHistoryStacks(formatState, stackName);
  }

  function clearHistoryStack(formatState, stackName) {
    if (!ensureHistoryState(formatState)) return;
    for (const entry of formatState[stackName]) {
      formatState._historyChars -= entry.raw.length;
    }
    formatState[stackName].length = 0;
    if (formatState._historyChars < 0) formatState._historyChars = 0;
  }

  function popMatchingHistory(formatState, stackName, targetNorm) {
    if (!ensureHistoryState(formatState)) return null;
    const stack = formatState[stackName];
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].norm === targetNorm) {
        const matched = stack[i];
        const removed = stack.splice(i);
        for (const entry of removed) {
          formatState._historyChars -= entry.raw.length;
        }
        if (formatState._historyChars < 0) formatState._historyChars = 0;
        return matched.raw;
      }
    }
    return null;
  }

  function recordUndoState(formatState, normKey, rawVal) {
    if (!ensureHistoryState(formatState)) return;
    const prevVal = formatState._undoRawByNorm.get(normKey);
    if (prevVal !== undefined) {
      formatState._undoChars -= prevVal.length;
      formatState._undoRawByNorm.delete(normKey);
    }
    formatState._undoRawByNorm.set(normKey, rawVal);
    formatState._undoChars += rawVal.length;
    while (
      formatState._undoRawByNorm.size > 1 &&
      (formatState._undoRawByNorm.size > MAX_UNDO_ENTRIES || formatState._undoChars > MAX_UNDO_CHARS)
    ) {
      const oldestKey = formatState._undoRawByNorm.keys().next().value;
      const oldestVal = formatState._undoRawByNorm.get(oldestKey);
      formatState._undoRawByNorm.delete(oldestKey);
      formatState._undoChars -= oldestVal.length;
    }
  }

  function recordEditHistory(formatState, prevNorm, prevRaw) {
    if (!ensureHistoryState(formatState)) return;
    clearHistoryStack(formatState, '_redoStack');
    pushHistoryStack(formatState, '_undoStack', prevNorm, prevRaw);
    recordUndoState(formatState, prevNorm, prevRaw);
  }

  function resolveNormalizedEditSpan(prev, next, editHint) {
    let maxPrefix = 0;
    const minLen = Math.min(prev.length, next.length);
    while (maxPrefix < minLen && prev[maxPrefix] === next[maxPrefix]) maxPrefix += 1;
    let maxSuffix = 0;
    while (maxSuffix < minLen && prev[prev.length - 1 - maxSuffix] === next[next.length - 1 - maxSuffix]) {
      maxSuffix += 1;
    }

    const isValidSpan = (s, oEnd, nEnd) =>
      s >= 0 &&
      oEnd >= s &&
      oEnd <= prev.length &&
      nEnd >= s &&
      nEnd <= next.length &&
      s <= maxPrefix &&
      prev.length - oEnd === next.length - nEnd &&
      prev.length - oEnd <= maxSuffix;

    if (editHint && typeof editHint === 'object') {
      const { beforeStart, beforeEnd, afterStart, afterEnd } = editHint;
      if (Number.isInteger(beforeStart) && Number.isInteger(beforeEnd)) {
        let s = -1;
        let oEnd = -1;
        let nEnd = -1;
        if (beforeStart < beforeEnd) {
          s = beforeStart;
          oEnd = beforeEnd;
          nEnd = next.length - (prev.length - oEnd);
        } else if (beforeStart === beforeEnd && Number.isInteger(afterStart) && afterStart === afterEnd) {
          if (afterStart < beforeStart) {
            s = afterStart;
            oEnd = beforeStart;
            nEnd = afterStart;
          } else {
            s = beforeStart;
            nEnd = afterStart;
            oEnd = prev.length - (next.length - nEnd);
          }
        }
        if (isValidSpan(s, oEnd, nEnd)) {
          return { start: s, oldEnd: oEnd, newEnd: nEnd };
        }
      }

      if (Number.isInteger(afterStart) && afterStart === afterEnd && maxPrefix + maxSuffix > minLen) {
        if (next.length < prev.length) {
          const delLen = prev.length - next.length;
          const minS = next.length - maxSuffix;
          const maxS = maxPrefix;
          if (minS <= maxS) {
            const s = Math.max(minS, Math.min(maxS, afterStart));
            if (isValidSpan(s, s + delLen, s)) {
              return { start: s, oldEnd: s + delLen, newEnd: s };
            }
          }
        } else if (next.length > prev.length) {
          const insLen = next.length - prev.length;
          const minS = prev.length - maxSuffix;
          const maxS = maxPrefix;
          if (minS <= maxS) {
            const s = Math.max(minS, Math.min(maxS, afterStart - insLen));
            if (isValidSpan(s, s, s + insLen)) {
              return { start: s, oldEnd: s, newEnd: s + insLen };
            }
          }
        }
      }
    }

    let oldEnd = prev.length;
    let newEnd = next.length;
    while (oldEnd > maxPrefix && newEnd > maxPrefix && prev[oldEnd - 1] === next[newEnd - 1]) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    return { start: maxPrefix, oldEnd, newEnd };
  }

  function applyNormalizedTextEdit(prevRawText, nextTextareaValue, formatState, editHint = null) {
    const raw = String(prevRawText ?? '');
    const bom = formatState?.hasBom ? '\uFEFF' : '';
    const body = bom && raw.startsWith(bom) ? raw.slice(1) : raw;
    const { normalized: prev, sourceOffset } = normalizeTextWithOffsets(body);
    const next = String(nextTextareaValue ?? '').replace(/\r\n?/g, '\n');
    if (prev === next) {
      return raw;
    }
    const inputType = typeof editHint?.inputType === 'string' ? editHint.inputType : '';
    const isUndoOp = inputType === 'historyUndo';
    const isRedoOp = inputType === 'historyRedo';
    const isHistoryOp = isUndoOp || isRedoOp;
    const hasExplicitSpan = Number.isInteger(editHint?.beforeStart) && Number.isInteger(editHint?.beforeEnd);
    const allowFallbackUndoLookup = isHistoryOp || (!inputType && !hasExplicitSpan);

    if (isUndoOp) {
      const matched = popMatchingHistory(formatState, '_undoStack', next);
      if (matched !== null) {
        pushHistoryStack(formatState, '_redoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return matched;
      }
      const fallbackRaw = formatState?._undoRawByNorm?.get(next);
      if (fallbackRaw !== undefined) {
        pushHistoryStack(formatState, '_redoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return fallbackRaw;
      }
      if (formatState?.initialRaw != null && next === formatState.initialNorm) {
        pushHistoryStack(formatState, '_redoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return formatState.initialRaw;
      }
      recordUndoState(formatState, prev, raw);
    } else if (isRedoOp) {
      const matched = popMatchingHistory(formatState, '_redoStack', next);
      if (matched !== null) {
        pushHistoryStack(formatState, '_undoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return matched;
      }
      const fallbackRaw = formatState?._undoRawByNorm?.get(next);
      if (fallbackRaw !== undefined) {
        pushHistoryStack(formatState, '_undoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return fallbackRaw;
      }
      if (formatState?.initialRaw != null && next === formatState.initialNorm) {
        pushHistoryStack(formatState, '_undoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return formatState.initialRaw;
      }
      recordUndoState(formatState, prev, raw);
    } else if (allowFallbackUndoLookup) {
      const undoMatched = popMatchingHistory(formatState, '_undoStack', next);
      if (undoMatched !== null) {
        pushHistoryStack(formatState, '_redoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return undoMatched;
      }
      const redoMatched = popMatchingHistory(formatState, '_redoStack', next);
      if (redoMatched !== null) {
        pushHistoryStack(formatState, '_undoStack', prev, raw);
        recordUndoState(formatState, prev, raw);
        return redoMatched;
      }
      const fallbackRaw = formatState?._undoRawByNorm?.get(next);
      if (fallbackRaw !== undefined) {
        recordEditHistory(formatState, prev, raw);
        return fallbackRaw;
      }
      if (formatState?.initialRaw != null && next === formatState.initialNorm) {
        recordEditHistory(formatState, prev, raw);
        return formatState.initialRaw;
      }
      recordEditHistory(formatState, prev, raw);
    } else {
      recordEditHistory(formatState, prev, raw);
    }
    const { start, oldEnd, newEnd } = resolveNormalizedEditSpan(prev, next, isHistoryOp ? null : editHint);
    const prefix = body.slice(0, sourceOffset(start));
    let inserted = next.slice(start, newEnd).replace(/\n/g, formatState?.defaultEol || '\n');
    const suffix = body.slice(sourceOffset(oldEnd));

    if (inserted.length > 0) {
      if (prefix.endsWith('\r') && inserted.startsWith('\n')) {
        inserted = '\r' + inserted;
      }
      if (inserted.endsWith('\r') && suffix.startsWith('\n')) {
        inserted = inserted + '\n';
      }
    } else if (prefix.endsWith('\r') && suffix.startsWith('\n')) {
      inserted = '\r';
    }

    return bom + prefix + inserted + suffix;
  }

  function applyNormalizedTextReplacements(prevRawText, replacements, formatState) {
    const raw = String(prevRawText ?? '');
    const list = Array.isArray(replacements) ? replacements : [];
    if (!list.length) return raw;
    const bom = formatState?.hasBom ? '\uFEFF' : '';
    const body = bom && raw.startsWith(bom) ? raw.slice(1) : raw;
    const { normalized: prev, sourceOffset } = normalizeTextWithOffsets(body);
    const sorted = list
      .filter((item) => item && Number.isInteger(item.start) && Number.isInteger(item.end))
      .slice()
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (!sorted.length) return raw;

    const defaultEol = formatState?.defaultEol || '\n';
    let cursor = 0;
    let rawCursor = 0;
    let out = '';
    for (const item of sorted) {
      const s = Math.max(cursor, Math.min(prev.length, item.start));
      const e = Math.max(s, Math.min(prev.length, item.end));
      const rawS = sourceOffset(s);
      const rawE = sourceOffset(e);
      out = safeJoinRawText(out, body.slice(rawCursor, rawS));
      const ins = String(item.text ?? '').replace(/\r\n?/g, '\n').replace(/\n/g, defaultEol);
      out = safeJoinRawText(out, ins);
      cursor = e;
      rawCursor = rawE;
    }
    out = safeJoinRawText(out, body.slice(rawCursor));
    const nextRaw = bom + out;
    if (nextRaw !== raw) {
      recordEditHistory(formatState, prev, raw);
    }
    return nextRaw;
  }

  global.WSShared = {
    EXT_CATEGORY_MAP,
    IMAGE_MIMES,
    apiFetch,
    createHttpError,
    escapeHtml,
    readEditableDomText,
    classifyClientExt,
    decodeTextBytes,
    createTextFormatState,
    toTextareaValue,
    safeJoinRawText,
    normalizeTextWithOffsets,
    applyNormalizedTextEdit,
    applyNormalizedTextReplacements,
  };
})(window);
