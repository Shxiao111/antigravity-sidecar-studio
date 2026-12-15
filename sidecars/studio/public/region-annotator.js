(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => {
    const val = global.WSI18n?.t(key, params);
    return val && val !== key ? val : fallback;
  };

  const DEFAULT_COLORS = ['#e11d48', '#2563eb', '#d97706', '#059669', '#7c3aed'];
  const DRAG_EDIT_THRESHOLD_PX = 4;

  function createOverlayController({
    filePath,
    stageEl,
    getAnnotationsForSlide,
    getHitSummary,
    onStageNew,
    onUpdateExisting,
    onDeleteExisting,
    onSendSingle,
    onCaptureBaseCanvas = null,
    onModeChange = null,
  }) {
    const geom = global.WSRegionGeometry;
    const somColors = global.WSRegionSom?.SOM_COLORS || DEFAULT_COLORS;
    const escapeHtml = global.WSShared?.escapeHtml || ((s) => String(s ?? ''));
    let active = false;
    let destroyed = false;

    const surfaces = new Map();
    let activePopover = null;
    let activeDrag = null;
    let pendingHighlight = null;
    let highlightTimer = null;

    function pruneDisconnectedSurfaces() {
      for (const [surfaceEl, entry] of Array.from(surfaces.entries())) {
        if (!surfaceEl.isConnected) {
          entry.abort.abort();
          surfaces.delete(surfaceEl);
        }
      }
    }

    function clearBrowserSelection() {
      try {
        global.getSelection?.()?.removeAllRanges?.();
      } catch {}
      const quoteFab = document.getElementById('quoteFab');
      if (quoteFab && !quoteFab.classList.contains('is-hidden')) {
        quoteFab.classList.add('is-hidden');
      }
    }

    function closePopover() {
      if (!activePopover) return;
      if (activePopover.draftEl) activePopover.draftEl.remove();
      activePopover.el.remove();
      activePopover = null;
    }

    function cancelActiveDrag() {
      if (!activeDrag) return;
      if (activeDrag.draftEl) activeDrag.draftEl.remove();
      if (activeDrag.kind === 'move' && activeDrag.boxEl && activeDrag.origRegion) {
        applyBoxStyle(activeDrag.boxEl, activeDrag.origRegion);
        activeDrag.boxEl.classList.remove('is-dragging');
      }
      activeDrag = null;
    }

    function openPopover({ surfaceEntry, mode, item = null, slideIndex, region, draftEl = null }) {
      closePopover();
      const norm = geom.normalizeRect(region);
      const isPoint = Boolean(region?.isPoint) || geom.isPointRegion(norm);
      const cleanRegion = { ...norm, isPoint };
      const summary = typeof getHitSummary === 'function' ? getHitSummary(slideIndex, cleanRegion) : { hits: [] };
      const popObj = global.WSRegionPopover.createPopover({
        surfaceEntry,
        mode,
        item,
        slideIndex,
        region: cleanRegion,
        hits: summary?.hits || [],
        onClose: closePopover,
        onDelete: () => {
          if (item?.id) onDeleteExisting?.({ id: item.id, slideIndex });
          closePopover();
          sync();
        },
        onSubmit: (comment, submittedRegion) => {
          onCaptureBaseCanvas?.(slideIndex, surfaceEntry.surfaceEl, surfaceEntry.canvasEl);
          if (mode === 'edit' && item?.id) {
            onUpdateExisting?.({ id: item.id, slideIndex, region: submittedRegion, comment });
          } else {
            onStageNew?.({ slideIndex, region: submittedRegion, comment });
          }
          closePopover();
          sync();
        },
        onSendNow: async (comment, submittedRegion) => {
          onCaptureBaseCanvas?.(slideIndex, surfaceEntry.surfaceEl, surfaceEntry.canvasEl);
          const ok = await onSendSingle?.({
            id: mode === 'edit' ? item?.id : null,
            slideIndex,
            region: submittedRegion,
            comment,
          });
          if (ok !== false) {
            closePopover();
            sync();
          }
          return ok;
        },
      });
      activePopover = { el: popObj.el, surfaceEntry, mode, itemId: item?.id || null, slideIndex, region: popObj.region, draftEl };
    }

    function applyBoxStyle(el, region) {
      const norm = geom.normalizeRect(region);
      const isPoint = Boolean(region?.isPoint) || geom.isPointRegion(norm);
      el.classList.toggle('ws-region-point', isPoint);
      el.style.left = `${(norm.x * 100).toFixed(4)}%`;
      el.style.top = `${(norm.y * 100).toFixed(4)}%`;
      el.style.width = isPoint ? '' : `${(norm.w * 100).toFixed(4)}%`;
      el.style.height = isPoint ? '' : `${(norm.h * 100).toFixed(4)}%`;
    }

    function renderSurfaceBoxes(entry) {
      const { overlayEl, slideIndex } = entry;
      overlayEl.classList.toggle('is-active', active);

      const keepDraft = activePopover?.draftEl && overlayEl.contains(activePopover.draftEl)
        ? activePopover.draftEl
        : null;
      overlayEl.replaceChildren();
      if (keepDraft) overlayEl.appendChild(keepDraft);

      const items = typeof getAnnotationsForSlide === 'function' ? getAnnotationsForSlide(slideIndex) || [] : [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item?.region) continue;
        const num = item.number ?? i + 1;
        const color = somColors[(Math.max(1, num) - 1) % somColors.length];
        const box = document.createElement('div');
        box.className = 'ws-region-box';
        box.dataset.annotationId = String(item.id || '');
        box.dataset.slideIndex = String(slideIndex);
        box.style.setProperty('--ws-region-color', color);
        applyBoxStyle(box, item.region);

        const badge = document.createElement('span');
        badge.className = 'ws-region-badge';
        badge.textContent = `#${num}`;
        box.appendChild(badge);
        box.title = item.comment ? `#${num}: ${item.comment}` : `#${num}`;

        box.addEventListener('pointerdown', (e) => {
          if (!active || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          closePopover();

          const overlayRect = overlayEl.getBoundingClientRect();
          if (!(overlayRect.width > 0 && overlayRect.height > 0)) return;
          try {
            box.setPointerCapture?.(e.pointerId);
          } catch {}

          const baseRegion = {
            ...geom.normalizeRect(item.region),
            isPoint: Boolean(item.region?.isPoint) || geom.isPointRegion(item.region),
          };
          activeDrag = {
            kind: 'move',
            pointerId: e.pointerId,
            boxEl: box,
            entry,
            item,
            startClientX: e.clientX,
            startClientY: e.clientY,
            overlayRect,
            origRegion: baseRegion,
            nextRegion: baseRegion,
            moved: false,
          };
          box.classList.add('is-dragging');
        });

        box.addEventListener('pointermove', (e) => {
          if (!activeDrag || activeDrag.kind !== 'move' || activeDrag.boxEl !== box || activeDrag.pointerId !== e.pointerId) return;
          const dxPx = e.clientX - activeDrag.startClientX;
          const dyPx = e.clientY - activeDrag.startClientY;
          if (!activeDrag.moved && Math.hypot(dxPx, dyPx) >= DRAG_EDIT_THRESHOLD_PX) {
            activeDrag.moved = true;
          }
          if (!activeDrag.moved) return;
          activeDrag.nextRegion = geom.moveNormalizedRect(
            activeDrag.origRegion,
            dxPx / activeDrag.overlayRect.width,
            dyPx / activeDrag.overlayRect.height
          );
          applyBoxStyle(box, activeDrag.nextRegion);
        });

        const finishMove = (e, cancelled) => {
          if (!activeDrag || activeDrag.kind !== 'move' || activeDrag.boxEl !== box || activeDrag.pointerId !== e.pointerId) return;
          const drag = activeDrag;
          activeDrag = null;
          box.classList.remove('is-dragging');
          try {
            if (box.hasPointerCapture?.(e.pointerId)) box.releasePointerCapture(e.pointerId);
          } catch {}

          if (cancelled) {
            applyBoxStyle(box, drag.origRegion);
            return;
          }
          if (drag.moved) {
            onCaptureBaseCanvas?.(slideIndex, entry.surfaceEl, entry.canvasEl);
            onUpdateExisting?.({
              id: drag.item.id,
              slideIndex,
              region: drag.nextRegion,
              comment: drag.item.comment || '',
            });
            sync();
          } else {
            openPopover({ surfaceEntry: entry, mode: 'edit', item: drag.item, slideIndex, region: drag.origRegion });
          }
        };

        box.addEventListener('pointerup', (e) => finishMove(e, false));
        box.addEventListener('pointercancel', (e) => finishMove(e, true));
        overlayEl.appendChild(box);
      }

      if (pendingHighlight && pendingHighlight.slideIndex === slideIndex) {
        const targetId = pendingHighlight.id;
        pendingHighlight = null;
        triggerHighlightOnOverlay(overlayEl, targetId);
      }
    }

    function triggerHighlightOnOverlay(overlayEl, annotationId) {
      if (!overlayEl || !annotationId) return false;
      const selector = `.ws-region-box[data-annotation-id="${String(annotationId).replace(/["\\]/g, '\\$&')}"]`;
      const box = overlayEl.querySelector(selector);
      if (!box) return false;
      if (highlightTimer) clearTimeout(highlightTimer);
      for (const prev of document.querySelectorAll('.ws-region-box.is-highlighted')) {
        prev.classList.remove('is-highlighted');
      }
      box.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'smooth' });
      void box.offsetWidth;
      box.classList.add('is-highlighted');
      highlightTimer = setTimeout(() => {
        box.classList.remove('is-highlighted');
        highlightTimer = null;
      }, 2200);
      return true;
    }

    function mountSurface(surfaceEl, { slideIndex, canvasEl = null } = {}) {
      if (destroyed || !surfaceEl || !Number.isInteger(slideIndex) || slideIndex < 0) return;
      pruneDisconnectedSurfaces();

      const existing = surfaces.get(surfaceEl);
      if (existing) {
        existing.slideIndex = slideIndex;
        existing.canvasEl = canvasEl || existing.canvasEl;
        existing.overlayEl.dataset.slideIndex = String(slideIndex);
        if (!surfaceEl.contains(existing.overlayEl)) surfaceEl.appendChild(existing.overlayEl);
        renderSurfaceBoxes(existing);
        return existing.overlayEl;
      }

      const overlayEl = document.createElement('div');
      overlayEl.className = `ws-region-overlay ${active ? 'is-active' : ''}`;
      overlayEl.dataset.slideIndex = String(slideIndex);
      surfaceEl.appendChild(overlayEl);

      const abort = new AbortController();
      const entry = { surfaceEl, overlayEl, slideIndex, canvasEl, abort };
      surfaces.set(surfaceEl, entry);

      overlayEl.addEventListener(
        'pointerdown',
        (e) => {
          if (!active || e.button !== 0 || e.target !== overlayEl) return;
          e.preventDefault();
          clearBrowserSelection();
          closePopover();

          const rect = overlayEl.getBoundingClientRect();
          if (!(rect.width > 0 && rect.height > 0)) return;
          try {
            overlayEl.setPointerCapture?.(e.pointerId);
          } catch {}

          const startX = e.clientX - rect.left;
          const startY = e.clientY - rect.top;
          const draftEl = document.createElement('div');
          draftEl.className = 'ws-region-draft';
          overlayEl.appendChild(draftEl);

          activeDrag = {
            kind: 'create',
            pointerId: e.pointerId,
            entry,
            rect,
            start: { x: startX, y: startY },
            current: { x: startX, y: startY },
            draftEl,
          };
        },
        { signal: abort.signal }
      );

      overlayEl.addEventListener(
        'pointermove',
        (e) => {
          if (!activeDrag || activeDrag.kind !== 'create' || activeDrag.entry !== entry || activeDrag.pointerId !== e.pointerId) return;
          activeDrag.current = { x: e.clientX - activeDrag.rect.left, y: e.clientY - activeDrag.rect.top };
          const region = geom.rectFromPoints(activeDrag.start, activeDrag.current, activeDrag.rect.width, activeDrag.rect.height);
          applyBoxStyle(activeDrag.draftEl, region);
        },
        { signal: abort.signal }
      );

      const finishCreate = (e, cancelled) => {
        if (!activeDrag || activeDrag.kind !== 'create' || activeDrag.entry !== entry || activeDrag.pointerId !== e.pointerId) return;
        const drag = activeDrag;
        activeDrag = null;
        try {
          if (overlayEl.hasPointerCapture?.(e.pointerId)) overlayEl.releasePointerCapture(e.pointerId);
        } catch {}

        if (cancelled) {
          drag.draftEl.remove();
          return;
        }

        const region = geom.rectFromPoints(
          drag.start,
          { x: e.clientX - drag.rect.left, y: e.clientY - drag.rect.top },
          drag.rect.width,
          drag.rect.height
        );
        applyBoxStyle(drag.draftEl, region);
        onCaptureBaseCanvas?.(entry.slideIndex, entry.surfaceEl, entry.canvasEl);
        openPopover({ surfaceEntry: entry, mode: 'new', slideIndex: entry.slideIndex, region, draftEl: drag.draftEl });
      };

      overlayEl.addEventListener('pointerup', (e) => finishCreate(e, false), { signal: abort.signal });
      overlayEl.addEventListener('pointercancel', (e) => finishCreate(e, true), { signal: abort.signal });

      renderSurfaceBoxes(entry);
      return overlayEl;
    }

    function sync() {
      if (destroyed) return;
      pruneDisconnectedSurfaces();
      for (const entry of surfaces.values()) renderSurfaceBoxes(entry);
    }

    function setActive(nextActive) {
      const flag = Boolean(nextActive);
      if (active === flag) {
        stageEl?.classList.toggle('ws-region-annotating', active);
        return;
      }
      active = flag;
      stageEl?.classList.toggle('ws-region-annotating', active);
      if (active) clearBrowserSelection();
      else {
        cancelActiveDrag();
        closePopover();
      }
      pruneDisconnectedSurfaces();
      for (const entry of surfaces.values()) entry.overlayEl.classList.toggle('is-active', active);
      onModeChange?.(active);
    }

    function highlightAnnotation(annotationId, slideIndex) {
      if (!annotationId) return;
      pruneDisconnectedSurfaces();
      for (const entry of surfaces.values()) {
        if (entry.slideIndex === slideIndex && triggerHighlightOnOverlay(entry.overlayEl, annotationId)) return;
      }
      pendingHighlight = { id: annotationId, slideIndex };
    }

    const onKeyDown = (e) => {
      if (destroyed || e.key !== 'Escape') return;
      if (activeDrag) {
        e.preventDefault();
        cancelActiveDrag();
        return;
      }
      if (activePopover) {
        e.preventDefault();
        closePopover();
        return;
      }
      if (active) {
        e.preventDefault();
        setActive(false);
      }
    };
    global.addEventListener('keydown', onKeyDown);

    const onDocPointerDown = (e) => {
      if (!activePopover) return;
      if (activePopover.el.contains(e.target) || e.target?.closest?.('.ws-region-overlay')) return;
      closePopover();
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (highlightTimer) {
        clearTimeout(highlightTimer);
        highlightTimer = null;
      }
      cancelActiveDrag();
      closePopover();
      stageEl?.classList.remove('ws-region-annotating');
      global.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      for (const entry of surfaces.values()) {
        entry.abort.abort();
        entry.overlayEl.remove();
      }
      surfaces.clear();
    }

    return {
      filePath,
      mountSurface,
      setActive,
      isActive: () => active,
      sync,
      closePopover,
      highlightAnnotation,
      destroy,
    };
  }

  const som = global.WSRegionSom || {};
  global.WSRegionAnnotator = {
    ...som,
    createOverlayController,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
