(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => {
    const val = global.WSI18n?.t(key, params);
    return val && val !== key ? val : fallback;
  };

  function positionPopover(popEl, surfaceEl, region) {
    const geom = global.WSRegionGeometry;
    const rect = surfaceEl.getBoundingClientRect();
    const norm = geom.normalizeRect(region);
    const isPoint = Boolean(region?.isPoint) || geom.isPointRegion(norm);
    const boxLeft = rect.left + norm.x * rect.width;
    const boxTop = rect.top + norm.y * rect.height;
    const boxRight = rect.left + (norm.x + norm.w) * rect.width;
    const boxBottom = rect.top + (norm.y + norm.h) * rect.height;

    const vw = global.innerWidth || 960;
    const vh = global.innerHeight || 640;
    const popW = Math.min(310, Math.max(220, vw - 24));
    popEl.style.width = `${popW}px`;
    const popH = popEl.offsetHeight || 195;

    let left = isPoint ? boxLeft + 14 : boxLeft;
    let top = isPoint ? boxTop + 14 : boxBottom + 8;

    if (top + popH > vh - 12) {
      const above = boxTop - popH - 8;
      top = above >= 12 ? above : Math.max(12, vh - popH - 12);
    }
    if (left + popW > vw - 12) {
      left = Math.max(12, isPoint ? boxLeft - popW - 14 : boxRight - popW);
    }
    popEl.style.left = `${Math.round(Math.min(Math.max(12, left), Math.max(12, vw - popW - 12)))}px`;
    popEl.style.top = `${Math.round(Math.min(Math.max(12, top), Math.max(12, vh - popH - 12)))}px`;
  }

  function createPopover({
    surfaceEntry,
    mode,
    item = null,
    slideIndex,
    region,
    hits = [],
    onSubmit,
    onSendNow,
    onDelete,
    onClose,
  }) {
    const geom = global.WSRegionGeometry;
    const escapeHtml = global.WSShared?.escapeHtml || ((s) => String(s ?? ''));
    const norm = geom.normalizeRect(region);
    const isPoint = Boolean(region?.isPoint) || geom.isPointRegion(norm);
    const cleanRegion = { ...norm, isPoint };

    const pop = document.createElement('div');
    pop.className = 'ws-region-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', t('region.popoverTitle', null, 'Region Annotation'));

    const badgeLabel = mode === 'edit' && item?.number ? `#${item.number}` : t('region.newBadge', null, 'New');
    const slideLabel = t('anchor.slide', { slide: slideIndex + 1 }, `Slide ${slideIndex + 1}`);
    const pctText = isPoint
      ? `${(norm.x * 100).toFixed(0)}%, ${(norm.y * 100).toFixed(0)}%`
      : `${(norm.x * 100).toFixed(0)}%–${((norm.x + norm.w) * 100).toFixed(0)}%, ${(norm.y * 100).toFixed(0)}%–${((norm.y + norm.h) * 100).toFixed(0)}%`;

    const hitsLine = hits.length
      ? hits.slice(0, 2).map((h) => h.name || h.excerpt || h.kind).filter(Boolean).join(' · ')
      : t('region.blankArea', null, 'Blank / background area');

    pop.innerHTML = `
      <div class="ws-region-popover-head">
        <span class="ws-region-popover-badge">${escapeHtml(badgeLabel)}</span>
        <span class="ws-region-popover-meta">${escapeHtml(slideLabel)} · ${escapeHtml(pctText)}</span>
        <button type="button" class="ws-btn-ghost ws-region-popover-close" aria-label="${escapeHtml(t('common.cancel', null, 'Cancel'))}">&times;</button>
      </div>
      <div class="ws-region-popover-hit" title="${escapeHtml(hitsLine)}">${escapeHtml(hitsLine)}</div>
      <textarea class="ws-region-popover-input" rows="3" placeholder="${escapeHtml(t('region.commentPlaceholder', null, 'Enter revision comment…'))}"></textarea>
      <div class="ws-region-popover-actions">
        <div class="ws-region-popover-actions-left">
          ${mode === 'edit' ? `<button type="button" class="ws-btn-ghost ws-region-btn-delete">${escapeHtml(t('common.delete', null, 'Delete'))}</button>` : ''}
          <button type="button" class="ws-btn-ghost ws-region-btn-cancel">${escapeHtml(t('common.cancel', null, 'Cancel'))}</button>
        </div>
        <div class="ws-region-popover-actions-right">
          <button type="button" class="ws-btn-secondary ws-region-btn-send-now">${escapeHtml(t('region.sendNow', null, 'Send Now'))}</button>
          <button type="button" class="ws-btn-primary ws-region-btn-stage">${escapeHtml(mode === 'edit' ? t('region.saveEdit', null, 'Save') : t('region.addToQueue', null, 'Add to Queue'))}</button>
        </div>
      </div>
    `;

    const textarea = pop.querySelector('.ws-region-popover-input');
    textarea.value = mode === 'edit' ? String(item?.comment || '') : '';
    const stageBtn = pop.querySelector('.ws-region-btn-stage');
    const sendNowBtn = pop.querySelector('.ws-region-btn-send-now');

    const submit = () => onSubmit?.(textarea.value.trim(), cleanRegion);
    const sendNow = async () => {
      sendNowBtn.disabled = true;
      stageBtn.disabled = true;
      try {
        const ok = await onSendNow?.(textarea.value.trim(), cleanRegion);
        if (ok === false) {
          sendNowBtn.disabled = false;
          stageBtn.disabled = false;
        }
      } catch {
        sendNowBtn.disabled = false;
        stageBtn.disabled = false;
      }
    };

    pop.querySelector('.ws-region-popover-close').addEventListener('click', () => onClose?.());
    pop.querySelector('.ws-region-btn-cancel').addEventListener('click', () => onClose?.());
    pop.querySelector('.ws-region-btn-delete')?.addEventListener('click', () => onDelete?.());
    stageBtn.addEventListener('click', submit);
    sendNowBtn.addEventListener('click', sendNow);
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    });

    document.body.appendChild(pop);
    positionPopover(pop, surfaceEntry.surfaceEl, cleanRegion);
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    return { el: pop, region: cleanRegion };
  }

  global.WSRegionPopover = { positionPopover, createPopover };
})(typeof globalThis !== 'undefined' ? globalThis : window);
