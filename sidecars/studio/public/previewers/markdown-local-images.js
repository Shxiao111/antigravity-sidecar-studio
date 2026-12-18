(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;
  const utils = global.WSMarkdownImageUtils;
  const {
    MAX_RASTER_BYTES,
    MAX_SVG_BYTES,
    classifyImageSrc,
    resolveLocalImagePath,
    sanitizeSvgText,
    createSafeImageBlob,
    isWindowsPath,
  } = utils;

  const MAX_CONCURRENT_FETCHES = 4;
  const MAX_CACHED_IMAGES = 100;

  function getApiFetch(customFetch) {
    if (typeof customFetch === 'function') return customFetch;
    if (typeof global.WSShared?.apiFetch === 'function') return global.WSShared.apiFetch;
    return global.fetch.bind(global);
  }

  function createController({
    file,
    conversationId = '',
    getWorkspaceRoots,
    getWorkspaceGen,
    apiFetch: customApiFetch,
  } = {}) {
    let destroyed = false;
    const fetcher = getApiFetch(customApiFetch);
    const activeControllers = new Set();
    const createdObjectUrls = new Set();
    const retiredObjectUrls = new Set();
    const pendingHydrationUrls = new Map();
    const cache = new Map();
    const inFlight = new Map();
    const fetchQueue = [];
    const mountedEntries = new Set();
    const pathEpoch = new Map();
    const pendingRetryKeys = new Map();
    const activeRevalidateKeys = new Set();
    const activeStatControllers = new Set();
    const activePreOverflowInFlight = new Set();
    const unsettledStats = new Set();
    const unsettledStatsByKey = new Map();
    const mountedUrlCounts = new Map();
    const urlToCacheKey = new Map();
    const unpinnedCacheKeys = new Set();
    let activeRevalidatePromise = null;
    let queuedRevalidateOpts = null;
    let retryTimer = null;
    let activeFetchCount = 0;

    function clearRetryState() {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      pendingRetryKeys.clear();
    }

    function getPathEpoch(cacheKey) {
      return pathEpoch.get(cacheKey) || 0;
    }

    function readGen() {
      const gen = typeof getWorkspaceGen === 'function' ? Number(getWorkspaceGen()) : 0;
      return Number.isInteger(gen) && gen > 0 ? gen : 0;
    }

    let currentGen = readGen();

    function releaseObjectUrl(url) {
      if (!url || !createdObjectUrls.delete(url)) return;
      try {
        global.URL.revokeObjectURL(url);
      } catch {}
    }

    function invalidateState() {
      queuedRevalidateOpts = null;
      clearRetryState();
      for (const ctrl of activeStatControllers) {
        try {
          ctrl.abort();
        } catch {}
      }
      activeStatControllers.clear();
      activeRevalidateKeys.clear();
      activePreOverflowInFlight.clear();
      for (const ctrl of activeControllers) {
        try {
          ctrl.abort();
        } catch {}
      }
      activeControllers.clear();
      while (fetchQueue.length > 0) {
        const queued = fetchQueue.shift();
        try {
          queued?.abort?.();
        } catch {}
      }
      cache.clear();
      unpinnedCacheKeys.clear();
      urlToCacheKey.clear();
      if (destroyed) {
        mountedUrlCounts.clear();
        for (const url of createdObjectUrls) releaseObjectUrl(url);
        retiredObjectUrls.clear();
        pendingHydrationUrls.clear();
      } else {
        for (const url of createdObjectUrls) retiredObjectUrls.add(url);
        sweepRetiredUrls();
      }
      inFlight.clear();
      pathEpoch.clear();
    }

    function syncWorkspaceGen() {
      const nextGen = readGen();
      if (nextGen !== currentGen) {
        currentGen = nextGen;
        invalidateState();
      }
      return currentGen;
    }

    function getCacheKey(resolvedPath) {
      const normalized = String(resolvedPath || '').trim().replace(/\\/g, '/');
      return isWindowsPath(normalized) ? normalized.toLowerCase() : normalized;
    }

    function syncCachePin(cacheKey, url) {
      if (cacheKey === undefined || !url) return;
      if (cache.get(cacheKey)?.objectUrl !== url) {
        unpinnedCacheKeys.delete(cacheKey);
        return;
      }
      if (mountedUrlCounts.has(url) || pendingHydrationUrls.has(url)) {
        unpinnedCacheKeys.delete(cacheKey);
      } else {
        unpinnedCacheKeys.delete(cacheKey);
        unpinnedCacheKeys.add(cacheKey);
      }
    }

    function trackMountedUrl(entry, nextUrl) {
      const prevUrl = entry.objectUrl || null;
      const normalizedNext = nextUrl || null;
      if (prevUrl === normalizedNext) return;
      entry.objectUrl = normalizedNext;
      if (prevUrl) {
        const remaining = (mountedUrlCounts.get(prevUrl) || 0) - 1;
        if (remaining > 0) mountedUrlCounts.set(prevUrl, remaining);
        else {
          mountedUrlCounts.delete(prevUrl);
          syncCachePin(urlToCacheKey.get(prevUrl), prevUrl);
        }
      }
      if (normalizedNext) {
        const nextCount = (mountedUrlCounts.get(normalizedNext) || 0) + 1;
        mountedUrlCounts.set(normalizedNext, nextCount);
        if (nextCount === 1) syncCachePin(urlToCacheKey.get(normalizedNext), normalizedNext);
      }
    }

    function removeMountedEntry(entry) {
      if (mountedEntries.delete(entry)) {
        trackMountedUrl(entry, null);
      }
    }

    function isUrlRetained(url) {
      if (pendingHydrationUrls.has(url) || mountedUrlCounts.has(url)) return true;
      const cacheKey = urlToCacheKey.get(url);
      return cacheKey !== undefined && cache.get(cacheKey)?.objectUrl === url;
    }

    function releaseIfRetired(url) {
      if (!url || !retiredObjectUrls.has(url) || isUrlRetained(url)) return;
      retiredObjectUrls.delete(url);
      urlToCacheKey.delete(url);
      releaseObjectUrl(url);
    }

    function sweepRetiredUrls() {
      if (!retiredObjectUrls.size) return;
      const retained = new Set([...cache.values()].map(item => item.objectUrl));
      for (const img of global.document.images) retained.add(img.src);
      for (const url of retiredObjectUrls) {
        if (retained.has(url) || pendingHydrationUrls.has(url)) continue;
        retiredObjectUrls.delete(url);
        urlToCacheKey.delete(url);
        releaseObjectUrl(url);
      }
    }

    function evict(cacheKey) {
      const cached = cache.get(cacheKey);
      if (!cached) return null;
      cache.delete(cacheKey);
      unpinnedCacheKeys.delete(cacheKey);
      if (urlToCacheKey.get(cached.objectUrl) === cacheKey) {
        urlToCacheKey.delete(cached.objectUrl);
      }
      retiredObjectUrls.add(cached.objectUrl);
      return cached.objectUrl;
    }

    function evictOverflowCache() {
      while (cache.size > MAX_CACHED_IMAGES && unpinnedCacheKeys.size > 0) {
        const oldestKey = unpinnedCacheKeys.values().next().value;
        const evictedUrl = evict(oldestKey);
        if (evictedUrl) releaseIfRetired(evictedUrl);
      }
    }

    function setCachedOk(cacheKey, entry) {
      const replacedUrl = evict(cacheKey);
      if (replacedUrl) releaseIfRetired(replacedUrl);
      cache.set(cacheKey, entry);
      urlToCacheKey.set(entry.objectUrl, cacheKey);
      syncCachePin(cacheKey, entry.objectUrl);
      evictOverflowCache();
    }

    function runWithConcurrency(taskFn) {
      return new Promise((resolve, reject) => {
        const run = () => {
          if (destroyed) {
            resolve({ status: 'aborted' });
            return;
          }
          activeFetchCount += 1;
          Promise.resolve()
            .then(taskFn)
            .then(resolve, reject)
            .finally(() => {
              activeFetchCount = Math.max(0, activeFetchCount - 1);
              const next = fetchQueue.shift();
              if (next) next.run();
            });
        };
        if (activeFetchCount < MAX_CONCURRENT_FETCHES) {
          run();
        } else {
          fetchQueue.push({
            run,
            abort: () => resolve({ status: 'aborted' }),
          });
        }
      });
    }

    function makePlaceholder(doc, kind, label, originalSrc) {
      const span = doc.createElement('span');
      span.className = 'ws-md-img-placeholder' + (kind === 'loading' ? ' is-loading' : '');
      const source = label || originalSrc || '';
      if (kind === 'remote') {
        span.textContent = t('viewer.externalImage', { source }, `[External image blocked: ${source}]`);
      } else if (kind === 'loading') {
        span.textContent = t('viewer.localImageLoading', { source }, `[Loading local image: ${source}]`);
      } else if (kind === 'not-found') {
        span.textContent = t('viewer.localImageNotFound', { source }, `[Local image not found: ${source}]`);
      } else if (kind === 'outside') {
        span.textContent = t(
          'viewer.localImageOutsideWorkspace',
          { source },
          `[Local image outside workspace: ${source}]`
        );
      } else {
        span.textContent = t('viewer.localImageFailed', { source }, `[Local image failed to load: ${source}]`);
      }
      if (originalSrc) span.title = originalSrc;
      return span;
    }

    function createHydratedImg(doc, entry, objectUrl, cacheKey) {
      const { attrs, label, rawSrc } = entry;
      const img = doc.createElement('img');
      if (attrs.alt !== null) img.setAttribute('alt', attrs.alt);
      if (attrs.title !== null) img.setAttribute('title', attrs.title);
      if (attrs.width !== null) img.setAttribute('width', attrs.width);
      if (attrs.height !== null) img.setAttribute('height', attrs.height);
      img.src = objectUrl;
      img.addEventListener(
        'error',
        () => {
          if (destroyed || entry.node !== img || !mountedEntries.has(entry)) return;
          if (cache.get(cacheKey)?.objectUrl === objectUrl) evict(cacheKey);
          entry.node = makePlaceholder(doc, 'failed', label, rawSrc);
          img.replaceWith(entry.node);
          trackMountedUrl(entry, null);
          releaseIfRetired(objectUrl);
        },
        { once: true }
      );
      return img;
    }

    function loadImage(resolved, reqGen) {
      const cacheKey = getCacheKey(resolved.resolvedPath);
      const targetEpoch = getPathEpoch(cacheKey);
      const cached = cache.get(cacheKey);
      if (cached && cached.gen === reqGen && cached.epoch === targetEpoch) {
        const url = cached.objectUrl;
        pendingHydrationUrls.set(url, (pendingHydrationUrls.get(url) || 0) + 1);
        syncCachePin(cacheKey, url);
        return Promise.resolve(cached);
      }

      const pending = inFlight.get(cacheKey);
      if (pending && pending.gen === reqGen && pending.epoch === targetEpoch) {
        pending.hydrations++;
        return pending.promise;
      }
      if (pending) {
        try {
          pending.abortCtrl?.abort();
        } catch {}
        inFlight.delete(cacheKey);
      }

      const abortCtrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      if (abortCtrl) activeControllers.add(abortCtrl);

      const request = { gen: reqGen, epoch: targetEpoch, abortCtrl, hydrations: 1 };
      request.promise = runWithConcurrency(async () => {
        try {
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== targetEpoch) {
            return { status: 'aborted' };
          }

          const maxBytes = resolved.ext === '.svg' ? MAX_SVG_BYTES : MAX_RASTER_BYTES;
          const params = new URLSearchParams({
            path: resolved.resolvedPath,
            conversationId: conversationId || '',
            maxBytes: String(maxBytes),
          });
          if (reqGen > 0) {
            params.set('workspaceGen', String(reqGen));
          }
          if (targetEpoch > 0) {
            params.set('v', String(targetEpoch));
          }
          const fetchOpts = { method: 'GET' };
          if (abortCtrl) fetchOpts.signal = abortCtrl.signal;

          const resp = await fetcher(`/api/file/raw?${params.toString()}`, fetchOpts);
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== targetEpoch) {
            return { status: 'aborted' };
          }

          if (!resp || !resp.ok) {
            if (resp?.status === 404) return { status: 'not-found' };
            if (resp?.status === 403) return { status: 'outside' };
            return { status: 'failed' };
          }
          if (resp.headers?.get?.('X-File-Truncated') === '1') {
            return { status: 'failed' };
          }

          const rawBlob = await resp.blob();
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== targetEpoch) {
            return { status: 'aborted' };
          }

          const safeBlob = await createSafeImageBlob(rawBlob, resolved.ext, resolved.mime);
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== targetEpoch) {
            return { status: 'aborted' };
          }
          if (!safeBlob) return { status: 'failed' };

          const objectUrl = global.URL.createObjectURL(safeBlob);
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== targetEpoch) {
            try {
              global.URL.revokeObjectURL(objectUrl);
            } catch {}
            return { status: 'aborted' };
          }
          createdObjectUrls.add(objectUrl);
          const okResult = {
            status: 'ok',
            objectUrl,
            gen: reqGen,
            epoch: targetEpoch,
            version: resp.headers?.get?.('X-File-Version') || '',
          };
          // Reserve every waiting consumer before another fetch can run LRU eviction.
          pendingHydrationUrls.set(objectUrl, request.hydrations);
          setCachedOk(cacheKey, okResult);
          return okResult;
        } catch (err) {
          if (
            destroyed ||
            err?.name === 'AbortError' ||
            readGen() !== reqGen ||
            getPathEpoch(cacheKey) !== targetEpoch
          ) {
            return { status: 'aborted' };
          }
          return { status: 'failed' };
        } finally {
          if (abortCtrl) activeControllers.delete(abortCtrl);
          if (inFlight.get(cacheKey) === request) {
            inFlight.delete(cacheKey);
          }
        }
      });

      inFlight.set(cacheKey, request);
      return request.promise;
    }

    function hydrateEntryAsync(entry, resolved, cacheKey, reqGen, containerEl, seq) {
      const expectedEpoch = getPathEpoch(cacheKey);
      loadImage(resolved, reqGen).then((result) => {
        try {
          if (destroyed || readGen() !== reqGen || getPathEpoch(cacheKey) !== expectedEpoch) return;
          if (!mountedEntries.has(entry)) return;
          if (containerEl && containerEl.__wsLocalImgSeq !== seq) return;
          if (!entry.node.isConnected) {
            const prevUrl = entry.objectUrl;
            removeMountedEntry(entry);
            releaseIfRetired(prevUrl);
            return;
          }
          if (containerEl && !containerEl.contains(entry.node)) return;
          entry.wasConnected = true;
          const doc = entry.node.ownerDocument || global.document;
          if (result.status === 'ok') {
            const prevUrl = entry.objectUrl;
            const hydrated = createHydratedImg(doc, entry, result.objectUrl, cacheKey);
            entry.node.replaceWith(hydrated);
            entry.node = hydrated;
            entry.wasConnected = Boolean(hydrated.isConnected);
            trackMountedUrl(entry, result.objectUrl);
            releaseIfRetired(prevUrl);
          } else if (result.status !== 'aborted') {
            const prevUrl = entry.objectUrl;
            const errNode = makePlaceholder(doc, result.status, entry.label, entry.rawSrc);
            entry.node.replaceWith(errNode);
            entry.node = errNode;
            entry.wasConnected = Boolean(errNode.isConnected);
            trackMountedUrl(entry, null);
            releaseIfRetired(prevUrl);
          }
        } finally {
          const url = result.objectUrl;
          if (url) {
            const remaining = (pendingHydrationUrls.get(url) || 0) - 1;
            if (remaining > 0) pendingHydrationUrls.set(url, remaining);
            else pendingHydrationUrls.delete(url);
            syncCachePin(urlToCacheKey.get(url), url);
            releaseIfRetired(url);
          }
        }
      });
    }

    function pruneDisconnected() {
      let pruned = false;
      for (const entry of [...mountedEntries]) {
        if (entry.node?.isConnected) {
          entry.wasConnected = true;
        } else {
          const prevUrl = entry.objectUrl;
          removeMountedEntry(entry);
          if (prevUrl) releaseIfRetired(prevUrl);
          pruned = true;
        }
      }
      if (pruned) sweepRetiredUrls();
    }

    function clearMounted() {
      for (const entry of mountedEntries) trackMountedUrl(entry, null);
      mountedEntries.clear();
      for (const ctrl of activeStatControllers) {
        try {
          ctrl.abort();
        } catch {}
      }
      activeStatControllers.clear();
      const staleRetryKeys = new Set([...pendingRetryKeys.keys()]);
      if (queuedRevalidateOpts) {
        for (const [key, pending] of queuedRevalidateOpts.snapshotInFlight || []) {
          if (getPathEpoch(key) !== pending.epoch) continue;
          const completed = cache.get(key);
          if (inFlight.get(key) === pending || !completed || completed.epoch === pending.epoch) {
            staleRetryKeys.add(key);
          }
        }
        for (const [key, cached] of queuedRevalidateOpts.snapshotCache || []) {
          if (queuedRevalidateOpts.onlyKeys && !queuedRevalidateOpts.onlyKeys.has(key)) continue;
          if (getPathEpoch(key) !== (queuedRevalidateOpts.snapshotEpochs?.get(key) || 0)) continue;
          if (!inFlight.has(key) && cache.get(key) === cached) {
            staleRetryKeys.add(key);
          }
        }
        queuedRevalidateOpts = null;
      }
      for (const { key, epoch, cached } of activeRevalidateKeys) {
        if (getPathEpoch(key) !== epoch) continue;
        if (inFlight.has(key)) continue;
        if (cache.get(key) === cached) staleRetryKeys.add(key);
      }
      activeRevalidateKeys.clear();
      for (const { key, pending } of activePreOverflowInFlight) {
        if (getPathEpoch(key) !== pending.epoch) continue;
        const completed = cache.get(key);
        if (inFlight.get(key) === pending || !completed || completed.epoch === pending.epoch) {
          staleRetryKeys.add(key);
        }
      }
      activePreOverflowInFlight.clear();
      clearRetryState();
      if (staleRetryKeys.size > 0) {
        invalidatePaths([...staleRetryKeys], { exactKeys: true });
      }
      sweepRetiredUrls();
    }

    function processFragment(frag, containerEl, { tokenMap } = {}) {
      if (destroyed || !frag) return;
      const reqGen = syncWorkspaceGen();
      const doc = containerEl?.ownerDocument || frag.ownerDocument || global.document;
      const seq = ((containerEl && containerEl.__wsLocalImgSeq) || 0) + 1;
      if (containerEl) containerEl.__wsLocalImgSeq = seq;

      const removedRetired = [];
      for (const existing of [...mountedEntries]) {
        if (existing.node?.isConnected) {
          existing.wasConnected = true;
        }
        if (
          (containerEl && existing.containerEl === containerEl) ||
          (existing.wasConnected && !existing.node?.isConnected)
        ) {
          if (existing.objectUrl && retiredObjectUrls.has(existing.objectUrl)) {
            removedRetired.push(existing.objectUrl);
          }
          removeMountedEntry(existing);
        }
      }
      if (removedRetired.length > 0) {
        Promise.resolve().then(() => {
          if (!destroyed) {
            for (const u of removedRetired) releaseIfRetired(u);
          }
        });
      }

      for (const img of [...frag.querySelectorAll('img')]) {
        const tokenId = img.getAttribute('data-ws-local-img');
        if (tokenId !== null) img.removeAttribute('data-ws-local-img');
        const rawSrc = (
          tokenId !== null && tokenMap?.has(tokenId) ? tokenMap.get(tokenId) : img.getAttribute('src') || ''
        ).trim();
        const label = img.getAttribute('alt') || rawSrc;
        const cls = classifyImageSrc(rawSrc);

        if (cls.kind === 'inline') {
          if (tokenId !== null) img.setAttribute('src', rawSrc);
          continue;
        }
        if (cls.kind !== 'local') {
          img.replaceWith(makePlaceholder(doc, cls.kind === 'remote' ? 'remote' : 'invalid', label, rawSrc));
          continue;
        }

        const attrs = {
          alt: img.getAttribute('alt'),
          title: img.getAttribute('title'),
          width: img.getAttribute('width'),
          height: img.getAttribute('height'),
        };
        const roots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots() || [] : [];
        const resolved = resolveLocalImagePath(rawSrc, {
          docPath: file?.path || '',
          workspaceRoots: roots,
        });

        if (!resolved.ok) {
          img.replaceWith(
            makePlaceholder(doc, resolved.reason === 'outside' ? 'outside' : 'failed', label, rawSrc)
          );
          continue;
        }

        const cacheKey = getCacheKey(resolved.resolvedPath);
        const entry = { rawSrc, attrs, label, containerEl, seq, wasConnected: Boolean(containerEl?.isConnected) };
        mountedEntries.add(entry);
        const cached = cache.get(cacheKey);
        if (cached?.gen === reqGen && cached.epoch === getPathEpoch(cacheKey)) {
          cache.delete(cacheKey);
          cache.set(cacheKey, cached);
          entry.node = createHydratedImg(doc, entry, cached.objectUrl, cacheKey);
          trackMountedUrl(entry, cached.objectUrl);
          img.replaceWith(entry.node);
          continue;
        }

        entry.objectUrl = null;
        entry.node = makePlaceholder(doc, 'loading', label, rawSrc);
        img.replaceWith(entry.node);
        hydrateEntryAsync(entry, resolved, cacheKey, reqGen, containerEl, seq);
      }
    }

    function onWorkspaceChange() {
      if (destroyed) return;
      const reqGen = syncWorkspaceGen();
      const roots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots() || [] : [];
      for (const entry of [...mountedEntries]) {
        if (!entry.node?.isConnected) {
          removeMountedEntry(entry);
          continue;
        }
        const doc = entry.node.ownerDocument || global.document;
        const resolved = resolveLocalImagePath(entry.rawSrc, {
          docPath: file?.path || '',
          workspaceRoots: roots,
        });
        if (!resolved.ok) {
          const nextNode = makePlaceholder(
            doc,
            resolved.reason === 'outside' ? 'outside' : 'failed',
            entry.label,
            entry.rawSrc
          );
          entry.node.replaceWith(nextNode);
          entry.node = nextNode;
          trackMountedUrl(entry, null);
          continue;
        }
        const cacheKey = getCacheKey(resolved.resolvedPath);
        const targetEpoch = getPathEpoch(cacheKey);
        const cached = cache.get(cacheKey);
        if (cached?.status === 'ok' && cached.gen === reqGen && cached.epoch === targetEpoch) {
          cache.delete(cacheKey);
          cache.set(cacheKey, cached);
          const hydrated = createHydratedImg(doc, entry, cached.objectUrl, cacheKey);
          entry.node.replaceWith(hydrated);
          entry.node = hydrated;
          trackMountedUrl(entry, cached.objectUrl);
          continue;
        }
        const placeholder = makePlaceholder(doc, 'loading', entry.label, entry.rawSrc);
        entry.node.replaceWith(placeholder);
        entry.node = placeholder;
        trackMountedUrl(entry, null);
        hydrateEntryAsync(entry, resolved, cacheKey, reqGen, null, entry.seq);
      }
      sweepRetiredUrls();
    }

    function collectMountedByCacheKey() {
      pruneDisconnected();
      const roots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots() || [] : [];
      const groups = new Map();
      for (const entry of mountedEntries) {
        const resolved = resolveLocalImagePath(entry.rawSrc, {
          docPath: file?.path || '',
          workspaceRoots: roots,
        });
        if (!resolved.ok) continue;
        const cacheKey = getCacheKey(resolved.resolvedPath);
        let group = groups.get(cacheKey);
        if (!group) {
          group = { resolved, entries: [] };
          groups.set(cacheKey, group);
        }
        group.entries.push(entry);
      }
      return groups;
    }

    function isSameOrDescendantKey(candidateKey, changedKey) {
      if (!candidateKey || !changedKey) return false;
      if (changedKey === '/') return candidateKey.startsWith('/');
      const base = changedKey.replace(/\/+$/, '');
      return Boolean(base) && (candidateKey === base || candidateKey.startsWith(`${base}/`));
    }

    function schedulePendingRetries() {
      if (destroyed || retryTimer || pendingRetryKeys.size === 0) return;
      const retryDelayMs = Number(global.WS_STAT_RETRY_MS) > 0 ? Number(global.WS_STAT_RETRY_MS) : 2000;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (destroyed || pendingRetryKeys.size === 0) return;
        const keys = new Set(pendingRetryKeys.keys());
        revalidateMountedImages({ onlyKeys: keys });
      }, retryDelayMs);
    }

    function invalidatePaths(changedPaths = [], { forceAll = false, outKeys = null, exactKeys = false } = {}) {
      if (destroyed) return 0;
      const reqGen = syncWorkspaceGen();
      const groups = collectMountedByCacheKey();
      const allKnownKeys = new Set([...groups.keys(), ...cache.keys(), ...inFlight.keys()]);
      let keys;
      if (forceAll) {
        keys = allKnownKeys;
      } else if (exactKeys) {
        keys = new Set();
        for (const rawChanged of changedPaths) {
          const changedKey = getCacheKey(rawChanged);
          if (allKnownKeys.has(changedKey)) keys.add(changedKey);
        }
      } else {
        keys = new Set();
        for (const rawChanged of changedPaths) {
          const changedKey = getCacheKey(rawChanged);
          for (const candidate of allKnownKeys) {
            if (isSameOrDescendantKey(candidate, changedKey)) keys.add(candidate);
          }
        }
      }
      let count = 0;
      for (const cacheKey of keys) {
        const group = groups.get(cacheKey);
        const pending = inFlight.get(cacheKey);
        if (!group && !pending && !cache.has(cacheKey)) continue;
        count++;
        outKeys?.add(cacheKey);
        pendingRetryKeys.delete(cacheKey);
        pathEpoch.set(cacheKey, getPathEpoch(cacheKey) + 1);
        pending?.abortCtrl?.abort();
        inFlight.delete(cacheKey);
        const evictedUrl = evict(cacheKey);
        if (evictedUrl) releaseIfRetired(evictedUrl);
        if (!group) continue;
        for (const entry of group.entries) {
          hydrateEntryAsync(entry, group.resolved, cacheKey, reqGen, entry.containerEl, entry.seq);
        }
      }
      return count;
    }

    async function revalidateMountedImages(opts = {}) {
      if (destroyed) return 0;
      if (activeRevalidatePromise) {
        const nextSkip = opts.skipKeys instanceof Set ? opts.skipKeys : new Set(opts.skipKeys || []);
        const snapEpochs = new Map(pathEpoch);
        const snapCache = new Map(cache);
        const snapInFlight = opts.invalidateInFlight ? new Map(inFlight) : new Map();
        if (!queuedRevalidateOpts) {
          queuedRevalidateOpts = {
            skipKeys: new Set(nextSkip),
            invalidateInFlight: Boolean(opts.invalidateInFlight),
            onlyKeys: opts.onlyKeys ? new Set(opts.onlyKeys) : null,
            snapshotEpochs: snapEpochs,
            snapshotCache: snapCache,
            snapshotInFlight: snapInFlight,
          };
        } else {
          queuedRevalidateOpts.invalidateInFlight ||= Boolean(opts.invalidateInFlight);
          if (queuedRevalidateOpts.onlyKeys && opts.onlyKeys) {
            for (const k of opts.onlyKeys) queuedRevalidateOpts.onlyKeys.add(k);
          } else {
            queuedRevalidateOpts.onlyKeys = null;
          }
          for (const k of [...queuedRevalidateOpts.skipKeys]) {
            if (!nextSkip.has(k)) queuedRevalidateOpts.skipKeys.delete(k);
          }
          queuedRevalidateOpts.snapshotEpochs = snapEpochs;
          queuedRevalidateOpts.snapshotCache = snapCache;
          if (opts.invalidateInFlight) {
            for (const [k, p] of snapInFlight) queuedRevalidateOpts.snapshotInFlight.set(k, p);
          }
        }
        while (activeRevalidatePromise) {
          await activeRevalidatePromise;
        }
        return 0;
      }
      let nextOpts = opts;
      const runPromise = (async () => {
        let total = 0;
        try {
          while (nextOpts && !destroyed) {
            const cur = nextOpts;
            nextOpts = null;
            total += await runRevalidateBatch(cur);
            if (!destroyed && queuedRevalidateOpts) {
              nextOpts = queuedRevalidateOpts;
              queuedRevalidateOpts = null;
            }
          }
          return total;
        } finally {
          if (activeRevalidatePromise === runPromise) activeRevalidatePromise = null;
        }
      })();
      activeRevalidatePromise = runPromise;
      return await runPromise;
    }

    function waitForPromiseOrTimeout(promise, ms, signal) {
      return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', finish);
          resolve();
        };
        signal?.addEventListener('abort', finish, { once: true });
        timer = setTimeout(finish, Math.max(1, ms));
        Promise.resolve(promise).then(finish, finish);
      });
    }

    async function runRevalidateBatch({
      skipKeys = new Set(),
      invalidateInFlight = false,
      onlyKeys = null,
      snapshotEpochs = null,
      snapshotCache = null,
      snapshotInFlight = null,
    } = {}) {
      if (destroyed) return 0;
      const reqGen = syncWorkspaceGen();
      const groups = collectMountedByCacheKey();
      let count = 0;
      if (!onlyKeys) {
        // Unmounted images cannot be checked via a group. Drop them now so
        // switching back from source/edit cannot resurrect an old response.
        const hidden = new Set([...cache.keys(), ...inFlight.keys()]);
        for (const key of groups.keys()) hidden.delete(key);
        if (snapshotEpochs || snapshotCache || (invalidateInFlight && snapshotInFlight)) {
          for (const key of [...hidden]) {
            if (snapshotEpochs && getPathEpoch(key) > (snapshotEpochs.get(key) || 0)) {
              hidden.delete(key);
              continue;
            }
            if (snapshotCache && cache.has(key) && cache.get(key) !== snapshotCache.get(key)) {
              hidden.delete(key);
              continue;
            }
            if (invalidateInFlight && snapshotInFlight && inFlight.has(key) && inFlight.get(key) !== snapshotInFlight.get(key)) {
              hidden.delete(key);
            }
          }
        }
        if (hidden.size) count = invalidatePaths([...hidden], { exactKeys: true });
      }

      // Sweep any retry keys whose images were removed from the document so timers never spin.
      const unmountedRetryKeys = [];
      for (const retryKey of [...pendingRetryKeys.keys()]) {
        if (!groups.has(retryKey)) {
          pendingRetryKeys.delete(retryKey);
          if (cache.has(retryKey) || inFlight.has(retryKey)) unmountedRetryKeys.push(retryKey);
        }
      }
      if (unmountedRetryKeys.length) count += invalidatePaths(unmountedRetryKeys, { exactKeys: true });

      // Snapshot eligible retry attempts and pre-existing in-flight requests
      // BEFORE any async stat call so newer manual refreshes are never caught.
      const prevAttempts = new Map();
      const preOverflowInFlight = new Map();
      const batchRevalidate = [];
      const batchPreOverflow = [];
      for (const key of groups.keys()) {
        if ((onlyKeys && !onlyKeys.has(key)) || skipKeys.has(key)) continue;
        const expectedEpoch = snapshotEpochs ? (snapshotEpochs.get(key) || 0) : getPathEpoch(key);
        if (getPathEpoch(key) !== expectedEpoch) continue;
        const expectedCached = snapshotCache ? snapshotCache.get(key) : cache.get(key);
        if (pendingRetryKeys.has(key)) {
          prevAttempts.set(key, pendingRetryKeys.get(key));
          pendingRetryKeys.delete(key);
        }
        const capturedPending = snapshotInFlight ? snapshotInFlight.get(key) : inFlight.get(key);
        if (capturedPending && invalidateInFlight && getPathEpoch(key) === capturedPending.epoch) {
          preOverflowInFlight.set(key, capturedPending);
          const rec = { key, pending: capturedPending };
          batchPreOverflow.push(rec);
          activePreOverflowInFlight.add(rec);
        } else if (!inFlight.has(key) && cache.get(key) === expectedCached) {
          const rec = { key, epoch: expectedEpoch, cached: expectedCached };
          batchRevalidate.push(rec);
          activeRevalidateKeys.add(rec);
        }
      }

      const stale = new Map();
      const batchCtrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      if (batchCtrl) {
        activeControllers.add(batchCtrl);
        activeStatControllers.add(batchCtrl);
      }
      const statTimeoutMs = Number(global.WS_STAT_TIMEOUT_MS) > 0 ? Number(global.WS_STAT_TIMEOUT_MS) : 5000;
      const batchDeadline = Date.now() + statTimeoutMs;
      const statEntries = [];
      for (const [key, group] of groups) {
        if ((onlyKeys && !onlyKeys.has(key)) || skipKeys.has(key)) continue;
        const expectedEpoch = snapshotEpochs ? (snapshotEpochs.get(key) || 0) : getPathEpoch(key);
        if (getPathEpoch(key) !== expectedEpoch) continue;
        if (preOverflowInFlight.has(key) || inFlight.has(key)) continue;
        const expectedCached = snapshotCache ? snapshotCache.get(key) : cache.get(key);
        if (cache.get(key) !== expectedCached) continue;
        statEntries.push([key, group, expectedEpoch, expectedCached]);
      }
      let nextStatIdx = 0;
      const workerCount = Math.min(MAX_CONCURRENT_FETCHES, statEntries.length);
      const timedOutEntries = [];
      try {
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (nextStatIdx < statEntries.length) {
            if (destroyed || readGen() !== reqGen || batchCtrl?.signal?.aborted) break;
            const [key, group, expectedEpoch, expectedCached] = statEntries[nextStatIdx++];
            if (getPathEpoch(key) !== expectedEpoch || inFlight.has(key)) continue;
            const cached = cache.get(key);
            if (cached !== expectedCached) continue;
            const path = group.resolved.resolvedPath;
            if (cached) {
              let timedOut = false;
              let data = null;
              while (unsettledStatsByKey.has(key) || unsettledStats.size >= MAX_CONCURRENT_FETCHES) {
                if (destroyed || readGen() !== reqGen || batchCtrl?.signal?.aborted) break;
                const remainingWait = batchDeadline - Date.now();
                if (remainingWait <= 0) {
                  timedOut = true;
                  break;
                }
                const blocker = unsettledStatsByKey.has(key)
                  ? unsettledStatsByKey.get(key)
                  : Promise.race([...unsettledStats]);
                await waitForPromiseOrTimeout(blocker, remainingWait, batchCtrl?.signal);
              }
              if (destroyed || readGen() !== reqGen || batchCtrl?.signal?.aborted) break;
              if (getPathEpoch(key) !== expectedEpoch || cache.get(key) !== cached || inFlight.has(key)) continue;
              if (!timedOut) {
                const remaining = batchDeadline - Date.now();
                if (remaining <= 0) {
                  timedOut = true;
                } else {
                  const params = new URLSearchParams({ path, conversationId: conversationId || '' });
                  if (reqGen > 0) params.set('workspaceGen', String(reqGen));
                  const statCtrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
                  const onBatchAbort = () => {
                    try { statCtrl?.abort(); } catch {}
                  };
                  batchCtrl?.signal?.addEventListener('abort', onBatchAbort, { once: true });
                  let timer = null;
                  let settledMarker = null;
                  try {
                    const fetchOpts = { method: 'GET' };
                    if (statCtrl) fetchOpts.signal = statCtrl.signal;
                    const reqPromise = Promise.resolve()
                      .then(() => fetcher('/api/file/stat?' + params, fetchOpts))
                      .then((resp) => (resp?.ok ? resp.json() : null))
                      .catch(() => null);
                    settledMarker = reqPromise.then(() => {}, () => {}).finally(() => {
                      unsettledStats.delete(settledMarker);
                      if (unsettledStatsByKey.get(key) === settledMarker) unsettledStatsByKey.delete(key);
                    });
                    unsettledStats.add(settledMarker);
                    unsettledStatsByKey.set(key, settledMarker);
                    const timeoutPromise = new Promise((resolve) => {
                      timer = setTimeout(() => {
                        timedOut = true;
                        try { statCtrl?.abort(); } catch {}
                        resolve(null);
                      }, remaining);
                    });
                    data = await Promise.race([reqPromise, timeoutPromise]);
                  } finally {
                    if (timer) clearTimeout(timer);
                    batchCtrl?.signal?.removeEventListener('abort', onBatchAbort);
                  }
                }
              }
              if (destroyed || readGen() !== reqGen || batchCtrl?.signal?.aborted) break;
              if (timedOut) {
                if (getPathEpoch(key) !== expectedEpoch || cache.get(key) !== cached || inFlight.has(key)) continue;
                timedOutEntries.push({ key, cached, expectedEpoch });
                continue;
              }
              if (getPathEpoch(key) !== expectedEpoch || cache.get(key) !== cached || inFlight.has(key)) continue;
              const nextVer = String(data?.version || '');
              if (data?.exists && data.isFile !== false && nextVer && nextVer === cached.version) continue;
            }
            stale.set(key, { cached, expectedEpoch });
          }
        }));
      } finally {
        if (batchCtrl) {
          activeControllers.delete(batchCtrl);
          activeStatControllers.delete(batchCtrl);
        }
        for (const rec of batchRevalidate) {
          activeRevalidateKeys.delete(rec);
        }
        for (const rec of batchPreOverflow) {
          activePreOverflowInFlight.delete(rec);
        }
      }
      if (destroyed || readGen() !== reqGen || batchCtrl?.signal?.aborted) return count;
      if (timedOutEntries.length > 0) {
        const mountedAfter = collectMountedByCacheKey();
        for (const { key, cached, expectedEpoch } of timedOutEntries) {
          if (getPathEpoch(key) !== expectedEpoch || cache.get(key) !== cached || inFlight.has(key)) continue;
          const nextAttempt = (prevAttempts.get(key) || 0) + 1;
          if (nextAttempt <= 3 && mountedAfter.has(key)) {
            pendingRetryKeys.set(key, nextAttempt);
          } else {
            stale.set(key, { cached, expectedEpoch });
          }
        }
      }
      // A manual refresh can supersede a stat while other paths are checked.
      const paths = [];
      for (const [key, { cached, expectedEpoch }] of stale) {
        if (getPathEpoch(key) === expectedEpoch && cache.get(key) === cached && !inFlight.has(key)) {
          paths.push(key);
        }
      }
      for (const [key, pending] of preOverflowInFlight) {
        if (getPathEpoch(key) !== pending.epoch) continue;
        if (inFlight.get(key) === pending) {
          paths.push(key);
        } else {
          const completed = cache.get(key);
          if (!completed || completed.epoch === pending.epoch) paths.push(key);
        }
      }
      const result = count + (paths.length ? invalidatePaths(paths, { exactKeys: true }) : 0);
      schedulePendingRetries();
      return result;
    }

    async function onWorkspaceFilesChanged({ changedPaths = [], overflow = false, degraded = false } = {}) {
      if (destroyed) return 0;
      const paths = Array.isArray(changedPaths) ? changedPaths : [];
      const invalidatedKeys = new Set();
      const count = paths.length ? invalidatePaths(paths, { outKeys: invalidatedKeys }) : 0;
      if (!overflow && !degraded) return count;
      return count + await revalidateMountedImages({ skipKeys: invalidatedKeys, invalidateInFlight: Boolean(overflow) });
    }

    function getReferencedRoots() {
      if (destroyed) return [];
      const roots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots() || [] : [];
      if (roots.length === 0) return [];
      const groups = collectMountedByCacheKey();
      if (groups.size === 0) return [];
      const rootPairs = roots.map((r) => ({ raw: r, key: getCacheKey(r).replace(/\/+$/, '') }));
      const referenced = new Set();
      for (const cacheKey of groups.keys()) {
        for (const rp of rootPairs) {
          if (cacheKey === rp.key || cacheKey.startsWith(rp.key + '/')) {
            referenced.add(rp.raw);
          }
        }
      }
      return [...referenced];
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      mountedEntries.clear();
      mountedUrlCounts.clear();
      unpinnedCacheKeys.clear();
      urlToCacheKey.clear();
      unsettledStats.clear();
      unsettledStatsByKey.clear();
      invalidateState();
    }

    return {
      processFragment,
      pruneDisconnected,
      clearMounted,
      invalidatePaths,
      revalidateMountedImages,
      onWorkspaceFilesChanged,
      getReferencedRoots,
      onWorkspaceChange,
      destroy,
    };
  }

  global.WSMarkdownLocalImages = {
    classifyImageSrc,
    resolveLocalImagePath,
    sanitizeSvgText,
    createSafeImageBlob,
    createController,
  };
})(typeof window !== 'undefined' ? window : globalThis);
