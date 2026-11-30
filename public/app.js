(function () {
  let allCaptures = {};
  let currentItem = null;
  let currentVariant = null;
  let groupFavorites = Object.create(null);
  let currentDrillGame = null;
  let favorites = new Set();
  let siteUrl = '';
  const metaCache = new Map();
  let recentItems = [];
  let recentTotal = 0;
  let physicalTotal = 0;
  let libraryHealth = 'healthy';
  let recentWindow = 0;
  let captureTimezone = '';
  let dateEditor;
  let renderedRecentCount = 0;
  let recentLoading = false;
  let lightboxQueue = [];
  let lightboxIndex = -1;
  let lightboxOrigin;
  let platformFilter = 'All';
  let gameMeta = {};
  let capturesVersion = '';
  let refreshInFlight = null;

  // Lazily fetch duration for video tile badges when they scroll into view
  var durObserver = typeof IntersectionObserver !== 'undefined' && new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      var badge = entry.target;
      durObserver.unobserve(badge);
      var p = badge.dataset.durPath;
      const key = badge.dataset.durRevision;
      if (!p || !key) return;
      requestMetadata(p, key).then(meta => {
        if (meta?.duration) setDurationBadge(badge, meta.duration);
      });

    });
  }, { rootMargin: '200px' });

  // Lazily set background-image on game card art when it scrolls into view
  var artObserver = typeof IntersectionObserver !== 'undefined' && new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      var el = entry.target;
      artObserver.unobserve(el);
      var bg = el.dataset.bg;
      if (bg) {
        el.style.backgroundImage = "url('" + bg + "')";
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        delete el.dataset.bg;
      }
    });
  }, { rootMargin: '200px' });

  const RECENT_PAGE_SIZE = 120;

  function $(id) { return document.getElementById(id); }
  function withRefreshParam(url, force) {
    return force ? url + (url.indexOf('?') === -1 ? '?' : '&') + 'refresh=1' : url;
  }

  function setDurationBadge(badge, label) {
    var text = badge && badge.querySelector('.badge-text');
    if (text) text.textContent = label;
    else if (badge) badge.textContent = '▶ ' + label;
  }

  const grid            = $('grid');
  const lightbox        = $('lightbox');
  const dateModal       = $('dateModal');
  const lbContent       = $('lbContent');
  const lbMeta          = $('lbMeta');
  const shareModal      = $('shareModal');
  const settingsModal   = $('settingsModal');
  const shareUrlEl      = $('shareUrl');
  const recentMoreBtn   = $('recentMoreBtn');
  const recentShownCount = $('recentShownCount');
  const refreshBtn      = $('refreshBtn');
  const syncStatus      = $('syncStatus');

  // ── Tab switching ──────────────────────────────────────────────────────
  var tabRecent    = $('tabRecent');
  var tabGames     = $('tabGames');
  var tabStarred   = $('tabStarred');
  var panelRecent  = $('panelRecent');
  var panelGames   = $('panelGames');
  var panelStarred = $('panelStarred');

  function setTab(name) {
    [
      { key: 'recent', tab: tabRecent, panel: panelRecent, mobile: $('mTabRecent') },
      { key: 'games', tab: tabGames, panel: panelGames, mobile: $('mTabGames') },
      { key: 'starred', tab: tabStarred, panel: panelStarred, mobile: $('mTabStarred') },
    ].forEach(function (entry) {
      var active = name === entry.key;
      entry.tab.classList.toggle('active', active);
      entry.tab.setAttribute('aria-selected', active ? 'true' : 'false');
      entry.panel.classList.toggle('active', active);
      entry.panel.hidden = !active;
      if (entry.mobile) {
        entry.mobile.classList.toggle('active', active);
        entry.mobile.setAttribute('aria-selected', active ? 'true' : 'false');
      }
    });
    if (name === 'games') showLibrary();
    else currentDrillGame = null;
    if (name === 'starred') renderStarredGrid();
  }

  tabRecent.addEventListener('click', function () { setTab('recent'); });
  tabGames.addEventListener('click', function () { setTab('games'); });
  tabStarred.addEventListener('click', function () { setTab('starred'); });
  if (recentMoreBtn) {
    recentMoreBtn.addEventListener('click', function () { loadRecentNextPage(); });
  }

  // ── Drilldown helpers ─────────────────────────────────────────────────
  var gamesLibrary  = $('gamesLibrary');
  var gameDrilldown = $('gameDrilldown');
  var drilldownGrid = $('drilldownGrid');

  function showLibrary() {
    gamesLibrary.hidden = false;
    gameDrilldown.hidden = true;
    currentDrillGame = null;
  }

  function showDrilldown(game, focus = true) {
    currentDrillGame = game;
    gamesLibrary.hidden = true;
    gameDrilldown.hidden = false;
    var dn = (gameMeta[game] && gameMeta[game].displayName) || game;
    $('drilldownTitle').textContent = dn.toUpperCase();
    var items = allCaptures[game] || [];
    $('drilldownCount').textContent = items.length + ' CAPTURES';
    renderDrilldownGrid(game, items);
    if (focus) $('backToGames').focus({ preventScroll: true });
  }

  $('backToGames').addEventListener('click', showLibrary);

  // ── Config & captures ─────────────────────────────────────────────────
  async function loadConfig() {
    const res = await fetch('/api/config');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const cfg = await res.json();
    siteUrl = cfg.siteUrl || '';
    $('hello').textContent = cfg.username + "'s archive";
    $('folderLabel').textContent = cfg.capturesPath;
    $('folderInput').value = cfg.capturesPath;
    $('siteUrlInput').value = cfg.siteUrl || '';
    $('groupCaptures').checked = cfg.groupCaptures !== false;
    captureTimezone = cfg.captureTimezone || '';
    $('captureTimezone').value = captureTimezone;
    populateSecuritySection(cfg);
  }

  function populateSecuritySection(cfg) {
    const tpSel = $('trustProxySelect');
    const tpHops = $('trustProxyHops');
    const csSel = $('cookieSecureSelect');
    const notice = $('securityEnvNotice');
    const saveBtn = $('saveSecurityBtn');
    if (!tpSel || !csSel) return;

    const tpEnv = !!cfg.trustProxyManagedByEnv;
    const csEnv = !!cfg.cookieSecureManagedByEnv;

    const tp = cfg.trustProxy;
    if (tp === true) { tpSel.value = 'on'; tpHops.style.display = 'none'; }
    else if (Number.isInteger(tp) && tp >= 1) { tpSel.value = 'hops'; tpHops.value = tp; tpHops.style.display = ''; }
    else { tpSel.value = 'off'; tpHops.style.display = 'none'; }

    const cs = cfg.cookieSecure;
    csSel.value = cs === true ? 'true' : cs === false ? 'false' : 'auto';

    tpSel.disabled = tpEnv;
    tpHops.disabled = tpEnv;
    csSel.disabled = csEnv;
    saveBtn.disabled = tpEnv && csEnv;

    const managed = [];
    if (tpEnv) managed.push('TRUST_PROXY');
    if (csEnv) managed.push('SESSION_COOKIE_SECURE');
    if (managed.length) {
      notice.textContent = '⚠ managed by env: ' + managed.join(', ');
      notice.className = 'settings-msg bad';
      notice.style.display = '';
    } else {
      notice.style.display = 'none';
    }
  }

  async function loadFavorites() {
    const res = await fetch('/api/favorites?view=gallery');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const data = await res.json();
    favorites = new Set(data.files);
    groupFavorites = Object.assign(Object.create(null), data.groups);
  }

  function updateLibraryHealth(status, stale = false) {
    libraryHealth = status;
    const warning = $('libraryWarning');
    const message = {
      partial: stale ? 'Parts of the capture library are unavailable. Showing the last available results.' :
        'Parts of the capture library could not be read.',
      unavailable: stale ? 'Capture storage is unavailable. Showing the last available results.' :
        'Capture storage is unavailable. Check the library path or mount.',
      connection: 'Connection to Stash was interrupted. Showing the last available results.',
    }[status] || '';
    if (warning.textContent !== message) warning.textContent = message;
    warning.hidden = !message;
    updateRefreshButton();
  }

  async function loadRecentNextPage() {
    if (recentLoading || recentItems.length >= recentTotal) return;
    const offset = recentItems.length;
    const revision = capturesVersion;
    recentWindow = offset + RECENT_PAGE_SIZE;
    recentLoading = true;
    updateRefreshButton();
    updateRecentMoreButton();
    try {
      const query = new URLSearchParams({ view: 'gallery', offset, limit: RECENT_PAGE_SIZE, revision });
      const response = await fetch('/api/captures/recent?' + query);
      if (response.status === 401) { window.location.href = '/login'; return; }
      if (response.status === 409) { await refreshLibrary(false); return; }
      if (!response.ok) throw new Error('Could not load captures');
      const page = await response.json();
      if (revision !== capturesVersion || offset !== recentItems.length) return;
      if (page.revision !== revision) { await refreshLibrary(false); return; }
      const seen = new Set(recentItems.map(item => item.path));
      recentItems.push(...page.items.filter(item => !seen.has(item.path)));
      recentTotal = page.total;
      physicalTotal = page.physicalTotal ?? page.total;
      renderRecentGrid({ append: true });
      updateCounts();
    } catch { updateLibraryHealth('connection'); }
    finally {
      recentLoading = false;
      updateRecentMoreButton();
      updateRefreshButton();
    }
  }

  function updateCounts() {
    var games = Object.keys(allCaptures);
    var total = 0;
    games.forEach(function (g) { total += allCaptures[g].length; });
    // Prefer server-reported Recent total once we've loaded a page; falls back to allCaptures tally
    var recentCount = recentTotal || total;
    $('recentCount').textContent = recentCount;
    $('gamesCount').textContent  = games.length;
    const starredCount = Object.values(allCaptures).reduce((sum, files) => sum + files.filter(isStarred).length, 0);
    $('starredCount').textContent = starredCount;
    $('groupingCounts').textContent = recentCount + (recentCount === 1 ? ' gallery item · ' : ' gallery items · ') +
      physicalTotal + (physicalTotal === 1 ? ' original file' : ' original files');
    // Mobile tab badges
    var mbr = $('mBadgeRecent');
    if (mbr) {
      mbr.textContent = recentCount || '';
      $('mBadgeGames').textContent   = games.length || '';
      $('mBadgeStarred').textContent = starredCount || '';
    }
  }

  function isStarred(item) {
    if (!item.groupId) return favorites.has(item.path);
    return groupFavorites[item.groupId] ?? (favorites.has(item.variants.png.path) || favorites.has(item.variants.jpegXr.path));
  }

  function syncActivePanelsAfterReload() {
    if (panelStarred.classList.contains('active')) renderStarredGrid();
    if (currentDrillGame && allCaptures[currentDrillGame]?.length) showDrilldown(currentDrillGame, false);
    else if (currentDrillGame && libraryHealth === 'healthy') showLibrary();
  }

  function visibleLibrary() {
    if (panelRecent.classList.contains('active')) return grid;
    if (panelStarred.classList.contains('active')) return $('starredGrid');
    return currentDrillGame ? drilldownGrid : $('gamesGrid');
  }

  function libraryScroller(container) {
    for (let element = container; element && element !== document.body; element = element.parentElement) {
      if (element.scrollHeight > element.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) return element;
    }
    return document.scrollingElement;
  }

  function savedLibraryPosition(container) {
    const tiles = [...container.querySelectorAll('[data-library-key]')];
    const scroller = libraryScroller(container);
    const top = Math.max(0, document.querySelector('header').getBoundingClientRect().bottom, scroller.getBoundingClientRect().top);
    const anchor = tiles.find(tile => tile.getBoundingClientRect().bottom > top);
    const focus = document.activeElement?.closest('[data-library-key]');
    const opener = lightbox._returnFocus?.closest('[data-library-key]');
    return { key: anchor?.dataset.libraryKey, top: anchor?.getBoundingClientRect().top,
      focus: focus && container.contains(focus) ? focus.dataset.libraryKey : null,
      focusedStar: document.activeElement?.classList.contains('tile-star'),
      opener: opener && container.contains(opener) ? opener.dataset.libraryKey : null };
  }

  function restoreLibraryPosition(position) {
    const container = visibleLibrary();
    const tiles = [...container.querySelectorAll('[data-library-key]')];
    const find = key => key && tiles.find(tile => tile.dataset.libraryKey === key);
    const anchor = find(position.key);
    if (anchor) libraryScroller(container).scrollBy({ top: anchor.getBoundingClientRect().top - position.top, behavior: 'instant' });
    const focused = find(position.focus);
    if (focused) (position.focusedStar ? focused.querySelector('.tile-star') || focused : focused).focus({ preventScroll: true });
    if (position.opener) lightbox._returnFocus = find(position.opener) || tiles[0];
  }

  function updateRefreshButton() {
    const busy = !!refreshInFlight || recentLoading;
    if (refreshBtn) {
      refreshBtn.disabled = busy;
      refreshBtn.setAttribute('aria-busy', String(busy));
      const label = refreshBtn.querySelector('.btn-label');
      if (label) label.textContent = busy ? 'SYNCING...' : 'REFRESH';
    }
    const label = busy ? 'SYNCING' : libraryHealth === 'healthy' ? 'LIVE' : libraryHealth === 'partial' ? 'PARTIAL' : 'OFFLINE';
    if (syncStatus && syncStatus.textContent !== label) syncStatus.textContent = label;
  }

  async function refreshLibrary(force) {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async function () {
      try {
        const res = await fetch(withRefreshParam('/api/captures?view=gallery', force));
        if (res.status === 401) { window.location.href = '/login'; return; }
        if (!res.ok) throw new Error('Could not sync library');
        const games = await res.json();
        const position = savedLibraryPosition(visibleLibrary());
        updateLibraryHealth(res.headers.get('X-Library-Health') || 'healthy', res.headers.get('X-Library-Stale') === 'true');
        const revision = res.headers.get('X-Capture-Revision');
        if (!force && revision === capturesVersion && recentItems.length >= Math.min(recentWindow, recentTotal)) return;
        allCaptures = games;
        capturesVersion = revision;
        gameMeta = Object.fromEntries(Object.keys(games).map(game => [game, parsePlatform(game)]));
        const items = Object.entries(games).flatMap(([game, files]) => files.map(file => ({ ...file, game }))).sort(compareCaptureDates);
        recentTotal = items.length;
        physicalTotal = items.reduce((count, item) => count + (item.variants ? 2 : 1), 0);
        recentItems = items.slice(0, Math.max(RECENT_PAGE_SIZE, recentWindow, recentItems.length));
        renderedRecentCount = 0;
        renderRecentGrid();
        updateCounts();
        renderPlatformPills();
        renderFilteredGames();
        syncActivePanelsAfterReload();
        syncLightboxQueue();
        restoreLibraryPosition(position);
      } catch { updateLibraryHealth('connection'); }
    })().finally(function () {
      refreshInFlight = null;
      updateRefreshButton();
    });
    updateRefreshButton();
    return refreshInFlight;
  }

  function openDialog(el, focusTarget) {
    if (!el) return;
    var wasOpen = el.classList.contains('open');
    if (!wasOpen) el._returnFocus = document.activeElement;
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    if (wasOpen) return;
    setTimeout(function () {
      var target = focusTarget || el.querySelector('button, input, select, [tabindex]:not([tabindex="-1"])');
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
    }, 0);
  }

  function closeDialog(el, restoreFocus) {
    if (!el) return;
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
    if (restoreFocus === false) return;
    var target = el._returnFocus;
    if (target && document.contains(target) && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c];
    });
  }

  function renderEmptyState(title, copy) {
    return '<div class="empty-state">' +
      '<div class="empty-title">' + escapeHtml(title) + '</div>' +
      '<div class="empty-copy">' + escapeHtml(copy) + '</div>' +
    '</div>';
  }

  function parsePlatform(folderName) {
    var idx = folderName.lastIndexOf(' - ');
    if (idx === -1) return { displayName: folderName, platform: null };
    return { displayName: folderName.slice(0, idx), platform: folderName.slice(idx + 3) };
  }

  function platformBrandKey(platform) {
    var value = String(platform || '').toLowerCase();
    if (value.includes('xbox')) return 'xbox';
    if (value.includes('playstation')) return 'playstation';
    if (value.includes('nintendo')) return 'nintendo';
    return '';
  }

  function renderPlatformPills() {
    var pillsEl = $('platformPills');
    if (!pillsEl) return;
    var platforms = [];
    Object.values(gameMeta).forEach(function (m) {
      if (m.platform && platforms.indexOf(m.platform) === -1) platforms.push(m.platform);
    });
    platforms.sort();
    if (platforms.length === 0) { pillsEl.hidden = true; return; }
    pillsEl.hidden = false;
    var tags = ['All'].concat(platforms);
    pillsEl.innerHTML = tags.map(function (p) {
      var brand = platformBrandKey(p);
      var brandClass = brand ? ' platform-pill-branded platform-pill-' + brand : '';
      return '<button class="platform-pill' + brandClass + (p === platformFilter ? ' active' : '') +
             '" type="button" aria-pressed="' + (p === platformFilter ? 'true' : 'false') +
             '" data-platform="' + escapeHtml(p) + '">' + escapeHtml(p) + '</button>';
    }).join('');
    pillsEl.querySelectorAll('.platform-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        platformFilter = btn.dataset.platform;
        renderPlatformPills();
        renderFilteredGames();
      });
    });
  }

  // ── Recent grid ───────────────────────────────────────────────────────
  function renderRecentGrid(opts) {
    opts = opts || {};
    if (recentItems.length === 0) {
      grid.innerHTML = renderEmptyState('NO CAPTURES DETECTED', 'Add screenshots or clips to your capture folder, then refresh the archive.');
      renderedRecentCount = 0;
      updateRecentMoreButton();
      return;
    }

    if (!opts.append || renderedRecentCount === 0) {
      var scrollTop = grid.scrollTop;
      grid.innerHTML = recentItems.map(function (item, i) {
        return renderTileHTML(item, i);
      }).join('');
      attachTileEvents(grid, recentItems);
      renderedRecentCount = recentItems.length;
      grid.scrollTop = scrollTop;
    } else {
      var startIdx = renderedRecentCount;
      var fresh = recentItems.slice(startIdx);
      if (fresh.length > 0) {
        var html = fresh.map(function (item, i) {
          return renderTileHTML(item, startIdx + i);
        }).join('');
        grid.insertAdjacentHTML('beforeend', html);
        // attachTileEvents is idempotent (marks bound tiles), so new tiles get handlers
        attachTileEvents(grid, recentItems);
        renderedRecentCount = recentItems.length;
      }
    }

    updateRecentMoreButton();
  }

  function updateRecentMoreButton() {
    if (recentShownCount) {
      if (recentItems.length === 0) {
        recentShownCount.textContent = '';
      } else {
        recentShownCount.textContent = recentItems.length + ' / ' + recentTotal + ' SHOWN';
      }
    }
    if (recentMoreBtn) {
      var moreLeft = recentItems.length < recentTotal;
      recentMoreBtn.style.display = moreLeft ? '' : 'none';
      recentMoreBtn.disabled = !moreLeft || recentLoading;
      recentMoreBtn.textContent = recentLoading ? 'LOADING...' : (moreLeft ? 'LOAD MORE' : 'ALL LOADED');
    }
  }

  // ── Starred grid ──────────────────────────────────────────────────────
  function starredItems() {
    var items = [];
    var games = Object.keys(allCaptures).sort();
    games.forEach(function (g) {
      allCaptures[g].forEach(function (f) {
        if (isStarred(f)) items.push(Object.assign({}, f, { game: g }));
      });
    });
    return items.sort(compareCaptureDates);
  }

  function renderStarredGrid() {
    const items = starredItems();
    var sg = $('starredGrid');
    if (items.length === 0) {
      sg.innerHTML = renderEmptyState('NO STARRED CAPTURES', 'Star captures from the grid or viewer to build a quick highlight shelf.');
      return;
    }
    sg.innerHTML = items.map(function (item, i) { return renderTileHTML(item, i); }).join('');
    attachTileEvents(sg, items);
  }

  // ── Drilldown grid ────────────────────────────────────────────────────
  function renderDrilldownGrid(game, rawItems) {
    var items = rawItems.map(function (f) { return Object.assign({}, f, { game: game }); });
    if (items.length === 0) {
      drilldownGrid.innerHTML = renderEmptyState('NO CAPTURES', 'This game folder is present, but no supported capture files were found.');
      return;
    }
    drilldownGrid.innerHTML = items.map(function (item, i) {
      return renderTileHTML(item, i);
    }).join('');
    attachTileEvents(drilldownGrid, items);
  }

  // ── Shared tile renderer ──────────────────────────────────────────────
  function renderTileHTML(item, i) {
    var fileUrl    = '/files/'   + encodeURIComponent(item.path);
    var thumbUrl   = '/thumb/'   + encodeURIComponent(item.path) + '?v=' + item.sourceRevision;
    var previewUrl = '/preview/' + encodeURIComponent(item.path) + '?v=' + item.sourceRevision;
    var date       = formatDate(item.capturedAt ?? item.mtime);
    var starred    = isStarred(item);
    var gameLabel   = ((gameMeta[item.game] && gameMeta[item.game].displayName) || parsePlatform(item.game).displayName).toUpperCase();
    var safeName    = escapeHtml(item.name);
    var safePath    = escapeHtml(item.path);
    var tileLabel   = escapeHtml(gameLabel.slice(0, 24));
    var pairLabel   = item.groupId ? '<span class="badge">PNG + JXR</span>' : '';
    var ariaLabel   = escapeHtml('Open ' + item.name + ' from ' + gameLabel);
    var jpegXr     = /\.jxr$/i.test(item.path);
    var media      = item.type === 'video'
      ? '<video poster="' + thumbUrl + '" muted loop preload="none" playsinline data-src="' + previewUrl + '" data-file="' + fileUrl + '"></video><div class="badge" data-dur-badge data-dur-path="' + safePath + '" data-dur-revision="' + item.sourceRevision + '"><span class="badge-icon" aria-hidden="true">▶</span><span class="badge-text">CLIP</span></div>'
      : '<img src="' + thumbUrl + (jpegXr ? '&amp;jxr=3' : '') + '" alt="' + safeName + '" loading="lazy"' +
        (jpegXr ? ' data-jxr-thumb><span class="jpeg-xr-placeholder" hidden>JPEG XR · Preview unavailable</span>' :
          ' data-fallback="' + fileUrl + '">');
    return '<div class="tile" role="button" tabindex="0" data-index="' + i + '" data-library-key="' + safePath + '" aria-label="' + ariaLabel + '">' +
      '<button type="button" class="tile-star' + (starred ? ' starred' : '') +
        '" data-path="' + safePath + '" data-group="' + escapeHtml(item.groupId || '') + '" aria-label="' + (starred ? 'Unstar ' : 'Star ') + safeName +
        '" title="' + (starred ? 'Unstar capture' : 'Star capture') + '">' + (starred ? '★' : '☆') + '</button>' +
      media + pairLabel +
      '<div class="tile-label">' +
        '<span class="tile-title">' + tileLabel + '</span>' +
        '<span class="tile-date">' + date + '</span>' +
      '</div>' +
    '</div>';
  }

  function attachTileEvents(container, items) {
    container.querySelectorAll('.tile').forEach(function (tile) {
      if (tile.dataset.tileBound) return;
      tile.dataset.tileBound = '1';
      var idx  = parseInt(tile.dataset.index, 10);
      var item = items[idx];

      var starBtn = tile.querySelector('.tile-star');
      starBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleFavorite(item);
      });

      const jxrThumb = tile.querySelector('[data-jxr-thumb]');
      if (jxrThumb) {
        const showPlaceholder = () => {
          jxrThumb.hidden = true;
          tile.querySelector('.jpeg-xr-placeholder').hidden = false;
        };
        jxrThumb.addEventListener('error', showPlaceholder, { once: true });
        if (jxrThumb.complete && jxrThumb.naturalWidth === 0) showPlaceholder();
      }
      var img = tile.querySelector('img[data-fallback]');
      if (img) {
        img.addEventListener('error', function () {
          if (this.src !== this.dataset.fallback) this.src = this.dataset.fallback;
        });
      }

      if (item.type === 'video') {
        var video = tile.querySelector('video');
        tile.addEventListener('mouseenter', function () {
          tile._hovered = true;
          if (video && !video.src) {
            video.src = video.dataset.src || '';
            video.load();
            video.addEventListener('canplay', function () {
              if (tile._hovered) video.play().catch(function () {});
            }, { once: true });
          } else if (video) {
            video.play().catch(function () {});
          }
        });
        tile.addEventListener('mouseleave', function () {
          tile._hovered = false;
          if (!video) return;
          video.pause();
          try { video.currentTime = 0; } catch (e) {}
        });
      }
      tile.addEventListener('click', function () { openLightbox(item, items, idx, container.id, tile); });
      tile.addEventListener('keydown', function (e) {
        if (e.target !== tile) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openLightbox(item, items, idx, container.id, tile);
      });
    });
    if (durObserver) {
      container.querySelectorAll('[data-dur-badge]').forEach(function (b) {
        if (b.dataset.durObserved) return;
        b.dataset.durObserved = '1';
        durObserver.observe(b);
      });
    }
  }


  async function toggleFavorite(item) {
    const filePath = item.path;
    try {
      var res = await fetch('/api/favorites/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, groupId: item.groupId }),
      });
      var data = await res.json();
      if (res.status === 409) { await refreshLibrary(true); return; }
      if (!res.ok) return;
      if (item.groupId) groupFavorites[item.groupId] = data.starred;
      else if (data.starred) favorites.add(filePath);
      else favorites.delete(filePath);
      document.querySelectorAll('.tile-star').forEach(function (btn) {
        if (btn.dataset.path === filePath && btn.dataset.group === (item.groupId || '')) {
          btn.textContent = data.starred ? '★' : '☆';
          btn.classList.toggle('starred', data.starred);
          btn.setAttribute('aria-label', data.starred ? 'Unstar capture' : 'Star capture');
          btn.title = data.starred ? 'Unstar capture' : 'Star capture';
        }
      });
      if (currentItem && currentItem.path === filePath && currentItem.groupId === item.groupId) {
        var lbStar = $('lbStar');
        lbStar.textContent = data.starred ? '★ STARRED' : '☆ STAR';
        lbStar.classList.toggle('starred', data.starred);
        lbStar.setAttribute('aria-label', data.starred ? 'Unstar capture' : 'Star capture');
      }
      updateCounts();
      syncActivePanelsAfterReload();
    } catch {}
  }

  function compareCaptureDates(a, b) {
    return (b.capturedAt ?? b.mtime) - (a.capturedAt ?? a.mtime) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  function formatDate(instant, year) {
    return new Date(instant).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', ...(year && { year: 'numeric' }),
      ...(captureTimezone && { timeZone: captureTimezone }),
    });
  }

  function dateLine(instant, zone) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    }).format(instant);
  }

  function dateSourceLabel(value) {
    return { manual: 'Manual correction', filename: 'Filename', embedded: 'Embedded capture metadata', mtime: 'File modification time' }[value];
  }

  // ── Games library grid ────────────────────────────────────────────────
  var gamesGridEl    = $('gamesGrid');
  var gamesSearchEl  = $('gamesSearch');
  var gamesCountEl   = $('gamesCountLabel');

  gamesSearchEl.addEventListener('input', renderFilteredGames);

  function renderFilteredGames() {
    var q     = gamesSearchEl.value.trim().toLowerCase();
    var games = Object.keys(allCaptures).sort().filter(function (g) {
      var dn = (gameMeta[g] && gameMeta[g].displayName) || g;
      return dn.toLowerCase().includes(q) || g.toLowerCase().includes(q);
    });
    gamesCountEl.textContent = q ? games.length + ' RESULTS' : '';
    renderGamesGrid(games);
  }

  function renderGamesGrid(games) {
    if (platformFilter !== 'All') {
      games = games.filter(function (g) { return gameMeta[g] && gameMeta[g].platform === platformFilter; });
    }
    if (gamesCountEl) {
      var q = gamesSearchEl ? gamesSearchEl.value.trim() : '';
      gamesCountEl.textContent = q ? games.length + ' RESULTS' : games.length + (games.length === 1 ? ' GAME' : ' GAMES');
    }
    if (games.length === 0) {
      gamesGridEl.innerHTML = renderEmptyState('NO GAMES FOUND', 'Try a different search or platform filter.');
      return;
    }
    games = [...games].sort((a, b) => compareCaptureDates(allCaptures[a][0], allCaptures[b][0]));
    gamesGridEl.innerHTML = games.map(function (game) {
      var displayName = (gameMeta[game] && gameMeta[game].displayName) || game;
      var items   = allCaptures[game] || [];
      var count   = items.length;
      var hasClip = items.some(function (i) { return i.type === 'video'; });
      const latest = items[0];
      var date    = latest ? formatDate(latest.capturedAt ?? latest.mtime) : '';

      // Use actual thumbnail if available
      var artItem = items.find(function (i) { return i.type === 'image'; }) || items[0];
      var thumbUrl = artItem ? '/thumb/' + encodeURIComponent(artItem.path) + '?v=' + artItem.sourceRevision : null;

      var artHtml;
      if (thumbUrl) {
        var safeThumb = thumbUrl.replace(/'/g, '%27');
        artHtml = '<div class="game-card-art" data-bg="' + safeThumb + '">' +
          '<div style="position:absolute;inset:0;background:linear-gradient(transparent 30%,rgba(0,0,0,0.75))"></div>' +
          '</div>';
      } else {
        var n   = game.length;
        var ang = (n * 17) % 180;
        var sl  = (n * 13) % 90 + 20;
        var a1  = n * 7 % 8;       var b1 = n * 11 % 60 + 20;
        var a2  = n * 3 % 15 + 10; var b2 = n * 7 % 40 + 40;
        var a3  = n * 9 % 20 + 20; var b3 = n * 5 % 30 + 10;
        var a4  = n * 11 % 20 + 35;var b4 = n * 13 % 50 + 30;
        var a5  = n * 7 % 15 + 50; var b5 = n * 11 % 25 + 5;
        var a6  = n * 13 % 15 + 65;var b6 = n * 7 % 40 + 30;
        var a7  = n * 5 % 15 + 78; var b7 = n * 9 % 35 + 20;
        var a8  = 95;               var b8 = n * 11 % 40 + 35;
        var hue   = (n * 47 + game.charCodeAt(0) * 3) % 360;
        var sil = 'polygon(0 100%,' + a1 + '% ' + b1 + '%,' + a2 + '% ' + b2 + '%,' +
                  a3 + '% ' + b3 + '%,' + a4 + '% ' + b4 + '%,' + a5 + '% ' + b5 + '%,' +
                  a6 + '% ' + b6 + '%,' + a7 + '% ' + b7 + '%,' + a8 + '% ' + b8 + '%,100% 100%)';
        artHtml = '<div class="game-card-art" style="background:linear-gradient(' + ang + 'deg,hsl(' + hue + ',45%,18%),hsl(' + hue + ',30%,8%))">' +
          '<div style="position:absolute;inset:0;background:repeating-linear-gradient(' + sl + 'deg,hsla(' + hue + ',60%,50%,0.06) 0px,hsla(' + hue + ',60%,50%,0.06) 1px,transparent 1px,transparent ' + (6 + n % 6) + 'px)"></div>' +
          '<div style="position:absolute;bottom:0;left:0;right:0;height:55%;background:linear-gradient(transparent,hsl(' + hue + ',40%,6%))"></div>' +
          '<div style="position:absolute;bottom:0;left:5%;right:5%;height:40%;background:hsl(' + hue + ',30%,10%);clip-path:' + sil + '"></div>' +
          '</div>';
      }

      return '<div class="game-card" role="button" tabindex="0" data-library-key="' + escapeHtml(game) + '" data-game="' + escapeHtml(game) +
        '" aria-label="Open ' + escapeHtml(displayName) + ', ' + count + (count === 1 ? ' capture' : ' captures') + '">' +
        artHtml +
        '<div class="game-card-info">' +
          '<div class="game-card-name">' + escapeHtml(displayName) + '</div>' +
          '<div class="game-card-meta">' +
            '<span>' + count + (count === 1 ? ' CAPTURE' : ' CAPTURES') + (hasClip ? ' · CLIPS' : '') + '</span>' +
            '<span>' + date + '</span>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    gamesGridEl.querySelectorAll('.game-card').forEach(function (card) {
      card.addEventListener('click', function () {
        showDrilldown(card.dataset.game);
      });
      card.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        showDrilldown(card.dataset.game);
      });
    });
    if (artObserver) {
      gamesGridEl.querySelectorAll('[data-bg]').forEach(function (el) { artObserver.observe(el); });
    }
  }

  // ── Lightbox ──────────────────────────────────────────────────────────
  function updateNavArrows() {
    var prevBtn = $('lbPrev');
    var nextBtn = $('lbNext');
    if (!prevBtn || !nextBtn) return;
    if (lightboxQueue.length <= 1) { prevBtn.hidden = true; nextBtn.hidden = true; return; }
    prevBtn.hidden = lightboxIndex <= 0;
    nextBtn.hidden = lightboxIndex >= lightboxQueue.length - 1;
  }

  function navigateLightbox(delta) {
    var newIdx = lightboxIndex + delta;
    if (newIdx < 0 || newIdx >= lightboxQueue.length) return;
    openLightbox(lightboxQueue[newIdx], lightboxQueue, newIdx, lightboxOrigin);
  }

  function openLightbox(item, queue, idx, origin, opener) {
    lightboxOrigin = origin;
    currentItem = item;
    // Keep navigation stable until a complete refresh reconciles this viewer.
    lightboxQueue = queue ? queue.slice() : [];
    lightboxIndex = (idx !== undefined) ? idx : -1;

    const variant = $('lbVariant');
    variant.hidden = !item.groupId;
    variant.value = 'png';
    showVariant(item.variants?.png || item);

    updateLightboxInfo(item);
    updateNavArrows();
    lbMeta.hidden = false;
    openDialog(lightbox, $('lbClose'));
    if (opener) lightbox._returnFocus = opener;
  }

  function updateLightboxInfo(item) {
    var parsedGame = gameMeta[item.game] || parsePlatform(item.game);
    var displayGame = parsedGame.displayName || item.game;
    var platform = parsedGame.platform || item.platform || '';
    $('lbGame').textContent = displayGame.toUpperCase();
    $('lbPlatform').textContent = platform.toUpperCase();
    $('lbPlatform').hidden = !platform;
    $('lbPlatformSep').hidden = !platform;
    $('lbDate').textContent = formatDate(item.capturedAt ?? item.mtime, true);

    var starred = isStarred(item);
    $('lbStar').textContent = starred ? '★ STARRED' : '☆ STAR';
    $('lbStar').classList.toggle('starred', starred);
    $('lbStar').setAttribute('aria-label', starred ? 'Unstar capture' : 'Star capture');

  }

  function syncLightboxQueue() {
    if (!currentItem || !currentVariant) return;
    let queue = recentItems;
    if (lightboxOrigin === 'starredGrid') queue = starredItems();
    if (lightboxOrigin === 'drilldownGrid') {
      queue = (allCaptures[currentItem.game] || []).map(item => ({ ...item, game: currentItem.game }));
    }
    const index = queue.findIndex(item => (item.variants ? Object.values(item.variants) : [item])
      .some(file => file.path === currentVariant.path && file.sourceRevision === currentVariant.sourceRevision));
    if (index < 0) return;
    lightboxQueue = queue.slice();
    lightboxIndex = index;
    const item = lightboxQueue[index];
    const selection = Object.entries(item.variants || {}).find(([, file]) => file.path === currentVariant.path);
    currentItem = item;
    currentVariant = selection?.[1] || item;
    $('lbVariant').hidden = !item.groupId;
    if (selection) $('lbVariant').value = selection[0];
    $('lbDownload').hidden = !/\.jxr$/i.test(currentVariant.path) && !item.groupId;
    updateLightboxInfo(item);
    updateNavArrows();
    if ($('lbTechnical').open) fetchFileMeta(currentVariant);
  }

  function showVariant(variant) {
    currentVariant = variant;
    const fileUrl = '/files/' + encodeURIComponent(variant.path);
    const jpegXr = /\.jxr$/i.test(variant.path);
    const download = $('lbDownload');
    download.href = fileUrl;
    download.download = variant.name;
    download.hidden = !jpegXr && !currentItem.groupId;
    lbContent.replaceChildren();
    if (variant.type === 'video') {
      lbContent.appendChild(buildVideoPlayer(fileUrl));
    } else if (jpegXr) {
      lbContent.appendChild(buildJpegXrViewer(variant.name, '/rendition/' + encodeURIComponent(variant.path)));
    } else {
      const img = document.createElement('img');
      img.src = fileUrl;
      img.alt = variant.name;
      lbContent.appendChild(img);
    }
    $('lbName').textContent = variant.name;
    $('lbDetail').hidden = true;
    $('lbMetaSep2').hidden = true;
    $('lbTechnical').open = false;
    $('lbTechnicalFields').replaceChildren();
    $('lbTechnicalStatus').textContent = 'Reading original metadata…';
    fetchFileMeta(variant);
  }

  $('lbVariant').addEventListener('change', function () {
    const variant = currentItem?.variants?.[this.value];
    if (variant) showVariant(variant);
  });

  function closeLightbox() {
    var vid = lbContent.querySelector('.vplayer-video');
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      try { vid.load(); } catch (e) {}
    }
    if (document.fullscreenElement) document.exitFullscreen();
    if (!lightbox._returnFocus?.isConnected && lightboxOrigin && currentItem) {
      const origin = $(lightboxOrigin);
      const tiles = origin ? [...origin.querySelectorAll('[data-library-key]')] : [];
      lightbox._returnFocus = tiles.find(tile => tile.dataset.libraryKey === currentItem.path) || tiles[0];
    }
    closeDialog(lightbox);
    lbContent.innerHTML = '';
    lbMeta.hidden = true;
    $('lbPlatform').hidden = true;
    $('lbPlatformSep').hidden = true;
    $('lbDetail').hidden = true;
    $('lbMetaSep2').hidden = true;
    currentItem = null;
    currentVariant = null;
    lightboxQueue = [];
    lightboxIndex = -1;
  }

  function requestMetadata(path, key) {
    const cached = metaCache.get(key);
    if (cached?.until > Date.now()) return cached.promise;
    const entry = { until: Infinity };
    entry.promise = fetch('/api/file-meta?path=' + encodeURIComponent(path))
      .then(response => response.ok ? response.json() : null)
      .then(meta => meta?.sourceRevision === key ? meta : null)
      .catch(() => null)
      .then(meta => {
        if (!meta?.metadataAvailable) entry.until = Date.now() + 30000;
        return meta;
      });
    metaCache.delete(key);
    metaCache.set(key, entry);
    if (metaCache.size > 500) metaCache.delete(metaCache.keys().next().value);
    return entry.promise;
  }

  async function fetchFileMeta(file) {
    const key = file.sourceRevision;
    const m = await requestMetadata(file.path, key);
    if (currentVariant?.sourceRevision !== key) return;
    $('lbTechnicalStatus').textContent = !m ? 'Original metadata is unavailable.' :
      m.metadataAvailable ? '' : 'Only basic file details are available.';
    if (!m) return;
    const resolution = m.width && m.height ? m.width + ' × ' + m.height : '';
    const parts = [m.size, resolution, m.duration].filter(Boolean);
    $('lbDetail').textContent = parts.join(' · ');
    $('lbDetail').hidden = false;
    $('lbMetaSep2').hidden = false;

    const rate = value => value && Number(value.toFixed(3)) + ' fps';
    const bitrate = value => value && Math.round(value / 1000).toLocaleString() + ' kbps';
    const audio = m.audio;
    const embedded = m.embeddedCreation;
    const fields = [
      ['Original', m.filename], ['Size', m.bytes?.toLocaleString() + ' bytes'], ['Resolution', resolution],
      ['Format', m.format || m.container], ['Video codec', m.type === 'video' && m.codec], ['Duration', m.duration],
      ['Average frame rate', rate(m.averageFrameRate)], ['Nominal frame rate', rate(m.nominalFrameRate)],
      ['Video stream bitrate', bitrate(m.streamBitrate)], ['Container bitrate', bitrate(m.containerBitrate)],
      ['Pixel format', m.pixelFormat], ['Bit depth', m.bitDepth], ['Color profile', m.colorProfile],
      ['Color space', m.colorSpace], ['Color primaries', m.colorPrimaries], ['Transfer', m.colorTransfer],
      ['Dynamic range', m.dynamicRange], ['Audio codec', audio?.codec], ['Audio channels', audio?.channels],
      ['Audio sample rate', audio?.sampleRate && audio.sampleRate.toLocaleString() + ' Hz'],
      ['Embedded creation date', embedded && [embedded.value, embedded.offset, embedded.source].filter(Boolean).join(' · ')],
      ['Capture date', Number.isFinite(currentVariant.capturedAt ?? m.capturedAt) &&
        dateLine(currentVariant.capturedAt ?? m.capturedAt, captureTimezone || 'UTC')],
      ['Date source', dateSourceLabel(currentVariant.dateSource || m.dateSource)],
      ['Original variants', m.variants?.map(variant => variant.name).join(', ')],
    ];
    const list = $('lbTechnicalFields');
    list.replaceChildren();
    for (const [label, value] of fields) {
      if (!value) continue;
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      list.append(term, detail);
    }
  }

  function describeDate(details) {
    const zone = details.editingZone;
    $('dateDetected').textContent = dateLine(details.detectedAt, zone);
    $('dateModified').textContent = dateLine(details.mtime, zone);
    const evidence = details.dateEvidence;
    const source = [dateSourceLabel(details.detectedSource),
      details.detectedSource === 'filename' ? evidence.filenameFormat : evidence.embeddedTag, details.detectedZone]
      .filter(Boolean).join(' · ');
    const status = { 'timezone-required': 'Filename needs a capture timezone',
      ambiguous: 'Filename falls in a repeated local hour', nonexistent: 'Filename falls in a skipped local hour',
      'ambiguous-date-order': 'Filename has an ambiguous date order',
      invalid: 'Filename date is invalid', future: 'Filename date is in the future' }[evidence.filenameStatus];
    $('dateEvidence').textContent = (details.dateSource === 'manual' ? 'Manual correction. Detected from ' : '') +
      source + (details.detectedSource !== 'filename' && status ? '. ' + status + '.' : '');
    // Prefill with an explicit instant. An entered wall time uses the
    // library timezone shown below and is validated on the server.
    $('dateInput').value = new Date(details.capturedAt).toISOString();
    $('dateHint').textContent = 'Use YYYY-MM-DD HH:mm:ss in ' + zone + ', or add Z or a UTC offset.';
    $('dateReset').disabled = details.dateSource !== 'manual';
    $('dateSave').disabled = false;
    $('dateInput').disabled = false;
  }

  async function openDateEditor() {
    const item = currentVariant;
    if (!item) return;
    const context = { path: item.path };
    dateEditor = context;
    $('dateOriginal').textContent = item.name;
    $('dateMsg').textContent = 'Loading capture date…';
    $('dateHint').textContent = '';
    $('dateInput').value = '';
    ['dateDetected', 'dateModified', 'dateEvidence'].forEach(id => { $(id).textContent = '—'; });
    ['dateReset', 'dateSave', 'dateInput'].forEach(id => { $(id).disabled = true; });
    openDialog(dateModal, $('dateClose'));
    try {
      const response = await fetch('/api/capture-date?path=' + encodeURIComponent(item.path));
      if (!response.ok) throw new Error('Capture date unavailable.');
      const details = await response.json();
      if (dateEditor !== context) return;
      context.details = details;
      describeDate(details);
      $('dateMsg').textContent = '';
      $('dateInput').focus();
    } catch {
      if (dateEditor === context) $('dateMsg').textContent = 'Capture date unavailable.';
    }
  }

  function closeDateEditor() {
    dateEditor = null;
    closeDialog(dateModal);
  }

  async function saveDate(value) {
    const context = dateEditor;
    if (!context?.details || context.saving) return;
    context.saving = true;
    $('dateSave').disabled = $('dateReset').disabled = true;
    try {
      const response = await fetch('/api/capture-date', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: context.path, sourceId: context.details.sourceId, value }),
      });
      const details = await response.json();
      if (!response.ok) throw new Error(details.error || 'Could not save capture date.');
      if (dateEditor === context) {
        context.details = details;
        describeDate(details);
        $('dateMsg').textContent = value === null ? 'Detected capture date restored.' : 'Capture date saved.';
      }
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(false);
    } catch (err) {
      if (dateEditor === context) $('dateMsg').textContent = err.message;
    } finally {
      context.saving = false;
      if (dateEditor === context) {
        $('dateSave').disabled = false;
        $('dateReset').disabled = context.details.dateSource !== 'manual';
      }
    }
  }

  $('lbDate').addEventListener('click', openDateEditor);
  $('dateClose').addEventListener('click', closeDateEditor);
  dateModal.addEventListener('click', event => { if (event.target === dateModal) closeDateEditor(); });
  $('dateForm').addEventListener('submit', event => { event.preventDefault(); saveDate($('dateInput').value); });
  $('dateReset').addEventListener('click', () => saveDate(null));

  $('lbClose').addEventListener('click', closeLightbox);
  $('lbPrev').addEventListener('click', function (e) { e.stopPropagation(); navigateLightbox(-1); });
  $('lbNext').addEventListener('click', function (e) { e.stopPropagation(); navigateLightbox(+1); });
  lightbox.addEventListener('click', function (e) {
    if (e.target === lightbox) closeLightbox();
  });

  $('lbStar').addEventListener('click', function () {
    if (!currentItem) return;
    toggleFavorite(currentItem);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Tab' && dateModal.classList.contains('open')) {
      const focusable = [...dateModal.querySelectorAll('input:not(:disabled), button:not(:disabled)')];
      const edge = e.shiftKey ? focusable[0] : focusable.at(-1);
      if (document.activeElement === edge) {
        e.preventDefault();
        (e.shiftKey ? focusable.at(-1) : focusable[0]).focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (dateModal.classList.contains('open'))          closeDateEditor();
      else if (shareModal.classList.contains('open'))    closeDialog(shareModal);
      else if (settingsModal.classList.contains('open')) closeDialog(settingsModal);
      else if (lightbox.classList.contains('open') && $('lbTechnical').open) {
        $('lbTechnical').open = false;
        $('lbTechnical').querySelector('summary').focus();
      }
      else if (lightbox.classList.contains('open'))      closeLightbox();
      else if (currentDrillGame)                         showLibrary();
      return;
    }
    // ←/→ always navigate items; j/l seek video ±5s; space/k play-pause; m mute; f fullscreen
    if (!lightbox.classList.contains('open') || shareModal.classList.contains('open') || dateModal.classList.contains('open')) return;
    var activeTag = document.activeElement && document.activeElement.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || activeTag === 'SUMMARY') return;
    var vid = lbContent.querySelector('.vplayer-video');
    if (e.key === 'ArrowLeft')  { e.preventDefault(); navigateLightbox(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); navigateLightbox(+1); return; }
    if (!vid) return;
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      if (vid.paused || vid.ended) vid.play().catch(function () {}); else vid.pause();
    } else if (e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      vid.currentTime = Math.max(0, vid.currentTime - 5);
    } else if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      vid.currentTime = Math.min(vid.duration || 0, vid.currentTime + 5);
    } else if (e.key === 'm' || e.key === 'M') {
      vid.muted = !vid.muted;
    } else if (e.key === 'f' || e.key === 'F') {
      var player = lbContent.querySelector('.vplayer');
      if (!player) return;
      if (document.fullscreenElement) document.exitFullscreen();
      else if (player.requestFullscreen) player.requestFullscreen();
    }
  });

  // ── Share ──────────────────────────────────────────────────────────────
  $('lbShare').addEventListener('click', async function () {
    if (!currentVariant) return;
    const filePath = currentVariant.path;
    try {
      var res = await fetch('/api/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath }),
      });
      var data = await res.json();
      if (!res.ok) { alert(data.error || 'failed'); return; }
      shareUrlEl.value = data.url.startsWith('http') ? data.url : window.location.origin + data.url;
      openDialog(shareModal, shareUrlEl);
    } catch { alert('share failed'); }
  });

  $('copyBtn').addEventListener('click', function () {
    shareUrlEl.select();
    navigator.clipboard.writeText(shareUrlEl.value).then(function () {
      $('copyBtn').textContent = '✓ COPIED';
      setTimeout(function () { $('copyBtn').textContent = '⊕ COPY'; }, 1500);
    });
  });

  $('shareClose').addEventListener('click', function () { closeDialog(shareModal); });
  shareModal.addEventListener('click', function (e) { if (e.target === shareModal) closeDialog(shareModal); });

  // ── Settings ───────────────────────────────────────────────────────────
  async function loadRenderCapabilities() {
    var hardwareLabel = $('hardwareLabel');
    var hardwareDesc  = $('hardwareDesc');
    var hardwareSelect = $('hardwareDeviceSelect');
    try {
      var res = await fetch('/api/render-capabilities');
      if (!res.ok) throw new Error('bad response');
      var data = await res.json();
      var hardwareRadio = document.querySelector('input[name="settingsRenderMode"][value="hardware"]');
      var softwareRadio = document.querySelector('input[name="settingsRenderMode"][value="software"]');
      hardwareSelect.innerHTML = '';
      var autoOption = document.createElement('option');
      autoOption.value = 'auto';
      autoOption.textContent = data.best ? 'Auto (' + data.best.label + ')' : 'Auto';
      hardwareSelect.appendChild(autoOption);
      (data.available || []).forEach(function (target) {
        var option = document.createElement('option');
        option.value = target.id;
        option.textContent = target.label;
        hardwareSelect.appendChild(option);
      });
      if (data.best) {
        hardwareLabel.textContent = '(' + data.best.label + ')';
        hardwareDesc.textContent  = 'detected: ' + data.best.name;
        hardwareRadio.disabled = false;
        hardwareSelect.disabled = false;
      } else {
        hardwareLabel.textContent = '(unavailable)';
        var ffmpeg = data.mediaTools && data.mediaTools.ffmpeg;
        hardwareDesc.textContent  = ffmpeg && !ffmpeg.available
          ? (ffmpeg.error || 'ffmpeg is not available on the server PATH')
          : 'no hardware encoder detected on ' + ((data.platform && data.platform.label) || 'this server');
        hardwareRadio.disabled = true;
        hardwareSelect.disabled = true;
      }
      hardwareSelect.value = data.hardwareDevice || 'auto';
      if (hardwareSelect.value !== (data.hardwareDevice || 'auto')) hardwareSelect.value = 'auto';
      var current = data.current === 'hardware' && !hardwareRadio.disabled ? 'hardware' : 'software';
      (current === 'hardware' ? hardwareRadio : softwareRadio).checked = true;
    } catch {
      $('renderMsg').textContent = '✗ could not load render capabilities';
      $('renderMsg').className = 'settings-msg bad';
    }
  }

  function cacheSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
    return (bytes / 1048576).toFixed(1) + ' MiB';
  }

  let cacheStatsLoading = false;
  async function loadCacheStats() {
    if (cacheStatsLoading) return;
    cacheStatsLoading = true;
    const target = $('cacheStats');
    try {
      const response = await fetch('/api/cache');
      if (!response.ok) throw new Error();
      const stats = await response.json();
      const m = stats.migration;
      if (m) {
        $('migrationStats').textContent = 'Legacy migration · ' + m.stage + ' · ' + m.processed + '/' +
          (m.total === null ? '?' : m.total) + ' processed · ' + m.discovered + ' discovered · ' +
          m.migrated + ' migrated · ' + m.regenerationRequired + ' require regeneration (' +
          m.replacementsReady + ' ready, ' + m.ambiguous + ' ambiguous, ' + m.invalid + ' invalid) · ' +
          m.unmatched + ' unmatched · confirmed orphans ' + (m.orphaned ?? 'unknown') + ' · ' + m.failed + ' failed';
      }
      if (stats.pending) { target.textContent = 'Waiting for the first cache measurement'; return; }
      const group = stats.categories[$('cacheCategory').value];
      const orphans = stats.orphanCount === null ? 'Orphans awaiting verified inventory' :
        stats.orphanCount + ' confirmed orphans';
      target.textContent = group.count + (group.count === 1 ? ' file (' : ' files (') + cacheSize(group.bytes) + ') · Total ' +
        cacheSize(stats.totalBytes) + ' · Temporary ' + cacheSize(stats.temporaryBytes) +
        ' · Legacy ' + cacheSize(stats.legacyBytes) + ' · ' + orphans;
    } catch { target.textContent = 'Cache statistics unavailable'; }
    finally { cacheStatsLoading = false; }
  }

  setInterval(() => {
    if (!document.hidden && settingsModal.classList.contains('open')) loadCacheStats();
  }, 5000);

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
      await loadCacheStats();
    } catch (err) { msg.textContent = err.message || 'Cache operation failed'; }
    finally { $('cacheClear').disabled = $('cacheRebuild').disabled = false; }
  }

  $('cacheClear').addEventListener('click', () => manageCache('clear'));
  $('cacheRebuild').addEventListener('click', () => manageCache('rebuild'));
  $('settingsBtn').addEventListener('click', function () {
    $('cacheMsg').textContent = '';
    loadCacheStats();
    $('folderMsg').textContent = '';
    $('passMsg').textContent = '';
    $('renderMsg').textContent = '';
    $('currentPass').value = '';
    $('newPass').value = '';
    openDialog(settingsModal, $('folderInput'));
    loadRenderCapabilities();
  });
  $('settingsClose').addEventListener('click', function () { closeDialog(settingsModal); });
  settingsModal.addEventListener('click', function (e) { if (e.target === settingsModal) closeDialog(settingsModal); });

  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      refreshLibrary(true);
    });
  }

  $('groupCaptures').addEventListener('change', async function () {
    const enabled = this.checked;
    this.disabled = true;
    const message = $('groupingMsg');
    message.textContent = '';
    try {
      const res = await fetch('/api/config/grouping', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error('Could not save grouping');
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(true);
    } catch {
      this.checked = !enabled;
      message.textContent = 'Could not update capture grouping.';
    } finally { this.disabled = false; }
  });

  $('saveCaptureTimezone').addEventListener('click', async function () {
    const input = $('captureTimezone');
    const msg = $('captureTimezoneMsg');
    this.disabled = true;
    msg.textContent = '';
    try {
      const response = await fetch('/api/config/capture-timezone', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zone: input.value }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save capture timezone.');
      captureTimezone = result.captureTimezone;
      input.value = captureTimezone;
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(false);
      msg.textContent = 'Capture timezone saved.';
    } catch (err) { msg.textContent = err.message; }
    finally { this.disabled = false; }
  });

  $('saveFolderBtn').addEventListener('click', async function () {
    var newPath = $('folderInput').value.trim();
    var msg = $('folderMsg');
    msg.textContent = '';
    try {
      var res = await fetch('/api/config/path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capturesPath: newPath }),
      });
      var data = await res.json();
      if (res.ok) {
        msg.textContent = '✓ PATH UPDATED';
        msg.className = 'settings-msg ok';
        await Promise.all([loadConfig(), loadFavorites()]);
        if (refreshInFlight) await refreshInFlight;
        recentWindow = 0;
        recentItems = [];
        await refreshLibrary(true);
      } else {
        msg.textContent = '✗ ' + (data.error || 'failed');
        msg.className = 'settings-msg bad';
      }
    } catch {
      msg.textContent = '✗ NETWORK ERROR';
      msg.className = 'settings-msg bad';
    }
  });

  $('saveSiteUrlBtn').addEventListener('click', async function () {
    var newUrl = $('siteUrlInput').value.trim();
    var msg = $('siteUrlMsg');
    msg.textContent = '';
    try {
      var res = await fetch('/api/config/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteUrl: newUrl }),
      });
      var data = await res.json();
      if (res.ok) {
        siteUrl = data.siteUrl || '';
        $('siteUrlInput').value = siteUrl;
        msg.textContent = siteUrl ? '✓ SITE URL UPDATED' : '✓ SITE URL CLEARED';
        msg.className = 'settings-msg ok';
      } else {
        msg.textContent = '✗ ' + (data.error || 'failed');
        msg.className = 'settings-msg bad';
      }
    } catch {
      msg.textContent = '✗ NETWORK ERROR';
      msg.className = 'settings-msg bad';
    }
  });

  $('saveRenderBtn').addEventListener('click', async function () {
    var picked = document.querySelector('input[name="settingsRenderMode"]:checked');
    var mode = picked ? picked.value : 'software';
    var hardwareDevice = $('hardwareDeviceSelect').value || 'auto';
    var msg = $('renderMsg');
    msg.textContent = '';
    try {
      var res = await fetch('/api/config/render-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: mode, hardwareDevice: hardwareDevice }),
      });
      var data = await res.json();
      if (res.ok) {
        msg.textContent = '✓ RENDER MODE: ' + data.mode.toUpperCase();
        msg.className = 'settings-msg ok';
      } else {
        msg.textContent = '✗ ' + (data.error || 'failed');
        msg.className = 'settings-msg bad';
      }
    } catch {
      msg.textContent = '✗ NETWORK ERROR';
      msg.className = 'settings-msg bad';
    }
  });

  $('savePassBtn').addEventListener('click', async function () {
    var cur = $('currentPass').value;
    var nw  = $('newPass').value;
    var msg = $('passMsg');
    msg.textContent = '';
    try {
      var res = await fetch('/api/config/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: cur, newPassword: nw }),
      });
      var data = await res.json();
      if (res.ok) {
        msg.textContent = '✓ PASSWORD UPDATED';
        msg.className = 'settings-msg ok';
        $('currentPass').value = '';
        $('newPass').value = '';
      } else {
        msg.textContent = '✗ ' + (data.error || 'failed');
        msg.className = 'settings-msg bad';
      }
    } catch {
      msg.textContent = '✗ NETWORK ERROR';
      msg.className = 'settings-msg bad';
    }
  });

  $('trustProxySelect').addEventListener('change', function () {
    $('trustProxyHops').style.display = this.value === 'hops' ? '' : 'none';
  });

  $('saveSecurityBtn').addEventListener('click', async function () {
    var msg = $('securityMsg');
    msg.textContent = '';
    var tpSel = $('trustProxySelect').value;
    var tpHops = parseInt($('trustProxyHops').value, 10);
    var csSel = $('cookieSecureSelect').value;

    var trustProxy;
    if (tpSel === 'on') trustProxy = true;
    else if (tpSel === 'hops') {
      if (!Number.isInteger(tpHops) || tpHops < 1 || tpHops > 9) {
        msg.textContent = '✗ hops must be 1–9';
        msg.className = 'settings-msg bad';
        return;
      }
      trustProxy = tpHops;
    } else trustProxy = false;

    var cookieSecure;
    if (csSel === 'true') cookieSecure = true;
    else if (csSel === 'false') cookieSecure = false;
    else cookieSecure = 'auto';

    try {
      var res = await fetch('/api/config/security', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trustProxy: trustProxy, cookieSecure: cookieSecure }),
      });
      var data = await res.json();
      if (res.ok) {
        msg.textContent = '✓ SAVED — RESTART SERVER TO APPLY';
        msg.className = 'settings-msg ok';
      } else {
        msg.textContent = '✗ ' + (data.error || 'failed');
        msg.className = 'settings-msg bad';
      }
    } catch {
      msg.textContent = '✗ NETWORK ERROR';
      msg.className = 'settings-msg bad';
    }
  });

  $('logoutBtn').addEventListener('click', async function () {
    await fetch('/logout', { method: 'POST' });
    window.location.href = '/login';
  });

  // ── Mobile tab bar ────────────────────────────────────────────────────
  var mTabRecentEl = $('mTabRecent');
  if (mTabRecentEl) {
    mTabRecentEl.addEventListener('click',  function () { setTab('recent'); });
    $('mTabGames').addEventListener('click',   function () { setTab('games'); });
    $('mTabStarred').addEventListener('click', function () { setTab('starred'); });
  }

  // ── Init ───────────────────────────────────────────────────────────────
  (async function () {
    await Promise.all([loadConfig(), loadFavorites()]);
    await refreshLibrary(false);

    let polling = false;
    setInterval(async function () {
      if (polling || refreshInFlight || document.hidden) return;
      polling = true;
      try {
        const res = await fetch('/api/captures/version?view=gallery');
        if (res.status === 401) { window.location.href = '/login'; return; }
        if (!res.ok) throw new Error('Could not sync library');
        const version = await res.json();
        updateLibraryHealth(version.library.status, version.library.stale);
        if (version.revision !== capturesVersion) await refreshLibrary(false);
      } catch { updateLibraryHealth('connection'); }
      finally { polling = false; }
    }, 5000);
  })();
})();
