(function (global) {
  'use strict';

  const MAX_BASE_CACHE = 16;
  const SOM_COLORS = ['#e11d48', '#2563eb', '#d97706', '#059669', '#7c3aed'];

  function normPathKey(p) {
    const raw = String(p || '');
    const isWin = /^[a-zA-Z]:[\\/]|^\\\\/.test(raw) || raw.includes('\\');
    const norm = raw.replace(/\\/g, '/');
    return isWin ? norm.toLowerCase() : norm;
  }

  function makeSlideCacheKey(filePath, slideIndex) {
    return `${normPathKey(filePath)}::slide::${Number(slideIndex)}`;
  }

  // In-memory LRU cache for clean PDF base canvases (never touches disk until send)
  const baseCanvasCache = new Map();

  function evictCanvasEntry(entry) {
    if (entry?.canvas) {
      try {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      } catch {}
    }
  }

  function captureBaseCanvas(filePath, slideIndex, sourceCanvas) {
    if (!filePath || !Number.isInteger(slideIndex) || slideIndex < 0) return false;
    if (!sourceCanvas || !(sourceCanvas.width > 0 && sourceCanvas.height > 0)) return false;
    try {
      const clone = document.createElement('canvas');
      clone.width = sourceCanvas.width;
      clone.height = sourceCanvas.height;
      const ctx = clone.getContext('2d', { alpha: false });
      if (!ctx) return false;
      ctx.drawImage(sourceCanvas, 0, 0);

      const key = makeSlideCacheKey(filePath, slideIndex);
      const prev = baseCanvasCache.get(key);
      if (prev) {
        evictCanvasEntry(prev);
        baseCanvasCache.delete(key);
      }
      baseCanvasCache.set(key, {
        canvas: clone,
        width: clone.width,
        height: clone.height,
        filePath,
        slideIndex,
        capturedAt: Date.now(),
      });
      while (baseCanvasCache.size > MAX_BASE_CACHE) {
        const oldestKey = baseCanvasCache.keys().next().value;
        const oldest = baseCanvasCache.get(oldestKey);
        evictCanvasEntry(oldest);
        baseCanvasCache.delete(oldestKey);
      }
      return true;
    } catch {
      return false;
    }
  }

  function getBaseCanvas(filePath, slideIndex) {
    const key = makeSlideCacheKey(filePath, slideIndex);
    const entry = baseCanvasCache.get(key);
    if (!entry) return null;
    baseCanvasCache.delete(key);
    baseCanvasCache.set(key, entry);
    return entry;
  }

  function clearBaseCanvasForFile(filePath) {
    const prefix = `${normPathKey(filePath)}::slide::`;
    for (const [key, entry] of Array.from(baseCanvasCache.entries())) {
      if (key.startsWith(prefix)) {
        evictCanvasEntry(entry);
        baseCanvasCache.delete(key);
      }
    }
  }

  function clearAllBaseCanvasCache() {
    for (const entry of baseCanvasCache.values()) {
      evictCanvasEntry(entry);
    }
    baseCanvasCache.clear();
  }

  function getBaseCacheSize() {
    return baseCanvasCache.size;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#e11d48').replace('#', '');
    if (clean.length !== 6) return `rgba(225, 29, 72, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function composeSomCanvas(baseCanvas, boxes) {
    const geom = global.WSRegionGeometry;
    if (!baseCanvas || !(baseCanvas.width > 0 && baseCanvas.height > 0)) return null;
    const out = document.createElement('canvas');
    out.width = baseCanvas.width;
    out.height = baseCanvas.height;
    const ctx = out.getContext('2d', { alpha: false });
    if (!ctx) return null;

    ctx.drawImage(baseCanvas, 0, 0);
    const W = out.width;
    const H = out.height;
    const minDim = Math.min(W, H);
    const strokeW = Math.max(2, Math.round(minDim * 0.0042));
    const fontSize = Math.max(13, Math.round(minDim * 0.024));
    const badgePadX = Math.max(6, Math.round(fontSize * 0.42));
    const badgeH = Math.round(fontSize * 1.42);
    const pointRadius = Math.max(8, Math.round(minDim * 0.014));

    const list = Array.isArray(boxes) ? boxes : [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const num = item?.number ?? i + 1;
      const color = SOM_COLORS[(Math.max(1, num) - 1) % SOM_COLORS.length];
      const norm = geom.normalizeRect(item?.region);
      const isPoint = Boolean(item?.region?.isPoint) || geom.isPointRegion(norm);
      const px = geom.projectNormToPx(norm, W, H);

      ctx.save();
      if (isPoint) {
        ctx.beginPath();
        ctx.arc(px.x, px.y, pointRadius, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(color, 0.2);
        ctx.fill();
        ctx.lineWidth = strokeW + 2;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.stroke();
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = color;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px.x, px.y, Math.max(3, Math.round(pointRadius * 0.3)), 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      } else {
        ctx.fillStyle = hexToRgba(color, 0.12);
        ctx.fillRect(px.x, px.y, px.w, px.h);

        ctx.lineWidth = strokeW + 2;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.strokeRect(px.x, px.y, px.w, px.h);

        ctx.lineWidth = strokeW;
        ctx.strokeStyle = color;
        ctx.strokeRect(px.x, px.y, px.w, px.h);
      }

      const label = `#${num}`;
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      const textW = ctx.measureText(label).width;
      const badgeW = Math.ceil(textW + badgePadX * 2);
      const rawBadgeX = isPoint ? px.x + pointRadius + 4 : px.x;
      const rawBadgeY = isPoint ? px.y - badgeH / 2 : px.y - badgeH - 2;
      const badgeX = Math.min(Math.max(2, rawBadgeX), Math.max(2, W - badgeW - 2));
      const badgeY = rawBadgeY >= 2 ? rawBadgeY : Math.min(Math.max(2, px.y + 2), Math.max(2, H - badgeH - 2));

      drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, Math.round(badgeH * 0.28));
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, strokeW * 0.55);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
      ctx.restore();
    }

    return out;
  }

  function canvasToBase64Png(canvas) {
    const dataUrl = canvas.toDataURL('image/png');
    const prefix = 'data:image/png;base64,';
    if (!dataUrl || !dataUrl.startsWith(prefix)) return '';
    return dataUrl.slice(prefix.length);
  }

  async function uploadAnnotationSnapshot({
    sourcePath,
    slideIndex,
    base64Png,
    conversationId = '',
    workspaceGen = null,
  }) {
    const apiFetch = global.WSShared?.apiFetch || global.fetch.bind(global);
    const resp = await apiFetch('/api/annotation/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath,
        slideIndex,
        content: base64Png,
        encoding: 'base64',
        conversationId: conversationId || '',
        workspaceGen: workspaceGen != null ? workspaceGen : undefined,
      }),
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json?.success) {
      throw new Error(json?.error || `HTTP ${resp.status}`);
    }
    return json;
  }

  async function materializeSnapshots(items, { conversationId = '', workspaceGen = null } = {}) {
    const results = new Map();
    if (!Array.isArray(items) || items.length === 0) return results;

    const groups = new Map();
    items.forEach((item, idx) => {
      const anchor = item?.anchor;
      const filePath = item?.file?.path;
      if (!filePath || !anchor || !anchor.region || !Number.isInteger(anchor.slideIndex)) return;
      const key = makeSlideCacheKey(filePath, anchor.slideIndex);
      let group = groups.get(key);
      if (!group) {
        group = { key, filePath, slideIndex: anchor.slideIndex, boxes: [] };
        groups.set(key, group);
      }
      const displayNum = Number.isInteger(item._displayIndex) ? item._displayIndex : idx + 1;
      group.boxes.push({ number: displayNum, id: item.id, region: anchor.region });
    });

    for (const group of groups.values()) {
      const cached = getBaseCanvas(group.filePath, group.slideIndex);
      if (!cached?.canvas) continue;
      let composite = null;
      try {
        composite = composeSomCanvas(cached.canvas, group.boxes);
        if (!composite) continue;
        const base64Png = canvasToBase64Png(composite);
        if (!base64Png) continue;
        const saved = await uploadAnnotationSnapshot({
          sourcePath: group.filePath,
          slideIndex: group.slideIndex,
          base64Png,
          conversationId,
          workspaceGen,
        });
        results.set(group.key, {
          path: saved.path,
          relPath: saved.relPath,
          name: saved.name,
          slideIndex: group.slideIndex,
          filePath: group.filePath,
          numbers: group.boxes.map((b) => b.number),
        });
      } catch (err) {
        console.warn('SoM snapshot upload skipped (fallback to text-only):', err?.message || err);
      } finally {
        if (composite) {
          try {
            composite.width = 0;
            composite.height = 0;
          } catch {}
        }
      }
    }

    return results;
  }

  global.WSRegionSom = {
    MAX_BASE_CACHE,
    SOM_COLORS,
    makeSlideCacheKey,
    captureBaseCanvas,
    getBaseCanvas,
    clearBaseCanvasForFile,
    clearAllBaseCanvasCache,
    getBaseCacheSize,
    composeSomCanvas,
    canvasToBase64Png,
    uploadAnnotationSnapshot,
    materializeSnapshots,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
