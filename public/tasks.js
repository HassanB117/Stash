(function () {
  const $ = id => document.getElementById(id);
  const settingsModal = $('settingsModal');

  function cacheSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
    return (bytes / 1048576).toFixed(1) + ' MiB';
  }

  let cacheStatsFlight = null;
  let cacheRetryDelay = 5000;
  let cacheRetryAt = 0;
  let latestMediaWorkers;
  let taskActionPending = false;
  let workerLimitEdited = false;
  const workerField = $('taskWorkers');
  const taskLabels = {
    scan: 'Library scan', migration: 'Legacy migration', cleanup: 'Cache cleanup', render: 'Render pass',
    thumbnail: 'Thumbnails', preview: 'Video previews', rendition: 'JPEG XR renditions', metadata: 'Metadata probes',
  };

  function updateStatusText(id, text) {
    const target = $(id);
    if (target.textContent !== text) target.textContent = text;
  }

  function updateProgress(id, visible, total, settled) {
    const progress = $(id);
    progress.hidden = !visible;
    if (total > 0) {
      progress.max = total;
      progress.value = settled;
    } else progress.removeAttribute('value');
  }

  function taskCounts(task = {}) {
    return [Number(task.pending || 0) + ' queued', Number(task.active || 0) + ' active',
      (task.completed ?? 0) + ' completed', (task.failed ?? 0) + ' failed', (task.skipped ?? 0) + ' skipped'].join(' · ');
  }

  function syncTaskControls() {
    const workers = latestMediaWorkers;
    updateStatusText('taskPause', workers?.paused ? 'Resume media jobs' : 'Pause media jobs');
    updateStatusText('taskRetry', workers?.retryable ? 'Retry failed renders (' + workers.retryable + ')' : 'Retry failed renders');
    for (const id of ['taskPause', 'taskRescan', 'taskWorkersSave', 'taskRetry']) {
      $(id).disabled = !workers;
      $(id).setAttribute('aria-disabled', String(!workers || taskActionPending));
    }
    workerField.disabled = !workers;
    workerField.readOnly = taskActionPending;
    if (workers && !workerLimitEdited) workerField.value = workers.workerLimit;
  }

  function formatTaskTime(time) { return time ? new Date(time).toLocaleString() : 'None yet'; }

  function renderTaskDiagnostics(diagnostics, scan) {
    const { capabilities, engines, lastRenderPassAt, recentErrors } = diagnostics;
    const toolText = name => {
      const tool = capabilities?.tools?.[name];
      return tool?.available ? 'Available' + (tool.version ? ' (' + tool.version + ')' : '') : tool ? 'Unavailable' : 'Waiting for probe';
    };
    updateStatusText('taskTools', 'FFmpeg · ' + toolText('ffmpeg') + ' · FFprobe · ' + toolText('ffprobe'));
    updateStatusText('taskDecoders', capabilities ? 'JPEG XR · SDR ' + (capabilities.jpegXr.sdr || 'unavailable') +
      ' · scRGB ' + (capabilities.jpegXr.hdr || 'unavailable') : 'JPEG XR · Waiting for probe');
    updateStatusText('taskHardware', 'Qualified hardware encoders · ' + (capabilities?.hardware ?
      capabilities.hardware.join(', ') || 'None detected' : 'Waiting for probe'));
    const actual = Object.entries(engines.actual).map(([kind, result]) => taskLabels[kind] + ' ' + result.engine);
    updateStatusText('taskEngines', 'Selected preview encoder · ' + (engines.selected || 'Waiting for probe') +
      ' (' + engines.mode + ') · Last published · ' + (actual.join(', ') || 'No output published yet') +
      (engines.softwareFallback ? ' · Software fallback' : ''));
    updateStatusText('taskLastWork', 'Last successful scan · ' + formatTaskTime(scan.lastSuccessfulAt) +
      ' · Last render pass · ' + formatTaskTime(lastRenderPassAt));
    updateStatusText('taskRecentErrors', recentErrors.length ? 'Recent errors\n' + recentErrors.map(error =>
      formatTaskTime(error.at) + ' · ' + taskLabels[error.kind] + ' · ' + error.message).join('\n') : 'No recent errors');
  }

  function renderTaskStatus(stats) {
    const { scan, mediaWorkers, metadata, cleanup, diagnostics, maxWorkers } = stats.tasks;
    const scanHealth = { waiting: 'Waiting for first scan', healthy: 'Library available',
      partial: 'Library partly available', unavailable: 'Library unavailable' }[scan.status];
    updateStatusText('scanStatus', ['Library scan', scan.active ? 'Scanning' : '',
      scan.active && scan.status === 'waiting' ? '' : scanHealth,
      scan.stale ? 'Showing the last known inventory' : '', taskCounts(scan)].filter(Boolean).join(' · '));
    updateProgress('scanProgress', scan.active);
    const workerState = mediaWorkers.paused ? (mediaWorkers.active ? 'Pausing after active jobs finish' : 'Paused') : 'Ready';
    updateStatusText('mediaWorkerStatus', 'Media jobs · ' + workerState + ' · ' + mediaWorkers.pending + ' queued · ' +
      mediaWorkers.active + ' active (worker limit ' + mediaWorkers.workerLimit + ')');
    const batch = mediaWorkers.batch;
    const settled = batch && batch.total - batch.remaining;
    updateStatusText('renderProgressText', batch ? 'Admitted render jobs · ' + settled + ' of ' + batch.total +
      ' processed (' + batch.failed + ' failed, ' + batch.skipped + ' skipped)' : 'No render jobs admitted yet');
    updateProgress('renderProgress', Boolean(batch), batch?.total, settled);
    for (const kind of ['thumbnail', 'preview', 'rendition', 'metadata', 'cleanup']) {
      const counts = ({ metadata, cleanup })[kind] || mediaWorkers.kinds[kind];
      const group = batch?.kinds[kind];
      updateStatusText(kind + 'Tasks', taskLabels[kind] + ' · ' + taskCounts(counts) +
        (group ? ' · Latest queue ' + (group.total - group.remaining) + ' of ' + group.total + ' processed' : ''));
    }
    const m = stats.migration;
    const progress = m.total === null ? m.processed + ' processed (total unknown)' : m.processed + ' of ' + m.total + ' processed';
    const activeMigration = ['discovering', 'inventory', 'checking'].includes(m.stage);
    updateStatusText('migrationStats', 'Legacy migration · ' + m.stage + ' · ' + progress + ' · ' + m.discovered + ' discovered · ' +
      m.migrated + ' migrated · ' + m.regenerationRequired + ' require regeneration (' +
      m.replacementsReady + ' ready, ' + m.ambiguous + ' ambiguous, ' + m.invalid + ' invalid) · ' +
      m.unmatched + ' unmatched · confirmed orphans ' + (m.orphaned ?? 'unknown') + ' · ' + m.failed + ' failed' +
      (m.reason ? ' · ' + m.reason : ''));
    updateProgress('migrationProgress', m.total > 0 || (activeMigration && m.total === null), m.total, m.processed);
    renderTaskDiagnostics(diagnostics, scan);
    latestMediaWorkers = mediaWorkers;
    workerField.max = maxWorkers;
    syncTaskControls();
  }

  async function fetchCacheStats() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/cache', { signal: controller.signal });
      if (!response.ok) throw new Error();
      const stats = await response.json();
      renderTaskStatus(stats);
      cacheRetryDelay = 5000;
      cacheRetryAt = 0;
      if (stats.pending) { updateStatusText('cacheStats', 'Waiting for the first cache measurement'); return; }
      const group = stats.categories[$('cacheCategory').value];
      const orphans = stats.orphanCount === null ? 'Orphans awaiting verified inventory' :
        stats.orphanCount + ' confirmed orphans';
      updateStatusText('cacheStats', group.count + (group.count === 1 ? ' file (' : ' files (') + cacheSize(group.bytes) + ') · Total ' +
        cacheSize(stats.totalBytes) + ' · Temporary ' + cacheSize(stats.temporaryBytes) +
        ' · Legacy ' + cacheSize(stats.legacyBytes) + ' · ' + orphans);
    } catch {
      cacheRetryDelay = Math.min(cacheRetryDelay * 2, 60000);
      cacheRetryAt = Date.now() + cacheRetryDelay;
      updateStatusText('scanStatus', latestMediaWorkers ? 'Status unavailable · Showing the last known task counts' : 'Background task status unavailable');
      updateStatusText('cacheStats', 'Cache statistics unavailable');
    } finally { clearTimeout(timeout); }
  }

  function loadCacheStats() {
    if (document.hidden || !settingsModal.classList.contains('open')) return;
    cacheStatsFlight ??= fetchCacheStats().finally(() => { cacheStatsFlight = null; });
    return cacheStatsFlight;
  }

  async function refreshTaskStatus() {
    await cacheStatsFlight;
    await loadCacheStats();
  }

  setInterval(() => {
    if (Date.now() >= cacheRetryAt) loadCacheStats();
  }, 5000);

  async function manageTasks(action, body = {}) {
    if (taskActionPending) return;
    taskActionPending = true;
    syncTaskControls();
    updateStatusText('taskActionMsg', action === 'rescan' ? 'Scanning library…' : 'Applying task change…');
    try {
      const response = await fetch('/api/tasks/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Task operation failed.');
      const message = {
        pause: 'Media jobs paused. Active jobs can finish.', resume: 'Media jobs resumed.',
        retry: result.scheduled ? result.scheduled + ' failed render jobs queued for retry.' : 'No failed render jobs to retry.',
        rescan: result.status === 'partial' ? 'Rescan finished. Part of the library is unavailable.' : 'Rescan finished.',
        concurrency: 'Media worker limit saved.',
      }[action];
      if (action === 'concurrency') {
        workerLimitEdited = false;
        latestMediaWorkers.workerLimit = result.workerLimit;
      }
      if (action === 'pause' || action === 'resume') latestMediaWorkers.paused = result.paused;
      updateStatusText('taskActionMsg', message);
      await refreshTaskStatus();
    } catch (err) { updateStatusText('taskActionMsg', err.message || 'Task operation failed.'); }
    finally {
      taskActionPending = false;
      syncTaskControls();
    }
  }

  $('taskPause').addEventListener('click', () => manageTasks(latestMediaWorkers.paused ? 'resume' : 'pause'));
  $('taskRetry').addEventListener('click', () => manageTasks('retry'));
  $('taskRescan').addEventListener('click', () => manageTasks('rescan'));
  workerField.addEventListener('input', () => { workerLimitEdited = true; });
  $('taskWorkersForm').addEventListener('submit', event => {
    event.preventDefault();
    manageTasks('concurrency', { workers: workerField.valueAsNumber });
  });

  $('cacheCategory').addEventListener('change', loadCacheStats);
  async function manageCache(action) {
    const select = $('cacheCategory');
    const category = select.value;
    const label = select.selectedOptions[0].textContent.toLowerCase();
    const question = action === 'clear' ? 'Clear all cached ' + label + '?' :
      'Clear all cached ' + label + ' and queue available replacements?';
    if (!window.confirm(question)) return;
    const msg = $('cacheMsg');
    $('cacheClear').disabled = $('cacheRebuild').disabled = true;
    try {
      const response = await fetch('/api/cache/' + category + '/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Cache operation failed');
      msg.textContent = result.removed + (result.removed === 1 ? ' entry cleared.' : ' entries cleared.');
      if (result.scheduled) msg.textContent += ' Rebuild queued.';
      else if (action === 'rebuild') msg.textContent += ' Rebuild was superseded.';
      await refreshTaskStatus();
    } catch (err) { msg.textContent = err.message || 'Cache operation failed'; }
    finally { $('cacheClear').disabled = $('cacheRebuild').disabled = false; }
  }

  $('cacheClear').addEventListener('click', () => manageCache('clear'));
  $('cacheRebuild').addEventListener('click', () => manageCache('rebuild'));
  settingsModal.addEventListener('stash:settings-open', () => {
    $('cacheMsg').textContent = '';
    loadCacheStats();
  });
})();
