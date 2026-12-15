(function (global) {
  'use strict';

  const EMU_PER_INCH = 914400;
  const DEFAULT_CLICK_THRESHOLD_PX = 8;
  const DEFAULT_MAX_HITS = 5;
  const DEFAULT_EXCERPT_MAX_LEN = 40;
  const IDENTITY_TRANSFORM = Object.freeze({ tx: 0, ty: 0, sx: 1, sy: 1 });

  function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    if (n <= 0) return 0;
    if (n >= 1) return 1;
    return n;
  }

  function normalizeRect(raw) {
    if (!raw || typeof raw !== 'object') {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    const rx = Number(raw.x);
    const ry = Number(raw.y);
    const rw = Number(raw.w);
    const rh = Number(raw.h);
    const rawX = Number.isFinite(rx) ? rx : 0;
    const rawY = Number.isFinite(ry) ? ry : 0;
    const rawW = Number.isFinite(rw) ? rw : 0;
    const rawH = Number.isFinite(rh) ? rh : 0;

    const xMin = rawW >= 0 ? rawX : rawX + rawW;
    const xMax = rawW >= 0 ? rawX + rawW : rawX;
    const yMin = rawH >= 0 ? rawY : rawY + rawH;
    const yMax = rawH >= 0 ? rawY + rawH : rawY;

    const x1 = clamp01(xMin);
    const y1 = clamp01(yMin);
    const x2 = clamp01(xMax);
    const y2 = clamp01(yMax);
    const w = Math.min(Math.max(0, x2 - x1), Math.max(0, 1 - x1));
    const h = Math.min(Math.max(0, y2 - y1), Math.max(0, 1 - y1));
    return { x: x1, y: y1, w, h };
  }

  function isPointRegion(rect, eps = 1e-6) {
    if (!rect || typeof rect !== 'object') return true;
    const n = normalizeRect(rect);
    return n.w <= eps && n.h <= eps;
  }

  function rectFromPoints(p1, p2, viewportW, viewportH, { clickThresholdPx = DEFAULT_CLICK_THRESHOLD_PX } = {}) {
    const W = Number(viewportW);
    const H = Number(viewportH);
    if (!Number.isFinite(W) || W <= 0 || !Number.isFinite(H) || H <= 0) {
      return { x: 0, y: 0, w: 0, h: 0, isPoint: true };
    }
    const x1 = Number(p1?.x) || 0;
    const y1 = Number(p1?.y) || 0;
    const x2 = Number(p2?.x) || 0;
    const y2 = Number(p2?.y) || 0;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist < clickThresholdPx) {
      return {
        x: clamp01(x2 / W),
        y: clamp01(y2 / H),
        w: 0,
        h: 0,
        isPoint: true,
      };
    }
    const left = Math.min(x1, x2) / W;
    const top = Math.min(y1, y2) / H;
    const right = Math.max(x1, x2) / W;
    const bottom = Math.max(y1, y2) / H;
    const norm = normalizeRect({ x: left, y: top, w: right - left, h: bottom - top });
    return { ...norm, isPoint: isPointRegion(norm) };
  }

  function moveNormalizedRect(rect, dxNorm, dyNorm) {
    const norm = normalizeRect(rect);
    const dx = Number.isFinite(Number(dxNorm)) ? Number(dxNorm) : 0;
    const dy = Number.isFinite(Number(dyNorm)) ? Number(dyNorm) : 0;
    const maxX = Math.max(0, 1 - norm.w);
    const maxY = Math.max(0, 1 - norm.h);
    const x = Math.min(Math.max(0, norm.x + dx), maxX);
    const y = Math.min(Math.max(0, norm.y + dy), maxY);
    const out = { x, y, w: norm.w, h: norm.h };
    if (rect?.isPoint) out.isPoint = true;
    return out;
  }

  function projectNormToPx(rect, widthPx, heightPx) {
    const norm = normalizeRect(rect);
    const W = Number.isFinite(Number(widthPx)) && Number(widthPx) > 0 ? Number(widthPx) : 0;
    const H = Number.isFinite(Number(heightPx)) && Number(heightPx) > 0 ? Number(heightPx) : 0;
    return {
      x: norm.x * W,
      y: norm.y * H,
      w: norm.w * W,
      h: norm.h * H,
    };
  }

  function projectPxToNorm(pxRect, widthPx, heightPx) {
    const W = Number(widthPx);
    const H = Number(heightPx);
    if (!Number.isFinite(W) || W <= 0 || !Number.isFinite(H) || H <= 0) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    return normalizeRect({
      x: (Number(pxRect?.x) || 0) / W,
      y: (Number(pxRect?.y) || 0) / H,
      w: (Number(pxRect?.w) || 0) / W,
      h: (Number(pxRect?.h) || 0) / H,
    });
  }

  function projectNormToEmu(rect, slideCx, slideCy) {
    const norm = normalizeRect(rect);
    const cx = Number.isFinite(Number(slideCx)) && Number(slideCx) > 0 ? Number(slideCx) : 0;
    const cy = Number.isFinite(Number(slideCy)) && Number(slideCy) > 0 ? Number(slideCy) : 0;
    return {
      x: Math.round(norm.x * cx),
      y: Math.round(norm.y * cy),
      cx: Math.round(norm.w * cx),
      cy: Math.round(norm.h * cy),
    };
  }

  function projectEmuToNorm(emuRect, slideCx, slideCy) {
    const cx = Number(slideCx);
    const cy = Number(slideCy);
    if (!Number.isFinite(cx) || cx <= 0 || !Number.isFinite(cy) || cy <= 0) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    return normalizeRect({
      x: (Number(emuRect?.x) || 0) / cx,
      y: (Number(emuRect?.y) || 0) / cy,
      w: (Number(emuRect?.cx) || 0) / cx,
      h: (Number(emuRect?.cy) || 0) / cy,
    });
  }

  function projectNormToInches(rect, slideCx, slideCy) {
    const norm = normalizeRect(rect);
    const slideWIn = (Number.isFinite(Number(slideCx)) && Number(slideCx) > 0 ? Number(slideCx) : 9144000) / EMU_PER_INCH;
    const slideHIn = (Number.isFinite(Number(slideCy)) && Number(slideCy) > 0 ? Number(slideCy) : 5143500) / EMU_PER_INCH;
    const xIn = norm.x * slideWIn;
    const yIn = norm.y * slideHIn;
    const wIn = norm.w * slideWIn;
    const hIn = norm.h * slideHIn;
    return {
      xIn,
      yIn,
      wIn,
      hIn,
      x2In: (norm.x + norm.w) * slideWIn,
      y2In: (norm.y + norm.h) * slideHIn,
      slideWIn,
      slideHIn,
    };
  }

  function composeGroupTransform(parentTransform, grpXfrm) {
    const parent = parentTransform && typeof parentTransform === 'object'
      ? {
          tx: Number.isFinite(Number(parentTransform.tx)) ? Number(parentTransform.tx) : 0,
          ty: Number.isFinite(Number(parentTransform.ty)) ? Number(parentTransform.ty) : 0,
          sx: Number.isFinite(Number(parentTransform.sx)) ? Number(parentTransform.sx) : 1,
          sy: Number.isFinite(Number(parentTransform.sy)) ? Number(parentTransform.sy) : 1,
        }
      : { ...IDENTITY_TRANSFORM };

    if (!grpXfrm || typeof grpXfrm !== 'object') return parent;

    const offX = Number(grpXfrm.offX) || 0;
    const offY = Number(grpXfrm.offY) || 0;
    const extCx = Number(grpXfrm.extCx);
    const extCy = Number(grpXfrm.extCy);
    const chOffX = Number(grpXfrm.chOffX) || 0;
    const chOffY = Number(grpXfrm.chOffY) || 0;
    const chExtCx = Number(grpXfrm.chExtCx);
    const chExtCy = Number(grpXfrm.chExtCy);

    const gSx = Number.isFinite(extCx) && extCx > 0 && Number.isFinite(chExtCx) && chExtCx > 0
      ? extCx / chExtCx
      : 1;
    const gSy = Number.isFinite(extCy) && extCy > 0 && Number.isFinite(chExtCy) && chExtCy > 0
      ? extCy / chExtCy
      : 1;
    const gTx = offX - chOffX * gSx;
    const gTy = offY - chOffY * gSy;

    return {
      tx: parent.tx + parent.sx * gTx,
      ty: parent.ty + parent.sy * gTy,
      sx: parent.sx * gSx,
      sy: parent.sy * gSy,
    };
  }

  function applyGroupTransform(transform, rect) {
    const t = transform || IDENTITY_TRANSFORM;
    const x = Number(rect?.x) || 0;
    const y = Number(rect?.y) || 0;
    const cx = Number(rect?.cx) || 0;
    const cy = Number(rect?.cy) || 0;
    return {
      x: t.tx + x * t.sx,
      y: t.ty + y * t.sy,
      cx: cx * t.sx,
      cy: cy * t.sy,
    };
  }

  function truncateExcerpt(text, maxLen = DEFAULT_EXCERPT_MAX_LEN) {
    const cleaned = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned || maxLen <= 0) return '';
    const chars = Array.from(cleaned);
    if (chars.length <= maxLen) return cleaned;
    if (maxLen === 1) return '…';
    return chars.slice(0, maxLen - 1).join('') + '…';
  }

  function extractElementText(el) {
    if (!el || typeof el !== 'object') return '';
    if (typeof el.text === 'string' && el.text.trim()) return el.text;
    if (Array.isArray(el.paragraphs) && el.paragraphs.length) {
      return el.paragraphs
        .map((p) => (Array.isArray(p?.runs) ? p.runs.map((r) => r?.text || '').join('') : ''))
        .join(' ');
    }
    if (Array.isArray(el.rows) && el.rows.length) {
      return el.rows
        .map((row) => (Array.isArray(row) ? row.map((cell) => cell?.text || '').filter(Boolean).join(' ') : ''))
        .filter(Boolean)
        .join(' | ');
    }
    return '';
  }

  function computeOverlapArea(a, b) {
    if (!a || !b) return 0;
    const ix1 = Math.max(a.x, b.x);
    const iy1 = Math.max(a.y, b.y);
    const ix2 = Math.min(a.x + a.w, b.x + b.w);
    const iy2 = Math.min(a.y + a.h, b.y + b.h);
    const ow = ix2 - ix1;
    const oh = iy2 - iy1;
    if (ow <= 0 || oh <= 0) return 0;
    return ow * oh;
  }

  function hitTestSlideElements(
    region,
    elements,
    slideCx,
    slideCy,
    { maxHits = DEFAULT_MAX_HITS, excerptMaxLen = DEFAULT_EXCERPT_MAX_LEN } = {}
  ) {
    const cx = Number(slideCx);
    const cy = Number(slideCy);
    if (!Array.isArray(elements) || !Number.isFinite(cx) || cx <= 0 || !Number.isFinite(cy) || cy <= 0) {
      return [];
    }
    const r = normalizeRect(region);
    const isPoint = Boolean(region?.isPoint) || isPointRegion(r);
    const queryArea = r.w * r.h;
    const hits = [];

    for (let idx = 0; idx < elements.length; idx++) {
      const el = elements[idx];
      if (!el || typeof el !== 'object') continue;
      const elCx = Number(el.cx);
      const elCy = Number(el.cy);
      if (!Number.isFinite(elCx) || elCx <= 0 || !Number.isFinite(elCy) || elCy <= 0) continue;
      const elX = Number(el.x) || 0;
      const elY = Number(el.y) || 0;

      const elNorm = {
        x: elX / cx,
        y: elY / cy,
        w: elCx / cx,
        h: elCy / cy,
      };
      const elArea = elNorm.w * elNorm.h;

      let overlapArea = 0;
      if (isPoint) {
        const inside =
          r.x >= elNorm.x &&
          r.x <= elNorm.x + elNorm.w &&
          r.y >= elNorm.y &&
          r.y <= elNorm.y + elNorm.h;
        if (!inside) continue;
      } else {
        overlapArea = computeOverlapArea(r, elNorm);
        if (overlapArea <= 0) continue;
      }

      hits.push({
        shapeId: el.shapeId != null && el.shapeId !== '' ? String(el.shapeId) : '',
        name: typeof el.name === 'string' ? el.name : '',
        kind: typeof el.kind === 'string' && el.kind ? el.kind : 'shape',
        placeholderType: typeof el.placeholderType === 'string' ? el.placeholderType : '',
        excerpt: truncateExcerpt(extractElementText(el), excerptMaxLen),
        overlapArea,
        overlapRatio: isPoint ? 1 : queryArea > 0 ? Math.min(1, overlapArea / queryArea) : 0,
        elementArea: elArea,
        zIndex: idx,
        emuRect: { x: elX, y: elY, cx: elCx, cy: elCy },
        normRect: normalizeRect(elNorm),
      });
    }

    hits.sort((a, b) => {
      const areaDiff = b.overlapArea - a.overlapArea;
      if (Math.abs(areaDiff) > 1e-12) return areaDiff;
      const elAreaDiff = a.elementArea - b.elementArea;
      if (Math.abs(elAreaDiff) > 1e-12) return elAreaDiff;
      return b.zIndex - a.zIndex;
    });

    const cap = Number.isInteger(maxHits) && maxHits >= 0 ? maxHits : DEFAULT_MAX_HITS;
    return hits.slice(0, cap);
  }

  function firstXmlChild(el, localName) {
    if (!el || !el.children) return null;
    for (const node of el.children) {
      if (node.localName === localName) return node;
    }
    return null;
  }

  function findXmlDescendant(el, localName) {
    if (!el || typeof el.getElementsByTagName !== 'function') return null;
    for (const node of el.getElementsByTagName('*')) {
      if (node.localName === localName) return node;
    }
    return null;
  }

  function readNvPrMeta(shapeEl) {
    if (!shapeEl) {
      return { shapeId: '', name: '', placeholderType: '', placeholderIdx: '' };
    }
    const nvContainer =
      firstXmlChild(shapeEl, 'nvSpPr') ||
      firstXmlChild(shapeEl, 'nvPicPr') ||
      firstXmlChild(shapeEl, 'nvGraphicFramePr') ||
      firstXmlChild(shapeEl, 'nvCxnSpPr') ||
      firstXmlChild(shapeEl, 'nvGrpSpPr');
    const cNvPr = firstXmlChild(nvContainer, 'cNvPr');
    const nvPr = firstXmlChild(nvContainer, 'nvPr');
    const ph = firstXmlChild(nvPr, 'ph');
    return {
      shapeId: cNvPr?.getAttribute('id') || '',
      name: cNvPr?.getAttribute('name') || '',
      placeholderType: ph?.getAttribute('type') || '',
      placeholderIdx: ph?.getAttribute('idx') || '',
    };
  }

  function readGroupXfrm(grpSpEl) {
    const grpSpPr = firstXmlChild(grpSpEl, 'grpSpPr');
    const xfrm = firstXmlChild(grpSpPr, 'xfrm');
    if (!xfrm) return null;
    const off = firstXmlChild(xfrm, 'off');
    const ext = firstXmlChild(xfrm, 'ext');
    const chOff = firstXmlChild(xfrm, 'chOff');
    const chExt = firstXmlChild(xfrm, 'chExt');
    return {
      offX: Number(off?.getAttribute('x') || 0),
      offY: Number(off?.getAttribute('y') || 0),
      extCx: ext ? Number(ext.getAttribute('cx') || 0) : 0,
      extCy: ext ? Number(ext.getAttribute('cy') || 0) : 0,
      chOffX: Number(chOff?.getAttribute('x') || 0),
      chOffY: Number(chOff?.getAttribute('y') || 0),
      chExtCx: chExt ? Number(chExt.getAttribute('cx') || 0) : 0,
      chExtCy: chExt ? Number(chExt.getAttribute('cy') || 0) : 0,
    };
  }

  function readGraphicFrameKind(graphicFrameEl) {
    if (!graphicFrameEl) return 'graphic';
    if (findXmlDescendant(graphicFrameEl, 'tbl')) return 'table';
    const graphicData = findXmlDescendant(graphicFrameEl, 'graphicData');
    const uri = String(graphicData?.getAttribute('uri') || '').toLowerCase();
    if (uri.includes('/chart') || findXmlDescendant(graphicFrameEl, 'chart')) return 'chart';
    if (uri.includes('/diagram') || findXmlDescendant(graphicFrameEl, 'relIds')) return 'smartart';
    return 'graphic';
  }

  function kindLabel(kind, placeholderType, isZh) {
    const mapZh = {
      shape: '形状',
      image: '图片',
      table: '表格',
      chart: '图表',
      smartart: 'SmartArt',
      graphic: '图形对象',
      connector: '连接线',
    };
    const mapEn = {
      shape: 'shape',
      image: 'image',
      table: 'table',
      chart: 'chart',
      smartart: 'SmartArt',
      graphic: 'graphic',
      connector: 'connector',
    };
    const base = (isZh ? mapZh[kind] : mapEn[kind]) || kind || (isZh ? '元素' : 'element');
    return placeholderType ? `${base}/${placeholderType}` : base;
  }

  function fmtPct(v) {
    return `${(clamp01(v) * 100).toFixed(1)}%`;
  }

  function fmtIn(v) {
    return `${(Number.isFinite(v) ? v : 0).toFixed(2)}"`;
  }

  function formatSpatialGrounding({
    slideIndex = 0,
    region,
    slideCx = 9144000,
    slideCy = 5143500,
    hits = [],
    lang = 'zh-CN',
  } = {}) {
    const isZh = String(lang || '').toLowerCase().startsWith('zh');
    const r = normalizeRect(region);
    const isPoint = Boolean(region?.isPoint) || isPointRegion(r);
    const inches = projectNormToInches(r, slideCx, slideCy);
    const slideNum = (Number.isInteger(slideIndex) ? slideIndex : 0) + 1;
    const lines = [];

    if (isPoint) {
      if (isZh) {
        lines.push(
          `Slide ${slideNum} · 落点 (${fmtPct(r.x)}, ${fmtPct(r.y)}) | ` +
          `英寸 (${fmtIn(inches.xIn)}, ${fmtIn(inches.yIn)}) / 画布 ${fmtIn(inches.slideWIn)}×${fmtIn(inches.slideHIn)}`
        );
      } else {
        lines.push(
          `Slide ${slideNum} · Point (${fmtPct(r.x)}, ${fmtPct(r.y)}) | ` +
          `Inches (${fmtIn(inches.xIn)}, ${fmtIn(inches.yIn)}) / Slide ${fmtIn(inches.slideWIn)}×${fmtIn(inches.slideHIn)}`
        );
      }
    } else {
      const x2 = r.x + r.w;
      const y2 = r.y + r.h;
      if (isZh) {
        lines.push(
          `Slide ${slideNum} · 框选区域 (${fmtPct(r.x)}, ${fmtPct(r.y)})–(${fmtPct(x2)}, ${fmtPct(y2)}) [${fmtPct(r.w)} × ${fmtPct(r.h)}] | ` +
          `英寸 (${fmtIn(inches.xIn)}, ${fmtIn(inches.yIn)})–(${fmtIn(inches.x2In)}, ${fmtIn(inches.y2In)}) [${fmtIn(inches.wIn)} × ${fmtIn(inches.hIn)} / ${fmtIn(inches.slideWIn)}×${fmtIn(inches.slideHIn)}]`
        );
      } else {
        lines.push(
          `Slide ${slideNum} · Region (${fmtPct(r.x)}, ${fmtPct(r.y)})–(${fmtPct(x2)}, ${fmtPct(y2)}) [${fmtPct(r.w)} × ${fmtPct(r.h)}] | ` +
          `Inches (${fmtIn(inches.xIn)}, ${fmtIn(inches.yIn)})–(${fmtIn(inches.x2In)}, ${fmtIn(inches.y2In)}) [${fmtIn(inches.wIn)} × ${fmtIn(inches.hIn)} / ${fmtIn(inches.slideWIn)}×${fmtIn(inches.slideHIn)}]`
        );
      }
    }

    const list = Array.isArray(hits) ? hits.slice(0, DEFAULT_MAX_HITS) : [];
    if (list.length === 0) {
      lines.push(isZh ? '命中元素：无（空白/背景区域）' : 'Matched elements: none (blank/background area)');
    } else {
      lines.push(isZh ? `命中 OOXML 元素 (${list.length})：` : `Matched OOXML elements (${list.length}):`);
      for (const hit of list) {
        const idPart = hit.shapeId ? `id=${hit.shapeId}` : 'id=?';
        const typePart = kindLabel(hit.kind, hit.placeholderType, isZh);
        const namePart = hit.name ? ` "${hit.name}"` : '';
        const excerptPart = hit.excerpt ? `: 「${hit.excerpt}」` : '';
        lines.push(`- [${idPart} | ${typePart}]${namePart}${excerptPart}`);
      }
    }

    return lines.join('\n');
  }

  global.WSRegionGeometry = {
    EMU_PER_INCH,
    DEFAULT_CLICK_THRESHOLD_PX,
    DEFAULT_MAX_HITS,
    DEFAULT_EXCERPT_MAX_LEN,
    IDENTITY_TRANSFORM,
    clamp01,
    normalizeRect,
    isPointRegion,
    rectFromPoints,
    moveNormalizedRect,
    projectNormToPx,
    projectPxToNorm,
    projectNormToEmu,
    projectEmuToNorm,
    projectNormToInches,
    composeGroupTransform,
    applyGroupTransform,
    truncateExcerpt,
    extractElementText,
    computeOverlapArea,
    hitTestSlideElements,
    readNvPrMeta,
    readGroupXfrm,
    readGraphicFrameKind,
    formatSpatialGrounding,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
