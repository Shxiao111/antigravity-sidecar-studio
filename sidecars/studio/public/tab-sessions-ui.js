(function (global) {
  'use strict';

  function createTabSessionsController({
    state,
    $,
    t,
    pathKey,
    getFileIcon,
    apiFetch,
    getJson,
    postJson,
    isMotionOverlayOpen,
    motionOpen,
    motionClose,
    openFilePreview,
    closePreviewToEmpty,
    renderProducedStrip,
    switchMode,
    showToast,
    closeOtherPopovers,
  }) {
    let tabsSaveQueue = Promise.resolve();
    let pendingTabsPayload = null;

    function normalizeWorkspaceRootKey(p) {
      const norm = pathKey(p).trim();
      if (!norm) return '';
      if (norm.length > 1 && !/^[a-z]:\/$/i.test(norm)) {
        return norm.replace(/\/+$/, '');
      }
      return norm;
    }

    function computeWorkspaceKey(roots = state.roots) {
      if (!Array.isArray(roots) || !roots.length) return '';
      const keys = new Set();
      for (const r of roots) {
        const k = normalizeWorkspaceRootKey(typeof r === 'string' ? r : r?.path);
        if (k) keys.add(k);
      }
      if (!keys.size) return '';
      return Array.from(keys).sort().join('\n');
    }

    function buildTabsSavePayload() {
      return {
        tabs: state.openTabs.map((tab) => tab.path).filter(Boolean),
        activePath: state.activeFile?.path || '',
        workspaceGen: state.workspaceGen,
      };
    }

    function hasPendingSave() {
      return Boolean(state.tabsSaveTimer || pendingTabsPayload);
    }

    function flushWorkspaceTabsSave({ keepalive = false } = {}) {
      if (state.tabsSaveTimer) {
        clearTimeout(state.tabsSaveTimer);
        state.tabsSaveTimer = null;
      }
      const wsKey = computeWorkspaceKey(state.roots);
      if (!wsKey || state.tabsHydratedWorkspaceKey !== wsKey) {
        pendingTabsPayload = null;
        return tabsSaveQueue;
      }
      const payload = pendingTabsPayload || buildTabsSavePayload();
      pendingTabsPayload = null;
      if (keepalive) {
        try {
          apiFetch('/api/workspace/tabs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true,
          }).catch(() => {});
        } catch {}
        return tabsSaveQueue;
      }
      tabsSaveQueue = tabsSaveQueue
        .then(() => postJson('/api/workspace/tabs', payload))
        .catch(() => {});
      return tabsSaveQueue;
    }

    function scheduleSaveWorkspaceTabs() {
      const wsKey = computeWorkspaceKey(state.roots);
      if (!wsKey) return;
      if (state.tabsHydratedWorkspaceKey !== wsKey) {
        state.tabsDirtyBeforeHydration = true;
        return;
      }
      pendingTabsPayload = buildTabsSavePayload();
      if (state.tabsSaveTimer) clearTimeout(state.tabsSaveTimer);
      state.tabsSaveTimer = setTimeout(() => {
        state.tabsSaveTimer = null;
        flushWorkspaceTabsSave();
      }, 250);
    }

    async function hydrateWorkspaceTabs({
      hadPreviousRoots = false,
      skipAutoOpenActive = false,
    } = {}) {
      const wsKey = computeWorkspaceKey(state.roots);
      const hydrateSeq = ++state.tabsHydrateSeq;
      if (state.tabsSaveTimer) {
        clearTimeout(state.tabsSaveTimer);
        state.tabsSaveTimer = null;
      }
      pendingTabsPayload = null;
      if (!wsKey) {
        state.tabsHydratedWorkspaceKey = '';
        return;
      }

      const requestedGen = state.workspaceGen;
      let data = null;
      try {
        data = await getJson(`/api/workspace/tabs?workspaceGen=${encodeURIComponent(requestedGen)}`);
      } catch {
        return;
      }
      if (hydrateSeq !== state.tabsHydrateSeq || computeWorkspaceKey(state.roots) !== wsKey) {
        return;
      }

      const restoredTabs = Array.isArray(data?.tabs) ? data.tabs : [];
      const restoredActivePath = typeof data?.activePath === 'string' ? data.activePath : '';
      const dirtyActive = Boolean(state.activeController?.isDirty?.());
      let shouldPersistAfterHydration = false;

      if (hadPreviousRoots) {
        if (dirtyActive && state.activeFile) {
          const activeKey = pathKey(state.activeFile.path);
          const nextTabs = [state.activeFile];
          for (const tab of restoredTabs) {
            if (pathKey(tab.path) !== activeKey) nextTabs.push({ ...tab });
          }
          state.openTabs = nextTabs;
          state.tabsHydratedWorkspaceKey = wsKey;
          state.tabsDirtyBeforeHydration = false;
          renderProducedStrip();
          showToast(t('tabs.workspaceSwitchedDirty'), 3400);
          return;
        }
        state.openTabs = restoredTabs.map((tab) => ({ ...tab }));
      } else if (state.tabsDirtyBeforeHydration || state.openTabs.length > 0) {
        const merged = [];
        const seen = new Set();
        for (const tab of restoredTabs) {
          const k = pathKey(tab.path);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          merged.push({ ...tab });
        }
        for (const tab of state.openTabs) {
          const k = pathKey(tab.path);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          merged.push(tab);
        }
        state.openTabs = merged;
        shouldPersistAfterHydration = true;
      } else {
        state.openTabs = restoredTabs.map((tab) => ({ ...tab }));
      }

      state.tabsHydratedWorkspaceKey = wsKey;
      state.tabsDirtyBeforeHydration = false;
      renderProducedStrip();

      const shouldOpenRestoredActive =
        !skipAutoOpenActive &&
        Boolean(restoredActivePath) &&
        (!state.activeFile || hadPreviousRoots);

      if (shouldOpenRestoredActive) {
        const activeKey = pathKey(restoredActivePath);
        const targetTab = state.openTabs.find((tab) => pathKey(tab.path) === activeKey);
        if (targetTab) {
          await openFilePreview(targetTab, { skipDirtyCheck: true, persist: false });
        } else if (hadPreviousRoots && state.activeFile) {
          closePreviewToEmpty({ persist: false });
        }
      } else if (hadPreviousRoots && state.activeFile && !skipAutoOpenActive) {
        closePreviewToEmpty({ persist: false });
      }

      if (shouldPersistAfterHydration) {
        scheduleSaveWorkspaceTabs();
      }
    }

    function getFilteredProducedDocs() {
      return state.producedOnlyDocs
        ? state.producedDocs.filter((d) => d.isDoc)
        : state.producedDocs;
    }

    function isProducedDocsPopoverOpen() {
      return isMotionOverlayOpen($('producedDocsPopover'));
    }

    function closeProducedDocsPopover() {
      motionClose($('producedDocsPopover'));
      const btn = $('producedDrawerBtn');
      if (btn) {
        btn.setAttribute('aria-expanded', 'false');
        btn.classList.remove('is-active');
      }
    }

    function renderProducedDrawerButton() {
      const btn = $('producedDrawerBtn');
      const countEl = $('producedDocsCountText');
      const dotEl = $('producedDocsDot');
      if (!btn) return;
      const total = state.producedDocs.length;
      if (countEl) {
        countEl.textContent = String(total);
        countEl.classList.toggle('is-hidden', total === 0);
      }
      if (dotEl) {
        dotEl.classList.toggle('is-hidden', !state.hasUnreadProduced);
      }
      btn.title = total > 0
        ? t('tabs.producedBtnCount', { count: total })
        : t('tabs.producedBtnTitle');
    }

    function markProducedDocsSeen() {
      for (const doc of state.producedDocs) {
        const k = pathKey(doc.path);
        if (!k) continue;
        const prev = state.seenProducedVersions.get(k) ?? -1;
        state.seenProducedVersions.set(k, Math.max(prev, Math.floor(doc.mtimeMs || 0)));
      }
      state.hasUnreadProduced = false;
      renderProducedDrawerButton();
    }

    function renderProducedDocsPopoverList() {
      const listEl = $('producedDocsPopoverList');
      if (!listEl) return;
      const docs = getFilteredProducedDocs();
      listEl.innerHTML = '';

      if (!docs.length) {
        const hasHiddenNonDoc = state.producedOnlyDocs && state.producedDocs.some((d) => !d.isDoc);
        const empty = document.createElement('div');
        empty.className = 'ws-tabs-popover-empty';
        empty.textContent = hasHiddenNonDoc ? t('tabs.producedDocsHidden') : t('tabs.producedEmpty');
        listEl.appendChild(empty);
        return;
      }

      const openKeys = new Set(state.openTabs.map((tab) => pathKey(tab.path)));
      const activeKey = pathKey(state.activeFile?.path);

      for (const doc of docs) {
        const docKey = pathKey(doc.path);
        const isActive = Boolean(activeKey) && activeKey === docKey;
        const isOpen = openKeys.has(docKey);
        const row = document.createElement('div');
        row.className = `ws-tabs-popover-item ${isActive ? 'is-active' : ''}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', isActive ? 'true' : 'false');
        row.tabIndex = 0;
        row.title = `${doc.relPath || doc.path}${doc.sourceTool ? ` (${doc.sourceTool})` : ''}`;

        const ic = document.createElement('span');
        ic.className = 'ws-pill-icon';
        ic.innerHTML = getFileIcon(doc, { size: 16 });

        const meta = document.createElement('div');
        meta.className = 'ws-tabs-popover-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'ws-tabs-popover-name';
        nameEl.textContent = doc.name;
        const pathEl = document.createElement('span');
        pathEl.className = 'ws-tabs-popover-path';
        pathEl.textContent = doc.relPath || doc.path || '';
        meta.append(nameEl, pathEl);

        row.append(ic, meta);
        if (isOpen) {
          const badge = document.createElement('span');
          badge.className = 'ws-produced-open-badge';
          badge.textContent = t('tabs.producedOpenTag');
          row.appendChild(badge);
        }

        const openDoc = () => {
          closeProducedDocsPopover();
          switchMode('workbench');
          openFilePreview(doc);
        };
        row.addEventListener('click', openDoc);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openDoc();
          }
        });

        listEl.appendChild(row);
      }
    }

    function toggleProducedDocsPopover() {
      const pop = $('producedDocsPopover');
      const btn = $('producedDrawerBtn');
      if (!pop || !btn) return;
      if (isProducedDocsPopoverOpen()) {
        closeProducedDocsPopover();
        return;
      }
      closeOtherPopovers?.();
      markProducedDocsSeen();
      motionOpen(pop);
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-active');
      renderProducedDocsPopoverList();
      $('producedDocsPopoverList')?.querySelector('.ws-tabs-popover-item')?.focus?.();
    }

    function onProducedDocsPolled(nextDocs, convId) {
      state.producedDocs = nextDocs;
      if (!state.producedBaselineReady || state.producedLastConvId !== convId) {
        state.seenProducedVersions.clear();
        for (const doc of nextDocs) {
          const k = pathKey(doc.path);
          if (k) state.seenProducedVersions.set(k, Math.floor(doc.mtimeMs || 0));
        }
        state.producedBaselineReady = true;
        state.producedLastConvId = convId;
        state.hasUnreadProduced = false;
      } else if (isProducedDocsPopoverOpen()) {
        for (const doc of nextDocs) {
          const k = pathKey(doc.path);
          if (k) {
            const prev = state.seenProducedVersions.get(k) ?? -1;
            state.seenProducedVersions.set(k, Math.max(prev, Math.floor(doc.mtimeMs || 0)));
          }
        }
        state.hasUnreadProduced = false;
      } else {
        const activeKey = pathKey(state.activeFile?.path);
        let foundUnread = false;
        for (const doc of nextDocs) {
          const k = pathKey(doc.path);
          if (!k) continue;
          const mtime = Math.floor(doc.mtimeMs || 0);
          const prev = state.seenProducedVersions.get(k);
          if (k === activeKey) {
            state.seenProducedVersions.set(k, Math.max(prev ?? -1, mtime));
            continue;
          }
          if (prev === undefined || mtime > prev) {
            foundUnread = true;
          }
        }
        if (foundUnread) state.hasUnreadProduced = true;
      }
      renderProducedDrawerButton();
      if (isProducedDocsPopoverOpen()) {
        renderProducedDocsPopoverList();
      }
    }

    function makeWelcomePill(doc) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ws-doc-pill';
      btn.title = doc.relPath || doc.path || doc.name;
      const ic = document.createElement('span');
      ic.className = 'ws-pill-icon';
      ic.innerHTML = getFileIcon(doc, { size: 15 });
      const lbl = document.createElement('span');
      lbl.className = 'ws-doc-pill-name';
      lbl.textContent = doc.name;
      btn.append(ic, lbl);
      btn.addEventListener('click', () => openFilePreview(doc));
      return btn;
    }

    function renderWelcomeRecents(rootItems = null) {
      const wrap = $('welcomeRecentDocs');
      if (!wrap || state.activeFile) return;
      const items = Array.isArray(rootItems)
        ? rootItems
        : state.activeRoot
          ? state.dirCache.get(state.activeRoot) || []
          : [];
      const producedPills = state.producedDocs.slice(0, 6);
      const producedKeys = new Set(producedPills.map((d) => pathKey(d.path)));
      const workspacePills = items
        .filter(
          (i) =>
            !i.isDir &&
            ['docx', 'xlsx', 'pptx', 'pdf', 'markdown', 'html'].includes(i.category) &&
            !producedKeys.has(pathKey(i.path))
        )
        .slice(0, 6);

      wrap.innerHTML = '';

      const appendGroup = (titleText, docs) => {
        if (!docs.length) return;
        const group = document.createElement('div');
        group.className = 'ws-welcome-group';
        const title = document.createElement('div');
        title.className = 'ws-welcome-group-title';
        title.textContent = titleText;
        const pills = document.createElement('div');
        pills.className = 'ws-welcome-group-pills';
        for (const doc of docs) {
          pills.appendChild(makeWelcomePill(doc));
        }
        group.append(title, pills);
        wrap.appendChild(group);
      };

      appendGroup(t('welcome.producedHeading'), producedPills);
      appendGroup(t('welcome.workspaceHeading'), workspacePills);
    }

    return {
      computeWorkspaceKey,
      hasPendingSave,
      flushWorkspaceTabsSave,
      scheduleSaveWorkspaceTabs,
      hydrateWorkspaceTabs,
      isProducedDocsPopoverOpen,
      closeProducedDocsPopover,
      toggleProducedDocsPopover,
      renderProducedDocsPopoverList,
      onProducedDocsPolled,
      renderWelcomeRecents,
    };
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.createTabSessionsController = createTabSessionsController;
})(window);
