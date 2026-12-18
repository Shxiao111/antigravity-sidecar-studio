(function (global) {
  'use strict';
  const doc = global.document;
  const bridge = () => global.WSStudioBridge;
  const state = () => bridge()?.getState();
  const byId = id => doc.getElementById(id);
  const handles = file => !!file && (['markdown', 'text', 'csv', 'code', 'html'].includes(file.category) || /\.csv$/i.test(file.path));
  const t = (name, fallback) => {
    const key = `diff.${name}`, value = global.WSI18n?.t(key, {}, fallback);
    return value && value !== key ? value : fallback;
  };
  let banner, trigger, panel, pending, approval, external;

  function element(tag, text, cls) {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(key, fallback, action) {
    const node = element('button', t(key, fallback), 'ws-btn-ghost');
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }
  function settle(value) {
    pending?.resolve(value);
    pending = null;
  }
  function close() {
    settle('cancel');
    approval = null;
    if (!panel) return;
    panel.abort?.abort();
    panel.node.remove();
    panel.stage.classList.remove('is-hidden');
    panel = null;
    if (!trigger?.hidden) trigger?.focus();
  }
  function reset() {
    close(); banner?.remove(); banner = null; external = null;
    sync();
  }
  function sync() {
    const header = byId('previewHeader');
    if (!header) return;
    if (!trigger) {
      trigger = button('open', 'Diff / 对比', () => open());
      trigger.id = 'diffReviewBtn';
      (header.querySelector('.ws-preview-actions') || header).append(trigger);
    }
    const file = state()?.activeFile;
    trigger.hidden = !handles(file) || !(bridge().getActiveController()?.isDirty?.() || global.WSRevisionStore?.getPrevious(file.path));
    trigger.classList.toggle('is-hidden', trigger.hidden);
  }

  function matches(first, second) {
    if (!first || !second || first.path !== second.path) return false;
    return first.version && second.version ? first.version === second.version : first.mtimeMs != null && first.mtimeMs === second.mtimeMs;
  }
  async function adopt() {
    const change = external, current = state()?.previewOpenSeq;
    if (!change || !await bridge().confirmAction(t('discard', 'Discard the local draft and load the disk version?'), t('load', 'Load Disk Version'))) return;
    if (change !== external || current !== state()?.previewOpenSeq) return;
    reset(); await bridge().reloadActiveFile();
  }
  function showBanner(change) {
    external = change;
    banner?.remove();
    banner = element('aside', null, 'ws-conflict-banner');
    banner.id = 'externalConflictBanner'; banner.setAttribute('role', 'status');
    banner.append(element('strong', t('changed', 'Disk changed')), element('span', change.version || change.sig || String(change.mtimeMs), 'ws-status-pill'));
    if (handles(state()?.activeFile)) banner.append(button('compare', 'Compare Diff', () => open()));
    banner.append(button('load', 'Load Disk Version', adopt), button('dismiss', 'Dismiss', () => banner.remove()));
    byId('previewStage')?.before(banner);
  }
  function onExternalChange(change) {
    if (!change || change.path !== state()?.activeFile?.path) return;
    if (!matches(change, external)) {
      approval = null;
      if (pending && !matches(change, pending)) settle('cancel');
    }
    showBanner(change);
    if (panel) render(panel);
  }

  async function diskVersion(view, signal) {
    const query = new URLSearchParams({ path: view.file.path, conversationId: view.conversation, workspaceGen: view.generation, maxBytes: 2097152 });
    const fetcher = global.WSShared?.apiFetch || global.fetch.bind(global);
    const response = await fetcher(`/api/file/raw?${query}`, { cache: 'no-store', signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (response.headers.get('X-File-Truncated') === '1') throw new Error(t('large', 'Too large to compare safely.'));
    const bytes = await response.arrayBuffer();
    let content, unsupportedEncoding = false;
    if (/\.csv$/i.test(view.file.path)) {
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch {
        unsupportedEncoding = true;
        content = new TextDecoder('gb18030').decode(bytes);
      }
    } else if (typeof global.WSShared?.decodeTextBytes === 'function') {
      ({ text: content, unsupportedEncoding } = global.WSShared.decodeTextBytes(bytes));
    } else {
      content = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    }
    const stamp = response.headers.get('X-File-Mtime');
    return { content, unsupportedEncoding, path: view.file.path, version: response.headers.get('X-File-Version') || '', mtimeMs: stamp == null ? null : Number(stamp) };
  }

  function lineCell(row, spans) {
    const cell = element('td');
    if (!row) return cell;
    const prefix = { equal: ' ', add: '+', del: '-' };
    const line = element('pre');
    cell.className = `ws-diff-${row.type}`;
    line.append(doc.createTextNode(`${row.oldLine ?? ''}\t${row.newLine ?? ''}\t${prefix[row.type]} `));
    if (!spans) line.append(doc.createTextNode(row.text));
    else for (const span of spans) {
      if (span.type === 'equal') line.append(doc.createTextNode(span.text));
      if (span.type === row.type) line.append(element('mark', span.text));
    }
    cell.append(line);
    return cell;
  }

  function renderRows(rows, split) {
    const table = element('table', null, split ? 'ws-diff-split' : 'ws-diff-unified');
    function line(...cells) { const tr = element('tr'); tr.append(...cells); table.append(tr); }
    for (let index = 0; index < rows.length;) {
      if (rows[index].type === 'equal') {
        const row = rows[index++];
        if (split) line(lineCell(row), lineCell(row)); else line(lineCell(row));
        continue;
      }
      const dels = [], adds = [];
      while (index < rows.length && rows[index].type !== 'equal') {
        const row = rows[index++]; (row.type === 'del' ? dels : adds).push(row);
      }
      const spans = dels.map((row, pos) => adds[pos] && global.WSDiffEngine.computeInlineSpans(row.text, adds[pos].text));
      if (split) {
        for (let pos = 0; pos < Math.max(dels.length, adds.length); pos++) line(lineCell(dels[pos], spans[pos]), lineCell(adds[pos], spans[pos]));
      } else {
        dels.forEach((row, pos) => line(lineCell(row, spans[pos])));
        adds.forEach((row, pos) => line(lineCell(row, spans[pos])));
      }
    }
    return table;
  }

  function draw(view, result) {
    const body = view.body, sections = view.sections = [];
    view.index = 0; body.replaceChildren();
    view.summary.textContent = result.truncated ? t('large', 'Too large to compare safely.') : `+${result.added} / -${result.removed}`;
    view.prev.disabled = view.next.disabled = result.hunks.length < 2;
    if (!result.hunks.length) {
      if (!result.truncated) body.textContent = t('identical', 'No line changes.');
      return;
    }
    const split = view.layout.value === 'split';
    function fold(start, end) {
      if (end <= start) return;
      const detail = element('details');
      detail.append(element('summary', `${t('context', 'Unchanged lines')}: ${end - start}`));
      detail.addEventListener('toggle', () => {
        if (detail.open && detail.childNodes.length === 1) detail.append(renderRows(result.rows.slice(start, end), split));
      });
      body.append(detail);
    }
    let last = 0;
    result.hunks.forEach((hunk, index) => {
      fold(last, hunk.start); last = hunk.end;
      const section = element('section', null, 'ws-diff-hunk');
      sections.push(section);
      section.append(element('strong', `${t('hunk', 'Hunk')} ${index + 1}/${result.hunks.length}`), button('quote', 'Quote Hunk to AI', () => {
        bridge().openQuoteModal({ text: global.WSDiffEngine.formatHunkForQuote(view.file, hunk), locationLabel: `${view.left.selectedOptions[0].textContent} → ${view.right.selectedOptions[0].textContent}` });
      }), renderRows(hunk.lines, split));
      body.append(section);
    });
    fold(last, result.rows.length);
  }

  function valid(view) {
    return panel === view && state()?.previewOpenSeq === view.seq && state()?.activeFile?.path === view.file.path && bridge().getConversationId() === view.conversation && bridge().getWorkspaceGen() === view.generation;
  }
  async function render(view) {
    view.abort?.abort();
    const request = view.abort = new AbortController();
    view.overwrite.disabled = true;
    view.footer.hidden = !external;
    view.summary.textContent = t('loading', 'Comparing…'); view.body.replaceChildren();
    try {
      let disk;
      const versions = [view.left.value, view.right.value];
      if (versions.includes('disk')) disk = await diskVersion(view, request.signal);
      if (!valid(view) || request.signal.aborted) return;
      if (external && disk && !matches(disk, external)) {
        settle('cancel'); approval = null; showBanner(disk);
      }
      const ctrl = bridge().getActiveController();
      function content(value) {
        if (value === 'disk') return disk.content;
        if (value === 'draft') return pending?.content ?? ctrl?.getDraftContent?.();
        if (value === 'base') return ctrl?.getLoadedContent?.();
        return global.WSRevisionStore?.getById(view.file.path, value)?.content;
      }
      const [left, right] = versions.map(content);
      if (typeof left !== 'string' || typeof right !== 'string') throw new Error(t('missing', 'Revision unavailable.'));
      const result = global.WSDiffEngine.computeDiff(left, right);
      draw(view, result);
      if (disk?.unsupportedEncoding) {
        const warning = global.WSI18n?.t('text.unsupportedEncoding') || 'Unsupported text encoding. Overwrite disabled.';
        view.body.prepend(element('aside', warning, 'ws-text-readonly-banner'));
      }
      view.reviewed = disk; view.draft = versions[0] === 'draft' ? left : right;
      view.overwrite.disabled = !(external && disk && !disk.unsupportedEncoding && versions.includes('draft') && ctrl?.isDirty?.() && !result.truncated && (disk.version || Number.isFinite(disk.mtimeMs)));
    } catch (error) {
      if (valid(view) && !request.signal.aborted) view.summary.textContent = error.message;
    }
  }

  function picker(name, options, value, parent, view) {
    const select = element('select'); select.setAttribute('aria-label', name);
    for (const [key, label] of options) { const opt = element('option', label); opt.value = key; select.append(opt); }
    select.value = value; parent.append(select);
    select.addEventListener('change', () => render(view));
    return select;
  }
  function open(opts = {}) {
    const file = state()?.activeFile, ctrl = bridge()?.getActiveController();
    if (!handles(file) || !ctrl) return false;
    if (panel) {
      if (opts?.snapshotId) {
        panel.left.value = String(opts.snapshotId);
        panel.right.value = ctrl.isDirty?.() ? 'draft' : 'base';
      }
      render(panel);
      return true;
    }
    const pane = byId('previewPane'), stage = byId('previewStage');
    if (!pane || !stage) return false;
    const node = element('section', null, 'ws-diff-panel ws-preview-stage'); node.id = 'diffReviewPanel';
    const view = panel = { file, seq: state().previewOpenSeq, conversation: bridge().getConversationId(), generation: bridge().getWorkspaceGen(), node, stage, sections: [], index: 0 };
    const head = element('header'), footer = view.footer = element('footer');
    const snaps = global.WSRevisionStore?.list(file.path) || [];
    const shortVer = (v) => {
      const s = String(v || '');
      return s.length > 12 ? `${s.slice(0, 10)}…` : s;
    };
    const options = [['base', t('base', 'Loaded Base')], ['draft', t('draft', 'Local Draft')], ['disk', t('disk', 'Current Disk')], ...snaps.map(entry => [entry.id, `#${entry.id} · ${entry.source}${entry.version ? ` (${shortVer(entry.version)})` : ''}`])];
    const initialLeft = opts?.snapshotId
      ? String(opts.snapshotId)
      : (external ? 'draft' : !ctrl.isDirty?.() && snaps.length >= 2 ? snaps.at(-2).id : 'base');
    const initialRight = opts?.snapshotId
      ? (ctrl.isDirty?.() ? 'draft' : 'base')
      : (external ? 'disk' : 'draft');
    view.left = picker(t('left', 'Left version'), options, initialLeft, head, view);
    view.right = picker(t('right', 'Right version'), options, initialRight, head, view);
    view.layout = picker(t('layout', 'Layout'), [['unified', t('unified', 'Unified')], ['split', t('split', 'Split')]], pane.clientWidth >= 640 ? 'split' : 'unified', head, view);
    function jump(delta) {
      if (!view.sections.length) return;
      view.index = (view.index + delta + view.sections.length) % view.sections.length;
      view.sections[view.index].scrollIntoView?.({ block: 'nearest' });
    }
    view.prev = button('prev', 'Prev Hunk', () => jump(-1)); view.next = button('next', 'Next Hunk', () => jump(1));
    view.summary = element('output'); view.body = element('div');
    head.append(view.summary, view.prev, view.next, button('close', 'Close', close));
    view.overwrite = button('overwrite', 'Overwrite Disk with Draft', async () => {
      if (!valid(view) || view.reviewed?.unsupportedEncoding || !matches(view.reviewed, external)) return;
      if (ctrl.getDraftContent?.() !== view.draft) { settle('cancel'); render(view); return; }
      if (pending) { settle('overwrite'); close(); return; }
      const token = approval = { ...view.reviewed, content: view.draft };
      view.overwrite.disabled = true;
      try { await bridge().saveActiveFile({ silent: false }); }
      finally { if (approval === token) approval = null; if (valid(view)) render(view); }
    });
    footer.append(button('adopt', 'Adopt Disk Version', adopt), view.overwrite);
    node.append(head, view.body, footer); stage.after(node); stage.classList.add('is-hidden');
    view.left.focus(); render(view); return true;
  }
  function resolveSaveConflict(info) {
    const change = { path: info.file.path, version: info.conflictVersion, mtimeMs: info.conflictMtimeMs };
    if (matches(approval, change) && approval.content === info.content) { close(); return 'overwrite'; }
    close(); showBanner(change);
    return new Promise(resolve => {
      pending = { ...change, content: info.content, resolve };
      if (!open()) settle('cancel');
    });
  }
  global.WSDiffReview = { handles, onExternalChange, resolveSaveConflict, open, close, reset, sync };
  if (!doc) return;
  function mount() {
    sync();
    doc.addEventListener('input', () => queueMicrotask(sync));
    const badge = byId('previewEngineBadge');
    if (badge) new MutationObserver(sync).observe(badge, { childList: true, subtree: true });
    global.addEventListener('pagehide', reset);
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true }); else mount();
})(window);
