(function (global) {
  'use strict';
  const doc = global.document;
  const bridge = () => global.WSStudioBridge;
  const state = () => bridge()?.getState();
  const text = (name, fallback, params) => {
    const key = `anchor.${name}`;
    const value = global.WSI18n?.t(key, params);
    return value && value !== key ? value : fallback;
  };
  const byId = id => doc.getElementById(id);
  let list, storageKey, storage, wrappedStage;
  const observed = new Map();

  function scopeKey(current = state()) {
    const root = current?.activeRoot || '';
    let hash = 2166136261;
    for (let index = 0; index < root.length; index++) {
      hash = Math.imul(hash ^ root.charCodeAt(index), 16777619);
    }
    return `ws-staged-anchors:v2:${(hash >>> 0).toString(16)}:${current?.conversationId || 'standalone'}`;
  }

  function records(key) {
    if (storageKey === key) return storage;
    storageKey = key;
    observed.clear();
    storage = Object.create(null);
    try { Object.assign(storage, JSON.parse(global.localStorage.getItem(key))); } catch {}
    return storage;
  }

  function itemKey(item) {
    return item.id || JSON.stringify([item.file?.path, item.text]);
  }

  function capture(input) {
    const current = state();
    const path = input?.file?.path;
    if (!current || !path || !input.text?.trim?.()) return;
    const active = current.activeFile?.path === path;
    const anchor = input.anchor || (current.pendingQuote?.file?.path === path && current.pendingQuote.anchor) ||
      (active && bridge().getActiveController()?.getAnchorInfo?.());
    if (!anchor || typeof anchor !== 'object') return;
    return {
      key: scopeKey(current), path, previous: current.stagedComments.at(-1),
      meta: {
        anchor: { ...anchor },
        sourceVersion: input.sourceVersion || (active ? current.loadedBaseVersion : input.file.version) || '',
        sourceMtimeMs: input.sourceMtimeMs ?? (active ? current.loadedBaseMtimeMs : input.file.mtimeMs) ?? null,
      },
    };
  }

  function saveCapture(pending, item = state()?.stagedComments.at(-1)) {
    if (!pending || !item || pending.previous === item || item.file?.path !== pending.path || scopeKey() !== pending.key) return;
    const entries = records(pending.key);
    entries[itemKey(item)] = pending.meta;
    const keep = new Set(state().stagedComments.map(itemKey));
    for (const key of Object.keys(entries)) if (!keep.has(key)) delete entries[key];
    try { global.localStorage.setItem(pending.key, JSON.stringify(entries)); } catch {}
    sync();
  }

  function describe(anchor) {
    if (Number.isInteger(anchor.startLine) && anchor.startLine > 0) {
      const start = anchor.startLine, end = anchor.endLine || start;
      return start === end ? `L${start}` : text('lineRange', `L${start}–L${end}`, { start, end });
    }
    if (Number.isInteger(anchor.page)) return text('page', `p. ${anchor.page}`, { page: anchor.page });
    if (anchor.sheetName && anchor.range) return text('sheetRange', `${anchor.sheetName}!${anchor.range}`, { sheet: anchor.sheetName, range: anchor.range });
    if (Number.isInteger(anchor.slideIndex)) return text('slide', `Slide ${anchor.slideIndex + 1}`, { slide: anchor.slideIndex + 1 });
    if (Number.isInteger(anchor.pinIndex)) return text('pin', `Pin #${anchor.pinIndex}`, { pin: anchor.pinIndex });
    if (Number.isFinite(anchor.timeSec) && anchor.timeSec >= 0) {
      const seconds = Math.floor(anchor.timeSec);
      const time = [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
      return text('timestamp', time, { time });
    }
    return anchor.heading || text('jump', 'Jump to source / 跳转到原文');
  }

  function sameFilePath(a, b) {
    if (!a || !b) return false;
    const norm = (p) => {
      const s = String(p);
      const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(s) || s.includes('\\');
      const n = s.replace(/\\/g, '/');
      return isWin ? n.toLowerCase() : n;
    };
    return norm(a) === norm(b);
  }

  async function jump(item, anchor, key) {
    if (scopeKey() !== key || !item.file?.path) return;
    const api = bridge();
    byId('stagedCommentsCloseBtn')?.click();
    api.switchMode('workbench');
    const jumpPayload = { ...anchor, annotationId: item.id };
    if (sameFilePath(state().activeFile?.path, item.file.path) && !state().activeFile.awaitingExternalAuth) {
      api.getActiveController()?.jumpToAnchor?.(jumpPayload);
      return;
    }
    const seq = state().previewOpenSeq;
    await api.openFile(item.file);
    if (scopeKey() === key && state().previewOpenSeq !== seq && sameFilePath(state().activeFile?.path, item.file.path) && !state().activeFile.awaitingExternalAuth) {
      api.getActiveController()?.jumpToAnchor?.(jumpPayload);
    }
  }

  function decorate(card, item, entry, key) {
    const head = card.querySelector('.ws-staged-card-head');
    const mount = head?.querySelector('.ws-staged-anchor');
    if (!head) return;
    if (!entry?.anchor) { mount?.remove(); return; }
    const version = observed.get(item.file.path);
    const changed = entry.sourceVersion && version?.version
      ? entry.sourceVersion !== version.version
      : entry.sourceMtimeMs != null && version?.mtimeMs != null && entry.sourceMtimeMs !== version.mtimeMs;
    const label = describe(entry.anchor);
    const status = changed ? text('sourceChanged', 'Source changed / 源文件已变更') : '';
    const signature = JSON.stringify([key, itemKey(item), entry.anchor, label, status]);
    if (mount?.dataset.signature === signature) return;
    const node = doc.createElement('span');
    node.className = 'ws-staged-anchor';
    node.dataset.signature = signature;
    const link = doc.createElement('button');
    link.className = 'ws-chip-btn ws-anchor-pill';
    link.type = 'button';
    link.title = text('jump', 'Jump to source / 跳转到原文');
    link.textContent = label;
    link.addEventListener('click', () => jump(item, entry.anchor, key));
    node.append(link);
    if (status) {
      const badge = doc.createElement('span');
      badge.className = 'ws-anchor-source-changed';
      badge.textContent = status;
      node.append(badge);
    }
    if (mount) mount.replaceWith(node);
    else head.insertBefore(node, head.querySelector('.ws-staged-delete'));
  }

  function sync() {
    const current = state();
    if (!list || !current) return;
    const key = scopeKey(current), entries = records(key);
    const file = current.activeFile;
    if (file?.path && !file.awaitingExternalAuth && (current.observedDiskVersion || current.observedDiskMtimeMs != null)) {
      observed.set(file.path, { version: current.observedDiskVersion, mtimeMs: current.observedDiskMtimeMs });
    }
    list.querySelectorAll('.ws-staged-card').forEach((card, index) => {
      const item = current.stagedComments[index];
      if (!item?.file?.path) return;
      const stored = entries[itemKey(item)];
      const effective = item.anchor
        ? { ...(stored || {}), anchor: item.anchor }
        : stored;
      decorate(card, item, effective, key);
    });
  }

  function mount() {
    if (list) return;
    const api = bridge();
    list = byId('stagedCommentsList');
    if (!api || !list) { list = null; return; }
    const originalStage = api.stageComment;
    if (typeof originalStage === 'function') {
      wrappedStage = function (input) {
        const pending = capture(input);
        const result = originalStage.apply(this, arguments);
        saveCapture(pending);
        return result;
      };
      api.stageComment = wrappedStage;
    }
    const listeners = new AbortController();
    byId('quoteCommentBtn')?.addEventListener('click', () => {
      const pending = capture(state()?.pendingQuote);
      if (pending) queueMicrotask(() => saveCapture(pending));
    }, { capture: true, signal: listeners.signal });
    const observer = new MutationObserver(sync);
    observer.observe(list, { childList: true, subtree: true });
    const header = byId('previewHeader');
    if (header) observer.observe(header, { attributes: true, childList: true, subtree: true });
    const timer = global.setInterval(() => { if (state()?.stagedPopoverOpen) sync(); }, 1000);
    global.addEventListener('pagehide', () => {
      observer.disconnect();
      listeners.abort();
      global.clearInterval(timer);
      if (api.stageComment === wrappedStage) api.stageComment = originalStage;
      list = null;
    }, { once: true });
    sync();
  }

  global.WSAnchoredNotes = { mount, sync };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
})(window);
