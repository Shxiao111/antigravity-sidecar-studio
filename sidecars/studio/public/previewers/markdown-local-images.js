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
    const cache = new Map();
    const inFlight = new Map();
    const fetchQueue = [];
    const mountedEntries = new Set();
    let activeFetchCount = 0;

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
      for (const url of [...createdObjectUrls]) {
        releaseObjectUrl(url);
      }
      cache.clear();
      inFlight.clear();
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
      return isWindowsPath(resolvedPath) ? resolvedPath.toLowerCase() : resolvedPath;
    }

    function isUrlMounted(url) {
      if (!url) return false;
      for (const entry of mountedEntries) {
        if (!entry.node?.isConnected) {
          mountedEntries.delete(entry);
          continue;
        }
        if (entry.node.tagName === 'IMG' && entry.node.src === url) return true;
      }
      return false;
    }

    function setCachedOk(cacheKey, entry) {
      if (cache.has(cacheKey)) cache.delete(cacheKey);
      cache.set(cacheKey, entry);
      if (cache.size <= MAX_CACHED_IMAGES) return;
      for (const key of cache.keys()) {
        if (cache.size <= MAX_CACHED_IMAGES) break;
        if (key === cacheKey) continue;
        const candidate = cache.get(key);
        if (candidate?.objectUrl && isUrlMounted(candidate.objectUrl)) continue;
        cache.delete(key);
        if (candidate?.objectUrl) releaseObjectUrl(candidate.objectUrl);
      }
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

    function createHydratedImg(doc, attrs, objectUrl, cacheKey, label, originalSrc) {
      const img = doc.createElement('img');
      if (attrs.alt !== null) img.setAttribute('alt', attrs.alt);
      if (attrs.title !== null) img.setAttribute('title', attrs.title);
      if (attrs.width !== null) img.setAttribute('width', attrs.width);
      if (attrs.height !== null) img.setAttribute('height', attrs.height);
      img.src = objectUrl;
      img.addEventListener(
        'error',
        () => {
          if (cache.get(cacheKey)?.objectUrl === objectUrl) {
            cache.delete(cacheKey);
            releaseObjectUrl(objectUrl);
          }
          if (img.parentNode) {
            img.replaceWith(makePlaceholder(doc, 'failed', label, originalSrc));
          }
        },
        { once: true }
      );
      return img;
    }

    function loadImage(resolved, reqGen) {
      const cacheKey = getCacheKey(resolved.resolvedPath);
      const cached = cache.get(cacheKey);
      if (cached && cached.gen === reqGen) return Promise.resolve(cached);

      const pending = inFlight.get(cacheKey);
      if (pending && pending.gen === reqGen) return pending.promise;

      const abortCtrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      if (abortCtrl) activeControllers.add(abortCtrl);

      const promise = runWithConcurrency(async () => {
        try {
          if (destroyed || readGen() !== reqGen) return { status: 'aborted' };

          const maxBytes = resolved.ext === '.svg' ? MAX_SVG_BYTES : MAX_RASTER_BYTES;
          const params = new URLSearchParams({
            path: resolved.resolvedPath,
            conversationId: conversationId || '',
            maxBytes: String(maxBytes),
          });
          if (reqGen > 0) {
            params.set('workspaceGen', String(reqGen));
          }
          const fetchOpts = { method: 'GET' };
          if (abortCtrl) fetchOpts.signal = abortCtrl.signal;

          const resp = await fetcher(`/api/file/raw?${params.toString()}`, fetchOpts);
          if (destroyed || readGen() !== reqGen) return { status: 'aborted' };

          if (!resp || !resp.ok) {
            if (resp?.status === 404) return { status: 'not-found' };
            if (resp?.status === 403) return { status: 'outside' };
            return { status: 'failed' };
          }
          if (resp.headers?.get?.('X-File-Truncated') === '1') {
            return { status: 'failed' };
          }

          const rawBlob = await resp.blob();
          if (destroyed || readGen() !== reqGen) return { status: 'aborted' };

          const safeBlob = await createSafeImageBlob(rawBlob, resolved.ext, resolved.mime);
          if (destroyed || readGen() !== reqGen) return { status: 'aborted' };
          if (!safeBlob) return { status: 'failed' };

          const objectUrl = global.URL.createObjectURL(safeBlob);
          createdObjectUrls.add(objectUrl);
          const okResult = { status: 'ok', objectUrl, gen: reqGen };
          setCachedOk(cacheKey, okResult);
          return okResult;
        } catch (err) {
          if (destroyed || err?.name === 'AbortError' || readGen() !== reqGen) {
            return { status: 'aborted' };
          }
          return { status: 'failed' };
        } finally {
          if (abortCtrl) activeControllers.delete(abortCtrl);
          const entry = inFlight.get(cacheKey);
          if (entry && entry.promise === promise) {
            inFlight.delete(cacheKey);
          }
        }
      });

      inFlight.set(cacheKey, { gen: reqGen, promise });
      return promise;
    }

    function hydrateEntryAsync(entry, resolved, cacheKey, reqGen, containerEl, seq) {
      loadImage(resolved, reqGen).then((result) => {
        if (destroyed || readGen() !== reqGen) return;
        if (containerEl && containerEl.__wsLocalImgSeq !== seq) return;
        if (!entry.node.isConnected) {
          mountedEntries.delete(entry);
          return;
        }
        if (containerEl && !containerEl.contains(entry.node)) return;
        const doc = entry.node.ownerDocument || global.document;
        if (result.status === 'ok') {
          const hydrated = createHydratedImg(
            doc,
            entry.attrs,
            result.objectUrl,
            cacheKey,
            entry.label,
            entry.rawSrc
          );
          entry.node.replaceWith(hydrated);
          entry.node = hydrated;
        } else if (result.status !== 'aborted') {
          const errNode = makePlaceholder(doc, result.status, entry.label, entry.rawSrc);
          entry.node.replaceWith(errNode);
          entry.node = errNode;
        }
      });
    }

    function processFragment(frag, containerEl, { tokenMap } = {}) {
      if (destroyed || !frag) return;
      const reqGen = syncWorkspaceGen();
      const doc = containerEl?.ownerDocument || frag.ownerDocument || global.document;
      const seq = ((containerEl && containerEl.__wsLocalImgSeq) || 0) + 1;
      if (containerEl) containerEl.__wsLocalImgSeq = seq;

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
        const cached = cache.get(cacheKey);
        if (cached?.status === 'ok' && cached.gen === reqGen) {
          cache.delete(cacheKey);
          cache.set(cacheKey, cached);
          const hydrated = createHydratedImg(doc, attrs, cached.objectUrl, cacheKey, label, rawSrc);
          img.replaceWith(hydrated);
          mountedEntries.add({ node: hydrated, rawSrc, attrs, label, containerEl, seq });
          continue;
        }

        const placeholder = makePlaceholder(doc, 'loading', label, rawSrc);
        img.replaceWith(placeholder);
        const entry = { node: placeholder, rawSrc, attrs, label, containerEl, seq };
        mountedEntries.add(entry);
        hydrateEntryAsync(entry, resolved, cacheKey, reqGen, containerEl, seq);
      }
    }

    function onWorkspaceChange() {
      if (destroyed) return;
      const reqGen = syncWorkspaceGen();
      const roots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots() || [] : [];
      for (const entry of [...mountedEntries]) {
        if (!entry.node?.isConnected) {
          mountedEntries.delete(entry);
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
          continue;
        }
        const cacheKey = getCacheKey(resolved.resolvedPath);
        const cached = cache.get(cacheKey);
        if (cached?.status === 'ok' && cached.gen === reqGen) {
          cache.delete(cacheKey);
          cache.set(cacheKey, cached);
          const hydrated = createHydratedImg(doc, entry.attrs, cached.objectUrl, cacheKey, entry.label, entry.rawSrc);
          entry.node.replaceWith(hydrated);
          entry.node = hydrated;
          continue;
        }
        const placeholder = makePlaceholder(doc, 'loading', entry.label, entry.rawSrc);
        entry.node.replaceWith(placeholder);
        entry.node = placeholder;
        hydrateEntryAsync(entry, resolved, cacheKey, reqGen, null, entry.seq);
      }
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      mountedEntries.clear();
      invalidateState();
    }

    return {
      processFragment,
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
