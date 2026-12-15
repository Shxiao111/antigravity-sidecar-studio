(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => {
    const val = global.WSI18n?.t(key, params);
    return val && val !== key ? val : fallback;
  };

  function normFileKey(p) {
    const raw = String(p || '');
    const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(raw) || raw.includes('\\');
    const norm = raw.replace(/\\/g, '/');
    return isWin ? norm.toLowerCase() : norm;
  }

  function extractPlaceholderXfrmMap(layoutDoc, { readXfrm, firstChild, findDescendant }) {
    const map = new Map();
    if (!layoutDoc) return map;
    const geom = global.WSRegionGeometry;
    const cSld = findDescendant(layoutDoc, 'cSld');
    const spTree = cSld ? firstChild(cSld, 'spTree') : null;
    if (!spTree) return map;

    const walkLayout = (container, transform) => {
      if (!container) return;
      for (const child of container.children) {
        if (child.localName === 'grpSp') {
          const grpXfrm = geom?.readGroupXfrm?.(child) || null;
          const nextTf = geom ? geom.composeGroupTransform(transform, grpXfrm) : transform;
          walkLayout(child, nextTf);
          continue;
        }
        if (!['sp', 'pic', 'graphicFrame'].includes(child.localName)) continue;
        const xfrm = readXfrm(child);
        if (!xfrm) continue;
        const meta = geom?.readNvPrMeta?.(child);
        if (!meta || (!meta.placeholderType && !meta.placeholderIdx)) continue;
        const world = geom ? geom.applyGroupTransform(transform, xfrm) : xfrm;
        if (meta.placeholderIdx) map.set(`idx:${meta.placeholderIdx}`, world);
        if (meta.placeholderType && !map.has(`type:${meta.placeholderType}`)) {
          map.set(`type:${meta.placeholderType}`, world);
        }
      }
    };
    walkLayout(spTree, geom?.IDENTITY_TRANSFORM || { tx: 0, ty: 0, sx: 1, sy: 1 });
    return map;
  }

  function resolveElementRect(node, meta, transform, layoutPhXfrms, readXfrm) {
    const geom = global.WSRegionGeometry;
    const xfrm = readXfrm(node);
    if (xfrm) {
      return geom
        ? geom.applyGroupTransform(transform, xfrm)
        : {
            x: transform.tx + xfrm.x * transform.sx,
            y: transform.ty + xfrm.y * transform.sy,
            cx: xfrm.cx * transform.sx,
            cy: xfrm.cy * transform.sy,
          };
    }
    if (layoutPhXfrms && meta) {
      const inherited =
        (meta.placeholderIdx && layoutPhXfrms.get(`idx:${meta.placeholderIdx}`)) ||
        (meta.placeholderType && layoutPhXfrms.get(`type:${meta.placeholderType}`));
      if (inherited) return { ...inherited };
    }
    return null;
  }

  function createPptxRegionSession({
    file,
    stageEl,
    parsed,
    conversationId,
    getWorkspaceGen,
    getActiveMode,
    onSendToAgent,
    initialActive = false,
    onModeChange = null,
  }) {
    if (!global.WSRegionAnnotator || !global.WSRegionGeometry) return null;

    const geom = global.WSRegionGeometry;
    const thisFileKey = normFileKey(file.path);
    const getUiLang = () => global.WSI18n?.getLocale?.() || document.documentElement?.lang || 'zh-CN';
    let destroyed = false;

    function buildRegionPayload(targetSlideIndex, region, comment = '') {
      const slide = parsed?.slides?.[targetSlideIndex];
      const slideCx = parsed?.slideCx || 9144000;
      const slideCy = parsed?.slideCy || 5143500;
      const norm = geom.normalizeRect(region);
      const isPoint = Boolean(region?.isPoint) || geom.isPointRegion(norm);
      const cleanRegion = { ...norm, isPoint };
      const hits = slide
        ? geom.hitTestSlideElements(cleanRegion, slide.elements, slideCx, slideCy, { maxHits: 5, excerptMaxLen: 40 })
        : [];
      const text = geom.formatSpatialGrounding({
        slideIndex: targetSlideIndex,
        region: cleanRegion,
        slideCx,
        slideCy,
        hits,
        lang: getUiLang(),
      });
      const locationLabel = t('anchor.slide', { slide: targetSlideIndex + 1 }, `Slide ${targetSlideIndex + 1}`);
      const anchor = {
        kind: 'pptx-region',
        slideIndex: targetSlideIndex,
        region: cleanRegion,
        slideCx,
        slideCy,
        hits: hits.map((h) => ({
          shapeId: h.shapeId,
          name: h.name,
          kind: h.kind,
          placeholderType: h.placeholderType,
          excerpt: h.excerpt,
        })),
      };
      return { file, text, comment: String(comment || '').trim(), locationLabel, anchor };
    }

    function getStagedRegionItemsForSlide(targetSlideIndex) {
      const staged = global.WSStudioBridge?.getStagedComments?.() || [];
      const out = [];
      staged.forEach((item, idx) => {
        if (!item?.file?.path || normFileKey(item.file.path) !== thisFileKey) return;
        const anchor = item.anchor;
        if (!anchor || anchor.kind !== 'pptx-region' || anchor.slideIndex !== targetSlideIndex || !anchor.region) {
          return;
        }
        out.push({
          id: item.id,
          number: idx + 1,
          region: anchor.region,
          comment: item.comment || '',
          hits: anchor.hits || [],
          slideIndex: targetSlideIndex,
        });
      });
      return out;
    }

    const regionCtrl = global.WSRegionAnnotator.createOverlayController({
      filePath: file.path,
      stageEl,
      getAnnotationsForSlide: (idx) => getStagedRegionItemsForSlide(idx),
      getHitSummary: (idx, region) => {
        const slide = parsed?.slides?.[idx];
        const hits = slide
          ? geom.hitTestSlideElements(region, slide.elements, parsed.slideCx, parsed.slideCy, {
              maxHits: 5,
              excerptMaxLen: 40,
            })
          : [];
        return { hits };
      },
      onCaptureBaseCanvas: (idx, surfaceEl, canvasEl) => {
        if (getActiveMode?.() !== 'pdf') return;
        const cv = canvasEl || surfaceEl?.querySelector?.('canvas');
        if (cv) global.WSRegionAnnotator.captureBaseCanvas(file.path, idx, cv);
      },
      onStageNew: ({ slideIndex: idx, region, comment }) => {
        const payload = buildRegionPayload(idx, region, comment);
        global.WSStudioBridge?.stageComment?.({ ...payload, noFocus: true });
      },
      onUpdateExisting: ({ id, slideIndex: idx, region, comment }) => {
        const payload = buildRegionPayload(idx, region, comment);
        global.WSStudioBridge?.updateStagedComment?.(id, {
          text: payload.text,
          comment: payload.comment,
          locationLabel: payload.locationLabel,
          anchor: payload.anchor,
        });
      },
      onDeleteExisting: ({ id }) => {
        global.WSStudioBridge?.removeStagedComment?.(id);
      },
      onSendSingle: async ({ id, slideIndex: idx, region, comment }) => {
        const payload = buildRegionPayload(idx, region, comment);
        const singleItem = {
          id: id || `single-${Date.now()}`,
          _displayIndex: 1,
          file: payload.file,
          text: payload.text,
          comment: payload.comment,
          locationLabel: payload.locationLabel,
          anchor: payload.anchor,
        };
        const snapshotMap = await global.WSRegionAnnotator.materializeSnapshots([singleItem], {
          conversationId: conversationId || '',
          workspaceGen: getWorkspaceGen?.(),
        });
        const formatter = global.WSStudioBridge?.formatStagedCommentsMessage;
        let message;
        if (typeof formatter === 'function') {
          message = formatter([singleItem], '', snapshotMap);
        } else {
          const snap = snapshotMap.get(global.WSRegionAnnotator.makeSlideCacheKey(file.path, idx));
          const snapLine = snap
            ? `\n${t('region.snapshotRef', { slide: idx + 1, path: snap.path }, `Annotated snapshot (Slide ${idx + 1}): ${snap.path}`)}`
            : '';
          message = `${payload.file.relPath || payload.file.path} [${payload.locationLabel}]\n${payload.text}${snapLine}\n${payload.comment || t('staged.defaultComment')}`;
        }
        const ok = await onSendToAgent?.(message);
        if (ok && id) global.WSStudioBridge?.removeStagedComment?.(id);
        return ok;
      },
      onModeChange,
    });

    regionCtrl.setActive(Boolean(initialActive));
    const unsubscribeStaged =
      typeof global.WSStudioBridge?.onStagedCommentsChange === 'function'
        ? global.WSStudioBridge.onStagedCommentsChange(() => {
            if (!destroyed) regionCtrl.sync();
          })
        : null;

    return {
      ctrl: regionCtrl,
      getStagedRegionItemsForSlide,
      destroy() {
        destroyed = true;
        try { unsubscribeStaged?.(); } catch {}
        regionCtrl.destroy();
      },
    };
  }

  function createAnnotateButton({ active, onToggle }) {
    const escapeHtml = global.WSShared?.escapeHtml || ((s) => String(s ?? ''));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ws-chip-btn ${active ? 'is-active' : ''}`;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const icon = global.WSIcons?.render ? global.WSIcons.render('ui-feedback', { size: 12 }) : '';
    btn.innerHTML = `${icon}<span>${escapeHtml(t('pptx.annotateRegion'))}</span>`;
    btn.title = t('pptx.annotateRegionTitle');
    btn.addEventListener('click', onToggle);
    return btn;
  }

  global.WSPptxRegionBridge = {
    extractPlaceholderXfrmMap,
    resolveElementRect,
    createPptxRegionSession,
    createAnnotateButton,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
