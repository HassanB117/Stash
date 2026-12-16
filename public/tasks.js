(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1048576).toFixed(1) + ' MiB';
    return (bytes / 1073741824).toFixed(2) + ' GiB';
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]);
  }

  function formatTaskTime(time) {
    return time ? new Date(time).toLocaleString() : 'None yet';
  }

  function badgeHtml(label, variant = '', icon = '') {
    const cls = variant ? `bui-badge bui-badge-${variant}` : 'bui-badge';
    const svg = icon && window.StashUI ? window.StashUI.iconSVG(icon) : '';
    return `<span class="${cls}">${svg}${escapeHtml(label)}</span>`;
  }

  const taskLabels = {
    scan: 'Library scan',
    cleanup: 'Cache cleanup',
    render: 'Render pass',
    thumbnail: 'Thumbnails',
    preview: 'Video previews',
    rendition: 'JPEG XR renditions',
    metadata: 'Metadata probes',
  };

  const cacheCategoryLabels = {
    thumbnail: 'thumbnails',
    preview: 'video previews',
    rendition: 'compatible JPEG XR images',
  };

  let cacheStatsFlight = null;
  let cacheRetryDelay = 5000;
  let pollTimer = null;
  let pollingRouteActive = false;
  let latestMediaWorkers = null;
  let taskActionPending = false;
  let workerLimitEdited = false;
  let settingsWorkerEdited = false;

  const workerField = $('taskWorkers');
  const settingsWorkerField = $('settingsWorkersInput');

  function isPollingRoute(route) {
    if (!route) return false;
    return route.name === 'tasks' || (route.name === 'settings' && (route.category === 'storage' || route.category === 'about' || route.category === 'rendering'));
  }

  function setBadge(el, text, variant, { live = false } = {}) {
    if (!el) return;
    el.className = (variant ? `bui-badge bui-badge-${variant}` : 'bui-badge') + (live ? ' bui-badge-live' : '');
    if (el.textContent !== text) el.textContent = text;
  }

  function renderCounterRow(el, task = {}) {
    if (!el) return;
    const pending = Number(task.pending || 0);
    const active = Number(task.active || 0);
    const completed = Number(task.completed || 0);
    const failed = Number(task.failed || 0);
    const skipped = Number(task.skipped || 0);
    el.innerHTML = [
      `<span><strong>${pending}</strong> queued</span>`,
      `<span><strong>${active}</strong> active</span>`,
      `<span><strong>${completed}</strong> completed</span>`,
      failed ? `<span class="bui-badge bui-badge-danger">${failed} failed</span>` : `<span><strong>0</strong> failed</span>`,
      `<span><strong>${skipped}</strong> skipped</span>`,
    ].join('');
  }

  function renderErrorList(container, errors) {
    if (!container) return;
    if (!errors || !errors.length) {
      container.innerHTML = '<span class="bui-hint">No recent errors.</span>';
      return;
    }
    container.innerHTML = errors.map(err => `
      <div class="error-log-item">
        <div class="error-log-head">
          ${badgeHtml(taskLabels[err.kind] || err.kind, 'danger')}
          <span>${escapeHtml(formatTaskTime(err.at))}</span>
        </div>
        <div class="error-log-msg">${escapeHtml(err.message)}</div>
      </div>
    `).join('');
  }

  function syncTaskControls() {
    const workers = latestMediaWorkers;
    const paused = Boolean(workers?.paused);

    const pauseBtn = $('taskPause');
    const pauseLabel = $('taskPauseLabel');
    if (pauseLabel) pauseLabel.textContent = paused ? 'Resume media jobs' : 'Pause media jobs';
    pauseBtn?.querySelector('use')?.setAttribute('href', `/assets/library-icons.svg#${paused ? 'Play' : 'Pause'}`);

    const retryLabel = $('taskRetryLabel');
    if (retryLabel) {
      retryLabel.textContent = workers?.retryable
        ? `Retry failed renders (${workers.retryable})`
        : 'Retry failed renders';
    }

    for (const id of ['taskPause', 'taskRescan', 'taskWorkersSave', 'taskRetry', 'settingsWorkersSave']) {
      const btn = $(id);
      if (!btn) continue;
      btn.disabled = !workers || taskActionPending;
    }

    if (workerField) {
      workerField.disabled = !workers;
      workerField.readOnly = taskActionPending;
      if (workers && !workerLimitEdited) workerField.value = workers.workerLimit;
    }
    if (settingsWorkerField) {
      settingsWorkerField.disabled = !workers;
      settingsWorkerField.readOnly = taskActionPending;
      if (workers && !settingsWorkerEdited) settingsWorkerField.value = workers.workerLimit;
    }
  }

  function renderDiagnostics(diagnostics, scan) {
    const { capabilities, engines, lastRenderPassAt, recentErrors } = diagnostics;

    const renderTool = (id, name) => {
      const el = $(id);
      if (!el) return;
      const tool = capabilities?.tools?.[name];
      if (!tool) {
        el.innerHTML = badgeHtml('Waiting for probe');
      } else if (tool.available) {
        el.innerHTML = badgeHtml('Available', 'success', 'CheckCircle2') +
          (tool.version ? `<span class="bui-mono bui-caption-1">${escapeHtml(tool.version)}</span>` : '');
      } else {
        el.innerHTML = badgeHtml('Unavailable', 'danger', 'AlertCircle');
      }
    };

    renderTool('diagFfmpeg', 'ffmpeg');
    renderTool('diagFfprobe', 'ffprobe');

    const jxrEl = $('diagJpegXr');
    if (jxrEl) {
      if (!capabilities) {
        jxrEl.innerHTML = badgeHtml('Waiting for probe');
      } else {
        const sdr = capabilities.jpegXr?.sdr;
        const hdr = capabilities.jpegXr?.hdr;
        jxrEl.innerHTML =
          badgeHtml(`SDR: ${sdr || 'unavailable'}`, sdr ? 'success' : 'warning') +
          badgeHtml(`scRGB: ${hdr || 'unavailable'}`, hdr ? 'accent' : 'warning');
      }
    }

    const hwEl = $('diagHardware');
    if (hwEl) {
      if (!capabilities?.hardware) hwEl.innerHTML = badgeHtml('Waiting for probe');
      else if (capabilities.hardware.length) {
        hwEl.innerHTML = capabilities.hardware.map(name => badgeHtml(name, 'accent')).join('');
      } else {
        hwEl.innerHTML = badgeHtml('None detected');
      }
    }

    const engEl = $('diagEngines');
    if (engEl) {
      const parts = [];
      parts.push(badgeHtml(`Selected: ${engines.selected || 'probing'} (${engines.mode})`, 'accent'));
      if (engines.softwareFallback) parts.push(badgeHtml('Software fallback', 'warning', 'TriangleAlert'));
      const actual = Object.entries(engines.actual || {}).map(([kind, res]) => `${taskLabels[kind] || kind}: ${res.engine}`);
      if (actual.length) parts.push(`<span class="bui-caption-1 bui-text-secondary">${escapeHtml(actual.join(' · '))}</span>`);
      engEl.innerHTML = parts.join('');
    }

    const lastScanEl = $('diagLastScan');
    if (lastScanEl) lastScanEl.textContent = formatTaskTime(scan.lastSuccessfulAt);
    const lastRenderEl = $('diagLastRender');
    if (lastRenderEl) lastRenderEl.textContent = formatTaskTime(lastRenderPassAt);

    renderErrorList($('aboutRecentErrors'), recentErrors);
    renderErrorList($('taskRecentErrors'), recentErrors);
  }

  function renderCacheStorage(stats) {
    const totalEl = $('cacheTotalStat');
    const tempEl = $('cacheTempStat');
    const orphanEl = $('cacheOrphanStat');
    const noteEl = $('cacheSummaryNote');

    if (stats.pending) {
      if (totalEl) totalEl.textContent = 'Measuring…';
      if (tempEl) tempEl.textContent = '—';
      if (orphanEl) orphanEl.textContent = '—';
      if (noteEl) noteEl.textContent = 'Waiting for the first cache measurement…';
      for (const id of ['cacheCatThumbnail', 'cacheCatPreview', 'cacheCatRendition']) {
        const el = $(id);
        if (el) el.textContent = 'Waiting for measurement…';
      }
      return;
    }

    if (totalEl) totalEl.textContent = formatBytes(stats.totalBytes);
    if (tempEl) tempEl.textContent = formatBytes(stats.temporaryBytes);
    if (orphanEl) {
      orphanEl.textContent = stats.orphanCount === null ? 'Pending scan' : String(stats.orphanCount);
    }
    if (noteEl) {
      noteEl.textContent = stats.measuredAt
        ? `Last measured ${formatTaskTime(stats.measuredAt)}.`
        : 'Cache inventory measured.';
    }

    const map = [
      ['thumbnail', 'cacheCatThumbnail'],
      ['preview', 'cacheCatPreview'],
      ['rendition', 'cacheCatRendition'],
    ];
    for (const [key, id] of map) {
      const el = $(id);
      const group = stats.categories?.[key];
      if (el && group) {
        el.textContent = `${group.count} ${group.count === 1 ? 'file' : 'files'} · ${formatBytes(group.bytes)}`;
      }
    }
  }

  function renderTaskStatus(stats) {
    const offlineBanner = $('tasksOfflineBanner');
    if (offlineBanner) offlineBanner.hidden = true;

    const { scan, mediaWorkers, metadata, cleanup, diagnostics, maxWorkers } = stats.tasks;

    // Overall header badge
    const overallBadge = $('tasksOverallBadge');
    if (mediaWorkers.paused) {
      setBadge(overallBadge, mediaWorkers.active ? 'Draining' : 'Paused', 'warning', { live: mediaWorkers.active > 0 });
    } else if (scan.active || mediaWorkers.active > 0 || mediaWorkers.pending > 0) {
      setBadge(overallBadge, 'Working', 'accent', { live: true });
    } else if (scan.status === 'unavailable') {
      setBadge(overallBadge, 'Library unavailable', 'danger');
    } else {
      setBadge(overallBadge, 'Idle · Ready', 'success');
    }

    // Scan card
    const scanMap = {
      waiting: ['Waiting', ''],
      healthy: ['Healthy', 'success'],
      partial: ['Partly available', 'warning'],
      unavailable: ['Unavailable', 'danger'],
    };
    const [scanLabel, scanVariant] = scanMap[scan.status] || ['Unknown', ''];
    setBadge($('scanHealthBadge'), scan.active ? 'Scanning' : scanLabel, scan.active ? 'accent' : scanVariant, { live: Boolean(scan.active) });
    const staleBadge = $('scanStaleBadge');
    if (staleBadge) staleBadge.hidden = !scan.stale;
    const scanLastTime = $('scanLastTime');
    if (scanLastTime) scanLastTime.textContent = `Last successful scan: ${formatTaskTime(scan.lastSuccessfulAt)}`;
    const scanProg = $('scanProgressWrap');
    if (scanProg) scanProg.hidden = !scan.active;
    renderCounterRow($('scanCounters'), scan);

    // Media workers card
    const workerState = mediaWorkers.paused
      ? (mediaWorkers.active ? ['Pausing', 'warning', true] : ['Paused', 'warning', false])
      : (mediaWorkers.active ? ['Rendering', 'accent', true] : ['Ready', 'success', false]);
    setBadge($('workerStateBadge'), workerState[0], workerState[1], { live: workerState[2] });

    const workerStatusEl = $('mediaWorkerStatus');
    if (workerStatusEl) {
      workerStatusEl.textContent = `${mediaWorkers.active} of ${mediaWorkers.workerLimit} workers active · ${mediaWorkers.pending} queued`;
    }

    // Render batch progress bar
    const batch = mediaWorkers.batch;
    const track = $('renderProgressTrack');
    const fill = $('renderProgressFill');
    const textEl = $('renderProgressText');
    const pctEl = $('renderProgressPct');
    if (batch && batch.total > 0) {
      const settled = Math.max(0, batch.total - batch.remaining);
      const pct = Math.min(100, Math.round((settled / batch.total) * 100));
      if (textEl) {
        textEl.textContent = `${settled} of ${batch.total} render jobs processed (${batch.failed} failed, ${batch.skipped} skipped)`;
      }
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (track) {
        track.hidden = false;
        track.setAttribute('aria-valuemax', String(batch.total));
        track.setAttribute('aria-valuenow', String(settled));
      }
      if (fill) fill.style.transform = `scaleX(${settled / batch.total})`;
    } else {
      if (textEl) textEl.textContent = 'No render batch active.';
      if (pctEl) pctEl.textContent = '';
      if (track) track.hidden = true;
    }

    // Per-category rows
    for (const kind of ['thumbnail', 'preview', 'rendition', 'metadata', 'cleanup']) {
      const counts = ({ metadata, cleanup })[kind] || mediaWorkers.kinds?.[kind];
      renderCounterRow($(kind + 'Tasks'), counts);
      const batchEl = $(kind + 'BatchMeta');
      if (batchEl) {
        const group = batch?.kinds?.[kind];
        batchEl.textContent = group
          ? `Current batch: ${group.total - group.remaining} of ${group.total} processed`
          : 'Background media worker queue';
      }
    }

    renderDiagnostics(diagnostics, scan);
    renderCacheStorage(stats);

    latestMediaWorkers = mediaWorkers;
    if (workerField) workerField.max = maxWorkers;
    if (settingsWorkerField) settingsWorkerField.max = maxWorkers;
    const hint = $('settingsWorkersHint');
    if (hint) hint.textContent = `Whole number between 1 and ${maxWorkers}.`;
    syncTaskControls();
  }

  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  function scheduleNextPoll() {
    stopPolling();
    if (!pollingRouteActive || document.hidden) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      loadCacheStats();
    }, cacheRetryDelay);
  }

  async function fetchCacheStats() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/cache', { signal: controller.signal });
      if (response.status === 401) { window.location.href = '/login'; return; }
      if (!response.ok) throw new Error();
      const stats = await response.json();
      cacheRetryDelay = 5000;
      renderTaskStatus(stats);
    } catch {
      cacheRetryDelay = Math.min(cacheRetryDelay * 2, 60000);
      const banner = $('tasksOfflineBanner');
      const bannerText = $('tasksOfflineText');
      if (banner && bannerText) {
        bannerText.textContent = latestMediaWorkers
          ? 'Status temporarily unavailable — showing the last known task counts.'
          : 'Background task status is currently unavailable.';
        banner.hidden = false;
      }
      const noteEl = $('cacheSummaryNote');
      if (noteEl) noteEl.textContent = 'Cache statistics unavailable.';
    } finally {
      clearTimeout(timeout);
      scheduleNextPoll();
    }
  }

  function loadCacheStats() {
    if (document.hidden || !pollingRouteActive) return;
    stopPolling();
    cacheStatsFlight ??= fetchCacheStats().finally(() => { cacheStatsFlight = null; });
    return cacheStatsFlight;
  }

  async function refreshTaskStatus() {
    await cacheStatsFlight;
    await loadCacheStats();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPolling();
    else if (pollingRouteActive) loadCacheStats();
  });

  async function manageTasks(action, body = {}, source = 'tasks') {
    if (taskActionPending) return;
    taskActionPending = true;
    syncTaskControls();
    const inlineMsg = source === 'settings' ? $('settingsWorkersMsg') : $('taskActionMsg');
    if (inlineMsg) {
      inlineMsg.hidden = false;
      inlineMsg.className = 'bui-inline-status';
      inlineMsg.textContent = action === 'rescan' ? 'Scanning library…' : 'Applying change…';
    }
    try {
      const response = await fetch('/api/tasks/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Task operation failed.');
      const message = {
        pause: 'Media jobs paused. Active jobs will finish draining.',
        resume: 'Media jobs resumed.',
        retry: result.scheduled ? `${result.scheduled} failed render ${result.scheduled === 1 ? 'job' : 'jobs'} queued for retry.` : 'No failed render jobs to retry.',
        rescan: result.status === 'partial' ? 'Rescan finished — part of the library is unavailable.' : 'Library rescan finished.',
        concurrency: `Media worker limit saved (${result.workerLimit}).`,
      }[action];
      if (action === 'concurrency') {
        workerLimitEdited = false;
        settingsWorkerEdited = false;
        if (latestMediaWorkers) latestMediaWorkers.workerLimit = result.workerLimit;
      }
      if ((action === 'pause' || action === 'resume') && latestMediaWorkers) {
        latestMediaWorkers.paused = result.paused;
      }
      if (inlineMsg) {
        inlineMsg.className = 'bui-inline-status ok';
        inlineMsg.textContent = message;
      }
      window.StashUI?.toast?.({ title: message, variant: 'success' });
      await refreshTaskStatus();
    } catch (err) {
      const errMsg = err.message || 'Task operation failed.';
      if (inlineMsg) {
        inlineMsg.className = 'bui-inline-status bad';
        inlineMsg.textContent = errMsg;
      }
      window.StashUI?.toast?.({ title: 'Task action failed', description: errMsg, variant: 'danger' });
    } finally {
      taskActionPending = false;
      syncTaskControls();
    }
  }

  $('taskPause')?.addEventListener('click', () => manageTasks(latestMediaWorkers?.paused ? 'resume' : 'pause'));
  $('taskRetry')?.addEventListener('click', () => manageTasks('retry'));
  $('taskRescan')?.addEventListener('click', () => manageTasks('rescan'));

  workerField?.addEventListener('input', () => { workerLimitEdited = true; });
  $('taskWorkersForm')?.addEventListener('submit', event => {
    event.preventDefault();
    manageTasks('concurrency', { workers: workerField.valueAsNumber }, 'tasks');
  });

  settingsWorkerField?.addEventListener('input', () => { settingsWorkerEdited = true; });
  $('settingsWorkersForm')?.addEventListener('submit', event => {
    event.preventDefault();
    manageTasks('concurrency', { workers: settingsWorkerField.valueAsNumber }, 'settings');
  });

  async function manageCache(category, action) {
    const label = cacheCategoryLabels[category] || category;
    const isRebuild = action === 'rebuild';
    const confirmed = await window.StashUI.confirmDialog({
      title: isRebuild ? `Rebuild cached ${label}?` : `Clear cached ${label}?`,
      description: isRebuild
        ? `Existing cached ${label} will be removed and queued for fresh background rendering. Original captures are never modified.`
        : `All cached ${label} will be deleted from managed cache storage. Original captures are never modified.`,
      confirmLabel: isRebuild ? 'Clear & rebuild' : 'Clear cache',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!confirmed) return;

    const buttons = document.querySelectorAll('[data-cache-action]');
    buttons.forEach(btn => { btn.disabled = true; });
    const footer = $('cacheFooter');
    const msg = $('cacheMsg');
    try {
      const response = await fetch(`/api/cache/${category}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Cache operation failed.');
      let text = `${result.removed} ${result.removed === 1 ? 'entry' : 'entries'} cleared.`;
      if (result.scheduled) text += ' Rebuild queued.';
      else if (isRebuild) text += ' Rebuild was superseded.';
      if (footer && msg) {
        footer.hidden = false;
        msg.className = 'bui-inline-status ok';
        msg.textContent = text;
      }
      window.StashUI?.toast?.({
        title: isRebuild ? 'Cache rebuild queued' : 'Cache cleared',
        description: text,
        variant: 'success',
      });
      await refreshTaskStatus();
    } catch (err) {
      const errMsg = err.message || 'Cache operation failed.';
      if (footer && msg) {
        footer.hidden = false;
        msg.className = 'bui-inline-status bad';
        msg.textContent = errMsg;
      }
      window.StashUI?.toast?.({ title: 'Cache operation failed', description: errMsg, variant: 'danger' });
    } finally {
      buttons.forEach(btn => { btn.disabled = false; });
    }
  }

  document.querySelectorAll('[data-cache-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      manageCache(btn.dataset.cacheCategory, btn.dataset.cacheAction);
    });
  });

  window.StashTasks = {
    setRoute(route) {
      const shouldPoll = isPollingRoute(route);
      if (shouldPoll === pollingRouteActive) {
        if (shouldPoll && !cacheStatsFlight && !pollTimer) loadCacheStats();
        return;
      }
      pollingRouteActive = shouldPoll;
      if (shouldPoll) {
        cacheRetryDelay = 5000;
        const footer = $('cacheFooter');
        if (footer) footer.hidden = true;
        loadCacheStats();
      } else {
        stopPolling();
      }
    },
    refresh: refreshTaskStatus,
  };
})();
