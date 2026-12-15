(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;

  const { apiFetch, escapeHtml } = global.WSShared;

  function fmtClock(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleTimeString(global.WSI18n?.getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return iso;
    }
  }

  const ROLE_META = {
    user: { icon: 'ui-user', label: t('trajectory.user') },
    assistant: { icon: 'ui-bot', label: t('trajectory.assistant') },
    error: { icon: 'ui-error', label: t('trajectory.error') },
    tool_result: { icon: 'ui-inbox', label: t('trajectory.toolOutput') },
    system: { icon: 'ui-gear', label: t('trajectory.system') },
  };

  function iconHtml(name, size = 13) {
    return global.WSIcons?.render ? global.WSIcons.render(name, { size }) : '';
  }

  function fileIconHtml(file, size = 14) {
    return global.WSIcons?.renderFile ? global.WSIcons.renderFile(file, { size }) : '';
  }

  function createTrajectoryController({
    listEl,
    convLabelEl,
    badgeEl,
    followToggleEl,
    filterChipsEl,
    searchInputEl,
    refreshBtnEl,
    getConversationId,
    onOpenFile,
    showToast,
  }) {
    let steps = [];
    let lastBadgeCount = null;
    let sig = '';
    let resolvedConvId = '';
    let lastConvId = '';
    let convSource = '';
    let activeFilter = 'all';
    let searchQuery = '';
    let pollTimer = null;
    let searchDebounceTimer = null;
    let chunkRenderRaf = null;
    let renderSeq = 0;
    let visible = false;
    let destroyed = false;
    let hasLoaded = false;
    let needsRender = false;
    let refreshInFlight = false;
    let inFlightConvId = null;
    let queuedRefreshMode = null;
    let pendingScrollStep = null;
    const fullCache = new Map();
    const openDetailsKeys = new Set(); // 记录已展开折叠框的 key，避免单卡替换或刷新后丢失展开状态

    const FIRST_BATCH_SIZE = 120;
    const NEXT_BATCH_SIZE = 250;

    function cancelChunkRender() {
      if (chunkRenderRaf !== null) {
        global.cancelAnimationFrame?.(chunkRenderRaf);
        chunkRenderRaf = null;
      }
    }

    function cacheKeyFor(convId, stepIndex) {
      return `${convId || ''}:${stepIndex}`;
    }

    function putFullCache(convId, stepIndex, detail) {
      const k = cacheKeyFor(convId, stepIndex);
      fullCache.delete(k);
      fullCache.set(k, detail);
      while (fullCache.size > 50) {
        const oldestKey = fullCache.keys().next().value;
        fullCache.delete(oldestKey);
      }
    }

    // 惰性缓存步骤的可检索小写文本，避免每次搜索或增量筛选都反复执行 JSON.stringify
    function getSearchHaystack(step) {
      if (typeof step._searchHay === 'string') return step._searchHay;
      const parts = [step.content, step.thinking, step.error, step.type];
      if (Array.isArray(step.tool_calls)) {
        for (const t of step.tool_calls) {
          parts.push(t.name, t.summary);
          if (t.args && typeof t.args === 'object') {
            for (const [k, v] of Object.entries(t.args)) {
              parts.push(k, typeof v === 'string' ? v : JSON.stringify(v));
            }
          }
        }
      }
      step._searchHay = parts.filter(Boolean).join('\n').toLowerCase();
      return step._searchHay;
    }

    const mk = (tag, cls) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      return el;
    };

    function matchesFilter(step) {
      if (
        (activeFilter === 'user' && step.kind !== 'user') ||
        (activeFilter === 'assistant' && step.kind !== 'assistant') ||
        (activeFilter === 'thinking' && !step.thinking) ||
        (activeFilter === 'tools' && !(step.tool_calls?.length || step.kind === 'tool_result')) ||
        (activeFilter === 'error' && step.kind !== 'error')
      ) return false;
      return !searchQuery || getSearchHaystack(step).includes(searchQuery.toLowerCase());
    }

    function updateBadge() {
      const count = steps.length;
      badgeEl.classList.toggle('is-hidden', count <= 0);
      if (count > 0) badgeEl.textContent = String(count);
      if (lastBadgeCount !== null && count !== lastBadgeCount && count > 0) {
        global.WSPrismMotion?.popBadge?.(badgeEl);
      }
      lastBadgeCount = count;
    }

    function createLazyDetails({ detailKey, iconName, labelText, getBodyText }) {
      const det = mk('details', 'ws-step-details');
      const sum = mk('summary');
      sum.innerHTML = `${iconHtml(iconName, 13)}<span>${escapeHtml(labelText)}</span>`;
      det.appendChild(sum);
      let bodyEl = null;
      const mountBody = () => {
        if (bodyEl) return;
        bodyEl = mk('div', 'ws-step-details-body');
        bodyEl.textContent = getBodyText();
        det.appendChild(bodyEl);
      };
      if (openDetailsKeys.has(detailKey)) {
        det.open = true;
        mountBody();
      }
      det.addEventListener('toggle', () => {
        if (det.open) {
          openDetailsKeys.add(detailKey);
          mountBody();
        } else {
          openDetailsKeys.delete(detailKey);
        }
      });
      return det;
    }

    function renderStepCard(step) {
      const card = mk('article', `ws-step-card kind-${step.kind}`);
      card.dataset.stepIndex = String(step.step_index);

      const head = mk('div', 'ws-step-head');
      const meta = mk('div', 'ws-step-meta');
      const roleInfo = ROLE_META[step.kind] || { icon: 'ui-gear', label: step.type };
      meta.innerHTML = `<span class="ws-step-idx">#${step.step_index}</span>
        <span class="ws-step-role">${iconHtml(roleInfo.icon, 12)}<span>${escapeHtml(roleInfo.label)}</span></span>
        ${step.status ? `<span class="ws-step-time">${escapeHtml(step.status)}</span>` : ''}`;

      const time = mk('span', 'ws-step-time');
      time.textContent = fmtClock(step.created_at);
      time.title = step.created_at || '';

      head.append(meta, time);
      card.appendChild(head);

      const fullDetail = fullCache.get(cacheKeyFor(resolvedConvId, step.step_index));
      const contentText = fullDetail ? fullDetail.content : step.content;
      const thinkingText = fullDetail ? fullDetail.thinking : step.thinking;

      if (thinkingText) {
        const heading = step.thinkingHeading ? ` · ${step.thinkingHeading}` : '';
        card.appendChild(createLazyDetails({
          detailKey: `${step.step_index}:thinking`,
          iconName: 'ui-thinking',
          labelText: t('trajectory.thinkingHeading', { heading }),
          getBodyText: () => thinkingText,
        }));
      }

      if (step.tool_calls?.length) {
        step.tool_calls.forEach((tc, tcIdx) => {
          card.appendChild(createLazyDetails({
            detailKey: `${step.step_index}:tc:${tcIdx}`,
            iconName: 'ui-tool',
            labelText: tc.summary || tc.name,
            getBodyText: () => JSON.stringify(tc.args || {}, null, 2),
          }));
        });
      }

      if (step.kind === 'tool_result' && contentText) {
        card.appendChild(createLazyDetails({
          detailKey: `${step.step_index}:tool_result`,
          iconName: 'ui-inbox',
          labelText: t('trajectory.resultLength', { count: contentText.length }),
          getBodyText: () => contentText,
        }));
      } else if (contentText) {
        const body = mk('div', 'ws-step-body');
        body.textContent = contentText;
        card.appendChild(body);
      }

      if (step.error) {
        const errDiv = mk('div', 'ws-step-body');
        errDiv.style.color = 'var(--ws-danger)';
        errDiv.textContent = step.error;
        card.appendChild(errDiv);
      }

      if (step.hasFull && !fullDetail) {
        const btn = mk('button', 'ws-chip-btn');
        btn.type = 'button';
        btn.style.marginTop = '6px';
        btn.innerHTML = `${iconHtml('ui-expand', 12)}<span>${escapeHtml(t('trajectory.loadFull', { fields: step.truncated_fields.join(', ') }))}</span>`;
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          btn.textContent = t('trajectory.loadingFull');
          const reqConvId = resolvedConvId || getConversationId() || '';
          try {
            const r = await apiFetch(
              `/api/transcript/full?conversationId=${encodeURIComponent(reqConvId)}&stepIndex=${step.step_index}`,
              { method: 'GET' }
            );
            const json = await r.json();
            const returnedConv = json?.detail?.conversationId || reqConvId;
            if (resolvedConvId && returnedConv !== resolvedConvId) return;
            if (json?.success && json.detail) {
              putFullCache(resolvedConvId, step.step_index, json.detail);
              card.replaceWith(renderStepCard(step));
              showToast?.(json.detail.fromFullFile ? t('trajectory.fullFromFile') : t('trajectory.fullLoaded'));
            } else {
              btn.textContent = t('trajectory.fullMissing');
            }
          } catch (err) {
            btn.disabled = false;
            btn.textContent = t('trajectory.fullFailed', { error: err.message });
          }
        });
        card.appendChild(btn);
      }

      if (step.files?.length) {
        const filesBar = document.createElement('div');
        filesBar.className = 'ws-step-files';
        for (const f of step.files) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'ws-doc-pill';
          chip.title = t('trajectory.openFile', { path: f.path });
          chip.innerHTML = `<span class="ws-pill-icon">${fileIconHtml(f, 14)}</span><span class="ws-doc-pill-name">${escapeHtml(f.name)}</span>`;
          chip.addEventListener('click', () => onOpenFile?.(f));
          filesBar.appendChild(chip);
        }
        card.appendChild(filesBar);
      }

      return card;
    }

    function renderAll({ scrollBottom = false } = {}) {
      cancelChunkRender();
      const seq = ++renderSeq;
      const filtered = steps.filter(matchesFilter);
      listEl.innerHTML = '';
      updateBadge();

      if (!filtered.length) {
        if (canResolvePending()) pendingScrollStep = null;
        const empty = mk('div', 'ws-traj-empty');
        empty.textContent = steps.length ? t('trajectory.noMatches') : t('trajectory.empty');
        listEl.appendChild(empty);
        return;
      }

      const firstEnd = Math.min(FIRST_BATCH_SIZE, filtered.length);
      const frag = document.createDocumentFragment();
      for (let i = 0; i < firstEnd; i++) {
        frag.appendChild(renderStepCard(filtered[i]));
      }
      listEl.appendChild(frag);

      const finishScroll = () => {
        if (consumePending()) return;
        if (scrollBottom && followToggleEl?.checked) listEl.scrollTop = listEl.scrollHeight;
      };

      if (firstEnd >= filtered.length) {
        finishScroll();
        return;
      }

      if (pendingMatchesConv() && tryFocusStepCard(pendingScrollStep)) pendingScrollStep = null;

      let cursor = firstEnd;
      const mountNextBatch = () => {
        if (seq !== renderSeq) {
          chunkRenderRaf = null;
          return;
        }
        const batchEnd = Math.min(cursor + NEXT_BATCH_SIZE, filtered.length);
        const batchFrag = document.createDocumentFragment();
        for (let i = cursor; i < batchEnd; i++) batchFrag.appendChild(renderStepCard(filtered[i]));
        listEl.appendChild(batchFrag);
        cursor = batchEnd;
        if (pendingMatchesConv() && tryFocusStepCard(pendingScrollStep)) pendingScrollStep = null;
        if (cursor < filtered.length) {
          chunkRenderRaf = global.requestAnimationFrame(mountNextBatch);
        } else {
          chunkRenderRaf = null;
          finishScroll();
        }
      };
      chunkRenderRaf = global.requestAnimationFrame(mountNextBatch);
    }

    function appendSteps(newSteps, { scrollBottom = false } = {}) {
      updateBadge();
      if (!Array.isArray(newSteps) || !newSteps.length) return;
      if (chunkRenderRaf !== null) {
        renderAll({ scrollBottom });
        return;
      }
      const matching = newSteps.filter(matchesFilter);
      if (!matching.length) {
        consumePending();
        return;
      }
      listEl.querySelector('.ws-traj-empty')?.remove();
      const frag = document.createDocumentFragment();
      for (const s of matching) frag.appendChild(renderStepCard(s));
      listEl.appendChild(frag);
      if (consumePending()) return;
      if (scrollBottom && followToggleEl?.checked) listEl.scrollTop = listEl.scrollHeight;
    }

    function pendingMatchesConv() {
      if (pendingScrollStep == null || queuedRefreshMode) return false;
      const reqConv = getConversationId() || '';
      return !reqConv || resolvedConvId === reqConv;
    }

    function canResolvePending() {
      return chunkRenderRaf === null && pendingMatchesConv();
    }

    function consumePending() {
      if (!canResolvePending()) return false;
      const hit = tryFocusStepCard(pendingScrollStep);
      pendingScrollStep = null;
      return hit;
    }

    function syncConvLabel(count) {
      if (!resolvedConvId) {
        convLabelEl.textContent = t('trajectory.noActive');
        return;
      }
      const tag = convSource === 'host' ? t('trajectory.current') : t('trajectory.latest');
      convLabelEl.textContent = t('trajectory.conversationSummary', { label: tag, id: resolvedConvId.slice(0, 8), count });
      convLabelEl.title = resolvedConvId;
    }

    async function refresh({ force = false } = {}) {
      if (destroyed) return;
      if (refreshInFlight) {
        if (force) queuedRefreshMode = 'force';
        else if (!queuedRefreshMode) queuedRefreshMode = 'normal';
        return;
      }
      refreshInFlight = true;
      const convParam = getConversationId() || '';
      inFlightConvId = convParam;
      try {
        const r = await apiFetch(
          `/api/transcript/steps?conversationId=${encodeURIComponent(convParam)}&afterLine=${force ? 0 : steps.length}&sig=${encodeURIComponent(force ? '' : sig)}&force=${force ? '1' : '0'}`,
          { method: 'GET' }
        );
        if (destroyed || !r.ok) {
          if (!queuedRefreshMode) pendingScrollStep = null;
          return;
        }
        const data = await r.json();
        if (destroyed || !data?.success) {
          if (!queuedRefreshMode) pendingScrollStep = null;
          return;
        }

        hasLoaded = true;
        const nextConvId = data.conversationId || '';
        const convChanged = nextConvId !== lastConvId;
        if (convChanged || force) fullCache.clear();
        if (convChanged) {
          openDetailsKeys.clear();
          steps = [];
          sig = '';
        }
        lastConvId = nextConvId;
        resolvedConvId = nextConvId;
        convSource = data.source || '';
        syncConvLabel(steps.length || data.totalLines || 0);

        if (data.unchanged && !convChanged) {
          consumePending();
          return;
        }
        sig = data.sig || '';
        const canRender = visible || pendingScrollStep != null;

        if (data.reset || convChanged) {
          fullCache.clear();
          steps = data.steps || [];
          needsRender = !canRender;
          if (canRender) renderAll({ scrollBottom: true });
        } else if (Array.isArray(data.steps) && data.steps.length > 0) {
          steps.push(...data.steps);
          if (!canRender) needsRender = true;
          else if (needsRender) {
            needsRender = false;
            renderAll({ scrollBottom: true });
          } else {
            appendSteps(data.steps, { scrollBottom: true });
          }
        } else {
          consumePending();
        }
        syncConvLabel(steps.length);
      } catch (err) {
        if (!queuedRefreshMode) pendingScrollStep = null;
        if (!destroyed) console.warn('Transcript poll failed:', err);
      } finally {
        refreshInFlight = false;
        inFlightConvId = null;
        const nextMode = queuedRefreshMode;
        queuedRefreshMode = null;
        if (!destroyed && nextMode && (visible || pendingScrollStep != null)) {
          void refresh({ force: nextMode === 'force' });
        }
      }
    }

    filterChipsEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      activeFilter = btn.dataset.filter;
      for (const b of filterChipsEl.querySelectorAll('button[data-filter]')) {
        b.classList.toggle('is-active', b === btn);
      }
      global.WSPrismMotion?.syncContainer?.(filterChipsEl);
      renderAll();
    });

    searchInputEl?.addEventListener('input', () => {
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        searchQuery = searchInputEl.value.trim();
        renderAll();
      }, 120);
    });

    refreshBtnEl?.addEventListener('click', () => {
      global.WSPrismMotion?.triggerRefreshSpin?.(refreshBtnEl);
      refresh({ force: true });
    });

    function setVisible(v) {
      const wasVisible = visible;
      visible = Boolean(v);
      if (visible) {
        if (!wasVisible) global.WSPrismMotion?.syncContainer?.(filterChipsEl, { snap: true });
        if (needsRender) {
          needsRender = false;
          renderAll({ scrollBottom: true });
        }
        refresh();
        if (!pollTimer) {
          pollTimer = setInterval(() => {
            if (visible) refresh();
          }, 2500);
        }
      } else {
        queuedRefreshMode = null;
        pendingScrollStep = null;
        if (chunkRenderRaf !== null) {
          cancelChunkRender();
          needsRender = true;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    }

    function tryFocusStepCard(index) {
      const card = listEl.querySelector(`[data-step-index="${+index}"]`);
      if (!card) return false;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('is-v2-flash');
      setTimeout(() => card.classList.remove('is-v2-flash'), 900);
      return true;
    }

    function scrollToStep(index) {
      const target = Number(index);
      if (destroyed || !Number.isFinite(target)) return;
      const reqConv = getConversationId() || '';
      const convSynced = hasLoaded && (!reqConv || reqConv === resolvedConvId);
      if (!refreshInFlight && convSynced && tryFocusStepCard(target)) {
        pendingScrollStep = null;
        return;
      }
      pendingScrollStep = target;
      if (!refreshInFlight) {
        void refresh();
      } else if (!queuedRefreshMode && inFlightConvId !== reqConv) {
        queuedRefreshMode = 'normal';
      }
    }
    listEl.onwsstep = scrollToStep;
    return {
      scrollToStep,
      setVisible,
      refresh,
      destroy: () => {
        destroyed = true;
        queuedRefreshMode = null;
        pendingScrollStep = null;
        if (pollTimer) clearInterval(pollTimer);
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        cancelChunkRender();
      },
    };
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.createTrajectoryController = createTrajectoryController;
})(window);
