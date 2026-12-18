(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;

  const {
    renderDocxPreview,
    renderImagePreview,
    renderVideoPreview,
    renderPdfPreview,
    renderPptxPreview,
    renderTextOrImagePreview,
    renderXlsxPreview,
    createTrajectoryController,
  } = global.WSModules || {};
  const { apiFetch, createHttpError, escapeHtml, classifyClientExt } = global.WSShared;

  const $ = (id) => document.getElementById(id);
  const WSIcons = global.WSIcons;
  const previewEmptyTemplate = $('previewEmptyState').cloneNode(true);

  function motionOpen(el) {
    if (global.WSPrismMotion?.openOverlay) global.WSPrismMotion.openOverlay(el);
    else el?.classList.remove('is-hidden');
  }

  function motionClose(el, opts) {
    if (global.WSPrismMotion?.closeOverlay) {
      global.WSPrismMotion.closeOverlay(el, opts);
    } else {
      el?.classList.add('is-hidden');
      opts?.onDone?.();
    }
  }

  function isMotionOverlayOpen(el) {
    return global.WSPrismMotion?.isOverlayOpen
      ? global.WSPrismMotion.isOverlayOpen(el)
      : Boolean(el && !el.classList.contains('is-hidden'));
  }

  function renderFileSvg(item, opts = {}) {
    if (WSIcons?.renderFile) return WSIcons.renderFile(item, opts);
    return '';
  }

  const MAX_STAGED_COMMENTS = 50;
  const STAGED_STORAGE_PREFIX = 'ws-studio-staged-comments:';
  const APPEARANCE_STORAGE_KEY = 'ws-studio-appearance';
  const VALID_SKINS = new Set(['default', 'prism']);
  const VALID_PRISM_VARIANTS = new Set(['auto', 'obsidian-dark', 'warm-charcoal', 'daylight-crystal', 'warm-alabaster']);
  const VALID_MOTIONS = new Set(['full', 'reduced']);
  const DEFAULT_APPEARANCE = {
    skin: 'default', prismVariant: 'auto', motion: 'full', chromeCollapsed: false,
    treeCollapsed: false, mdFontSize: 14, fileIconStyle: 'material',
  };

  function normalizeAppearance(raw) {
    return {
      chromeCollapsed: raw?.chromeCollapsed === true,
      treeCollapsed: raw?.treeCollapsed === true,
      mdFontSize: global.WSCompactChrome.validMdFontSize(raw?.mdFontSize) ? raw.mdFontSize : DEFAULT_APPEARANCE.mdFontSize,
      skin: VALID_SKINS.has(raw?.skin) ? raw.skin : DEFAULT_APPEARANCE.skin,
      prismVariant: VALID_PRISM_VARIANTS.has(raw?.prismVariant) ? raw.prismVariant : DEFAULT_APPEARANCE.prismVariant,
      motion: VALID_MOTIONS.has(raw?.motion) ? raw.motion : DEFAULT_APPEARANCE.motion,
      fileIconStyle: raw?.fileIconStyle === 'classic' ? 'classic' : DEFAULT_APPEARANCE.fileIconStyle,
    };
  }

  function loadStoredAppearance() {
    try {
      return normalizeAppearance(JSON.parse(global.localStorage.getItem(APPEARANCE_STORAGE_KEY)));
    } catch {
      return { ...DEFAULT_APPEARANCE };
    }
  }

  const state = {
    mode: 'workbench',
    roots: [],
    activeRoot: '',
    workspaceGen: 0,
    workspaceRegSeq: 0,
    lastRegisteredUrisKey: null,
    showIgnored: false,
    searchQuery: '',
    expandedDirs: new Set(),
    dirCache: new Map(),
    watchRevs: new Map(),
    watchDegraded: new Map(),
    watchLastDegradedCheck: new Map(),
    watchRootInFlight: new Set(),
    watchRootReqSeq: new Map(),
    watchTreeDirty: false,
    treeReloadSeq: 0,
    treeCommittedSeq: 0,
    treeRenderSeq: 0,
    treeDirSeq: 0,
    dirFetchSeq: new Map(),
    dirCommittedSeq: new Map(),
    pendingTreeDirs: [],
    watchPollInFlight: false,
    watchPollSeq: 0,
    watchPollWorkspaceGen: 0,
    activeFile: null,
    loadedBaseVersion: '', loadedBaseMtimeMs: null, loadedBaseSig: '',
    observedDiskVersion: '', observedDiskMtimeMs: null, observedDiskSig: '',
    activeController: null,
    activeCleanup: null,
    previewOpenSeq: 0,
    previewStatSeq: null,
    statPollInFlight: false,
    localOpenInFlight: false,
    pollTimers: [],
    producedDocs: [],
    producedOnlyDocs: true,
    producedBaselineReady: false,
    producedLastConvId: '',
    seenProducedVersions: new Map(), // pathKey -> mtimeMs
    hasUnreadProduced: false,
    openTabs: [],
    tabsHydratedWorkspaceKey: '',
    tabsHydrateSeq: 0,
    tabsSaveTimer: null,
    tabsDirtyBeforeHydration: false,
    hasInitialFileParam: false,
    capabilities: {},
    conversationId:
      global.sidecar?.conversationId || new URLSearchParams(location.search).get('conversationId') || '',
    pendingQuote: null,
    stagedComments: [],
    stagedPopoverOpen: false,
    hostTheme: 'dark',
    appearance: loadStoredAppearance(),
    appearancePopoverOpen: false,
    stagedStorageKeyLoaded: '',
    stagedSending: false,
    contextTarget: null,
    tabContextTarget: null,
    openTabsFilterQuery: '',
    bootId: '',
    healthSnapshot: null,
    backendVendorReady: true,
    missingVendorAssets: [],
    vendorBannerDismissed: false,
    vendorRecoveryTimer: null,
    refreshDirtyConfirmUntil: 0,
    vendorForceReloadUntil: 0,
    updateStatus: null,
    updateModalOpen: false,
    updatePollTimer: null,
    updateReconnectTimer: null,
    updateDirtyConfirmUntil: 0,
    updateDirtyConfirmTimer: null,
    updateCheckingNow: false,
  };

  const VENDOR_AUTO_RELOAD_KEY = 'ws-studio-vendor-auto-reload-ts';
  const REQUIRED_VENDOR_GLOBALS = [
    { key: 'JSZip', label: 'JSZip', route: '/vendor/jszip.min.js', ready: () => typeof global.JSZip?.loadAsync === 'function' },
    { key: 'docx', label: 'docx-preview', route: '/vendor/docx-preview.min.js', ready: () => typeof global.docx?.renderAsync === 'function' },
    { key: 'mammoth', label: 'mammoth', route: '/vendor/mammoth.browser.min.js', ready: () => typeof global.mammoth?.convertToHtml === 'function' },
    { key: 'XLSX', label: 'SheetJS (xlsx)', route: '/vendor/xlsx.full.min.js', ready: () => typeof global.XLSX?.read === 'function' && Boolean(global.XLSX?.utils) },
    { key: 'marked', label: 'marked', route: '/vendor/marked.umd.js', ready: () => typeof global.marked?.parse === 'function' },
    { key: 'DOMPurify', label: 'DOMPurify', route: '/vendor/purify.min.js', ready: () => typeof global.DOMPurify?.sanitize === 'function' },
    { key: 'katex', label: 'KaTeX', route: '/vendor/katex/katex.min.js', ready: () => typeof global.katex?.render === 'function' },
    { key: 'hljs', label: 'highlight.js', route: '/vendor/highlight.min.js', ready: () => Boolean(global.hljs) },
    { key: 'pdfjsLib', label: 'pdf.js', route: '/vendor/pdfjs/pdf.min.js', ready: () => typeof global.pdfjsLib?.getDocument === 'function' },
  ];
  const CATEGORY_VENDOR_KEYS = {
    docx: ['docx', 'JSZip', 'mammoth', 'DOMPurify'],
    xlsx: ['XLSX'],
    pptx: ['JSZip'],
    pdf: ['pdfjsLib'],
    markdown: ['marked', 'DOMPurify'],
  };

  function getMissingFrontendVendors() {
    return REQUIRED_VENDOR_GLOBALS.filter((v) => !v.ready());
  }

  function getMissingVendorsForCategory(category) {
    const keys = CATEGORY_VENDOR_KEYS[category];
    if (!keys?.length) return [];
    const keySet = new Set(keys);
    return REQUIRED_VENDOR_GLOBALS.filter((v) => keySet.has(v.key) && !v.ready());
  }

  function buildVendorRepairCommand() {
    const isWin = /win/i.test(navigator.platform || navigator.userAgent || '');
    if (isWin) {
      return 'cd "$env:USERPROFILE\\.gemini\\config\\plugins\\antigravity-sidecar-studio\\sidecars\\studio"; npm ci';
    }
    return 'cd ~/.gemini/config/plugins/antigravity-sidecar-studio/sidecars/studio && npm ci';
  }

  function stopVendorRecoveryWatcher() {
    if (state.vendorRecoveryTimer) {
      clearInterval(state.vendorRecoveryTimer);
      state.vendorRecoveryTimer = null;
    }
  }

  function syncVendorHealthUi(health) {
    if (health && typeof health.vendorReady === 'boolean') {
      state.backendVendorReady = health.vendorReady;
      state.missingVendorAssets = Array.isArray(health.missingVendorAssets)
        ? health.missingVendorAssets
        : [];
    }
    const banner = $('wsVendorBanner');
    const bannerText = $('wsVendorBannerText');
    const copyBtn = $('wsVendorCopyCmdBtn');
    const dismissBtn = $('wsVendorDismissBtn');
    if (!banner || !bannerText) return;

    const missingFrontend = getMissingFrontendVendors();
    if (!state.backendVendorReady) {
      banner.classList.remove('is-ready');
      copyBtn?.classList.remove('is-hidden');
      dismissBtn?.classList.remove('is-hidden');
      const missingCount = state.missingVendorAssets.length || missingFrontend.length;
      bannerText.textContent = t('vendor.missing', { count: missingCount });
      banner.classList.toggle('is-hidden', state.vendorBannerDismissed);
      return;
    }

    if (missingFrontend.length > 0) {
      state.vendorBannerDismissed = false;
      banner.classList.add('is-ready');
      copyBtn?.classList.add('is-hidden');
      dismissBtn?.classList.add('is-hidden');
      bannerText.textContent = t('vendor.ready');
      banner.classList.remove('is-hidden');
      return;
    }

    banner.classList.add('is-hidden');
    banner.classList.remove('is-ready');
    stopVendorRecoveryWatcher();
  }

  function tryAutoReloadForVendorRecovery() {
    if (!state.backendVendorReady || getMissingFrontendVendors().length === 0) return false;
    if (state.activeController?.isDirty?.()) return false;
    try {
      const lastTs = Number(global.sessionStorage?.getItem(VENDOR_AUTO_RELOAD_KEY) || 0);
      if (Number.isFinite(lastTs) && lastTs > 0 && Date.now() - lastTs < 15000) {
        return false;
      }
      global.sessionStorage?.setItem(VENDOR_AUTO_RELOAD_KEY, String(Date.now()));
    } catch {}
    showToast(t('vendor.autoReload'), 1800);
    global.location.reload();
    return true;
  }

  function startVendorRecoveryWatcher() {
    if (getMissingFrontendVendors().length === 0 && state.backendVendorReady) return;
    if (state.vendorRecoveryTimer) return;
    state.vendorRecoveryTimer = setInterval(async () => {
      try {
        const health = await getJson('/api/health');
        if (!health?.success) return;
        state.healthSnapshot = health;
        syncVendorHealthUi(health);
        if (health.vendorReady === true) {
          stopVendorRecoveryWatcher();
          tryAutoReloadForVendorRecovery();
        }
      } catch {}
    }, 3000);
  }

  async function requestPanelReload({ reason = 'manual', allowWhenMissing = false } = {}) {
    if (state.activeController?.isDirty?.() && Date.now() >= state.refreshDirtyConfirmUntil) {
      state.refreshDirtyConfirmUntil = Date.now() + 4000;
      showToast(t('vendor.reloadDirty'), 3200);
      return false;
    }
    state.refreshDirtyConfirmUntil = 0;

    if (!allowWhenMissing) {
      try {
        const health = await getJson('/api/health');
        if (health?.success) {
          state.healthSnapshot = health;
          syncVendorHealthUi(health);
          if (health.vendorReady === false) {
            if (Date.now() >= state.vendorForceReloadUntil) {
              state.vendorForceReloadUntil = Date.now() + 5000;
              startVendorRecoveryWatcher();
              const count = health.missingVendorCount || state.missingVendorAssets.length || getMissingFrontendVendors().length;
              showToast(t('vendor.stillMissing', { count }), 3500);
              return false;
            }
          }
        }
      } catch {}
    }

    state.vendorForceReloadUntil = 0;
    if (reason === 'vendor-ready' || reason === 'boot-changed') {
      showToast(t('vendor.reloading'), 1500);
    }
    global.location.reload();
    return true;
  }

  async function reloadIfBackendOrVendorUpdated() {
    try {
      const health = await getJson('/api/health');
      if (health?.success) {
        state.healthSnapshot = health;
        syncVendorHealthUi(health);
        const bootChanged = Boolean(state.bootId && health.bootId && health.bootId !== state.bootId);
        const vendorNeedsReload = getMissingFrontendVendors().length > 0 && health.vendorReady === true;
        if (bootChanged || vendorNeedsReload) {
          return await requestPanelReload({
            reason: bootChanged ? 'boot-changed' : 'vendor-ready',
            allowWhenMissing: true,
          });
        }
      }
    } catch {}
    return false;
  }

  $('wsVendorCopyCmdBtn')?.addEventListener('click', () => {
    copyText(buildVendorRepairCommand(), t('vendor.repairCopied'));
  });
  $('wsVendorReloadBtn')?.addEventListener('click', () => {
    requestPanelReload({ reason: 'banner-reload' });
  });
  $('wsVendorDismissBtn')?.addEventListener('click', () => {
    state.vendorBannerDismissed = true;
    $('wsVendorBanner')?.classList.add('is-hidden');
  });

  let toastTimer = null;
  function showToast(msg, duration = 2200) {
    const el = $('wsToast');
    el.textContent = msg;
    motionOpen(el);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => motionClose(el), duration);
  }

  // ---------- Host Theme & Appearance Sync ----------
  const { applyFontSize, syncChromeCollapseUi, stagedTrigger, fileMenu } = global.WSCompactChrome.init({
    state, setAppearance, closeAppearancePopover, closeOpenTabsPopover,
  });

  function applyAppearanceToDom() {
    applyFontSize();
    syncChromeCollapseUi();
    const { skin, prismVariant, motion, fileIconStyle } = state.appearance;
    const docEl = document.documentElement;
    docEl.dataset.skin = skin;
    docEl.dataset.prismVariant = prismVariant;
    docEl.dataset.motion = motion;
    WSIcons?.setFileIconStyle?.(fileIconStyle);

    let effectiveTheme = state.hostTheme;
    if (skin === 'prism') {
      const resolved = prismVariant === 'auto'
        ? (state.hostTheme === 'light' ? 'daylight-crystal' : 'obsidian-dark')
        : prismVariant;
      docEl.dataset.prismResolved = resolved;
      effectiveTheme = resolved === 'daylight-crystal' || resolved === 'warm-alabaster' ? 'light' : 'dark';
    } else {
      docEl.removeAttribute('data-prism-resolved');
    }

    if (docEl.dataset.theme !== effectiveTheme) docEl.dataset.theme = effectiveTheme;
    const hljsLink = $('hljs-theme');
    const hljsHref = effectiveTheme === 'light' ? '/vendor/hljs-light.css' : '/vendor/hljs-dark.css';
    if (hljsLink && hljsLink.getAttribute('href') !== hljsHref) hljsLink.href = hljsHref;

    $('appearancePopover')?.querySelectorAll('[data-appearance-skin]').forEach((btn) => {
      const selected = btn.dataset.appearanceSkin === skin
        && (skin === 'default' || btn.dataset.appearanceVariant === prismVariant);
      btn.setAttribute('aria-pressed', String(selected));
    });
    $('appearancePopover')?.querySelectorAll('[data-appearance-file-icon-style]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.appearanceFileIconStyle === fileIconStyle));
    });
    const motionInput = $('appearanceReducedMotionInput');
    if (motionInput) motionInput.checked = motion === 'reduced';
    $('appearanceBtn')?.classList.toggle('is-active', skin === 'prism' || state.appearancePopoverOpen);
    global.WSPrismMotion?.syncAll?.({ snap: true });
  }

  function syncThemeScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #0f1117)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length >= 3) {
      const scale = c.startsWith('color(') ? 1 : 255;
      const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      state.hostTheme = lum < 0.5 ? 'dark' : 'light';
    }
    applyAppearanceToDom();
  }

  syncThemeScheme();
  new MutationObserver(syncThemeScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  // ---------- Helper HTTP wrappers ----------
  async function postJson(url, body) {
    const res = await apiFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async function getJson(url, options = {}) {
    const res = await apiFetch(url, { method: 'GET', ...options });
    if (!res.ok) {
      const err = new Error(`${url}: HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  const TREE_DEFAULT_TIMEOUT_MS = 5000;

  function getTreeTimeoutMs() {
    return Number(global.WS_TREE_TIMEOUT_MS) > 0 ? Number(global.WS_TREE_TIMEOUT_MS) : TREE_DEFAULT_TIMEOUT_MS;
  }

  async function getJsonWithTimeout(url, timeoutMs = 0) {
    if (!(timeoutMs > 0)) return getJson(url);
    const ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    let timer = null;
    try {
      const reqPromise = getJson(url, ctrl ? { signal: ctrl.signal } : {});
      reqPromise.catch(() => {});
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { ctrl?.abort(); } catch {}
          const err = new Error(`${url}: Timeout after ${timeoutMs}ms`);
          err.code = 'REQUEST_TIMEOUT';
          reject(err);
        }, timeoutMs);
      });
      return await Promise.race([reqPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ---------- Appearance Preferences ----------
  let appearanceSave = Promise.resolve();
  let appearanceBeforeHydration = {};
  let treeTouchedBeforeHydration = false;

  function saveStoredAppearance() {
    try {
      global.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(state.appearance));
    } catch {}
  }

  function setAppearance(patch) {
    const previousAppearance = state.appearance;
    const appearance = normalizeAppearance({ ...previousAppearance, ...patch });
    state.appearance = appearance;
    if (appearanceBeforeHydration) Object.assign(appearanceBeforeHydration, patch);
    applyAppearanceToDom();
    saveStoredAppearance();

    if (appearance.skin === 'prism'
      && (previousAppearance.skin !== appearance.skin || previousAppearance.prismVariant !== appearance.prismVariant)) {
      global.WSPrismMotion?.triggerPrismShimmer?.($('appearanceBtn'));
    }

    // Preserve selection order when the user makes rapid changes.
    appearanceSave = appearanceSave.then(() => postJson('/api/ui/prefs', patch)).catch(() => {});
  }

  async function hydrateAppearanceFromServer() {
    try {
      const data = await getJson('/api/ui/prefs');
      if (data?.success !== true || !data.prefs) return;
      state.appearance = normalizeAppearance({ ...state.appearance, ...data.prefs, ...appearanceBeforeHydration });
      applyAppearanceToDom();
      saveStoredAppearance();
      if (!isNarrowViewport() && !treeTouchedBeforeHydration) {
        setTreeCollapsed(state.appearance.treeCollapsed, { snap: true });
      }
    } catch {} finally {
      appearanceBeforeHydration = null;
    }
  }

  function openAppearancePopover() {
    if (state.updateModalOpen) return;
    closeOpenTabsPopover();
    closeProducedDocsPopover();
    closeStagedPopover();
    motionClose($('treeContextMenu'));
    motionClose($('tabContextMenu'));
    state.appearancePopoverOpen = true;
    motionOpen($('appearancePopover'));
    $('appearanceBtn').setAttribute('aria-expanded', 'true');
    applyAppearanceToDom();
    $('appearanceCloseBtn').focus();
  }

  function closeAppearancePopover({ restoreFocus = false } = {}) {
    if (!state.appearancePopoverOpen) return;
    state.appearancePopoverOpen = false;
    motionClose($('appearancePopover'));
    const btn = $('appearanceBtn');
    btn.setAttribute('aria-expanded', 'false');
    applyAppearanceToDom();
    if (restoreFocus) btn.focus();
  }

  function toggleAppearancePopover() {
    if (state.appearancePopoverOpen) closeAppearancePopover({ restoreFocus: true });
    else openAppearancePopover();
  }

  $('appearanceBtn').addEventListener('click', toggleAppearancePopover);
  $('appearanceCloseBtn').addEventListener('click', () => closeAppearancePopover({ restoreFocus: true }));
  $('appearancePopover').querySelectorAll('[data-appearance-skin]').forEach((btn) => {
    btn.addEventListener('click', () => setAppearance({
      skin: btn.dataset.appearanceSkin,
      prismVariant: btn.dataset.appearanceVariant,
    }));
  });
  $('appearancePopover').querySelectorAll('[data-appearance-file-icon-style]').forEach((btn) => {
    btn.addEventListener('click', () => setAppearance({ fileIconStyle: btn.dataset.appearanceFileIconStyle }));
  });
  if (global.WSI18n) {
    const language = global.WSI18n;
    const languageOptions = $('appearancePopover').querySelectorAll('[data-language-pref]');
    const pref = language.getPreference();
    const systemLocale = language.resolveLocale('auto');
    for (const option of languageOptions) {
      const nextPref = option.dataset.languagePref;
      option.setAttribute('aria-pressed', String(nextPref === pref));
      if (nextPref === systemLocale) {
        const systemLanguage = option.querySelector('.ws-appearance-option-name');
        $('appearanceAutoLanguage').textContent = t('language.autoDescription', { language: systemLanguage.textContent });
      }
      option.addEventListener('click', async () => {
        if (nextPref === language.getPreference()) return;
        if (!(await confirmDiscardIfDirty())) return;
        const result = language.setPreference(nextPref);
        if (!result.ok) {
          showToast(t('language.saveFailed'));
        } else if (result.changed) {
          global.location.reload();
        }
      });
    }
  }
  $('appearanceReducedMotionInput').addEventListener('change', (e) => {
    setAppearance({ motion: e.target.checked ? 'reduced' : 'full' });
  });

  function uint8ToBase64(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < arr.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, arr.subarray(i, i + chunkSize)));
    }
    return global.btoa(chunks.join(''));
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.uint8ToBase64 = uint8ToBase64;
  global.WSModules.parseDeepLinkFileParam = parseDeepLinkFileParam;

  function getFileIcon(item, opts = {}) {
    return renderFileSvg(item, opts);
  }

  // ---------- Mode & Responsive Drawer ----------
  const trajectoryCtrl = createTrajectoryController({
    listEl: $('trajList'),
    convLabelEl: $('trajConvLabel'),
    badgeEl: $('trajStepBadge'),
    followToggleEl: $('trajFollowToggle'),
    filterChipsEl: $('trajFilterChips'),
    searchInputEl: $('trajSearchInput'),
    refreshBtnEl: $('trajRefreshBtn'),
    getConversationId: () => state.conversationId,
    onOpenFile: (file) => {
      switchMode('workbench');
      openFilePreview(file);
    },
    showToast,
  });

  function switchMode(mode) {
    const prevMode = state.mode;
    state.mode = mode;
    syncChromeCollapseUi();
    $('tabWorkbench').classList.toggle('is-active', mode === 'workbench');
    $('tabTrajectory').classList.toggle('is-active', mode === 'trajectory');
    $('tabWorkbench').setAttribute('aria-selected', String(mode === 'workbench'));
    $('tabTrajectory').setAttribute('aria-selected', String(mode === 'trajectory'));
    $('workbenchPane').classList.toggle('is-hidden', mode !== 'workbench');
    $('trajectoryPane').classList.toggle('is-hidden', mode !== 'trajectory');
    global.WSPrismMotion?.syncContainer?.(document.querySelector('.ws-mode-tabs'));
    if (prevMode !== mode) {
      global.WSPrismMotion?.animatePaneSwitch?.(
        mode === 'trajectory' ? $('trajectoryPane') : $('workbenchPane'),
        mode === 'trajectory' ? 'right' : 'left',
      );
    }
    trajectoryCtrl.setVisible(mode === 'trajectory');
  }

  $('tabWorkbench').addEventListener('click', () => switchMode('workbench'));
  $('tabTrajectory').addEventListener('click', () => switchMode('trajectory'));

  const narrowTreeMql = global.matchMedia?.('(max-width: 519px)');

  function isNarrowViewport() {
    return narrowTreeMql?.matches ?? (global.innerWidth < 520);
  }

  function setTreeCollapsed(collapsed, { snap = false } = {}) {
    const workbench = $('workbenchPane');
    if (snap) workbench.classList.add('is-tree-snapping');
    workbench.classList.toggle('is-tree-collapsed', collapsed);
    const toggle = $('toggleTreeBtn');
    toggle.classList.toggle('is-active', !collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const treePane = $('treePane');
    if (treePane) {
      treePane.inert = Boolean(collapsed);
      treePane.setAttribute('aria-hidden', String(Boolean(collapsed)));
    }
    $('paneSplitter')?.setAttribute('aria-hidden', String(Boolean(collapsed)));
    if (snap) {
      void workbench.offsetWidth;
      workbench.classList.remove('is-tree-snapping');
    }
  }

  function snapTreeForViewport() {
    setTreeCollapsed(isNarrowViewport() ? true : Boolean(state.appearance.treeCollapsed), { snap: true });
  }

  snapTreeForViewport();
  delete document.documentElement.dataset.treeInitCollapsed;

  if (narrowTreeMql?.addEventListener) narrowTreeMql.addEventListener('change', snapTreeForViewport);
  else narrowTreeMql?.addListener?.(snapTreeForViewport);
  global.addEventListener('pagehide', () => {
    if (narrowTreeMql?.removeEventListener) narrowTreeMql.removeEventListener('change', snapTreeForViewport);
    else narrowTreeMql?.removeListener?.(snapTreeForViewport);
  }, { once: true });

  function toggleTree() {
    if (state.mode !== 'workbench') switchMode('workbench');
    const next = !$('workbenchPane').classList.contains('is-tree-collapsed');
    if (appearanceBeforeHydration) treeTouchedBeforeHydration = true;
    setTreeCollapsed(next);
    if (!isNarrowViewport()) setAppearance({ treeCollapsed: next });
  }

  $('toggleTreeBtn').addEventListener('click', toggleTree);
  global.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && state.updateModalOpen) {
      e.preventDefault();
      closeUpdateModal({ restoreFocus: true });
      return;
    }
    if (e.key === 'Escape' && state.appearancePopoverOpen) {
      e.preventDefault();
      closeAppearancePopover({ restoreFocus: true });
      return;
    }
    if (e.key === 'Escape' && state.stagedPopoverOpen) {
      e.preventDefault();
      closeStagedPopover({ restoreFocus: true });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
      e.preventDefault();
      toggleTree();
    }
  });
  $('drawerBackdrop').addEventListener('click', () => setTreeCollapsed(true));

  (function initSplitter() {
    const splitter = $('paneSplitter');
    const workbench = $('workbenchPane');
    let dragging = false;
    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      splitter.classList.add('is-dragging');
      workbench.classList.add('is-tree-resizing');
    });
    global.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const rect = workbench.getBoundingClientRect();
      const w = Math.min(Math.max(e.clientX - rect.left, 150), 460);
      workbench.style.setProperty('--ws-tree-width', `${Math.round(w)}px`);
    });
    function finishDrag() {
      if (!dragging) return;
      dragging = false;
      splitter.classList.remove('is-dragging');
      workbench.classList.remove('is-tree-resizing');
    }
    global.addEventListener('mouseup', finishDrag);
    global.addEventListener('blur', finishDrag);
  })();

  // ---------- File Tree ----------
  function bumpDirFetchSeq(dirPath) {
    const next = ++state.treeDirSeq;
    state.dirFetchSeq.set(dirPath, next);
    return next;
  }

  async function fetchDir(dirPath, {
    root = state.activeRoot,
    timeoutMs = getTreeTimeoutMs(),
    commitCache = true,
    expectedReloadSeq = null,
    expectedDirSeq = null,
  } = {}) {
    if (!root) return [];
    const reqSeq = expectedReloadSeq ?? state.treeReloadSeq;
    const dirSeq = expectedDirSeq ?? bumpDirFetchSeq(dirPath);
    const data = await getJsonWithTimeout(
      `/api/workspace/tree?root=${encodeURIComponent(root)}&dir=${encodeURIComponent(
        dirPath
      )}&showIgnored=${state.showIgnored ? '1' : '0'}`,
      timeoutMs
    );
    const items = data.items || [];
    if (
      commitCache &&
      state.activeRoot === root &&
      state.treeReloadSeq === reqSeq &&
      state.dirFetchSeq.get(dirPath) === dirSeq
    ) {
      state.dirCache.set(dirPath, items);
      state.dirCommittedSeq.set(dirPath, dirSeq);
      if (state.pendingTreeDirs.includes(dirPath)) {
        state.pendingTreeDirs = state.pendingTreeDirs.filter((d) => d !== dirPath);
      }
    }
    return items;
  }

  function makeTreeRow(item, depth, isSearchResult = false) {
    const row = document.createElement('div');
    const activeKey = pathKey(state.activeFile?.path);
    row.className = `ws-tree-row ${item.ignored ? 'is-ignored' : ''} ${
      Boolean(activeKey) && activeKey === pathKey(item.path) ? 'is-active' : ''
    }`;
    row.dataset.path = item.path;
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.title = item.path;

    const arrow = document.createElement('span');
    arrow.className = 'ws-tree-arrow';
    const hasDisclosure = item.isDir && !isSearchResult;
    const isExpanded = hasDisclosure && state.expandedDirs.has(item.path);
    if (hasDisclosure) arrow.innerHTML = WSIcons?.render('ui-chevron-right', { size: 14 }) || '';
    row.classList.toggle('is-expanded', Boolean(isExpanded));

    const icon = document.createElement('span');
    icon.className = 'ws-tree-icon';
    icon.innerHTML = getFileIcon(item, { size: 17, expanded: isExpanded });

    const name = document.createElement('span');
    name.className = 'ws-tree-name';
    name.textContent = item.name;

    row.append(arrow, icon, name);

    if (isSearchResult && item.relPath !== item.name) {
      const sub = document.createElement('span');
      sub.className = 'ws-tree-sub';
      sub.textContent = item.relPath;
      row.appendChild(sub);
    }

    if (!item.isDir) {
      const actions = document.createElement('div');
      actions.className = 'ws-tree-row-actions';

      const btnNative = document.createElement('button');
      btnNative.type = 'button';
      btnNative.className = 'ws-tree-mini-btn';
      btnNative.textContent = t('tree.native');
      btnNative.title = t('tree.nativeTitle');
      btnNative.addEventListener('click', (e) => {
        e.stopPropagation();
        openInNativeTab(item);
      });

      const btnSend = document.createElement('button');
      btnSend.type = 'button';
      btnSend.className = 'ws-tree-mini-btn';
      btnSend.textContent = t('tree.quote');
      btnSend.title = t('menu.sendPath');
      btnSend.addEventListener('click', (e) => {
        e.stopPropagation();
        sendFilePathToAgent(item);
      });

      actions.append(btnNative, btnSend);
      row.appendChild(actions);
    }

    row.addEventListener('click', async () => {
      if (item.isDir) {
        const targetRoot = state.activeRoot;
        const reqSeq = state.treeReloadSeq;
        const dirSeq = bumpDirFetchSeq(item.path);
        if (state.expandedDirs.has(item.path)) {
          state.expandedDirs.delete(item.path);
        } else {
          state.expandedDirs.add(item.path);
          if (!state.dirCache.has(item.path)) {
            try {
              await fetchDir(item.path, { root: targetRoot, expectedReloadSeq: reqSeq, expectedDirSeq: dirSeq });
            } catch {
              if (
                state.activeRoot === targetRoot &&
                state.treeReloadSeq === reqSeq &&
                state.dirFetchSeq.get(item.path) === dirSeq
              ) {
                state.watchTreeDirty = true;
                if (!state.pendingTreeDirs.includes(item.path)) {
                  state.pendingTreeDirs.push(item.path);
                }
              }
              return;
            }
          }
        }
        if (
          state.activeRoot !== targetRoot ||
          state.treeReloadSeq !== reqSeq ||
          state.dirFetchSeq.get(item.path) !== dirSeq
        ) {
          return;
        }
        renderTree({ expectedReloadSeq: reqSeq, expectedRoot: targetRoot });
      } else {
        await openFilePreview(item);
        if (isNarrowViewport()) {
          setTreeCollapsed(true);
        }
      }
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (item.isDir) return;
      showContextMenu(e.clientX, e.clientY, item);
    });

    return row;
  }

  function renderDirNodes(container, dirPath, depth) {
    const items = state.dirCache.get(dirPath) || [];
    for (const item of items) {
      container.appendChild(makeTreeRow(item, depth, false));
      if (item.isDir && state.expandedDirs.has(item.path)) {
        renderDirNodes(container, item.path, depth + 1);
      }
    }
  }

  async function renderTree({ timeoutMs = getTreeTimeoutMs(), skipFetch = false, expectedReloadSeq = null, expectedRoot = null, rethrowTimeout = false } = {}) {
    const renderRoot = expectedRoot ?? state.activeRoot;
    const renderSeq = expectedReloadSeq ?? state.treeReloadSeq;
    const renderQuery = state.searchQuery;
    const renderId = ++state.treeRenderSeq;
    const isStaleRender = () =>
      state.treeRenderSeq !== renderId ||
      state.activeRoot !== renderRoot ||
      state.treeReloadSeq !== renderSeq ||
      state.searchQuery !== renderQuery;
    if (isStaleRender()) return;
    const container = $('treeContainer');
    container.innerHTML = '';

    if (!state.activeRoot) {
      $('treeRootMeta').textContent = t('tree.noWorkspace');
      container.innerHTML =
        `<div class="ws-tree-empty">${escapeHtml(t('tree.noWorkspaceHelp'))}</div>`;
      return;
    }

    const rootObj = state.roots.find((r) => r.path === state.activeRoot);
    $('treeRootMeta').textContent = t('tree.root', { name: rootObj?.name || state.activeRoot });
    $('treeRootMeta').title = state.activeRoot;

    if (state.searchQuery) {
      try {
        const res = await getJsonWithTimeout(
          `/api/workspace/search?root=${encodeURIComponent(state.activeRoot)}&q=${encodeURIComponent(
            state.searchQuery
          )}&showIgnored=${state.showIgnored ? '1' : '0'}`,
          timeoutMs
        );
        if (isStaleRender()) return;
        const items = res.items || [];
        if (!items.length) {
          container.innerHTML = `<div class="ws-tree-empty">${escapeHtml(t('tree.noMatches'))}</div>`;
          return;
        }
        for (const item of items) {
          container.appendChild(makeTreeRow(item, 0, true));
        }
        if (res.truncated) {
          const note = document.createElement('div');
          note.className = 'ws-tree-empty';
          note.textContent = t('tree.searchLimit', { count: items.length, scanned: res.scanned });
          container.appendChild(note);
        }
      } catch (err) {
        if (isStaleRender()) return;
        container.innerHTML = `<div class="ws-tree-empty">${escapeHtml(t('tree.searchFailed', { error: err.message }))}</div>`;
        if (rethrowTimeout && err?.code === 'REQUEST_TIMEOUT') throw err;
      }
      return;
    }

    if (!state.dirCache.has(state.activeRoot) && !skipFetch) {
      try {
        await fetchDir(state.activeRoot, { root: renderRoot, timeoutMs, expectedReloadSeq: renderSeq });
        if (isStaleRender()) return;
      } catch (err) {
        if (isStaleRender()) return;
        state.watchTreeDirty = true;
        if (!state.pendingTreeDirs.includes(renderRoot)) {
          state.pendingTreeDirs.unshift(renderRoot);
        }
        container.innerHTML = `<div class="ws-tree-empty">${escapeHtml(t('tree.empty'))}</div>`;
        if (rethrowTimeout && err?.code === 'REQUEST_TIMEOUT') throw err;
        return;
      }
    }
    const rootItems = state.dirCache.get(state.activeRoot) || [];
    if (!rootItems.length) {
      container.innerHTML = `<div class="ws-tree-empty">${escapeHtml(t('tree.empty'))}</div>`;
      return;
    }
    renderDirNodes(container, state.activeRoot, 0);
    renderWelcomeRecents(rootItems);
  }

  function renderWelcomeRecents(rootItems = null) {
    tabSessionsCtrl?.renderWelcomeRecents(rootItems);
  }

  async function reloadExpandedDirs({ timeoutMs = getTreeTimeoutMs(), resume = false } = {}) {
    const targetRoot = state.activeRoot;
    if (!targetRoot) {
      state.treeReloadSeq += 1;
      state.pendingTreeDirs = [];
      state.watchTreeDirty = false;
      return { ok: true, timedOut: false, reloadSeq: state.treeReloadSeq };
    }
    const allDirs = [targetRoot, ...Array.from(state.expandedDirs)];
    const existingPending = state.pendingTreeDirs.filter((d) => d === targetRoot || state.expandedDirs.has(d));
    const isPendingResume = Boolean(resume && existingPending.length > 0);
    const reloadSeq = isPendingResume ? state.treeReloadSeq : ++state.treeReloadSeq;
    const isCurrentReload = () => state.treeReloadSeq === reloadSeq && state.activeRoot === targetRoot;
    const batchStartDirSeq = state.treeDirSeq;
    let dirs;
    if (isPendingResume) {
      dirs = existingPending;
    } else if (existingPending.length > 0) {
      const pendingSet = new Set(existingPending);
      if (!state.dirCache.has(targetRoot)) {
        dirs = [
          targetRoot,
          ...existingPending.filter((d) => d !== targetRoot),
          ...allDirs.filter((d) => d !== targetRoot && !pendingSet.has(d)),
        ];
      } else {
        dirs = [...existingPending, ...allDirs.filter((d) => !pendingSet.has(d))];
      }
    } else {
      dirs = allDirs;
    }
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    const nextCache = new Map();
    const failedDirs = new Map();
    const transientFailedDirs = [];
    let remainingDirs = [];
    let timedOut = false;
    let rootFailed = false;
    for (let i = 0; i < dirs.length; i++) {
      if (!isCurrentReload()) return { ok: false, stale: true, timedOut, reloadSeq };
      const d = dirs[i];
      const remaining = deadline > 0 ? deadline - Date.now() : 0;
      if (deadline > 0 && remaining <= 0) {
        timedOut = true;
        remainingDirs = dirs.slice(i);
        if (d === targetRoot) rootFailed = true;
        break;
      }
      const dirSeq = bumpDirFetchSeq(d);
      try {
        const items = await fetchDir(d, {
          root: targetRoot,
          timeoutMs: remaining,
          commitCache: false,
          expectedReloadSeq: reloadSeq,
          expectedDirSeq: dirSeq,
        });
        if (!isCurrentReload()) return { ok: false, stale: true, timedOut, reloadSeq };
        nextCache.set(d, { items, dirSeq });
      } catch (err) {
        if (!isCurrentReload()) return { ok: false, stale: true, timedOut, reloadSeq };
        if (err?.code === 'REQUEST_TIMEOUT') {
          timedOut = true;
          if (d === targetRoot && !state.dirCache.has(targetRoot)) {
            rootFailed = true;
            remainingDirs = dirs.slice(i);
          } else {
            if (d === targetRoot) rootFailed = true;
            remainingDirs = [...dirs.slice(i + 1), d];
          }
          break;
        }
        const isPermanentMissingDir = err?.status === 404 || err?.status === 400 || err?.status === 403 || err?.status === 410;
        if (d === targetRoot) {
          rootFailed = true;
          if (!isPermanentMissingDir && state.dirCache.has(targetRoot)) {
            transientFailedDirs.push(d);
            continue;
          }
          remainingDirs = dirs.slice(i);
          break;
        }
        if (isPermanentMissingDir) {
          failedDirs.set(d, dirSeq);
        } else {
          transientFailedDirs.push(d);
        }
      }
    }
    if (!isCurrentReload()) {
      return { ok: false, stale: true, timedOut, reloadSeq };
    }
    const resolvedInBatch = new Set();
    for (const [d, dirSeq] of failedDirs) {
      if (state.dirFetchSeq.get(d) === dirSeq) {
        state.expandedDirs.delete(d);
        resolvedInBatch.add(d);
      }
    }
    const validDirs = new Set([targetRoot, ...state.expandedDirs]);
    for (const cachedDir of [...state.dirCache.keys()]) {
      if (!validDirs.has(cachedDir)) state.dirCache.delete(cachedDir);
    }
    const supersededPending = [];
    for (const [d, { items, dirSeq }] of nextCache) {
      if (state.dirFetchSeq.get(d) === dirSeq) {
        state.dirCache.set(d, items);
        state.dirCommittedSeq.set(d, dirSeq);
        resolvedInBatch.add(d);
      } else if (
        (d === targetRoot || state.expandedDirs.has(d)) &&
        ((state.dirCommittedSeq.get(d) || 0) <= dirSeq || state.pendingTreeDirs.includes(d))
      ) {
        supersededPending.push(d);
      }
    }
    const outsideBatchPending = state.pendingTreeDirs.filter(
      (d) => !resolvedInBatch.has(d) && (d === targetRoot || state.expandedDirs.has(d))
    );
    if (!isPendingResume) {
      for (const d of state.expandedDirs) {
        if (!resolvedInBatch.has(d) && !remainingDirs.includes(d) && (state.dirCommittedSeq.get(d) || 0) <= batchStartDirSeq) {
          supersededPending.push(d);
        }
      }
    }
    const finalPending = [];
    const seenPending = new Set();
    for (const d of [...remainingDirs, ...transientFailedDirs, ...supersededPending, ...outsideBatchPending]) {
      if (!seenPending.has(d)) {
        seenPending.add(d);
        finalPending.push(d);
      }
    }
    state.pendingTreeDirs = finalPending;
    let ok = !timedOut && !rootFailed && finalPending.length === 0;
    state.watchTreeDirty = !ok;
    if (state.dirCache.has(targetRoot) || rootFailed) {
      const renderTimeoutMs = timeoutMs > 0 ? timeoutMs : getTreeTimeoutMs();
      try {
        await renderTree({
          timeoutMs: renderTimeoutMs,
          skipFetch: true,
          expectedReloadSeq: reloadSeq,
          expectedRoot: targetRoot,
          rethrowTimeout: true,
        });
      } catch (err) {
        if (err?.code === 'REQUEST_TIMEOUT') {
          timedOut = true;
          ok = false;
          state.watchTreeDirty = true;
        } else {
          throw err;
        }
      }
      if (!isCurrentReload()) {
        return { ok: false, stale: true, timedOut, reloadSeq };
      }
    }
    const stillPending = state.pendingTreeDirs.some((d) => d === targetRoot || state.expandedDirs.has(d));
    const finalOk = ok && !timedOut && !stillPending;
    state.watchTreeDirty = !finalOk;
    if (finalOk && isCurrentReload()) {
      state.treeCommittedSeq = Math.max(state.treeCommittedSeq, reloadSeq);
    }
    return { ok: finalOk, timedOut, reloadSeq };
  }

  let searchDebounce = null;
  $('treeSearchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value.trim();
    $('treeSearchClearBtn').classList.toggle('is-hidden', !state.searchQuery);
    if (searchDebounce) clearTimeout(searchDebounce);
    searchDebounce = setTimeout(renderTree, 180);
  });
  $('treeSearchClearBtn').addEventListener('click', () => {
    if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
    $('treeSearchInput').value = '';
    state.searchQuery = '';
    $('treeSearchClearBtn').classList.add('is-hidden');
    renderTree();
  });
  $('toggleIgnoredBtn').addEventListener('click', () => {
    state.showIgnored = !state.showIgnored;
    $('toggleIgnoredBtn').classList.toggle('is-active', state.showIgnored);
    reloadExpandedDirs();
  });
  $('refreshTreeBtn').addEventListener('click', () => {
    global.WSPrismMotion?.triggerRefreshSpin?.($('refreshTreeBtn'));
    reloadExpandedDirs();
  });

  // ---------- Context Menu & File Actions ----------
  function showContextMenu(x, y, item) {
    state.contextTarget = item;
    motionClose($('tabContextMenu'));
    closeOpenTabsPopover();
    closeProducedDocsPopover();
    closeStagedPopover();
    closeAppearancePopover();
    const menu = $('treeContextMenu');
    motionOpen(menu);
    const maxX = global.innerWidth - 205;
    const maxY = global.innerHeight - 175;
    menu.style.left = `${Math.max(6, Math.min(x, maxX))}px`;
    menu.style.top = `${Math.max(6, Math.min(y, maxY))}px`;
  }

  document.addEventListener('click', (e) => {
    motionClose($('treeContextMenu'));
    motionClose($('tabContextMenu'));
    if (!e.target.closest('#openTabsPopover, #openTabsPickerBtn')) {
      closeOpenTabsPopover();
    }
    if (!e.target.closest('#producedDocsPopover, #producedDrawerBtn')) {
      closeProducedDocsPopover();
    }
    const path = e.composedPath();
    if (state.stagedPopoverOpen && !path.includes($('stagedCommentsPopover')) && !path.includes($('stagedCommentsBtn')) && !path.includes($('collapsedStagedBtn'))) {
      closeStagedPopover();
    }
    if (state.appearancePopoverOpen && !path.includes($('appearancePopover')) && !path.includes($('appearanceBtn'))) {
      closeAppearancePopover();
    }
  });

  $('treeContextMenu').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || !state.contextTarget) return;
    const item = state.contextTarget;
    const act = btn.dataset.action;
    if (act === 'preview') {
      await openFilePreview(item);
    } else if (act === 'native') {
      openInNativeTab(item);
    } else if (act === 'copy-rel') {
      await copyText(item.relPath || item.name, t('tree.copiedRelative'));
    } else if (act === 'copy-abs') {
      await copyText(item.path, t('tree.copiedAbsolute'));
    } else if (act === 'send-path') {
      await sendFilePathToAgent(item);
    }
  });

  async function copyText(txt, toastLabel) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(txt);
        showToast(toastLabel);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) {
        showToast(toastLabel);
        return true;
      }
    } catch {}
    showToast(t('common.clipboardBlocked'));
    return false;
  }

  function openInNativeTab(file) {
    if (!file?.uri) return;
    if (global.sidecar?.ui?.toggleAuxPane) {
      global.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: file.uri });
      showToast(t('preview.nativeRequested', { name: file.name }));
    } else {
      showToast(t('preview.nativeUnavailable'));
    }
  }

  async function openInLocalApp(file, triggerBtn = null) {
    if (!file?.path || file.canOpenLocal === false) return false;
    if (state.localOpenInFlight) return false;
    state.localOpenInFlight = true;
    syncPreviewAccessUi(state.activeFile);
    if (triggerBtn) triggerBtn.disabled = true;
    try {
      const res = await apiFetch('/api/file/open-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: file.path,
          conversationId: state.conversationId,
          workspaceGen: state.workspaceGen,
        }),
      });
      let resData = null;
      try {
        resData = await res.json();
      } catch {}
      if (!res.ok || !resData?.success) {
        const errMsg = resData?.error || `HTTP ${res.status}`;
        showToast(t('preview.localFailed', { error: errMsg }), 3000);
        return false;
      }
      showToast(t('preview.localOpened', { name: file.name }), 2000);
      return true;
    } catch (err) {
      showToast(t('preview.localFailed', { error: err?.message || String(err) }), 3000);
      return false;
    } finally {
      state.localOpenInFlight = false;
      if (triggerBtn && triggerBtn !== $('previewOpenLocalBtn')) triggerBtn.disabled = false;
      syncPreviewAccessUi(state.activeFile);
    }
  }

  async function sendToAgent(message) {
    try {
      let result;
      if (global.sidecar?.agent?.sendMessage && state.conversationId) {
        result = await global.sidecar.agent.sendMessage(message, state.conversationId);
      } else {
        result = await postJson('/api/agent/send', {
          message,
          conversationId: state.conversationId,
        });
        if (result?.success === true) result = result.result;
      }
      if (result === false || result?.success === false) {
        throw new Error(result?.error || result?.message || t('quote.hostUnconfirmed'));
      }
      showToast(t('quote.sent'));
      return true;
    } catch (err) {
      showToast(t('quote.sendFailed', { error: err?.message || String(err) }));
      return false;
    }
  }

  async function sendFilePathToAgent(file) {
    const loc = file.relPath || file.path;
    await sendToAgent(t('quote.filePrompt', { name: loc, path: file.path }));
  }

  function pathKey(p) {
    const raw = String(p || '');
    const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(raw) || raw.includes('\\');
    const norm = raw.replace(/\\/g, '/');
    return isWin ? norm.toLowerCase() : norm;
  }

  function upsertOpenTab(file) {
    if (!file?.path) return;
    const key = pathKey(file.path);
    const idx = state.openTabs.findIndex((t) => pathKey(t.path) === key);
    if (idx >= 0) {
      state.openTabs[idx] = { ...state.openTabs[idx], ...file };
    } else {
      state.openTabs.push({ ...file });
    }
  }

  const previewConfirmDialog = $('previewConfirmDialog');
  $('previewConfirmCancel').addEventListener('click', () => previewConfirmDialog.close());
  $('previewConfirmAccept').addEventListener('click', () => previewConfirmDialog.close('accept'));
  previewConfirmDialog.addEventListener('click', (e) => {
    if (e.target !== previewConfirmDialog) return;
    const { left, top, right, bottom } = previewConfirmDialog.getBoundingClientRect();
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) {
      previewConfirmDialog.close();
    }
  });

  function confirmPreviewAction(message, acceptLabel) {
    if (previewConfirmDialog.open) return Promise.resolve(false);
    $('previewConfirmMessage').textContent = message;
    $('previewConfirmAccept').textContent = acceptLabel;
    previewConfirmDialog.returnValue = '';
    previewConfirmDialog.showModal();
    return new Promise((resolve) => {
      previewConfirmDialog.addEventListener('close', () => {
        resolve(previewConfirmDialog.returnValue === 'accept');
      }, { once: true });
    });
  }

  async function confirmDiscardIfDirty() {
    const ctrl = state.activeController;
    if (!ctrl?.isDirty?.()) return true;
    if (ctrl.flushSave && ctrl.isAutoSave?.()) {
      try {
        await ctrl.flushSave({ silent: true });
      } catch {}
    }
    if (!ctrl.isDirty?.()) return true;
    return confirmPreviewAction(t('confirm.discard'), t('confirm.discardAction'));
  }

  // ---------- Document Preview Engine ----------
  function syncPreviewAccessUi(file) {
    const accessBadge = $('previewAccessBadge');
    if (accessBadge) {
      const scope = file?.accessScope || '';
      accessBadge.classList.remove('is-external');
      if (scope === 'external-preview') {
        accessBadge.textContent = t('preview.externalBadge');
        accessBadge.title = t('preview.externalTitle');
        accessBadge.classList.add('is-external');
        accessBadge.classList.remove('is-hidden');
      } else if (scope === 'cross-conv-brain') {
        accessBadge.textContent = t('preview.crossConversationBadge');
        accessBadge.title = t('preview.crossConversationTitle');
        accessBadge.classList.remove('is-hidden');
      } else if (scope === 'brain') {
        accessBadge.textContent = t('preview.artifactBadge');
        accessBadge.title = t('preview.artifactTitle');
        accessBadge.classList.remove('is-hidden');
      } else {
        accessBadge.textContent = '';
        accessBadge.removeAttribute('title');
        accessBadge.classList.add('is-hidden');
      }
    }
    const openLocalBtn = $('previewOpenLocalBtn');
    if (openLocalBtn) {
      const blockedLocal = file?.canOpenLocal === false;
      openLocalBtn.disabled = blockedLocal || state.localOpenInFlight;
      openLocalBtn.title = blockedLocal
        ? t('preview.openLocalUnavailable')
        : t('preview.openLocalTitle');
      fileMenu.syncAccess();
    }
  }

  function setFileBase(file = {}) {
    state.loadedBaseVersion = state.observedDiskVersion = file.version || '';
    state.loadedBaseMtimeMs = state.observedDiskMtimeMs = file.mtimeMs ?? null;
    state.loadedBaseSig = state.observedDiskSig = file.version || (file.mtimeMs == null ? '' : `${Math.floor(file.mtimeMs)}:${file.size || 0}`);
  }

  async function openFilePreview(
    file,
    { preserveState = false, skipDirtyCheck = false, persist = true } = {}
  ) {
    if (!file?.path) return;

    if (!skipDirtyCheck && state.activeController?.isDirty?.()) {
      const ok = await confirmDiscardIfDirty();
      if (!ok) return;
    }

    const openSeq = ++state.previewOpenSeq;
    file = { ...file };

    const targetKey = pathKey(file.path);
    const prevActiveKey = pathKey(state.activeFile?.path);
    const hadTab = state.openTabs.some((t) => pathKey(t.path) === targetKey);
    upsertOpenTab(file);
    if (targetKey) {
      const prevSeen = state.seenProducedVersions.get(targetKey) ?? -1;
      state.seenProducedVersions.set(targetKey, Math.max(prevSeen, Math.floor(file.mtimeMs || 0)));
    }

    const prevState =
      preserveState && state.activeFile && pathKey(state.activeFile.path) === pathKey(file.path) && state.activeController?.getState
        ? state.activeController.getState()
        : null;

    if (state.activeController?.destroy) {
      try {
        state.activeController.destroy();
      } catch {}
      state.activeController = null;
    }
    if (state.activeCleanup) {
      try {
        state.activeCleanup();
      } catch {}
      state.activeCleanup = null;
    }

    const cleanups = [];
    let cleanedUp = false;
    const runCleanups = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      while (cleanups.length) {
        try {
          cleanups.pop()();
        } catch {}
      }
    };
    state.activeCleanup = runCleanups;

    state.activeFile = file;
    fileMenu.close();
    syncChromeCollapseUi();
    setFileBase(file);
    global.WSDiffReview?.reset?.();
    if (persist && (!preserveState || !hadTab || prevActiveKey !== targetKey)) {
      scheduleSaveWorkspaceTabs();
    }

    $('previewHeader').classList.remove('is-hidden');
    const previewFileIcon = $('previewFileIcon');
    previewFileIcon.removeAttribute('data-ws-icon');
    previewFileIcon.innerHTML = getFileIcon(file, { size: 16 });
    $('previewFileName').textContent = file.name;
    $('previewFileName').title = file.path || file.relPath || file.name;
    $('previewFilePath').textContent = file.relPath || file.path;
    $('previewFilePath').title = file.path;

    const badge = $('previewEngineBadge');
    badge.classList.add('is-hidden');
    badge.textContent = '';
    syncPreviewAccessUi(file);

    const subtoolbar = $('previewSubtoolbar');
    subtoolbar.classList.add('is-hidden');
    subtoolbar.innerHTML = '';

    const stage = $('previewStage');
    stage.innerHTML = `<div class="ws-empty-welcome"><p>${escapeHtml(t('preview.loading'))}</p></div>`;

    const activeTreeKey = pathKey(file.path);
    for (const row of document.querySelectorAll('.ws-tree-row')) {
      row.classList.toggle('is-active', Boolean(activeTreeKey) && pathKey(row.dataset.path) === activeTreeKey);
    }
    renderProducedStrip();
    // 切换文件后自动把当前激活标签滚动到可视区，避免标签过多时看不到当前项
    const activePill = $('producedList')?.querySelector('.ws-doc-pill.is-active');
    activePill?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });

    if (!file.mtimeMs || !file.version || !file.accessScope || file.awaitingExternalAuth) {
      const requestedRoots = state.roots;
      state.previewStatSeq = openSeq;
      try {
        const statResp = await apiFetch(
          `/api/file/stat?path=${encodeURIComponent(file.path)}&conversationId=${encodeURIComponent(
            state.conversationId || ''
          )}`,
          { method: 'GET' }
        );
        if (openSeq !== state.previewOpenSeq) {
          runCleanups();
          return;
        }
        const statResult = statResp.ok ? await statResp.json() : await createHttpError(statResp, t('file.readFailed'));
        if (openSeq !== state.previewOpenSeq) {
          runCleanups();
          return;
        }
        if (requestedRoots !== state.roots) {
          runCleanups();
          return openFilePreview(file, { skipDirtyCheck: true });
        }
        if (!statResp.ok) throw statResult;

        const stData = statResult;
        if (stData?.success && stData.exists === false) {
          const missingErr = new Error(t('file.notFound'));
          missingErr.status = 404;
          throw missingErr;
        }
        if (stData?.success && stData.exists) {
          file.mtimeMs = stData.mtimeMs;
          file.size = stData.size;
          file.version = stData.version || '';
          file.accessScope = stData.accessScope || '';
          file.canSave = stData.canSave;
          file.canSaveAs = stData.canSaveAs;
          file.canOpenLocal = stData.canOpenLocal;
          file.awaitingExternalAuth = false;
          setFileBase(file);
          upsertOpenTab(file);
          syncPreviewAccessUi(file);
        }
      } catch (statErr) {
        runCleanups();
        if (openSeq !== state.previewOpenSeq) return;
        if (statErr?.status === 403 && statErr.code === 'OUTSIDE_WORKSPACE' && statErr.canRequestExternalPreview) {
          file.awaitingExternalAuth = true;
          file.canOpenLocal = false;
          upsertOpenTab(file);
          syncPreviewAccessUi(file);
        }
        renderPreviewErrorCard(stage, statErr, file);
        return;
      } finally {
        if (state.previewStatSeq === openSeq) state.previewStatSeq = null;
      }
    }

    const saveFile = async ({
      content,
      encoding = 'utf8',
      baseVersion = null,
      baseMtimeMs = null,
      force = false,
      expectedConflictMtimeMs = null,
      expectedConflictVersion = '',
      silent = false,
    } = {}) => {
      try {
        const activeMatches =
          state.activeFile && pathKey(state.activeFile.path) === pathKey(file.path);
        if (openSeq !== state.previewOpenSeq) return { success: false, cancelled: true };
        const currentMtime = activeMatches ? state.loadedBaseMtimeMs : file.mtimeMs;
        const currentVersion = activeMatches ? state.loadedBaseVersion : file.version || '';
        const payload = {
          path: file.path,
          conversationId: state.conversationId,
          workspaceGen: state.workspaceGen,
          content,
          encoding,
          baseMtimeMs: baseMtimeMs ?? currentMtime,
          baseVersion: baseVersion ?? currentVersion,
          force,
        };
        if (force) {
          if (expectedConflictMtimeMs != null) {
            payload.expectedConflictMtimeMs = expectedConflictMtimeMs;
          }
          if (expectedConflictVersion) {
            payload.expectedConflictVersion = expectedConflictVersion;
          }
        }
        const res = await apiFetch('/api/file/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        let resData = null;
        try {
          resData = await res.json();
        } catch {}

        if (res.status === 409 && !force) {
          const conflictMtime = resData?.currentMtimeMs ?? null;
          const conflictVersion = resData?.currentVersion || '';
          if (openSeq !== state.previewOpenSeq) return { success: false, cancelled: true };
          const review = global.WSDiffReview;
          const ok = review?.resolveSaveConflict && review.handles?.(file) !== false && encoding === 'utf8'
            ? (await review.resolveSaveConflict({ ...payload, file, conflictVersion, conflictMtimeMs: conflictMtime, silent })) === 'overwrite'
            : await confirmPreviewAction(t('confirm.overwrite'), t('confirm.overwriteAction'));
          if (ok) {
            return saveFile({
              content,
              encoding,
              baseVersion,
              baseMtimeMs,
              force: true,
              expectedConflictMtimeMs: conflictMtime,
              expectedConflictVersion: conflictVersion,
              silent,
            });
          }
          return { success: false, cancelled: true };
        }

        if (!res.ok || !resData?.success) {
          const errMsg = resData?.error || `HTTP ${res.status}`;
          showToast(t('file.saveFailed', { error: errMsg }), 2800);
          return { success: false, error: errMsg };
        }

        file.mtimeMs = resData.mtimeMs;
        file.size = resData.size;
        file.version = resData.version || '';
        if (openSeq === state.previewOpenSeq && activeMatches) {
          state.activeFile.mtimeMs = resData.mtimeMs;
          state.activeFile.size = resData.size;
          state.activeFile.version = resData.version || '';
          setFileBase(file);
          global.WSDiffReview?.reset?.();
          upsertOpenTab(state.activeFile);
        }
        if (encoding === 'utf8') global.WSRevisionStore?.record?.(file.path, { version: file.version, mtimeMs: file.mtimeMs, content, source: 'saved' });
        if (!silent) {
          showToast(t('file.saved', { name: file.name }), 1600);
        }
        return resData;
      } catch (err) {
        const msg = err?.message || String(err);
        showToast(t('file.saveFailed', { error: msg }), 2800);
        return { success: false, error: msg };
      }
    };

    const saveAsFile = async ({
      sourcePath = file.path, fileName, content, overwrite = false, autoRename = true,
    } = {}) => {
      try {
        const res = await apiFetch('/api/file/save-as', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourcePath, fileName, content, encoding: 'base64', overwrite, autoRename,
            conversationId: state.conversationId,
            workspaceGen: state.workspaceGen,
          }),
        });
        const result = await res.json().catch(() => null);
        if (!res.ok || !result?.success) {
          const error = result?.error || 'HTTP ' + res.status;
          showToast(t('file.saveAsFailed', { error }), 2800);
          return { success: false, error, status: res.status };
        }
        await reloadExpandedDirs().catch(() => {});
        return result;
      } catch (err) {
        const error = err?.message || String(err);
        showToast(t('file.saveAsFailed', { error }), 2800);
        return { success: false, error };
      }
    };

    const ctx = {
      file,
      stageEl: stage,
      toolbarEl: subtoolbar,
      capabilities: state.capabilities,
      conversationId: state.conversationId,
      getWorkspaceRoots: () => state.roots.map((r) => r.path),
      getWorkspaceGen: () => state.workspaceGen,
      prevState,
      showToast,
      isStale: () => openSeq !== state.previewOpenSeq,
      registerCleanup: (fn) => {
        if (typeof fn !== 'function') return;
        if (cleanedUp || openSeq !== state.previewOpenSeq) {
          try {
            fn();
          } catch {}
          return;
        }
        cleanups.push(fn);
      },
      onSaveFile: file.canSave === false ? null : saveFile,
      onSaveAsFile: file.canSaveAs === false ? null : saveAsFile,
      onSendToAgent: sendToAgent,
      onStatusBadge: (label) => {
        if (openSeq !== state.previewOpenSeq) return;
        if (label) {
          badge.textContent = label;
          badge.classList.remove('is-hidden');
        } else {
          badge.classList.add('is-hidden');
        }
      },
      onRenderError: (err) => {
        if (openSeq === state.previewOpenSeq) {
          renderPreviewErrorCard(stage, err, file);
        }
      },
      onQuoteRequest: openQuoteModal,
      onLoaded: (headers) => {
        if (openSeq !== state.previewOpenSeq) return;
        file.version = headers.get('X-File-Version') || file.version;
        file.mtimeMs = Number(headers.get('X-File-Mtime')) || file.mtimeMs;
        setFileBase(file);
      },
    };

    try {
      let ctrl = null;
      if (file.category === 'docx') {
        ctrl = await renderDocxPreview(ctx);
      } else if (file.category === 'xlsx') {
        ctrl = await renderXlsxPreview(ctx);
      } else if (file.category === 'pptx') {
        ctrl = await renderPptxPreview(ctx);
      } else if (file.category === 'pdf') {
        ctrl = await renderPdfPreview(ctx);
      } else if (file.category === 'image' && typeof renderImagePreview === 'function') {
        ctrl = await renderImagePreview(ctx);
      } else if (file.category === 'video' && typeof renderVideoPreview === 'function') {
        ctrl = await renderVideoPreview(ctx);
      } else {
        ctrl = await renderTextOrImagePreview(ctx);
      }

      if (openSeq !== state.previewOpenSeq) {
        try {
          ctrl?.destroy?.();
        } catch {}
        runCleanups();
        return;
      }
      state.activeController = ctrl;
      global.WSDiffReview?.sync?.();
    } catch (err) {
      runCleanups();
      if (openSeq !== state.previewOpenSeq) return;
      renderPreviewErrorCard(stage, err, file);
    }
  }

  function renderPreviewErrorCard(stage, err, file) {
    const msg = String(err?.message || err || t('common.unknownError'));
    const missingForCat = getMissingVendorsForCategory(file?.category);
    const missingAny = getMissingFrontendVendors();
    const looksLikeVendorCrash =
      err?.code === 'VENDOR_MISSING' ||
      missingForCat.length > 0 ||
      /reading '(?:renderAsync|convertToHtml|loadAsync|read|parse|sanitize)'/i.test(msg);

    const card = document.createElement('div');
    card.className = 'ws-empty-welcome';

    const hero = document.createElement('div');
    hero.className = 'ws-empty-hero';
    hero.style.color = 'var(--ws-warn)';
    if (WSIcons?.render) hero.innerHTML = WSIcons.render('ui-warn', { size: 36 });

    const title = document.createElement('h3');
    const desc = document.createElement('p');
    card.append(hero, title, desc);

    if (looksLikeVendorCrash) {
      startVendorRecoveryWatcher();
      const missingList = missingForCat.length ? missingForCat : missingAny;
      if (state.backendVendorReady) {
        title.textContent = t('vendor.reloadTitle');
        desc.textContent =
          t('vendor.reloadHelp');
      } else {
        title.textContent = t('vendor.missingTitle');
        desc.textContent =
          t('vendor.missingHelp');
      }

      if (missingList.length > 0) {
        const detail = document.createElement('p');
        detail.className = 'ws-error-detail';
        detail.textContent = t('vendor.unloaded', { components: missingList.map((v) => v.label).join('、') });
        card.appendChild(detail);
      }

      const actions = document.createElement('div');
      actions.className = 'ws-error-actions';

      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'ws-btn-primary ws-btn-xs';
      reloadBtn.textContent = t('vendor.reload');
      reloadBtn.addEventListener('click', () => {
        requestPanelReload({ reason: 'error-card' });
      });
      actions.appendChild(reloadBtn);

      if (!state.backendVendorReady) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ws-btn-ghost ws-btn-xs';
        copyBtn.textContent = t('vendor.copyRepair');
        copyBtn.addEventListener('click', () => {
          copyText(buildVendorRepairCommand(), t('vendor.repairCopied'));
        });
        actions.appendChild(copyBtn);
      }

      if (file?.path) {
        const localOpenBtn = document.createElement('button');
        localOpenBtn.type = 'button';
        localOpenBtn.className = 'ws-btn-ghost ws-btn-xs';
        localOpenBtn.textContent = t('preview.openLocal');
        localOpenBtn.title = t('preview.openLocalTitle');
        localOpenBtn.addEventListener('click', () => openInLocalApp(file, localOpenBtn));
        actions.appendChild(localOpenBtn);
      }

      card.appendChild(actions);
    } else {
      const actions = document.createElement('div');
      actions.className = 'ws-error-actions';

      if (err?.status === 403 && err.code === 'OUTSIDE_WORKSPACE'
        && err.canRequestExternalPreview === true && file?.path) {
        title.textContent = t('preview.grantTitle');
        desc.textContent = t('preview.grantHelp');

        const pathBox = document.createElement('div');
        pathBox.className = 'ws-error-path-box';
        pathBox.textContent = file.path;
        card.appendChild(pathBox);

        const openSeq = state.previewOpenSeq;
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.id = 'wsConfirmExternalPreviewBtn';
        confirmBtn.className = 'ws-btn-primary ws-btn-xs';
        confirmBtn.textContent = t('preview.grantButton');
        confirmBtn.addEventListener('click', async () => {
          if (confirmBtn.disabled || openSeq !== state.previewOpenSeq) return;
          confirmBtn.disabled = true;
          confirmBtn.textContent = t('preview.grantPending');

          let grantData;
          try {
            const res = await apiFetch('/api/file/allow-preview', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: file.path }),
            });
            if (openSeq !== state.previewOpenSeq) return;
            if (!res.ok) {
              const grantErr = await createHttpError(res, t('preview.grantError'));
              grantErr.canRequestExternalPreview = false;
              throw grantErr;
            }
            grantData = await res.json();
          } catch (grantErr) {
            if (openSeq !== state.previewOpenSeq) return;
            file.awaitingExternalAuth = false;
            upsertOpenTab(file);
            renderPreviewErrorCard(stage, grantErr, file);
            return;
          }

          if (openSeq !== state.previewOpenSeq) return;
          const previousKey = pathKey(file.path);
          file.path = grantData?.path || file.path;
          if (pathKey(file.path) !== previousKey) {
            state.openTabs = state.openTabs.filter((tab) => pathKey(tab.path) !== previousKey);
          }
          file.version = '';
          file.accessScope = 'external-preview';
          file.canSave = false;
          file.canSaveAs = false;
          file.canOpenLocal = false;
          file.awaitingExternalAuth = false;
          upsertOpenTab(file);
          showToast(t('preview.granted'), 2000);
          await openFilePreview(file, { skipDirtyCheck: true });
        });
        actions.appendChild(confirmBtn);
      } else {
        title.textContent = t('preview.failed');
        desc.textContent = msg;
      }

      if (file?.path) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ws-btn-ghost ws-btn-xs';
        copyBtn.textContent = t('preview.copyPath');
        copyBtn.addEventListener('click', () => copyText(file.path, t('preview.pathCopied')));
        actions.appendChild(copyBtn);
        card.appendChild(actions);
      }
    }

    stage.replaceChildren(card);
  }

  $('previewRefreshBtn').addEventListener('click', async () => {
    global.WSPrismMotion?.triggerRefreshSpin?.($('previewRefreshBtn'));
    if (await reloadIfBackendOrVendorUpdated()) return;
    if (state.activeFile) openFilePreview(state.activeFile, { preserveState: true });
  });
  $('previewLocateTreeBtn')?.addEventListener('click', () => {
    if (state.activeFile) revealFileInTree(state.activeFile);
  });
  $('previewOpenLocalBtn')?.addEventListener('click', (e) => {
    openInLocalApp(state.activeFile, e.currentTarget);
  });

  // ---------- 在工作区文件树中展开并高亮定位目标文件 ----------
  function stripTrailingSlashes(p) {
    return String(p || '').replace(/[\\/]+$/, '');
  }

  function findContainingRoot(filePath) {
    const fk = stripTrailingSlashes(pathKey(filePath));
    if (!fk) return null;
    let best = null;
    for (const r of state.roots) {
      const rk = stripTrailingSlashes(pathKey(r.path));
      if (!rk) continue;
      if (fk === rk || fk.startsWith(`${rk}/`)) {
        if (!best || rk.length > stripTrailingSlashes(pathKey(best.path)).length) {
          best = r;
        }
      }
    }
    return best;
  }

  async function revealFileInTree(file) {
    const targetKey = pathKey(file?.path);
    if (!targetKey) return;

    switchMode('workbench');
    if (appearanceBeforeHydration) treeTouchedBeforeHydration = true;
    setTreeCollapsed(false);

    const matchedRoot = findContainingRoot(file.path);
    if (!matchedRoot) {
      showToast(t('tree.fileOutside'));
      return;
    }

    const switchedRoot = pathKey(matchedRoot.path) !== pathKey(state.activeRoot);
    if (switchedRoot) {
      state.activeRoot = matchedRoot.path;
      const sel = $('rootSelector');
      if (sel) sel.value = matchedRoot.path;
      if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
      state.treeReloadSeq += 1;
      state.expandedDirs.clear();
      state.dirCache.clear();
      state.dirFetchSeq.clear();
      state.dirCommittedSeq.clear();
      state.pendingTreeDirs = [];
      state.watchRootInFlight.clear();
      state.watchTreeDirty = false;
      state.watchPollInFlight = false;
    }

    const targetRoot = state.activeRoot;
    let revealSeq = state.treeReloadSeq;
    const timeoutMs = getTreeTimeoutMs();
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;

    if (state.searchQuery) {
      $('treeSearchInput').value = '';
      state.searchQuery = '';
      $('treeSearchClearBtn')?.classList.add('is-hidden');
    }

    const rootSlash = stripTrailingSlashes(matchedRoot.path).replace(/\\/g, '/');
    const fileSlash = String(file.path || '').replace(/\\/g, '/');
    const relPart = fileSlash.slice(rootSlash.length).replace(/^\/+/, '');
    const segments = relPart.split('/').filter(Boolean);
    if (!segments.length) return;

    const dirSegments = segments.slice(0, -1);
    const targetFileName = segments[segments.length - 1];
    const isWinPath = /^[a-zA-Z]:[\\/]|^\\\\/.test(matchedRoot.path);
    const segKey = (s) => (isWinPath ? String(s || '').toLowerCase() : String(s || ''));

    // 逐级展开目标文件所在的所有父目录；遇到被忽略目录隐藏时自动放开一次重试
    let retriedWithIgnored = false;
    const fetchRevealDir = async (dirPath) => {
      const remaining = deadline > 0 ? deadline - Date.now() : 0;
      if (deadline > 0 && remaining <= 0) {
        const err = new Error('Tree reveal timeout');
        err.code = 'REQUEST_TIMEOUT';
        throw err;
      }
      const items = await fetchDir(dirPath, {
        root: targetRoot,
        timeoutMs: remaining,
        expectedReloadSeq: revealSeq,
      });
      if (state.activeRoot !== targetRoot || state.treeReloadSeq !== revealSeq) {
        const staleErr = new Error('Stale reveal');
        staleErr.code = 'STALE_REVEAL';
        throw staleErr;
      }
      return items;
    };

    try {
      while (true) {
        let currentDir = state.activeRoot;
        if (!state.dirCache.has(currentDir)) {
          await fetchRevealDir(currentDir);
        }
        let missingPotentiallyIgnored = false;
        for (const seg of dirSegments) {
          const children = state.dirCache.get(currentDir) || [];
          const dirItem = children.find((it) => it.isDir && segKey(it.name) === segKey(seg));
          if (!dirItem) {
            missingPotentiallyIgnored = true;
            break;
          }
          state.expandedDirs.add(dirItem.path);
          currentDir = dirItem.path;
          if (!state.dirCache.has(currentDir)) {
            await fetchRevealDir(currentDir);
          }
        }
        if (!missingPotentiallyIgnored) {
          const finalItems = state.dirCache.get(currentDir) || [];
          const fileFound = finalItems.some(
            (it) => pathKey(it.path) === targetKey || (!it.isDir && segKey(it.name) === segKey(targetFileName))
          );
          if (!fileFound) missingPotentiallyIgnored = true;
        }
        if (missingPotentiallyIgnored && !state.showIgnored && !retriedWithIgnored) {
          retriedWithIgnored = true;
          state.showIgnored = true;
          $('toggleIgnoredBtn')?.classList.add('is-active');
          revealSeq = ++state.treeReloadSeq;
          state.dirCache.clear();
          state.dirFetchSeq.clear();
          state.dirCommittedSeq.clear();
          state.watchTreeDirty = true;
          state.pendingTreeDirs = [targetRoot, ...Array.from(state.expandedDirs)];
          continue;
        }
        break;
      }
    } catch (err) {
      if (err?.code === 'STALE_REVEAL' || state.activeRoot !== targetRoot || state.treeReloadSeq !== revealSeq) {
        return;
      }
      state.watchTreeDirty = true;
      const needed = [targetRoot, ...Array.from(state.expandedDirs)];
      const seen = new Set(state.pendingTreeDirs);
      state.pendingTreeDirs = [...state.pendingTreeDirs, ...needed.filter((d) => !seen.has(d))];
      await renderTree({ skipFetch: true, expectedReloadSeq: revealSeq, expectedRoot: targetRoot });
      return;
    }

    if (state.activeRoot !== targetRoot || state.treeReloadSeq !== revealSeq) return;
    await renderTree({ skipFetch: true, expectedReloadSeq: revealSeq, expectedRoot: targetRoot });
    const targetRow = Array.from($('treeContainer').querySelectorAll('.ws-tree-row')).find(
      (r) => pathKey(r.dataset.path) === targetKey
    );
    if (!targetRow) {
      showToast(t('tree.fileNotFound'));
      return;
    }
    targetRow.scrollIntoView({ block: 'center', behavior: 'smooth' });
    targetRow.classList.remove('is-located-flash');
    void targetRow.offsetWidth;
    targetRow.classList.add('is-located-flash');
    setTimeout(() => targetRow.classList.remove('is-located-flash'), 1600);
    showToast(t('tree.fileLocated', { name: file.name }), 1800);
  }

  // ---------- Quote Selection & Composer ----------
  const quoteFab = $('quoteFab');
  let selectedQuoteText = '';
  let selectedAnchor;

  function hideQuoteFab() {
    if (isMotionOverlayOpen(quoteFab)) motionClose(quoteFab);
  }

  function checkPreviewSelection() {
    const ae = document.activeElement;
    const editor = ae?.matches('.ws-text-editor') && $('previewStage').contains(ae) && ae.selectionEnd > ae.selectionStart;
    if (!editor && ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable)) {
      hideQuoteFab();
      return;
    }
    const stage = $('previewStage');
    const sel = global.getSelection();
    if ((!editor && (!sel || sel.isCollapsed)) || !state.activeFile) {
      hideQuoteFab();
      return;
    }
    const text = editor ? ae.value.slice(ae.selectionStart, ae.selectionEnd) : global.WSMarkdownMath?.extractSelectionText
      ? global.WSMarkdownMath.extractSelectionText(sel, stage)
      : sel.toString().trim();
    if (!text || (!editor && !stage.contains(sel.anchorNode))) {
      hideQuoteFab();
      return;
    }
    selectedQuoteText = text.slice(0, 3000);
    selectedAnchor = state.activeController?.selectionAnchor?.(editor ? ae : sel.getRangeAt(0));
    try {
      const rect = (editor ? ae : sel.getRangeAt(0)).getBoundingClientRect();
      const x = Math.min(Math.max(rect.left + rect.width / 2 - 55, 10), global.innerWidth - 130);
      const y = Math.max(rect.top - 36, 46);
      quoteFab.style.left = `${x}px`;
      quoteFab.style.top = `${y}px`;
      if (!isMotionOverlayOpen(quoteFab)) motionOpen(quoteFab);
    } catch {
      hideQuoteFab();
    }
  }

  document.addEventListener('mouseup', () => setTimeout(checkPreviewSelection, 10));
  document.addEventListener('keyup', () => setTimeout(checkPreviewSelection, 10));

  function openQuoteModal({ text, anchor, locationLabel = anchor?.startLine ? `L${anchor.startLine}–${anchor.endLine}` : '' }) {
    if (!state.activeFile || !text) return;
    closeStagedPopover();
    motionClose(quoteFab);
    state.pendingQuote = { file: state.activeFile, text, locationLabel, anchor };
    const loc = locationLabel ? ` (${locationLabel})` : '';
    $('quoteSourceMeta').textContent = t('quote.source', { file: state.activeFile.relPath || state.activeFile.name, location: loc });
    $('quoteExcerptBox').textContent = text;
    $('quoteCommentInput').value = '';
    motionOpen($('quoteModal'));
    $('quoteCommentInput').focus();
  }

  $('quoteFabBtn').addEventListener('click', () => {
    if (selectedQuoteText) openQuoteModal({ text: selectedQuoteText, anchor: selectedAnchor });
  });

  $('quoteModalClose').addEventListener('click', () => motionClose($('quoteModal')));
  $('quoteModal').addEventListener('click', (e) => {
    if (e.target === $('quoteModal')) motionClose($('quoteModal'));
  });

  $('quoteSendBtn').addEventListener('click', async () => {
    const q = state.pendingQuote;
    if (!q) return;
    const comment = $('quoteCommentInput').value.trim();
    const loc = q.locationLabel ? ` [${q.locationLabel}]` : '';
    const pathLabel = q.file.relPath || q.file.path;
    const quotedBlock = q.text
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
    const instructions = comment ? t('quote.promptComment', { comment }) : t('quote.promptDefault');
    const message = t('quote.excerptPrompt', { file: pathLabel, location: loc, excerpt: quotedBlock, instructions });

    motionClose($('quoteModal'));
    await sendToAgent(message);
  });

  // ---------- Staged Document Comments ----------
  function getStagedStorageKey() {
    return `${STAGED_STORAGE_PREFIX}${state.conversationId || 'default'}`;
  }

  function normalizeStagedItem(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || !raw.text.trim()) return null;

    const file = raw.file && typeof raw.file === 'object' ? raw.file : {};
    const asString = (value) => typeof value === 'string' ? value : '';
    const createdAt = Number.isFinite(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : Date.now();
    const id = asString(raw.id).trim() || global.crypto?.randomUUID?.() ||
      `${createdAt}-${Math.random().toString(36).slice(2)}`;
    const uri = asString(file.uri);
    return {
      id,
      createdAt,
      file: {
        name: asString(file.name),
        path: asString(file.path),
        relPath: asString(file.relPath),
        ext: asString(file.ext),
        category: asString(file.category),
        uri: /^file:\/\//i.test(uri) ? uri : '',
      },
      locationLabel: asString(raw.locationLabel),
      anchor: raw.anchor,
      text: raw.text,
      comment: asString(raw.comment),
    };
  }

  function loadStagedComments() {
    const key = getStagedStorageKey();
    if (key === state.stagedStorageKeyLoaded) return;
    const defaultKey = `${STAGED_STORAGE_PREFIX}default`;
    const fallbackItems = state.stagedStorageKeyLoaded === defaultKey ? state.stagedComments : [];
    let items = [];
    try {
      const stored = JSON.parse(global.localStorage.getItem(key));
      if (Array.isArray(stored)) {
        items = stored.map(normalizeStagedItem).filter(Boolean).slice(0, MAX_STAGED_COMMENTS);
      }
    } catch {}

    state.stagedComments = items;
    state.stagedStorageKeyLoaded = key;
    if (fallbackItems.length) {
      const loadedIds = new Set(items.map((item) => item.id));
      const pending = fallbackItems.filter((item) => !loadedIds.has(item.id));
      const available = MAX_STAGED_COMMENTS - items.length;
      const remaining = pending.slice(available);
      items.push(...pending.slice(0, available));
      // Keep the fallback copy until the conversation queue has been saved.
      if (saveStagedComments() && saveStagedComments(remaining, defaultKey) && remaining.length) {
        showToast(t('staged.spillover', { limit: MAX_STAGED_COMMENTS, remaining: remaining.length }));
      }
    }
    renderStagedCommentsUi();
  }

  function saveStagedComments(items = state.stagedComments, key = getStagedStorageKey()) {
    try {
      if (items.length) global.localStorage.setItem(key, JSON.stringify(items));
      else global.localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  function formatStagedCommentsMessage(items, overallNote = '', snapshotMap = null) {
    const header = t('staged.promptHeader', { count: items.length });
    const note = overallNote.trim();
    const noteLine = note ? t('staged.promptInstructions', { note }) : '';
    let snapshotSection = '';
    if (snapshotMap && snapshotMap.size > 0) {
      const snapLines = [t('region.snapshotSectionHeader', null, 'Annotated reference images (numbers match items below):')];
      for (const snap of snapshotMap.values()) {
        const nums = Array.isArray(snap.numbers) && snap.numbers.length
          ? snap.numbers.map((n) => `#${n}`).join(', ')
          : '';
        snapLines.push(
          t(
            'region.snapshotSectionItem',
            { slide: (snap.slideIndex ?? 0) + 1, numbers: nums, path: snap.path },
            `- Slide ${(snap.slideIndex ?? 0) + 1}${nums ? ` (${nums})` : ''}: ${snap.path}`
          )
        );
      }
      snapshotSection = `\n\n${snapLines.join('\n')}`;
    }
    const blocks = items.map((item, idx) => {
      const pathLabel = item.file.relPath || item.file.path || item.file.name || t('quote.unknownDocument');
      const loc = item.locationLabel ? ` [${item.locationLabel}]` : '';
      const quoted = item.text.split(/\r?\n/).map((line) => `> ${line}`).join('\n');
      const comment = item.comment.trim() || t('staged.defaultComment');
      const displayIdx = Number.isInteger(item._displayIndex) ? item._displayIndex : idx + 1;
      return t('staged.promptNote', { index: displayIdx, file: pathLabel, location: loc, excerpt: quoted, comment });
    });
    return `${header}${noteLine}${snapshotSection}\n\n${blocks.join('\n\n')}`;
  }

  const stagedChangeListeners = new Set();

  function notifyStagedCommentsChange() {
    for (const listener of Array.from(stagedChangeListeners)) {
      try {
        listener(state.stagedComments);
      } catch {}
    }
  }

  function onStagedCommentsChange(listener) {
    if (typeof listener !== 'function') return () => {};
    stagedChangeListeners.add(listener);
    return () => stagedChangeListeners.delete(listener);
  }

  function updateStagedComment(id, patch = {}) {
    if (!id || !patch || typeof patch !== 'object') return null;
    const item = state.stagedComments.find((entry) => entry.id === id);
    if (!item) return null;
    if (typeof patch.text === 'string' && patch.text.trim()) item.text = patch.text;
    if (typeof patch.comment === 'string') item.comment = patch.comment;
    if (typeof patch.locationLabel === 'string') item.locationLabel = patch.locationLabel;
    if (patch.anchor !== undefined) item.anchor = patch.anchor;
    saveStagedComments();
    renderStagedCommentsUi();
    return item;
  }

  function removeStagedComment(id) {
    if (!id) return false;
    const prevLen = state.stagedComments.length;
    state.stagedComments = state.stagedComments.filter((entry) => entry.id !== id);
    if (state.stagedComments.length === prevLen) return false;
    saveStagedComments();
    renderStagedCommentsUi();
    if (!state.stagedComments.length) closeStagedPopover();
    return true;
  }

  let stagedClearArmed = false;
  let stagedClearConfirmTimer = null;

  function resetStagedClearConfirm() {
    if (stagedClearConfirmTimer) {
      clearTimeout(stagedClearConfirmTimer);
      stagedClearConfirmTimer = null;
    }
    stagedClearArmed = false;
    const clearBtn = $('stagedCommentsClearBtn');
    if (clearBtn) {
      clearBtn.textContent = t('common.clear');
      clearBtn.classList.remove('is-confirming');
    }
  }

  let lastRenderedStagedCount = null;

  function renderStagedCommentsUi() {
    syncChromeCollapseUi();
    const n = state.stagedComments.length;
    if (n <= 1) resetStagedClearConfirm();
    const btn = $('stagedCommentsBtn');
    btn.classList.toggle('is-hidden', n === 0);
    btn.setAttribute('aria-label', t('staged.count', { count: n }));
    $('stagedCommentsCount').textContent = String(n);
    $('stagedCommentsTitleCount').textContent = String(n);
    if (lastRenderedStagedCount !== null && n !== lastRenderedStagedCount && n > 0) {
      global.WSPrismMotion?.popBadge?.($('stagedCommentsCount'));
      global.WSPrismMotion?.popBadge?.($('stagedCommentsTitleCount'));
    }
    lastRenderedStagedCount = n;
    $('stagedCommentsSendText').textContent = n > 0 ? t('staged.sendCount', { count: n }) : t('staged.sendAll');
    $('stagedCommentsClearBtn').disabled = n === 0;
    $('stagedCommentsCopyBtn').disabled = n === 0;
    $('stagedCommentsSendBtn').disabled = n === 0 || state.stagedSending;

    const list = $('stagedCommentsList');
    list.replaceChildren();
    if (n === 0) {
      const empty = document.createElement('p');
      empty.className = 'ws-staged-empty';
      empty.textContent = t('staged.empty');
      list.appendChild(empty);
      notifyStagedCommentsChange();
      return;
    }

    state.stagedComments.forEach((item, index) => {
      const card = document.createElement('div');
      card.className = 'ws-staged-card';
      const head = document.createElement('div');
      head.className = 'ws-staged-card-head';
      const number = document.createElement('span');
      number.className = 'ws-staged-index';
      number.textContent = `#${index + 1}`;

      const source = document.createElement('button');
      source.className = 'ws-staged-source';
      source.type = 'button';
      const location = item.locationLabel ? ` (${item.locationLabel})` : '';
      source.textContent = `${item.file.relPath || item.file.name || t('staged.document')}${location}`;
      source.title = source.textContent;
      source.disabled = !item.file.path;
      source.addEventListener('click', async () => {
        closeStagedPopover();
        if (state.mode !== 'workbench') switchMode('workbench');
        const alreadyActive =
          state.activeFile?.path &&
          pathKey(state.activeFile.path) === pathKey(item.file.path) &&
          !state.activeFile.awaitingExternalAuth;
        if (alreadyActive && item.anchor) {
          state.activeController?.jumpToAnchor?.({ ...item.anchor, annotationId: item.id });
          return;
        }
        await openFilePreview({ ...item.file });
        if (
          item.anchor &&
          state.activeFile?.path &&
          pathKey(state.activeFile.path) === pathKey(item.file.path) &&
          !state.activeFile.awaitingExternalAuth
        ) {
          state.activeController?.jumpToAnchor?.({ ...item.anchor, annotationId: item.id });
        }
      });

      const remove = document.createElement('button');
      remove.className = 'ws-staged-delete';
      remove.type = 'button';
      remove.innerHTML = WSIcons?.render('ui-close', { size: 12 }) || '&times;';
      remove.setAttribute('aria-label', t('staged.remove'));
      remove.addEventListener('click', () => {
        state.stagedComments = state.stagedComments.filter((entry) => entry.id !== item.id);
        saveStagedComments();
        renderStagedCommentsUi();
        if (!state.stagedComments.length) closeStagedPopover();
      });
      head.append(number, source, remove);

      const excerpt = document.createElement('pre');
      excerpt.className = 'ws-staged-excerpt';
      excerpt.textContent = item.text;
      const input = document.createElement('textarea');
      input.className = 'ws-staged-comment-input';
      input.rows = 2;
      input.value = item.comment;
      input.placeholder = t('staged.defaultComment');
      input.setAttribute('aria-label', t('staged.noteNumber', { index: index + 1 }));
      input.addEventListener('input', () => {
        item.comment = input.value;
        saveStagedComments();
        notifyStagedCommentsChange();
      });
      card.append(head, excerpt, input);
      list.appendChild(card);
    });
    notifyStagedCommentsChange();
  }

  function openStagedPopover() {
    if (!state.stagedComments.length) return;
    closeOpenTabsPopover();
    closeProducedDocsPopover();
    closeAppearancePopover();
    motionClose($('treeContextMenu'));
    motionClose($('tabContextMenu'));
    state.stagedPopoverOpen = true;
    motionOpen($('stagedCommentsPopover'));
    syncChromeCollapseUi();
    const btn = $('stagedCommentsBtn');
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('is-active');
    $('stagedCommentsCloseBtn').focus();
  }

  function closeStagedPopover({ restoreFocus = false } = {}) {
    resetStagedClearConfirm();
    if (!state.stagedPopoverOpen) return;
    state.stagedPopoverOpen = false;
    motionClose($('stagedCommentsPopover'));
    syncChromeCollapseUi();
    const btn = $('stagedCommentsBtn');
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('is-active');
    if (restoreFocus && state.stagedComments.length) stagedTrigger().focus();
  }

  $('quoteCommentBtn').addEventListener('click', () => {
    if (state.pendingQuote) stageComment({ ...state.pendingQuote, comment: $('quoteCommentInput').value.trim() });
  });

  function stageComment(input) {
    if (state.stagedComments.length >= MAX_STAGED_COMMENTS) {
      showToast(t('staged.limit', { limit: MAX_STAGED_COMMENTS }));
      return null;
    }
    const item = normalizeStagedItem(input);
    if (!item) {
      showToast(t('quote.selectContent'));
      return null;
    }
    state.stagedComments.push(item);
    saveStagedComments();
    state.pendingQuote = null;
    motionClose($('quoteModal'));
    renderStagedCommentsUi();
    const btn = stagedTrigger();
    btn.classList.remove('is-pulse');
    void btn.offsetWidth;
    btn.classList.add('is-pulse');
    if (!input?.noFocus) btn.focus();
    showToast(t('staged.added', { count: state.stagedComments.length }));
    return item;
  }

  function toggleStagedPopover() {
    if (state.stagedPopoverOpen) closeStagedPopover({ restoreFocus: true });
    else openStagedPopover();
  }
  $('stagedCommentsBtn').addEventListener('click', toggleStagedPopover);
  $('collapsedStagedBtn').addEventListener('click', toggleStagedPopover);
  $('stagedCommentsCloseBtn').addEventListener('click', () => closeStagedPopover({ restoreFocus: true }));

  $('stagedCommentsClearBtn').addEventListener('click', () => {
    const n = state.stagedComments.length;
    if (!n) return;
    if (n > 1 && !stagedClearArmed) {
      stagedClearArmed = true;
      const clearBtn = $('stagedCommentsClearBtn');
      clearBtn.textContent = t('staged.confirmClear');
      clearBtn.classList.add('is-confirming');
      stagedClearConfirmTimer = setTimeout(resetStagedClearConfirm, 3000);
      return;
    }
    resetStagedClearConfirm();
    state.stagedComments = [];
    saveStagedComments();
    renderStagedCommentsUi();
    closeStagedPopover();
    showToast(t('staged.cleared'));
  });

  $('stagedCommentsCopyBtn').addEventListener('click', () => {
    if (!state.stagedComments.length) return;
    const message = formatStagedCommentsMessage(state.stagedComments, $('stagedCommentsNote').value);
    return copyText(message, t('staged.copied'));
  });

  $('stagedCommentsSendBtn').addEventListener('click', async (e) => {
    if (!state.stagedComments.length || state.stagedSending) return;
    const btn = e.currentTarget;
    const noteInput = $('stagedCommentsNote');
    const note = noteInput.value;
    const itemsToSend = state.stagedComments.slice();
    const sentComments = new Map(itemsToSend.map((item) => [item.id, item.comment]));
    state.stagedSending = true;
    btn.disabled = true;
    let snapshotMap = null;
    try {
      if (typeof global.WSRegionAnnotator?.materializeSnapshots === 'function') {
        snapshotMap = await global.WSRegionAnnotator.materializeSnapshots(itemsToSend, {
          conversationId: state.conversationId,
          workspaceGen: state.workspaceGen,
        });
      }
    } catch {}
    const message = formatStagedCommentsMessage(itemsToSend, note, snapshotMap);
    const ok = await sendToAgent(message);
    state.stagedSending = false;
    if (!ok) {
      btn.disabled = state.stagedComments.length === 0;
      return;
    }

    // Preserve comments added or edited while the send was in flight.
    state.stagedComments = state.stagedComments.filter((item) => sentComments.get(item.id) !== item.comment);
    if (noteInput.value === note) noteInput.value = '';
    saveStagedComments();
    renderStagedCommentsUi();
    closeStagedPopover();
  });

  // ---------- Open Documents Tab Strip, Produced Popover & Workspace Persistence ----------
  const tabSessionsCtrl = global.WSModules?.createTabSessionsController?.({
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
    closeOtherPopovers: () => {
      closeOpenTabsPopover();
      closeStagedPopover();
      closeAppearancePopover();
      motionClose($('treeContextMenu'));
      motionClose($('tabContextMenu'));
    },
  });

  function computeWorkspaceKey(roots = state.roots) {
    return tabSessionsCtrl?.computeWorkspaceKey(roots) || '';
  }

  function flushWorkspaceTabsSave(opts) {
    return tabSessionsCtrl ? tabSessionsCtrl.flushWorkspaceTabsSave(opts) : Promise.resolve();
  }

  function scheduleSaveWorkspaceTabs() {
    tabSessionsCtrl?.scheduleSaveWorkspaceTabs();
  }

  function hydrateWorkspaceTabs(opts) {
    return tabSessionsCtrl ? tabSessionsCtrl.hydrateWorkspaceTabs(opts) : Promise.resolve();
  }

  function isProducedDocsPopoverOpen() {
    return Boolean(tabSessionsCtrl?.isProducedDocsPopoverOpen());
  }

  function closeProducedDocsPopover() {
    tabSessionsCtrl?.closeProducedDocsPopover();
  }

  function renderProducedDocsPopoverList() {
    tabSessionsCtrl?.renderProducedDocsPopoverList();
  }

  function toggleProducedDocsPopover() {
    tabSessionsCtrl?.toggleProducedDocsPopover();
  }

  function getVisibleTabDocs() {
    const producedByKey = new Map();
    for (const d of state.producedDocs) {
      producedByKey.set(pathKey(d.path), d);
    }

    const merged = [];
    const seenKeys = new Set();

    for (const tab of state.openTabs) {
      const k = pathKey(tab.path);
      if (!k || seenKeys.has(k)) continue;
      const latestProduced = producedByKey.get(k);
      const item = latestProduced
        ? {
            ...latestProduced,
            ...tab,
            mtimeMs: Math.max(tab.mtimeMs || 0, latestProduced.mtimeMs || 0),
            size: latestProduced.size ?? tab.size,
          }
        : tab;
      seenKeys.add(k);
      merged.push(item);
    }

    return merged;
  }

  function closePreviewToEmpty({ persist = true } = {}) {
    ++state.previewOpenSeq;
    if (state.activeController?.destroy) {
      try {
        state.activeController.destroy();
      } catch {}
      state.activeController = null;
    }
    if (state.activeCleanup) {
      try {
        state.activeCleanup();
      } catch {}
      state.activeCleanup = null;
    }
    state.activeFile = null;
    syncChromeCollapseUi();
    setFileBase();
    global.WSDiffReview?.reset?.();

    $('previewHeader').classList.add('is-hidden');
    $('previewEngineBadge').classList.add('is-hidden');
    $('previewEngineBadge').textContent = '';
    syncPreviewAccessUi(null);
    $('previewSubtoolbar').classList.add('is-hidden');
    $('previewSubtoolbar').innerHTML = '';
    motionClose(quoteFab);

    for (const row of document.querySelectorAll('.ws-tree-row')) {
      row.classList.remove('is-active');
    }

    const stage = $('previewStage');
    const welcome = previewEmptyTemplate.cloneNode(true);
    stage.replaceChildren(welcome);
    global.WSIcons?.hydrate?.(welcome);
    renderWelcomeRecents();
    if (persist) scheduleSaveWorkspaceTabs();
  }

  async function closeTab(doc) {
    if (!doc?.path) return;
    const key = pathKey(doc.path);
    const visibleBefore = getVisibleTabDocs();
    const closedIdx = visibleBefore.findIndex((d) => pathKey(d.path) === key);
    const wasActive = pathKey(state.activeFile?.path) === key;

    if (wasActive && state.activeController?.isDirty?.()) {
      const ok = await confirmDiscardIfDirty();
      if (!ok) return;
    }

    state.openTabs = state.openTabs.filter((t) => pathKey(t.path) !== key);

    const remaining = getVisibleTabDocs();
    if (wasActive) {
      if (remaining.length > 0) {
        const nextIdx = Math.min(closedIdx >= 0 ? closedIdx : 0, remaining.length - 1);
        const nextDoc = remaining[nextIdx];
        await openFilePreview(nextDoc, { skipDirtyCheck: true });
        return;
      }
      closePreviewToEmpty();
    } else {
      scheduleSaveWorkspaceTabs();
    }
    renderProducedStrip();
  }

  let closeAllInFlight = false;
  async function closeAllTabs({ skipDirtyCheck = false } = {}) {
    if (closeAllInFlight) return;
    const initialDocs = getVisibleTabDocs();
    if (!initialDocs.length && !state.activeFile) return;

    closeAllInFlight = true;
    try {
      if (!skipDirtyCheck && state.activeController?.isDirty?.()) {
        const ok = await confirmDiscardIfDirty();
        if (!ok) return;
      }

      const docsToClose = getVisibleTabDocs();
      const closedKeys = new Set();
      for (const doc of docsToClose) {
        const key = pathKey(doc?.path);
        if (key) closedKeys.add(key);
      }
      if (state.activeFile?.path) {
        const activeKey = pathKey(state.activeFile.path);
        if (activeKey) closedKeys.add(activeKey);
      }

      state.openTabs = [];

      if (state.activeFile) {
        closePreviewToEmpty();
      } else {
        scheduleSaveWorkspaceTabs();
      }

      renderProducedStrip();
      if (closedKeys.size > 0) {
        showToast(t('tabs.closed', { count: closedKeys.size }), 1800);
      }
    } finally {
      closeAllInFlight = false;
    }
  }

  // 批量关闭除指定标签之外的所有已打开标签
  async function closeOtherTabs(keepDoc) {
    if (closeAllInFlight || !keepDoc?.path) return;
    const keepKey = pathKey(keepDoc.path);
    const docsBefore = getVisibleTabDocs();
    const othersBefore = docsBefore.filter((d) => pathKey(d.path) !== keepKey);
    if (!othersBefore.length) return;

    const activeKey = pathKey(state.activeFile?.path);
    const activeWillClose = Boolean(activeKey) && activeKey !== keepKey;

    closeAllInFlight = true;
    try {
      if (activeWillClose && state.activeController?.isDirty?.()) {
        const ok = await confirmDiscardIfDirty();
        if (!ok) return;
      }

      const docsNow = getVisibleTabDocs();
      const toClose = docsNow.filter((d) => pathKey(d.path) !== keepKey);
      const closedKeys = new Set();
      for (const d of toClose) {
        const k = pathKey(d?.path);
        if (k) closedKeys.add(k);
      }

      state.openTabs = state.openTabs.filter((t) => pathKey(t.path) === keepKey);

      renderProducedStrip();
      if (activeWillClose || !state.activeFile) {
        await openFilePreview(keepDoc, { skipDirtyCheck: true });
      } else {
        scheduleSaveWorkspaceTabs();
      }
      if (closedKeys.size > 0) {
        showToast(t('tabs.closedOthers', { count: closedKeys.size }), 1800);
      }
    } finally {
      closeAllInFlight = false;
    }
  }

  // 批量关闭指定标签右侧的所有标签
  async function closeRightTabs(anchorDoc) {
    if (closeAllInFlight || !anchorDoc?.path) return;
    const anchorKey = pathKey(anchorDoc.path);
    const docsBefore = getVisibleTabDocs();
    const anchorIdx = docsBefore.findIndex((d) => pathKey(d.path) === anchorKey);
    if (anchorIdx < 0 || anchorIdx >= docsBefore.length - 1) return;

    const rightKeysBefore = new Set(docsBefore.slice(anchorIdx + 1).map((d) => pathKey(d.path)));
    const activeKey = pathKey(state.activeFile?.path);
    const activeWillClose = Boolean(activeKey) && rightKeysBefore.has(activeKey);

    closeAllInFlight = true;
    try {
      if (activeWillClose && state.activeController?.isDirty?.()) {
        const ok = await confirmDiscardIfDirty();
        if (!ok) return;
      }

      const docsNow = getVisibleTabDocs();
      const anchorIdxNow = docsNow.findIndex((d) => pathKey(d.path) === anchorKey);
      if (anchorIdxNow < 0 || anchorIdxNow >= docsNow.length - 1) return;

      const toClose = docsNow.slice(anchorIdxNow + 1);
      const closedKeys = new Set();
      for (const d of toClose) {
        const k = pathKey(d?.path);
        if (k) closedKeys.add(k);
      }

      state.openTabs = state.openTabs.filter((t) => !closedKeys.has(pathKey(t.path)));

      renderProducedStrip();
      if (activeWillClose) {
        await openFilePreview(anchorDoc, { skipDirtyCheck: true });
      } else {
        scheduleSaveWorkspaceTabs();
      }
      if (closedKeys.size > 0) {
        showToast(t('tabs.closedRight', { count: closedKeys.size }), 1800);
      }
    } finally {
      closeAllInFlight = false;
    }
  }

  // ---------- 已打开标签页速查下拉面板 & 标签右键菜单 ----------
  function isOpenTabsPopoverOpen() {
    return isMotionOverlayOpen($('openTabsPopover'));
  }

  function closeOpenTabsPopover() {
    motionClose($('openTabsPopover'));
    $('openTabsPickerBtn')?.setAttribute('aria-expanded', 'false');
  }

  function renderOpenTabsPopoverList() {
    const listEl = $('openTabsPopoverList');
    if (!listEl) return;
    const docs = getVisibleTabDocs();
    const q = String(state.openTabsFilterQuery || '').trim().toLowerCase();
    const filtered = q
      ? docs.filter((d) => {
          const hay = `${d.name || ''} ${d.relPath || ''} ${d.path || ''}`.toLowerCase();
          return hay.includes(q);
        })
      : docs;

    listEl.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'ws-tabs-popover-empty';
      empty.textContent = docs.length ? t('tabs.noMatches') : t('tabs.noneOpen');
      listEl.appendChild(empty);
      return;
    }

    const activeKey = pathKey(state.activeFile?.path);
    const closeSvg = WSIcons?.render ? WSIcons.render('ui-close', { size: 11 }) : '&times;';

    for (const doc of filtered) {
      const isActive = Boolean(activeKey) && activeKey === pathKey(doc.path);
      const row = document.createElement('div');
      row.className = `ws-tabs-popover-item ${isActive ? 'is-active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', isActive ? 'true' : 'false');
      row.tabIndex = 0;
      row.title = doc.path || doc.relPath || doc.name;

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

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ws-tabs-popover-close';
      closeBtn.title = t('tabs.closeOne', { name: doc.name });
      closeBtn.setAttribute('aria-label', t('tabs.closeOne', { name: doc.name }));
      closeBtn.innerHTML = closeSvg;
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(doc);
      });

      const openDoc = () => {
        closeOpenTabsPopover();
        switchMode('workbench');
        openFilePreview(doc);
      };
      row.addEventListener('click', openDoc);
      row.addEventListener('keydown', (e) => {
        if (e.target.closest('.ws-tabs-popover-close')) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openDoc();
        }
      });

      row.append(ic, meta, closeBtn);
      listEl.appendChild(row);
    }
  }

  function toggleOpenTabsPopover() {
    const pop = $('openTabsPopover');
    const btn = $('openTabsPickerBtn');
    if (!pop || !btn) return;
    if (isOpenTabsPopoverOpen()) {
      closeOpenTabsPopover();
      return;
    }
    const docs = getVisibleTabDocs();
    if (!docs.length) return;
    closeProducedDocsPopover();
    closeStagedPopover();
    closeAppearancePopover();
    motionClose($('treeContextMenu'));
    motionClose($('tabContextMenu'));
    state.openTabsFilterQuery = '';
    motionOpen(pop);
    btn.setAttribute('aria-expanded', 'true');
    renderOpenTabsPopoverList();
    const listEl = $('openTabsPopoverList');
    (listEl?.querySelector('.ws-tabs-popover-item.is-active') || listEl?.querySelector('.ws-tabs-popover-item'))?.focus?.();
  }

  function showTabContextMenu(x, y, doc) {
    if (!doc?.path) return;
    const menu = $('tabContextMenu');
    if (!menu) return;
    motionClose($('treeContextMenu'));
    closeOpenTabsPopover();
    closeProducedDocsPopover();
    closeStagedPopover();
    closeAppearancePopover();

    state.tabContextTarget = doc;
    const docs = getVisibleTabDocs();
    const docKey = pathKey(doc.path);
    const idx = docs.findIndex((d) => pathKey(d.path) === docKey);

    const btnOthers = menu.querySelector('[data-tab-action="close-others"]');
    const btnRight = menu.querySelector('[data-tab-action="close-right"]');
    const btnAll = menu.querySelector('[data-tab-action="close-all"]');
    if (btnOthers) btnOthers.disabled = docs.length <= 1;
    if (btnRight) btnRight.disabled = idx < 0 || idx >= docs.length - 1;
    if (btnAll) btnAll.disabled = docs.length === 0;

    motionOpen(menu);
    const mw = menu.offsetWidth || 195;
    const mh = menu.offsetHeight || 210;
    const maxX = Math.max(6, global.innerWidth - mw - 6);
    const maxY = Math.max(6, global.innerHeight - mh - 6);
    menu.style.left = `${Math.max(6, Math.min(x, maxX))}px`;
    menu.style.top = `${Math.max(6, Math.min(y, maxY))}px`;
  }

  $('tabContextMenu')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-tab-action]');
    if (!btn || btn.disabled || !state.tabContextTarget) return;
    const doc = state.tabContextTarget;
    const act = btn.dataset.tabAction;
    motionClose($('tabContextMenu'));
    if (act === 'locate-tree') {
      await revealFileInTree(doc);
    } else if (act === 'close-self') {
      await closeTab(doc);
    } else if (act === 'close-others') {
      await closeOtherTabs(doc);
    } else if (act === 'close-right') {
      await closeRightTabs(doc);
    } else if (act === 'close-all') {
      await closeAllTabs();
    }
  });

  function renderProducedStrip() {
    const listEl = $('producedList');
    const docs = getVisibleTabDocs();
    const hasTabs = docs.length > 0;

    const pickerBtn = $('openTabsPickerBtn');
    const countEl = $('openTabsCountText');
    if (pickerBtn) {
      pickerBtn.classList.toggle('is-hidden', !hasTabs);
      if (countEl) countEl.textContent = String(docs.length);
      pickerBtn.title = hasTabs
        ? t('tabs.findCount', { count: docs.length })
        : t('tabs.findTitle');
      if (!hasTabs) closeOpenTabsPopover();
    }
    if (isOpenTabsPopoverOpen()) {
      renderOpenTabsPopoverList();
    }
    if (isProducedDocsPopoverOpen()) {
      renderProducedDocsPopoverList();
    }

    const closeAllWrap = $('closeAllTabsWrap');
    const closeAllBtn = $('closeAllTabsBtn');
    const keepForDone = Boolean(closeAllHoldCtrl?.isDone?.());
    const showCloseAll = hasTabs || keepForDone;
    closeAllWrap?.classList.toggle('is-hidden', !showCloseAll);
    if (closeAllBtn) {
      closeAllBtn.classList.toggle('is-hidden', !showCloseAll);
      closeAllBtn.disabled = !showCloseAll;
      closeAllBtn.title = hasTabs
        ? t('tabs.holdCount', { count: docs.length })
        : t('tabs.holdClose');
    }
    if (!showCloseAll) closeAllHoldCtrl?.cancel?.();

    listEl.innerHTML = '';
    if (!docs.length) {
      const empty = document.createElement('span');
      empty.className = 'ws-produced-empty';
      empty.textContent = t('tabs.empty');
      listEl.appendChild(empty);
      return;
    }

    const activeKey = pathKey(state.activeFile?.path);
    const closeSvg = WSIcons?.render ? WSIcons.render('ui-close', { size: 11 }) : '&times;';

    for (const doc of docs) {
      const docKey = pathKey(doc.path);
      const isActive = Boolean(activeKey) && activeKey === docKey;

      const tab = document.createElement('div');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
      tab.tabIndex = 0;
      tab.className = `ws-doc-pill ${isActive ? 'is-active' : ''}`;
      tab.title = `${doc.relPath || doc.path} (${doc.sourceTool || t('tabs.openDocs')})`;

      const ic = document.createElement('span');
      ic.className = 'ws-pill-icon';
      ic.innerHTML = getFileIcon(doc, { size: 15 });

      const lbl = document.createElement('span');
      lbl.className = 'ws-doc-pill-name';
      lbl.textContent = doc.name;

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ws-tab-close';
      closeBtn.title = t('tabs.closeOne', { name: doc.name });
      closeBtn.setAttribute('aria-label', t('tabs.closeOne', { name: doc.name }));
      closeBtn.innerHTML = closeSvg;
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(doc);
      });

      const activate = () => {
        switchMode('workbench');
        openFilePreview(doc);
      };
      tab.addEventListener('click', activate);
      tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showTabContextMenu(e.clientX, e.clientY, doc);
      });
      tab.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          closeTab(doc);
        }
      });
      tab.addEventListener('keydown', (e) => {
        if (e.target.closest('.ws-tab-close')) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });

      tab.append(ic, lbl, closeBtn);
      listEl.appendChild(tab);
    }
  }

  $('producedFilterBtn')?.addEventListener('click', () => {
    state.producedOnlyDocs = !state.producedOnlyDocs;
    $('producedFilterBtn').textContent = state.producedOnlyDocs ? t('tabs.docsOnly') : t('tabs.allFiles');
    $('producedFilterBtn').classList.toggle('is-active', !state.producedOnlyDocs);
    renderProducedDocsPopoverList();
  });

  $('producedDrawerBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleProducedDocsPopover();
  });

  $('producedDocsPopover')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeProducedDocsPopover();
      $('producedDrawerBtn')?.focus();
    }
  });

  $('openTabsPickerBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleOpenTabsPopover();
  });

  $('openTabsPopover')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeOpenTabsPopover();
      $('openTabsPickerBtn')?.focus();
    }
  });

  const bindHoldConfirm = global.WSModules?.bindHoldConfirm;
  const closeAllHoldCtrl = bindHoldConfirm?.({
    button: $('closeAllTabsBtn'),
    hintEl: $('closeAllHoldHint'),
    duration: 1100,
    tapThreshold: 240,
    hintDuration: 1400,
    doneDuration: 720,
    hintText: t('hold.hint'),
    doneText: '',
    doneAriaLabel: t('hold.done'),
    async onBeforeConfirm() {
      if (state.activeController?.isDirty?.()) return await confirmDiscardIfDirty();
      return true;
    },
    async onConfirm() {
      await closeAllTabs({ skipDirtyCheck: true });
    },
    onDoneEnd: renderProducedStrip,
  });
  if (!bindHoldConfirm) {
    $('closeAllTabsBtn')?.addEventListener('click', () => closeAllTabs());
  }

  async function pollProducedDocs() {
    try {
      const data = await getJson(
        `/api/doc/produced?conversationId=${encodeURIComponent(state.conversationId || '')}`
      );
      if (!data?.success) return;
      if (!state.conversationId && data.conversationId) {
        state.conversationId = data.conversationId;
        if (state.stagedStorageKeyLoaded !== getStagedStorageKey()) loadStagedComments();
      }
      const nextDocs = Array.isArray(data.docs) ? data.docs : [];
      const convId = String(data.conversationId || state.conversationId || '');
      if (tabSessionsCtrl) {
        tabSessionsCtrl.onProducedDocsPolled(nextDocs, convId);
      } else {
        state.producedDocs = nextDocs;
      }
      if (!state.activeFile) {
        renderWelcomeRecents();
      }
      renderProducedStrip();
    } catch {}
  }

  async function pollActiveFileStat() {
    if (state.statPollInFlight || !state.activeFile?.path || state.activeFile.awaitingExternalAuth) return;
    if (state.previewStatSeq === state.previewOpenSeq) return;
    const targetPath = state.activeFile.path;
    const targetSeq = state.previewOpenSeq;
    const initialSig = state.observedDiskSig;
    if (!state.activeController) return;
    const requestedRoots = state.roots;
    state.statPollInFlight = true;
    try {
      const data = await getJson(
        `/api/file/stat?path=${encodeURIComponent(targetPath)}&conversationId=${encodeURIComponent(
          state.conversationId || ''
        )}`
      );
      if (
        state.previewOpenSeq !== targetSeq ||
        requestedRoots !== state.roots ||
        !state.activeFile ||
        state.activeFile.awaitingExternalAuth ||
        pathKey(state.activeFile.path) !== pathKey(targetPath)
      ) {
        return;
      }
      if (!data?.success || !data.exists) return;
      const nextSig =
        data.version || `${Math.floor(data.mtimeMs || 0)}:${data.size || 0}`;
      if (initialSig !== state.observedDiskSig) return;
      if (nextSig !== state.observedDiskSig) {
        if (state.activeController?.isDirty?.()) {
          state.observedDiskVersion = data.version || '';
          state.observedDiskMtimeMs = data.mtimeMs;
          state.observedDiskSig = nextSig;
          if (global.WSDiffReview?.onExternalChange) global.WSDiffReview.onExternalChange({ path: targetPath, version: data.version || '', mtimeMs: data.mtimeMs, size: data.size, sig: nextSig });
          else showToast(t('preview.externalChange'), 3200);
          return;
        }
        state.activeFile = {
          ...state.activeFile,
          mtimeMs: data.mtimeMs,
          size: data.size,
          version: data.version || '',
        };
        await openFilePreview(state.activeFile, { preserveState: true, skipDirtyCheck: true });
        showToast(t('preview.autoRefreshed', { name: state.activeFile.name }));
      }
    } catch {} finally {
      state.statPollInFlight = false;
    }
  }

  const DEGRADED_RECHECK_MS = 10000;
  const WATCH_REQUEST_TIMEOUT_MS = 5000;

  async function pollWatchState() {
    const { activeRoot, workspaceGen, roots, activeController, previewOpenSeq } = state;
    const fileRoot = findContainingRoot(state.activeFile?.path)?.path;
    const extraRoots = activeController?.getReferencedWorkspaceRoots?.() || [];
    const targets = new Set([activeRoot, fileRoot, ...extraRoots].filter(Boolean));
    if (!targets.size) return;
    if (state.watchPollWorkspaceGen !== workspaceGen) {
      state.watchRootInFlight.clear();
    }
    const readyTargets = [...targets].filter((r) => !state.watchRootInFlight.has(r));
    if (readyTargets.length === 0) return;
    const current = () => workspaceGen === state.workspaceGen && roots === state.roots &&
      activeRoot === state.activeRoot && previewOpenSeq === state.previewOpenSeq &&
      activeController === state.activeController && fileRoot === findContainingRoot(state.activeFile?.path)?.path;
    const pollSeq = ++state.watchPollSeq;
    state.watchPollWorkspaceGen = workspaceGen;
    const launched = new Map();
    for (const root of readyTargets) {
      const reqSeq = (state.watchRootReqSeq.get(root) || 0) + 1;
      state.watchRootReqSeq.set(root, reqSeq);
      state.watchRootInFlight.add(root);
      launched.set(root, reqSeq);
    }
    state.watchPollInFlight = state.watchRootInFlight.size > 0;
    const timeoutMs = Number(global.WS_WATCH_TIMEOUT_MS) > 0 ? Number(global.WS_WATCH_TIMEOUT_MS) : WATCH_REQUEST_TIMEOUT_MS;
    try {
      const results = await Promise.all(readyTargets.map(async (root) => {
        const since = state.watchRevs.get(root);
        const reqSeq = launched.get(root);
        const params = new URLSearchParams({ root });
        if (since > 0) params.set('sinceRev', since);
        const ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
        let timer = null;
        try {
          const reqPromise = getJson('/api/workspace/watch-state?' + params, ctrl ? { signal: ctrl.signal } : {}).catch(() => null);
          const timeoutPromise = new Promise((resolve) => {
            timer = setTimeout(() => {
              try { ctrl?.abort(); } catch {}
              resolve(null);
            }, timeoutMs);
          });
          const data = await Promise.race([reqPromise, timeoutPromise]);
          return { root, since, reqSeq, data };
        } finally {
          if (timer) clearTimeout(timer);
        }
      }));
      if (!current()) return;

      const valid = results.filter(({ root, reqSeq, data }) =>
        state.watchRootReqSeq.get(root) === reqSeq &&
        data?.success &&
        Number.isFinite(data.rev) &&
        (!data.root || pathKey(data.root) === pathKey(root))
      );
      const activeRootValid = valid.some(({ root }) => root === activeRoot);
      const activeRootChanged = valid.some(({ root, since, data }) => root === activeRoot && since != null && since !== data.rev);
      if (activeRootChanged || (activeRootValid && state.watchTreeDirty)) {
        for (const [root, reqSeq] of launched.entries()) {
          if (root !== activeRoot && state.watchRootReqSeq.get(root) === reqSeq) {
            state.watchRootInFlight.delete(root);
          }
        }
        state.watchPollInFlight = state.watchRootInFlight.size > 0;
        const reloadRes = await reloadExpandedDirs({
          timeoutMs: getTreeTimeoutMs(),
          resume: !activeRootChanged,
        });
        // Never acknowledge revisions that a switched preview did not receive.
        if (!current()) return;
        if (!reloadRes?.stale) {
          state.watchTreeDirty = !reloadRes?.ok || state.pendingTreeDirs.some((d) => d === activeRoot || state.expandedDirs.has(d));
        } else if (reloadRes.reloadSeq && state.treeCommittedSeq < reloadRes.reloadSeq) {
          state.watchTreeDirty = true;
          if (activeRootChanged) {
            const allDirs = [activeRoot, ...Array.from(state.expandedDirs)];
            const existing = state.pendingTreeDirs.filter((d) => d === activeRoot || state.expandedDirs.has(d));
            const seen = new Set(existing);
            state.pendingTreeDirs = [...existing, ...allDirs.filter((d) => !seen.has(d))];
          }
        }
      }
      const changedPaths = new Set();
      let overflow = false, degraded = false, notify = false, degradedRecheck = false;
      const now = Date.now();
      for (const { root, since, reqSeq, data } of valid) {
        if (state.watchRootReqSeq.get(root) !== reqSeq) continue;
        const changed = since != null && since !== data.rev;
        const wasDegraded = state.watchDegraded.get(root) || false;
        const isDegraded = Boolean(data.degraded);
        const recovered = wasDegraded && !isDegraded;
        const recheck = wasDegraded !== isDegraded || (isDegraded &&
          now - state.watchLastDegradedCheck.get(root) >= DEGRADED_RECHECK_MS);
        if (recheck) state.watchLastDegradedCheck.set(root, now);
        state.watchDegraded.set(root, isDegraded);
        state.watchRevs.set(root, data.rev);
        if (since == null || (since === 0 && changed) || data.rev < since || data.overflow || recovered) {
          overflow = true;
        }
        if (recheck && isDegraded) {
          degradedRecheck = true;
          notify = true;
        }
        if (changed) {
          notify = true;
          if (Array.isArray(data.changedPaths)) for (const path of data.changedPaths) changedPaths.add(path);
        }
        degraded ||= isDegraded;
      }
      if (state.watchPollWorkspaceGen === workspaceGen) {
        for (const [root, reqSeq] of launched.entries()) {
          if (state.watchRootReqSeq.get(root) === reqSeq) {
            state.watchRootInFlight.delete(root);
          }
        }
        state.watchPollInFlight = state.watchRootInFlight.size > 0;
      }
      if (notify || overflow) {
        await activeController?.onWorkspaceFilesChanged?.({
          changedPaths: [...changedPaths], overflow, degraded: degradedRecheck || (overflow && degraded),
        });
      }
    } catch (err) {
      console.warn('Workspace watch refresh failed:', err);
    } finally {
      if (state.watchPollWorkspaceGen === workspaceGen) {
        for (const [root, reqSeq] of launched.entries()) {
          if (state.watchRootReqSeq.get(root) === reqSeq) {
            state.watchRootInFlight.delete(root);
          }
        }
        state.watchPollInFlight = state.watchRootInFlight.size > 0;
      }
    }
  }

  // ---------- Workspace Synchronization ----------
  async function applyWorkspaceUris(uris) {
    const norm = Array.isArray(uris) ? uris : [];
    const nextKey = JSON.stringify(norm);
    if (nextKey === state.lastRegisteredUrisKey) return;
    state.lastRegisteredUrisKey = nextKey;
    const regSeq = ++state.workspaceRegSeq;
    const prevRoots = state.roots;
    const hadPreviousRoots = prevRoots.length > 0;

    if (hadPreviousRoots && tabSessionsCtrl?.hasPendingSave()) {
      await flushWorkspaceTabsSave();
    }

    try {
      const res = await postJson('/api/workspace/register', {
        workspaceUris: norm,
        generation: state.workspaceGen,
      });
      if (Number.isFinite(res?.generation)) {
        state.workspaceGen = Math.max(state.workspaceGen, res.generation);
      }
      if (regSeq !== state.workspaceRegSeq || res?.applied === false) return;

      const roots = res.roots || [];
      const rootsChanged = roots.length !== state.roots.length
        || roots.some((root, i) => pathKey(root.path) !== pathKey(state.roots[i].path));
      const prevWsKey = computeWorkspaceKey(state.roots);
      const nextWsKey = computeWorkspaceKey(roots);
      const workspaceChanged = prevWsKey !== nextWsKey;
      state.roots = roots;
      if (rootsChanged) {
        state.watchRevs.clear();
        state.watchDegraded.clear();
        state.watchLastDegradedCheck.clear();
        state.watchRootInFlight.clear();
        state.watchRootReqSeq.clear();
        state.treeReloadSeq += 1;
        state.dirFetchSeq.clear();
        state.dirCommittedSeq.clear();
        if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
        state.pendingTreeDirs = [];
        state.watchTreeDirty = false;
        state.watchPollInFlight = false;
        for (const file of [...state.openTabs, state.activeFile]) {
          if (!file) continue;
          file.accessScope = '';
          file.canSave = undefined;
          file.canSaveAs = undefined;
          file.canOpenLocal = undefined;
          file.awaitingExternalAuth = false;
        }
        renderProducedStrip();
        state.activeController?.onWorkspaceChange?.();
      }

      const sel = $('rootSelector');
      sel.innerHTML = '';
      for (const r of state.roots) {
        const opt = document.createElement('option');
        opt.value = r.path;
        opt.textContent = r.name;
        sel.appendChild(opt);
      }
      sel.classList.toggle('is-hidden', state.roots.length <= 1);

      if (!state.roots.some((r) => r.path === state.activeRoot)) {
        state.activeRoot = state.roots[0]?.path || '';
        state.expandedDirs.clear();
        state.dirCache.clear();
      }
      if (state.activeRoot) sel.value = state.activeRoot;

      await reloadExpandedDirs({ timeoutMs: getTreeTimeoutMs() });
      if (workspaceChanged || state.tabsHydratedWorkspaceKey !== nextWsKey) {
        const qs = new URLSearchParams(location.search);
        const hasInitialFile =
          state.hasInitialFileParam || Boolean(qs.get('file') || qs.get('uri') || qs.get('path'));
        await hydrateWorkspaceTabs({
          hadPreviousRoots: hadPreviousRoots && workspaceChanged,
          skipAutoOpenActive: !hadPreviousRoots && hasInitialFile,
        });
      }
      await pollProducedDocs();
    } catch (err) {
      if (regSeq === state.workspaceRegSeq) {
        state.lastRegisteredUrisKey = null;
      }
      console.warn('Workspace sync failed:', err);
    }
  }

  $('rootSelector').addEventListener('change', async (e) => {
    state.activeRoot = e.target.value;
    state.treeReloadSeq += 1;
    state.dirFetchSeq.clear();
    state.dirCommittedSeq.clear();
    if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
    state.expandedDirs.clear();
    state.dirCache.clear();
    state.pendingTreeDirs = [];
    state.watchRootInFlight.clear();
    state.watchTreeDirty = false;
    state.watchPollInFlight = false;
    await reloadExpandedDirs({ timeoutMs: getTreeTimeoutMs() });
  });

  $('globalRefreshBtn').addEventListener('click', async () => {
    global.WSPrismMotion?.triggerRefreshSpin?.($('globalRefreshBtn'));
    if (await reloadIfBackendOrVendorUpdated()) return;
    await reloadExpandedDirs();
    await pollProducedDocs();
    if (state.activeFile) await openFilePreview(state.activeFile, { preserveState: true });
    if (state.mode === 'trajectory') await trajectoryCtrl.refresh({ force: true });
    showToast(t('nav.refreshed'));
  });

  // ---------- Update Center ----------
  const ACTIVE_UPDATE_STATES = new Set([
    'checking',
    'downloading',
    'verifying',
    'extracting',
    'backing-up',
    'applying',
    'verifying-install',
    'restarting',
  ]);

  function parseApiErrorMessage(err) {
    const raw = String(err?.message || err || t('common.requestFailed'));
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.error === 'string' && parsed.error) {
        return parsed.error;
      }
    } catch {}
    return raw;
  }

  function updateProgressText(job, installMode) {
    switch (job.state) {
      case 'checking': return t('update.progress.idle');
      case 'downloading': return installMode === 'git' ? t('update.progress.fetchingGit') : t('update.progress.downloading');
      case 'verifying': return t('update.progress.verifying');
      case 'extracting': return t('update.progress.extracting');
      case 'backing-up': return t('update.progress.backingUp');
      case 'applying': return installMode === 'git' ? t('update.progress.applyingGit') : t('update.progress.applying');
      case 'verifying-install': return t('update.progress.verifyingInstall');
      case 'restarting': return t('update.progress.restartingJob');
      default: return t('update.updating');
    }
  }

  function isUpdateJobBusy() {
    return Boolean(
      (state.updateStatus?.job && ACTIVE_UPDATE_STATES.has(state.updateStatus.job.state)) ||
        state.updateReconnectTimer
    );
  }

  function resetUpdateDirtyConfirm() {
    state.updateDirtyConfirmUntil = 0;
    if (state.updateDirtyConfirmTimer) {
      clearTimeout(state.updateDirtyConfirmTimer);
      state.updateDirtyConfirmTimer = null;
    }
  }

  function renderMarkdownSafe(mdText) {
    const raw = String(mdText || '').trim();
    if (!raw) return `<p>${escapeHtml(t('update.noNotes'))}</p>`;
    let html = '';
    if (global.marked?.parse) {
      html = global.marked.parse(raw, { gfm: true, breaks: true });
    } else {
      html = `<pre>${escapeHtml(raw)}</pre>`;
    }
    if (global.DOMPurify?.sanitize) {
      html = global.DOMPurify.sanitize(html, {
        FORBID_TAGS: ['img', 'iframe', 'object', 'embed', 'form', 'script', 'style'],
      });
    }
    return html;
  }

  function hardenRenderedLinks(container) {
    if (!container) return;
    for (const a of container.querySelectorAll('a')) {
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      } else {
        a.removeAttribute('href');
      }
    }
  }

  function formatAssetSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function formatCheckTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString(global.WSI18n?.getLocale(), {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function buildManualUpdateCommand(status) {
    const isWin = /win/i.test(navigator.platform || navigator.userAgent || '');
    if (status?.installMode === 'git') {
      return isWin
        ? 'git -C "$env:USERPROFILE\\.gemini\\config\\plugins\\antigravity-sidecar-studio" pull --ff-only'
        : 'git -C ~/.gemini/config/plugins/antigravity-sidecar-studio pull --ff-only';
    }
    return isWin
      ? 'node "$env:USERPROFILE\\.gemini\\config\\plugins\\antigravity-sidecar-studio\\sidecars\\studio\\scripts\\update.mjs" --apply'
      : 'node ~/.gemini/config/plugins/antigravity-sidecar-studio/sidecars/studio/scripts/update.mjs --apply';
  }

  const DEFAULT_REPO_SLUG = 'burnerous/antigravity-sidecar-studio';

  function getSafeRepoSlug() {
    const raw = String(state.updateStatus?.repo?.slug || '').trim();
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw) ? raw : DEFAULT_REPO_SLUG;
  }

  function buildIssueUrl(templateName) {
    return `https://github.com/${getSafeRepoSlug()}/issues/new?template=${encodeURIComponent(templateName)}`;
  }

  function buildDiagnosticSummary(healthOverride = null) {
    const health =
      healthOverride && healthOverride.success !== false ? healthOverride : state.healthSnapshot;
    const st = state.updateStatus;
    const rawVersion = String(health?.version || st?.currentVersion || '').trim();
    const versionText = rawVersion ? `v${rawVersion.replace(/^v/i, '')}` : t('common.unknown');

    const installModeRaw = health?.installMode || st?.installMode || '';
    const installModeText =
      installModeRaw === 'git'
        ? t('feedback.installGit')
        : installModeRaw === 'offline-zip' || installModeRaw === 'offline'
          ? t('feedback.installOffline')
          : t('common.unknown');

    const osText =
      health?.platform && health?.arch
        ? `${health.platform} ${health.osRelease || ''} (${health.arch})`.replace(/\s+/g, ' ').trim()
        : t('common.unknown');
    const nodeVersionText = health?.nodeVersion || t('common.unknown');

    const caps = health?.converters || state.capabilities || {};
    const converterLabel = (val) => (val ? t('feedback.detected') : t('feedback.notDetected'));
    const converterText = `Word COM ${converterLabel(caps.word)} / PowerPoint COM ${converterLabel(caps.powerpoint)} / LibreOffice ${converterLabel(caps.libreoffice)}`;

    const backendMissing = Array.isArray(health?.missingVendorAssets)
      ? health.missingVendorAssets.filter(
          (r) => typeof r === 'string' && r.startsWith('/vendor/') && !r.includes('\\')
        )
      : state.missingVendorAssets.filter(
          (r) => typeof r === 'string' && r.startsWith('/vendor/') && !r.includes('\\')
        );
    const frontendMissing = getMissingFrontendVendors().map((v) => v.route);
    const missingRoutes = Array.from(new Set([...backendMissing, ...frontendMissing]));
    const vendorText =
      health?.vendorReady === false || state.backendVendorReady === false || missingRoutes.length > 0
        ? t('feedback.vendorMissing', { count: missingRoutes.length, routes: missingRoutes.slice(0, 8).join(', '), extra: missingRoutes.length > 8 ? ' ...' : '' })
        : t('feedback.vendorReady');

    const docEl = document.documentElement;
    const skin = state.appearance?.skin || docEl?.dataset.skin || 'default';
    const resolvedVariant = docEl?.dataset.prismResolved || state.appearance?.prismVariant || 'auto';
    const effectiveTheme = docEl?.dataset.theme || state.hostTheme || 'dark';
    const motion = state.appearance?.motion || docEl?.dataset.motion || 'full';
    const paletteLabels = {
      'obsidian-dark': t('appearance.obsidian'),
      'warm-charcoal': t('appearance.charcoal'),
      'daylight-crystal': t('appearance.daylight'),
      'warm-alabaster': t('appearance.alabaster'),
    };
    const themeText = t('feedback.appearance', {
      skin: skin === 'prism' ? t('appearance.prism') + ' (' + paletteLabels[resolvedVariant] + ')' : t('appearance.default'),
      theme: effectiveTheme === 'light' ? t('appearance.light') : t('appearance.dark'),
      motion: motion === 'reduced' ? t('appearance.motionReduced') : t('appearance.motionFull'),
    });

    const rawExt = String(state.activeFile?.ext || '').trim();
    const safeExt = /^\.[a-z0-9]{1,12}$/i.test(rawExt) ? rawExt.toLowerCase() : '';
    const rawCat = String(state.activeFile?.category || '').trim();
    const safeCat = /^[a-z0-9_-]{1,24}$/i.test(rawCat) ? rawCat.toLowerCase() : '';
    const safeExtCategory =
      safeExt && safeCat && safeExt.slice(1) !== safeCat
        ? `${safeExt} (${safeCat})`
        : safeExt || safeCat || t('common.none');
    const viewText = t('feedback.currentView', { mode: state.mode === 'trajectory' ? t('nav.trajectory') : t('nav.workbench'), format: safeExtCategory });

    const rootsCount = Array.isArray(health?.roots) ? health.roots.length : state.roots.length;
    const hostLocked = typeof health?.hostLockedRoots === 'boolean' ? health.hostLockedRoots : false;
    const bridgeText = global.sidecar?.getWorkspaceUris ? t('feedback.bridgeConnected') : t('feedback.standalone');
    const viewportText = `${global.innerWidth}x${global.innerHeight} · DPR ${global.devicePixelRatio || 1}`;

    return [
      t('feedback.version', { version: versionText }),
      t('feedback.installMode', { mode: installModeText }),
      t('feedback.os', { os: osText }),
      t('feedback.nodeVersion', { version: nodeVersionText }),
      t('feedback.converters', { converters: converterText }),
      t('feedback.vendors', { dependencies: vendorText }),
      t('feedback.theme', { theme: themeText }),
      t('feedback.view', { view: viewText }),
      t('feedback.workspaceRoots', { count: rootsCount, locked: hostLocked ? t('common.yes') : t('common.no') }),
      t('feedback.bridge', { bridge: bridgeText }),
      t('feedback.viewport', { size: viewportText }),
    ].join('\n');
  }

  const CJK_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

  function formatGitBlockedReason(gitInfo) {
    if (gitInfo.dirty) return t('update.gitBlockedDirty');
    if (gitInfo.branch && gitInfo.branch !== 'main') {
      return t('update.gitBlockedBranch', { branch: gitInfo.branch });
    }
    const reason = gitInfo.blockReason;
    if (reason && (global.WSI18n?.getLocale() !== 'en' || !CJK_TEXT.test(reason))) return reason;
    return t('update.gitBlockedUnknown');
  }

  function formatFailedUpdateAlert(job) {
    const english = global.WSI18n?.getLocale() === 'en';
    if (job.message && (!english || !CJK_TEXT.test(job.message))) return job.message;
    const message = job.rolledBack ? t('update.jobFailedRolledBack') : t('update.jobFailed');
    const detail = job.error?.trim();
    return detail && (!english || !CJK_TEXT.test(detail)) ? `${message}: ${detail}` : message;
  }

  function renderUpdateCenterUi() {
    const st = state.updateStatus;
    const btn = $('updateCenterBtn');
    const dot = $('updateDot');
    if (btn && dot) {
      const hasUpdate = Boolean(st?.updateAvailable);
      const hasUnseen = Boolean(st?.hasUnseenUpdate);
      btn.classList.toggle('has-update', hasUpdate);
      dot.classList.toggle('is-hidden', !hasUnseen);
      btn.title = hasUpdate
        ? t('update.newVersionTitle', { version: st.latest?.version })
        : st?.currentVersion
          ? t('update.currentVersionTitle', { version: st.currentVersion })
          : t('update.openTitle');
    }

    if (!st || !state.updateModalOpen) return;

    $('updateCurrentBadge').textContent = `v${st.currentVersion || '—'}`;
    $('updateInstallModeBadge').textContent = st.installMode === 'git' ? t('update.installGit') : t('update.installOffline');

    const statusPill = $('updateStatusPill');
    statusPill.classList.remove('is-available', 'is-latest', 'is-error');
    const versionRow = $('updateVersionRow');

    if (state.updateCheckingNow) {
      statusPill.textContent = t('update.checking');
      versionRow.textContent = t('update.currentVersion', { version: st.currentVersion });
    } else if (st.updateAvailable && st.latest) {
      statusPill.textContent = t('update.available');
      statusPill.classList.add('is-available');
      versionRow.textContent = `v${st.currentVersion} → v${st.latest.version}`;
    } else if (st.lastError && !st.latest) {
      statusPill.textContent = t('update.checkFailed');
      statusPill.classList.add('is-error');
      versionRow.textContent = t('update.currentVersion', { version: st.currentVersion });
    } else if (st.latest) {
      statusPill.textContent = t('update.upToDate');
      statusPill.classList.add('is-latest');
      versionRow.textContent = t('update.latestVersion', { version: st.currentVersion });
    } else {
      statusPill.textContent = t('update.unchecked');
      versionRow.textContent = t('update.currentVersion', { version: st.currentVersion });
    }

    const metaEl = $('updateReleaseMeta');
    const metaParts = [];
    if (st.latest?.publishedAt) {
      metaParts.push(t('update.publishedAt', { date: formatCheckTime(Date.parse(st.latest.publishedAt)) }));
    }
    if (st.latest?.assetSize) {
      metaParts.push(t('update.packageSize', { size: formatAssetSize(st.latest.assetSize) }));
    }
    if (st.latest?.sha256) {
      metaParts.push(t('update.hashReady'));
    } else if (st.latest) {
      metaParts.push(t('update.hashMissing'));
    }
    if (st.lastCheckAt) {
      metaParts.push(t('update.lastCheck', { date: formatCheckTime(st.lastCheckAt) }));
    }
    metaEl.textContent = metaParts.join(' · ');
    metaEl.classList.toggle('is-hidden', metaParts.length === 0);

    const alertEl = $('updateAlertBox');
    alertEl.classList.remove('is-warn', 'is-danger', 'is-hidden');
    let alertText = '';
    let alertKind = '';
    if (st.job?.state === 'failed') {
      alertText = formatFailedUpdateAlert(st.job);
      alertKind = 'is-danger';
    } else if (st.installMode === 'git' && st.gitInfo && !st.gitInfo.canAutoUpdate) {
      alertText = formatGitBlockedReason(st.gitInfo);
      alertKind = 'is-warn';
    } else if (st.lastError && !state.updateCheckingNow) {
      alertText = t('update.lastError', { error: st.lastError });
      alertKind = 'is-danger';
    }
    if (alertText) {
      alertEl.textContent = alertText;
      if (alertKind) alertEl.classList.add(alertKind);
    } else {
      alertEl.classList.add('is-hidden');
    }

    const releaseLink = $('updateReleaseLink');
    if (st.latest?.releaseUrl && /^https?:\/\//i.test(st.latest.releaseUrl)) {
      releaseLink.href = st.latest.releaseUrl;
      releaseLink.classList.remove('is-hidden');
    } else {
      releaseLink.classList.add('is-hidden');
    }

    const bugLink = $('feedbackBugLink');
    if (bugLink) bugLink.href = buildIssueUrl('bug_report.yml');
    const featLink = $('feedbackFeatLink');
    if (featLink) featLink.href = buildIssueUrl('feature_request.yml');

    const changelogEl = $('updateChangelogBody');
    if (st.latest?.changelog) {
      changelogEl.innerHTML = renderMarkdownSafe(st.latest.changelog);
      hardenRenderedLinks(changelogEl);
    } else if (st.latest) {
      changelogEl.textContent = t('update.releaseNoNotes', { version: st.latest.tagName || st.latest.version });
    } else {
      changelogEl.textContent = t('update.fetchHint');
    }

    const job = st.job;
    const progressBox = $('updateProgressBox');
    const showProgress = Boolean(
      job && (ACTIVE_UPDATE_STATES.has(job.state) || state.updateReconnectTimer)
    );
    progressBox.classList.toggle('is-hidden', !showProgress);
    if (showProgress && job) {
      $('updateProgressLabel').textContent = updateProgressText(job, st.installMode);
      $('updateProgressDetail').textContent = `${Math.min(100, Math.max(0, job.progress || 0))}%`;
      $('updateProgressFill').style.width = `${Math.min(100, Math.max(4, job.progress || 0))}%`;
    }

    const autoCheckInput = $('updateAutoCheckInput');
    if (autoCheckInput) autoCheckInput.checked = st.autoCheck !== false;
    const mirrorInput = $('updateMirrorInput');
    if (mirrorInput && document.activeElement !== mirrorInput) {
      mirrorInput.value = st.customMirror || '';
    }

    const busy = isUpdateJobBusy() || state.updateCheckingNow;
    $('updateModalClose').disabled = isUpdateJobBusy();
    $('updateCheckNowBtn').disabled = busy;
    $('updateCheckNowBtn').textContent = state.updateCheckingNow ? t('update.checking') : t('update.check');

    const canDismiss = Boolean(
      st.updateAvailable && st.latest?.version && st.dismissedVersion !== st.latest.version && !busy
    );
    $('updateDismissBtn').classList.toggle('is-hidden', !canDismiss);

    const applyBtn = $('updateApplyBtn');
    const canShowApply = Boolean(st.updateAvailable && st.latest);
    applyBtn.classList.toggle('is-hidden', !canShowApply);
    const gitBlocked = st.installMode === 'git' && st.gitInfo && !st.gitInfo.canAutoUpdate;
    applyBtn.disabled = busy || gitBlocked;
    if (isUpdateJobBusy()) {
      applyBtn.textContent = t('update.busy');
    } else if (Date.now() < state.updateDirtyConfirmUntil) {
      applyBtn.textContent = t('update.confirmDirty');
    } else {
      applyBtn.textContent = st.installMode === 'git' ? t('update.pull') : t('update.apply');
    }
  }

  async function refreshUpdateStatus() {
    try {
      const data = await getJson('/api/update/status');
      if (data?.success) {
        state.updateStatus = data;
        renderUpdateCenterUi();
      }
      return data;
    } catch {
      return null;
    }
  }

  function stopUpdatePolling() {
    if (state.updatePollTimer) {
      clearInterval(state.updatePollTimer);
      state.updatePollTimer = null;
    }
    if (state.updateReconnectTimer) {
      clearInterval(state.updateReconnectTimer);
      state.updateReconnectTimer = null;
    }
  }

  function startReconnectWatcher(targetVersion) {
    if (state.updatePollTimer) {
      clearInterval(state.updatePollTimer);
      state.updatePollTimer = null;
    }
    if (state.updateReconnectTimer) return;

    const startedAt = Date.now();
    $('updateProgressLabel').textContent = t('update.restarting');
    $('updateProgressDetail').textContent = '99%';
    $('updateProgressFill').style.width = '99%';
    $('updateReconnectRow').classList.add('is-hidden');

    const tryReconnect = async () => {
      try {
        const res = await apiFetch('/api/health', { method: 'GET' });
        if (res.ok) {
          const health = await res.json();
          if (health?.success) state.healthSnapshot = health;
          const bootChanged = Boolean(state.bootId && health?.bootId && health.bootId !== state.bootId);
          const versionMatched = Boolean(targetVersion && health?.version === targetVersion);
          if (bootChanged || versionMatched) {
            stopUpdatePolling();
            $('updateProgressLabel').textContent = t('update.restarted');
            $('updateProgressFill').style.width = '100%';
            global.location.reload();
            return;
          }
        }
      } catch {}

      if (Date.now() - startedAt > 25000) {
        clearInterval(state.updateReconnectTimer);
        state.updateReconnectTimer = null;
        $('updateProgressLabel').textContent =
          t('update.reconnectTimeout');
        $('updateReconnectRow').classList.remove('is-hidden');
        renderUpdateCenterUi();
      }
    };

    state.updateReconnectTimer = setInterval(tryReconnect, 600);
    tryReconnect();
  }

  function startUpdateJobPolling(targetVersion) {
    if (state.updatePollTimer) clearInterval(state.updatePollTimer);
    $('updateReconnectRow').classList.add('is-hidden');

    const pollOnce = async () => {
      try {
        const data = await getJson('/api/update/status');
        if (!data?.success) return;
        state.updateStatus = data;
        renderUpdateCenterUi();
        const job = data.job;
        if (!job) return;
        if (job.state === 'restarting' || job.state === 'completed') {
          startReconnectWatcher(targetVersion || job.targetVersion);
        } else if (job.state === 'failed') {
          stopUpdatePolling();
          renderUpdateCenterUi();
        }
      } catch {
        // Server exited during restart
        startReconnectWatcher(targetVersion);
      }
    };

    state.updatePollTimer = setInterval(pollOnce, 500);
    pollOnce();
  }

  async function openUpdateModal() {
    closeStagedPopover();
    closeAppearancePopover();
    state.updateModalOpen = true;
    motionOpen($('updateModal'));
    $('updateCenterBtn').setAttribute('aria-expanded', 'true');
    renderUpdateCenterUi();
    await refreshUpdateStatus();
    if (!state.updateStatus?.lastCheckAt && !state.updateCheckingNow) {
      runManualUpdateCheck({ force: false });
    }
  }

  function closeUpdateModal({ restoreFocus = false } = {}) {
    if (isUpdateJobBusy()) return;
    resetUpdateDirtyConfirm();
    state.updateModalOpen = false;
    motionClose($('updateModal'));
    const btn = $('updateCenterBtn');
    btn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) btn.focus();
  }

  async function runManualUpdateCheck({ force = true } = {}) {
    if (state.updateCheckingNow || isUpdateJobBusy()) return;
    state.updateCheckingNow = true;
    renderUpdateCenterUi();
    try {
      const data = await postJson('/api/update/check', { force, background: false });
      if (data?.success) {
        state.updateStatus = data;
        if (data.updateAvailable && data.latest?.version) {
          showToast(t('update.newVersion', { version: data.latest.version }));
        } else {
          showToast(t('update.alreadyLatest', { version: data.currentVersion }));
        }
      }
    } catch (err) {
      const msg = parseApiErrorMessage(err);
      showToast(t('update.checkError', { error: msg }), 3200);
      await refreshUpdateStatus();
    } finally {
      state.updateCheckingNow = false;
      renderUpdateCenterUi();
    }
  }

  $('updateCenterBtn').addEventListener('click', () => openUpdateModal());
  $('updateModalClose').addEventListener('click', () => closeUpdateModal({ restoreFocus: true }));
  $('updateModal').addEventListener('click', (e) => {
    if (e.target === $('updateModal')) closeUpdateModal({ restoreFocus: true });
  });
  $('updateCheckNowBtn').addEventListener('click', () => runManualUpdateCheck({ force: true }));

  $('updateApplyBtn').addEventListener('click', async () => {
    if (isUpdateJobBusy() || !state.updateStatus?.updateAvailable) return;
    if (state.activeController?.isDirty?.() && Date.now() >= state.updateDirtyConfirmUntil) {
      state.updateDirtyConfirmUntil = Date.now() + 4000;
      if (state.updateDirtyConfirmTimer) clearTimeout(state.updateDirtyConfirmTimer);
      state.updateDirtyConfirmTimer = setTimeout(() => {
        resetUpdateDirtyConfirm();
        renderUpdateCenterUi();
      }, 4100);
      showToast(t('update.dirty'), 3200);
      renderUpdateCenterUi();
      return;
    }
    resetUpdateDirtyConfirm();

    const targetVersion = state.updateStatus.latest?.version || '';
    const mirrorVal = $('updateMirrorInput').value.trim();
    try {
      const res = await postJson('/api/update/apply', {
        targetVersion,
        customMirror: mirrorVal,
      });
      if (res?.job) {
        state.updateStatus = { ...state.updateStatus, job: res.job };
        renderUpdateCenterUi();
      }
      startUpdateJobPolling(targetVersion);
    } catch (err) {
      showToast(t('update.startError', { error: parseApiErrorMessage(err) }), 3400);
      await refreshUpdateStatus();
    }
  });

  $('updateDismissBtn').addEventListener('click', async () => {
    const v = state.updateStatus?.latest?.version;
    if (!v) return;
    try {
      const data = await postJson('/api/update/prefs', { dismissedVersion: v });
      if (data?.success) {
        state.updateStatus = data;
        renderUpdateCenterUi();
        showToast(t('update.skipped', { version: v }));
      }
    } catch (err) {
      showToast(parseApiErrorMessage(err));
    }
  });

  $('updateAutoCheckInput').addEventListener('change', async (e) => {
    try {
      const data = await postJson('/api/update/prefs', { autoCheck: Boolean(e.target.checked) });
      if (data?.success) {
        state.updateStatus = data;
        showToast(e.target.checked ? t('update.autoEnabled') : t('update.autoDisabled'));
      }
    } catch (err) {
      showToast(parseApiErrorMessage(err));
      renderUpdateCenterUi();
    }
  });

  $('updateMirrorSaveBtn').addEventListener('click', async () => {
    const val = $('updateMirrorInput').value.trim();
    try {
      const data = await postJson('/api/update/prefs', { customMirror: val });
      if (data?.success) {
        state.updateStatus = data;
        renderUpdateCenterUi();
        showToast(val ? t('update.mirrorSaved') : t('update.mirrorCleared'));
      }
    } catch (err) {
      showToast(parseApiErrorMessage(err), 3200);
    }
  });

  $('updateCopyCmdBtn').addEventListener('click', () => {
    copyText(buildManualUpdateCommand(state.updateStatus), t('update.commandCopied'));
  });

  $('updateCopyUrlBtn').addEventListener('click', () => {
    const url =
      state.updateStatus?.latest?.releaseUrl ||
      `https://github.com/${getSafeRepoSlug()}/releases/latest`;
    copyText(url, t('update.releaseCopied'));
  });

  $('feedbackCopyDiagBtn')?.addEventListener('click', async () => {
    let freshHealth = null;
    try {
      const res = await getJson('/api/health');
      if (res?.success) {
        freshHealth = res;
        state.healthSnapshot = res;
        state.capabilities = res.converters || state.capabilities;
        syncVendorHealthUi(res);
      }
    } catch {}
    await copyText(
      buildDiagnosticSummary(freshHealth),
      t('feedback.diagnosticsCopied')
    );
  });

  $('feedbackCopyUrlBtn')?.addEventListener('click', () => {
    copyText(buildIssueUrl('bug_report.yml'), t('feedback.urlCopied'));
  });

  $('updateAskAiBtn').addEventListener('click', async () => {
    const v = state.updateStatus?.latest?.version;
    const msg = v
      ? t('update.askVersion', { version: v })
      : t('update.askLatest');
    closeUpdateModal();
    await sendToAgent(msg);
  });

  $('updateReconnectBtn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/health', { method: 'GET' });
      if (res.ok) {
        global.location.reload();
        return;
      }
    } catch {}
    showToast(t('nav.notReady'));
  });

  function parseDeepLinkFileParam(rawParam) {
    let clean = String(rawParam || '').trim();
    if (!clean) return null;
    const hadFileScheme = /^file:\/\//i.test(clean);
    if (hadFileScheme) {
      clean = clean.replace(/#.*$/, '').replace(/^file:\/\/(?:localhost)?/i, '');
    } else {
      clean = clean.replace(/#L\d+(?:-L?\d+)?$/i, '');
    }
    // URLSearchParams 已经解码一次，普通路径中的字面百分号要保留。
    if (hadFileScheme || /%(?:2f|3a|5c)/i.test(clean)) {
      try {
        clean = decodeURIComponent(clean);
      } catch {}
    }
    clean = clean.replace(/^\/([A-Za-z]:[\\/])/, '$1');
    if (!clean) return null;

    const isAbs = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(clean);
    if (!isAbs && state.activeRoot) {
      const root = state.activeRoot.replace(/[\\/]+$/, '');
      const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
      const relClean = clean.replace(/^\.[\\/]+/, '').replace(/[\\/]+/g, sep);
      clean = `${root}${sep}${relClean}`;
    }

    const name = clean.split(/[\\/]/).filter(Boolean).pop() || clean;
    const extMatch = /\.[^.]+$/.exec(name);
    const ext = extMatch ? extMatch[0].toLowerCase() : '';

    let relPath = name;
    if (state.activeRoot) {
      const rootNorm = state.activeRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const cleanNorm = clean.replace(/\\/g, '/');
      const isWinPath = /^[A-Za-z]:\//.test(rootNorm) || cleanNorm.startsWith('//');
      const rootCmp = isWinPath ? rootNorm.toLowerCase() : rootNorm;
      const cleanCmp = isWinPath ? cleanNorm.toLowerCase() : cleanNorm;
      if (cleanCmp.startsWith(`${rootCmp}/`)) {
        relPath = cleanNorm.slice(rootNorm.length + 1) || name;
      }
    }

    return {
      name,
      path: clean,
      relPath,
      ext,
      category: classifyClientExt(ext, 'code'),
      uri: hadFileScheme ? String(rawParam).trim() : '',
    };
  }

  async function openDeepLinkFile(rawParam) {
    const fileObj = parseDeepLinkFileParam(rawParam);
    if (!fileObj) return false;
    await openFilePreview(fileObj);
    try {
      const url = new URL(global.location.href);
      if (url.searchParams.has('file') || url.searchParams.has('uri') || url.searchParams.has('path')) {
        url.searchParams.delete('file');
        url.searchParams.delete('uri');
        url.searchParams.delete('path');
        const nextSearch = url.searchParams.toString();
        const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash || ''}`;
        global.history?.replaceState?.(global.history.state, '', nextUrl);
      }
    } catch {}
    return true;
  }

  // ---------- Bootstrap ----------
  global.WSStudioBridge = {
    getState: () => state, openFile: openFilePreview, openQuoteModal, stageComment, switchMode,
    getStagedComments: () => state.stagedComments,
    updateStagedComment,
    removeStagedComment,
    onStagedCommentsChange,
    formatStagedCommentsMessage,
    reloadActiveFile: () => state.activeFile && openFilePreview({ ...state.activeFile, version: '' }, { skipDirtyCheck: true, preserveState: true }),
    saveActiveFile: opts => state.activeController?.flushSave?.(opts),
    focusTrajectoryStep(stepIndex, returnCtx) {
      switchMode('trajectory');
      state.trajectoryReturnCtx = returnCtx;
      trajectoryCtrl.scrollToStep(stepIndex);
    },
    setAppearance, toggleTree, toggleChrome: () => $('toggleChromeBtn').click(), openUpdateModal, showToast,
    getActiveController: () => state.activeController, getWorkspaceGen: () => state.workspaceGen,
    getConversationId: () => state.conversationId, getActiveRoot: () => state.activeRoot,
    getOpenTabs: () => [...state.openTabs], getProducedDocs: () => [...state.producedDocs], confirmAction: confirmPreviewAction,
  };
  (async function bootstrap() {
    loadStagedComments();
    void hydrateAppearanceFromServer();
    try {
      const health = await getJson('/api/health');
      state.healthSnapshot = health;
      state.capabilities = health.converters || {};
      state.bootId = health.bootId || '';
      if (Number.isFinite(health?.generation)) {
        state.workspaceGen = Math.max(state.workspaceGen, health.generation);
      }
      syncVendorHealthUi(health);
      if (getMissingFrontendVendors().length > 0 || health?.vendorReady === false) {
        if (health?.vendorReady === true && tryAutoReloadForVendorRecovery()) {
          return;
        }
        startVendorRecoveryWatcher();
      }
    } catch {
      if (getMissingFrontendVendors().length > 0) {
        startVendorRecoveryWatcher();
      }
    }

    const initialUpdateStatus = await refreshUpdateStatus();
    if (initialUpdateStatus?.justUpdated && initialUpdateStatus.lastUpdate?.toVersion) {
      showToast(t('update.installed', { version: initialUpdateStatus.lastUpdate.toVersion }), 3800);
      postJson('/api/update/ack-updated', {}).catch(() => {});
    }
    if (initialUpdateStatus?.autoCheck !== false) {
      const stale =
        !initialUpdateStatus?.lastCheckAt ||
        Date.now() - initialUpdateStatus.lastCheckAt >= 6 * 60 * 60 * 1000;
      if (stale) {
        setTimeout(() => {
          postJson('/api/update/check', { force: false, background: true })
            .then((data) => {
              if (data?.success && !data.backgroundError) {
                state.updateStatus = data;
                renderUpdateCenterUi();
              }
            })
            .catch(() => {});
        }, 1500);
      }
    }

    const params = new URLSearchParams(location.search);
    const initialFileParam = params.get('file') || params.get('uri') || params.get('path') || '';
    state.hasInitialFileParam = Boolean(initialFileParam);

    if (global.sidecar?.getWorkspaceUris) {
      global.sidecar.onWorkspaceChange((uris) => {
        applyWorkspaceUris(uris);
      });
      const initialUris = await global.sidecar.getWorkspaceUris();
      if (initialUris?.length) {
        await applyWorkspaceUris(initialUris);
      } else {
        await pollProducedDocs();
      }
    } else {
      await pollProducedDocs();
    }

    if (initialFileParam) {
      await openDeepLinkFile(initialFileParam);
      state.hasInitialFileParam = false;
    }

    const onPopState = () => {
      const qs = new URLSearchParams(location.search);
      const nextFileParam = qs.get('file') || qs.get('uri') || qs.get('path') || '';
      if (nextFileParam) {
        openDeepLinkFile(nextFileParam);
      }
    };
    global.addEventListener('popstate', onPopState);

    state.pollTimers.push(
      setInterval(pollActiveFileStat, 2000),
      setInterval(pollWatchState, 2500),
      setInterval(pollProducedDocs, 3500)
    );

    global.addEventListener('pagehide', () => {
      if (tabSessionsCtrl?.hasPendingSave()) {
        flushWorkspaceTabsSave({ keepalive: true });
      }
      global.removeEventListener('popstate', onPopState);
      for (const id of state.pollTimers) clearInterval(id);
      state.pollTimers = [];
      stopVendorRecoveryWatcher();
      stopUpdatePolling();
      resetUpdateDirtyConfirm();
      try {
        state.activeController?.destroy?.();
      } catch {}
      try {
        state.activeCleanup?.();
      } catch {}
      try {
        trajectoryCtrl?.destroy?.();
      } catch {}
      try {
        closeAllHoldCtrl?.destroy?.();
      } catch {}
    });
  })();
})(window);
