(function () {
  let allCaptures = {};
  let currentItem = null;
  let currentVariant = null;
  let groupFavorites = Object.create(null);
  let currentDrillGame = null;
  let drilldownItems = [];
  let drilldownShown = 0;
  const drilldownDays = new Map();
  let favorites = new Set();
  let siteUrl = '';
  const metaCache = new Map();
  let recentItems = [];
  let recentTotal = 0;
  let physicalTotal = 0;
  let libraryHealth = 'healthy';
  let captureTimezone = '';
  let dateEditor;
  let recentLoading = false;
  let lightboxQueue = [];
  let lightboxIndex = -1;
  let lightboxOrigin;
  let platformFilter = 'All';
  let gameMeta = {};
  let capturesVersion = '';
  let lastCacheRevision = null;
  let refreshInFlight = null;
  const pendingThumbs = new Set();
  const pendingSidebarThumbs = new Set();

  // Intentional single-active video hover controller (200 ms dwell, zero sweep fetches)
  const HOVER_INTENT_MS = 200;
  let hoverSeq = 0;
  let activeHover = null;

  function canHoverPreview() {
    if (typeof window.matchMedia !== 'function') return false;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  }

  function destroyHoverVideo(video) {
    if (!video) return;
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {}
    video.remove();
  }

  function stopHoverPreview() {
    hoverSeq++;
    if (!activeHover) return;
    clearTimeout(activeHover.timer);
    destroyHoverVideo(activeHover.video);
    activeHover = null;
  }

  function startHoverVideo(tile, previewUrl, token) {
    if (token !== hoverSeq || !tile.isConnected || !activeHover || activeHover.token !== token) return;
    const opener = tile.querySelector('.tile-open');
    if (!opener) return;
    const video = document.createElement('video');
    video.className = 'tile-hover-video';
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    activeHover.video = video;
    opener.appendChild(video);

    const revealFrame = () => {
      if (token !== hoverSeq) { destroyHoverVideo(video); return; }
      if (typeof video.requestVideoFrameCallback === 'function') {
        video.requestVideoFrameCallback(() => {
          if (token === hoverSeq) video.classList.add('is-ready');
          else destroyHoverVideo(video);
        });
      } else {
        requestAnimationFrame(() => {
          if (token === hoverSeq) video.classList.add('is-ready');
          else destroyHoverVideo(video);
        });
      }
    };

    video.addEventListener('loadeddata', () => {
      if (token !== hoverSeq) { destroyHoverVideo(video); return; }
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => { if (token === hoverSeq) stopHoverPreview(); });
      }
    }, { once: true });

    video.addEventListener('playing', revealFrame, { once: true });
    video.addEventListener('error', () => {
      if (token === hoverSeq) stopHoverPreview();
      else destroyHoverVideo(video);
    }, { once: true });

    video.src = previewUrl;
    video.load();
  }

  function scheduleHoverPreview(tile, previewUrl) {
    if (!canHoverPreview()) return;
    stopHoverPreview();
    const token = hoverSeq;
    const timer = setTimeout(() => startHoverVideo(tile, previewUrl, token), HOVER_INTENT_MS);
    activeHover = { token, tile, timer, video: null };
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopHoverPreview();
  });

  function thumbUrlFor(relPath, revision, width, cacheRev) {
    return '/thumb/' + encodeURIComponent(relPath) + '?w=' + width + '&v=' + encodeURIComponent(revision) +
      (cacheRev ? '&r=' + encodeURIComponent(cacheRev) : '');
  }

  function tileSizesAttr() {
    const density = document.documentElement.dataset.density || 'comfortable';
    if (density === 'compact') return '(max-width: 759px) 32vw, 180px';
    if (density === 'large') return '(max-width: 759px) 92vw, 380px';
    return '(max-width: 759px) 48vw, 280px';
  }

  function applyThumbSources(img, relPath, revision, cacheRev) {
    const url320 = thumbUrlFor(relPath, revision, 320, cacheRev);
    const url640 = thumbUrlFor(relPath, revision, 640, cacheRev);
    img.sizes = tileSizesAttr();
    img.srcset = url320 + ' 320w, ' + url640 + ' 640w';
    img.src = url640;
  }

  function retryPendingThumbs(cacheRev) {
    if (!cacheRev) return;
    if (pendingSidebarThumbs.size) {
      for (const art of [...pendingSidebarThumbs]) {
        if (!art.isConnected) { pendingSidebarThumbs.delete(art); continue; }
        if (art.dataset.retryRev === String(cacheRev)) continue;
        art.dataset.retryRev = String(cacheRev);
        art.src = thumbUrlFor(art.dataset.thumbPath, art.dataset.thumbRev, 320, cacheRev);
      }
    }
    if (!pendingThumbs.size) return;
    const vh = window.innerHeight || 900;
    for (const tile of [...pendingThumbs]) {
      if (!tile.isConnected) {
        pendingThumbs.delete(tile);
        continue;
      }
      const rect = tile.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.bottom < -240 || rect.top > vh + 240) continue;
      const img = tile.querySelector('img.tile-thumb');
      if (!img) { pendingThumbs.delete(tile); continue; }
      if (img.dataset.retryRev === String(cacheRev)) continue;
      img.dataset.retryRev = String(cacheRev);
      applyThumbSources(img, img.dataset.thumbPath, img.dataset.thumbRev, cacheRev);
    }
  }

  let pendingScrollTimer = 0;
  function onGalleryScrollForPending() {
    if (!pendingThumbs.size || !lastCacheRevision || pendingScrollTimer) return;
    pendingScrollTimer = requestAnimationFrame(() => {
      pendingScrollTimer = 0;
      retryPendingThumbs(lastCacheRevision);
    });
  }
  ['recentScroll', 'drilldownScroll', 'starredGrid'].forEach(id => {
    $(id)?.addEventListener('scroll', onGalleryScrollForPending, { passive: true });
  });

  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      const nextSizes = tileSizesAttr();
      document.querySelectorAll('img.tile-thumb').forEach(img => {
        if (img.sizes !== nextSizes) img.sizes = nextSizes;
      });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-density'] });
  }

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

  const RECENT_PAGE_SIZE = 120;
  const GAME_PAGE_SIZE = 120;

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
  const shareUrlEl      = $('shareUrl');
  const recentMoreBtn   = $('recentMoreBtn');
  const recentShownCount = $('recentShownCount');
  const refreshBtn      = $('refreshBtn');
  const syncStatus      = $('syncStatus');

  // ── Route navigation & state preservation ──────────────────────────────
  const router         = window.StashRouter;
  const tabRecent      = $('tabRecent');
  const tabGames       = $('tabGames');
  const tabStarred     = $('tabStarred');
  const tasksLink      = $('tasksLink');
  const settingsLink   = $('settingsBtn');
  const panelRecent    = $('panelRecent');
  const panelGames     = $('panelGames');
  const panelStarred   = $('panelStarred');
  const panelSettings  = $('panelSettings');
  const panelTasks     = $('panelTasks');
  const panelNotFound  = $('panelNotFound');
  const breadcrumbNav  = $('breadcrumbNav');
  const scrollPositions = new Map();
  let activeRoute = null;
  let libraryLoaded = false;
  let renderCapsLoaded = false;

  const ROUTE_PANELS = [
    ['recent', panelRecent],
    ['games', panelGames],
    ['game', panelGames],
    ['starred', panelStarred],
    ['settings', panelSettings],
    ['tasks', panelTasks],
    ['not-found', panelNotFound],
  ];

  function scrollerForRoute(route) {
    if (!route) return null;
    if (route.name === 'recent') return $('recentScroll');
    if (route.name === 'games') return $('gamesGrid');
    if (route.name === 'game') return $('drilldownScroll');
    if (route.name === 'starred') return $('starredGrid');
    if (route.name === 'settings') return $('settingsScroll');
    if (route.name === 'tasks') return $('tasksScroll');
    return null;
  }

  function renderBreadcrumbs(parts) {
    if (!breadcrumbNav) return;
    const frag = document.createDocumentFragment();
    parts.forEach((part, index) => {
      if (index > 0) {
        const sep = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        sep.setAttribute('class', 'ui-icon breadcrumb-sep');
        sep.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', '/assets/library-icons.svg#ChevronRight');
        sep.appendChild(use);
        frag.appendChild(sep);
      }
      const isLast = index === parts.length - 1;
      if (!isLast && part.href) {
        const a = document.createElement('a');
        a.className = 'breadcrumb-link';
        a.href = part.href;
        a.textContent = part.label;
        frag.appendChild(a);
      } else if (isLast) {
        const strong = document.createElement('strong');
        strong.className = 'breadcrumb-current';
        strong.id = 'activeSection';
        strong.textContent = part.label;
        frag.appendChild(strong);
      } else {
        const span = document.createElement('span');
        span.textContent = part.label;
        frag.appendChild(span);
      }
    });
    breadcrumbNav.replaceChildren(frag);
  }

  function syncNavHighlight(route) {
    const navPairs = [
      [tabRecent, route.name === 'recent'],
      [tabGames, route.name === 'games'],
      [tabStarred, route.name === 'starred'],
      [tasksLink, route.name === 'tasks'],
      [settingsLink, route.name === 'settings'],
    ];
    for (const [el, active] of navPairs) {
      if (!el) continue;
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
    let matchedRecentGame = false;
    for (const link of $('recentGameLinks').children) {
      const match = route.name === 'game' && link.dataset.game === route.gameId;
      if (match) {
        link.setAttribute('aria-current', 'page');
        matchedRecentGame = true;
      } else {
        link.removeAttribute('aria-current');
      }
    }
    if (route.name === 'game' && !matchedRecentGame && tabGames) {
      tabGames.setAttribute('aria-current', 'page');
    }
    requestAnimationFrame(() => {
      document.querySelectorAll('#libraryNav .sidebar-group').forEach(group => {
        window.StashUI?.syncNavPill?.(group, '[aria-current="page"]', { fullWidth: true });
      });
    });
  }

  function syncSettingsRoute(category) {
    const catMeta = router.CATEGORY_MAP.get(category) || router.SETTINGS_CATEGORIES[0];
    const settingsNav = $('settingsRouteNav');
    for (const link of settingsNav.querySelectorAll('.settings-nav-link')) {
      if (link.dataset.category === catMeta.id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    requestAnimationFrame(() => {
      window.StashUI?.syncNavPill?.(settingsNav, '[aria-current="page"]');
    });
    for (const pane of panelSettings.querySelectorAll('[data-settings-category]')) {
      pane.hidden = pane.dataset.settingsCategory !== catMeta.id;
    }
    ['folderMsg', 'passMsg', 'renderMsg', 'siteUrlMsg', 'captureTimezoneMsg', 'securityMsg', 'groupingMsg', 'settingsWorkersMsg'].forEach(id => {
      const el = $(id);
      if (el) {
        el.textContent = '';
        el.className = 'bui-inline-status';
      }
    });
    const restartBanner = $('securityRestartBanner');
    if (restartBanner) restartBanner.hidden = true;
    if (catMeta.id === 'appearance') {
      requestAnimationFrame(() => window.StashShell?.syncAppearanceControls?.());
    }
    if ((catMeta.id === 'rendering' || catMeta.id === 'about') && !renderCapsLoaded) {
      loadRenderCapabilities();
    }
  }

  function closeActiveOverlaysForNavigation() {
    stopHoverPreview();
    if (dateModal.classList.contains('open')) closeDateEditor();
    if (shareModal.classList.contains('open')) closeDialog(shareModal, false);
    if (lightbox.classList.contains('open')) closeLightbox();
    window.StashShell?.closeDrawer?.();
    window.StashUI?.hideTooltip?.();
  }

  function handleRoute(route, prevRoute, { source } = {}) {
    if (prevRoute && prevRoute.key !== route.key) {
      const prevScroller = scrollerForRoute(prevRoute);
      if (prevScroller) scrollPositions.set(prevRoute.key, prevScroller.scrollTop);
      closeActiveOverlaysForNavigation();
    }

    activeRoute = route;

    const activePanel = ROUTE_PANELS.find(([name]) => name === route.name)?.[1] || panelNotFound;
    for (const panel of [panelRecent, panelGames, panelStarred, panelSettings, panelTasks, panelNotFound]) {
      const isCurrent = panel === activePanel;
      panel.classList.toggle('active', isCurrent);
      panel.hidden = !isCurrent;
    }

    syncNavHighlight(route);
    const searchWrap = $('recentSearchWrap') || $('recentSearch').parentElement;
    if (searchWrap) searchWrap.hidden = route.name !== 'recent';

    if (route.name === 'recent') {
      currentDrillGame = null;
      document.title = 'Recent · Stash';
      renderBreadcrumbs([{ label: 'Library', href: '/recent' }, { label: 'Recent' }]);
      requestAnimationFrame(() => window.StashUI?.syncSegmentedThumb?.($('mediaFilter')));
    } else if (route.name === 'games') {
      showLibrary();
      document.title = 'Games · Stash';
      renderBreadcrumbs([{ label: 'Library', href: '/recent' }, { label: 'Games' }]);
      requestAnimationFrame(() => window.StashUI?.syncNavPill?.($('platformPills'), '[aria-pressed="true"]'));
    } else if (route.name === 'game') {
      const resetScroll = source === 'push' && prevRoute?.key !== route.key;
      showGameRoute(route.gameId, { focus: source !== 'pop', resetScroll });
    } else if (route.name === 'starred') {
      currentDrillGame = null;
      document.title = 'Starred · Stash';
      renderBreadcrumbs([{ label: 'Library', href: '/recent' }, { label: 'Starred' }]);
      renderStarredGrid();
    } else if (route.name === 'settings') {
      currentDrillGame = null;
      const catMeta = route.categoryMeta || router.SETTINGS_CATEGORIES[0];
      document.title = `Settings · ${catMeta.label} · Stash`;
      renderBreadcrumbs([{ label: 'Settings', href: '/settings/appearance' }, { label: catMeta.label }]);
      syncSettingsRoute(catMeta.id);
    } else if (route.name === 'tasks') {
      currentDrillGame = null;
      document.title = 'Background Tasks · Stash';
      renderBreadcrumbs([{ label: 'System' }, { label: 'Background tasks' }]);
    } else {
      currentDrillGame = null;
      document.title = 'Page not found · Stash';
      renderBreadcrumbs([{ label: 'Not found' }]);
    }

    window.StashTasks?.setRoute(route);

    const nextScroller = scrollerForRoute(route);
    if (nextScroller) {
      const shouldRestore = source === 'pop' || (route.name !== 'game' && scrollPositions.has(route.key));
      const savedTop = shouldRestore ? (scrollPositions.get(route.key) || 0) : 0;
      requestAnimationFrame(() => {
        nextScroller.scrollTop = savedTop;
      });
    }
  }

  if (recentMoreBtn) {
    recentMoreBtn.addEventListener('click', function () { loadRecentNextPage(); });
  }

  // ── Drilldown helpers ─────────────────────────────────────────────────
  var gamesLibrary  = $('gamesLibrary');
  var gameDrilldown = $('gameDrilldown');
  var drilldownGrid = $('drilldownGrid');
  const drilldownMore = $('drilldownMoreBtn');
  const gameLoading   = $('gameLoading');
  const gameMissing   = $('gameMissing');
  const gameMissingTitle = $('gameMissingTitle');
  const gameMissingDesc  = $('gameMissingDesc');
  const gameMissingRetry = $('gameMissingRetry');

  drilldownMore.addEventListener('click', () => {
    const start = drilldownShown;
    renderDrilldownPage(start, start + GAME_PAGE_SIZE);
    drilldownGrid.querySelector(`[data-index="${start}"] .tile-open`)?.focus();
  });

  gameMissingRetry?.addEventListener('click', () => {
    if (initialized) refreshLibrary(true);
    else initialize();
  });

  function showLibrary() {
    gamesLibrary.hidden = false;
    gameDrilldown.hidden = true;
    currentDrillGame = null;
  }

  function showGameRoute(game, { focus = true, resetScroll = false } = {}) {
    gamesLibrary.hidden = true;
    gameDrilldown.hidden = false;
    const dn = (gameMeta[game] && gameMeta[game].displayName) || parsePlatform(game).displayName || game;
    $('drilldownTitle').textContent = dn;
    document.title = `${dn} · Stash`;
    renderBreadcrumbs([
      { label: 'Library', href: '/recent' },
      { label: 'Games', href: '/games' },
      { label: dn },
    ]);

    if (!libraryLoaded) {
      currentDrillGame = game;
      $('drilldownCount').textContent = '';
      gameLoading.hidden = false;
      gameMissing.hidden = true;
      drilldownGrid.hidden = true;
      drilldownMore.hidden = true;
      $('drilldownShownCount').textContent = '';
      return;
    }

    const items = gameItems(game);
    gameLoading.hidden = true;
    if (!items.length) {
      currentDrillGame = game;
      $('drilldownCount').textContent = '';
      drilldownGrid.hidden = true;
      drilldownMore.hidden = true;
      $('drilldownShownCount').textContent = '';
      gameMissing.hidden = false;
      if (libraryHealth !== 'healthy') {
        gameMissingTitle.textContent = 'Couldn’t load this game';
        gameMissingDesc.textContent = 'The capture library is currently unavailable. Check storage or try again.';
        gameMissingRetry.hidden = false;
      } else {
        gameMissingTitle.textContent = 'Game not found';
        gameMissingDesc.textContent = `“${dn}” does not exist in your capture library or has no remaining captures.`;
        gameMissingRetry.hidden = true;
      }
      return;
    }

    const limit = game === currentDrillGame ? Math.max(GAME_PAGE_SIZE, drilldownShown) : GAME_PAGE_SIZE;
    currentDrillGame = game;
    gameMissing.hidden = true;
    drilldownGrid.hidden = false;
    drilldownItems = items;
    $('drilldownCount').textContent = drilldownItems.length + (drilldownItems.length === 1 ? ' capture' : ' captures');
    renderDrilldownPage(0, limit);
    if (resetScroll) $('drilldownScroll').scrollTop = 0;
    if (focus) $('backToGames').focus({ preventScroll: true });
  }

  // ── Config & captures ─────────────────────────────────────────────────
  function updateSiteUrlPreview(raw) {
    const preview = $('siteUrlPreview');
    if (!preview) return;
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    preview.textContent = (trimmed || window.location.origin) + '/s/<token>';
  }

  async function loadConfig() {
    const res = await fetch('/api/config');
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('Could not load settings');
    const cfg = await res.json();
    siteUrl = cfg.siteUrl || '';
    $('folderInput').value = cfg.capturesPath;
    $('siteUrlInput').value = cfg.siteUrl || '';
    updateSiteUrlPreview(siteUrl);
    const groupSwitch = $('groupCapturesSwitch');
    if (groupSwitch) groupSwitch.setAttribute('aria-checked', String(cfg.groupCaptures !== false));
    captureTimezone = cfg.captureTimezone || '';
    $('captureTimezone').value = captureTimezone;
    populateSecuritySection(cfg);
  }

  function populateSecuritySection(cfg) {
    const tpSel = $('trustProxySelect');
    const tpHops = $('trustProxyHops');
    const tpHopsWrap = $('trustProxyHopsWrap');
    const csSel = $('cookieSecureSelect');
    const notice = $('securityEnvNotice');
    const noticeText = $('securityEnvNoticeText');
    const saveBtn = $('saveSecurityBtn');
    const tpBadge = $('trustProxyEnvBadge');
    const csBadge = $('cookieSecureEnvBadge');
    const tpShell = $('trustProxyShell');
    const csShell = $('cookieSecureShell');
    if (!tpSel || !csSel) return;

    const tpEnv = !!cfg.trustProxyManagedByEnv;
    const csEnv = !!cfg.cookieSecureManagedByEnv;

    const tp = cfg.trustProxy;
    if (tp === true) { tpSel.value = 'on'; if (tpHopsWrap) tpHopsWrap.hidden = true; }
    else if (Number.isInteger(tp) && tp >= 1) { tpSel.value = 'hops'; tpHops.value = tp; if (tpHopsWrap) tpHopsWrap.hidden = false; }
    else { tpSel.value = 'off'; if (tpHopsWrap) tpHopsWrap.hidden = true; }

    const cs = cfg.cookieSecure;
    csSel.value = cs === true ? 'true' : cs === false ? 'false' : 'auto';

    tpSel.disabled = tpEnv;
    tpHops.disabled = tpEnv;
    csSel.disabled = csEnv;
    if (tpShell) tpShell.classList.toggle('is-disabled', tpEnv);
    if (csShell) csShell.classList.toggle('is-disabled', csEnv);
    if (tpBadge) tpBadge.hidden = !tpEnv;
    if (csBadge) csBadge.hidden = !csEnv;
    saveBtn.disabled = tpEnv && csEnv;

    const managed = [];
    if (tpEnv) managed.push('TRUST_PROXY');
    if (csEnv) managed.push('SESSION_COOKIE_SECURE');
    if (notice && noticeText) {
      if (managed.length) {
        noticeText.textContent = 'Managed by environment variables: ' + managed.join(', ') + '. Unset them in Docker or your shell to edit here.';
        notice.hidden = false;
      } else {
        notice.hidden = true;
      }
    }
  }

  async function loadFavorites() {
    const res = await fetch('/api/favorites?view=gallery');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const data = await res.json();
    if (!res.ok) throw new Error('Could not load favorites');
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
      connection: recentItems.length ? 'Connection to Stash was interrupted. Showing the last available results.' : 'Connection to Stash was interrupted.',
    }[status] || '';
    if (warning.textContent !== message) warning.textContent = message;
    warning.hidden = !message;
    updateRefreshButton();
  }

  function loadRecentNextPage() {
    if (recentLoading) return;
    const state = timeline.windowState();
    if (!state.hasMore) return;
    const fromButton = document.activeElement === recentMoreBtn;
    const previousRendered = timeline.loadMore();
    if (fromButton && recentMoreBtn.hidden && document.activeElement === document.body) {
      const next = grid.querySelectorAll('.tile-open')[previousRendered] || $('recentSearch');
      next.focus();
    }
  }

  function updateCounts() {
    $('groupingCounts').textContent = recentTotal + (recentTotal === 1 ? ' gallery item · ' : ' gallery items · ') +
      physicalTotal + (physicalTotal === 1 ? ' original file' : ' original files');
  }

  function renderSidebarGames(items) {
    const links = $('recentGameLinks');
    const fragment = document.createDocumentFragment();
    const seen = new Set();
    for (const item of items) {
      if (seen.has(item.game)) continue;
      seen.add(item.game);
      const link = document.createElement('a');
      link.className = 'sidebar-item';
      link.dataset.game = item.game;
      link.href = router.gamePath(item.game);
      const art = document.createElement('img');
      art.alt = '';
      art.dataset.thumbPath = item.path;
      art.dataset.thumbRev = item.sourceRevision;
      art.addEventListener('error', () => { art.hidden = true; pendingSidebarThumbs.add(art); });
      art.addEventListener('load', () => { art.hidden = false; pendingSidebarThumbs.delete(art); });
      art.src = thumbUrlFor(item.path, item.sourceRevision, 320);
      const label = document.createElement('span');
      label.textContent = gameMeta[item.game].displayName;
      link.dataset.navLabel = label.textContent;
      link.setAttribute('aria-label', label.textContent);
      link.append(art, label);
      if (activeRoute?.name === 'game' && activeRoute.gameId === item.game) {
        link.setAttribute('aria-current', 'page');
      }
      fragment.append(link);
      if (seen.size === 4) break;
    }
    const focused = links.contains(document.activeElement) ? document.activeElement.dataset.game : null;
    links.replaceChildren(fragment);
    $('recentGames').hidden = !seen.size;
    window.StashShell?.syncRailTooltips?.();
    if (activeRoute) syncNavHighlight(activeRoute);
    if (focused) Array.from(links.children).find(link => link.dataset.game === focused)?.focus({ preventScroll: true });
  }

  function isStarred(item) {
    if (!item.groupId) return favorites.has(item.path);
    return groupFavorites[item.groupId] ?? (favorites.has(item.variants.png.path) || favorites.has(item.variants.jpegXr.path));
  }

  function syncActivePanelsAfterReload() {
    if (activeRoute?.name === 'starred') renderStarredGrid();
    if (activeRoute?.name === 'game') {
      showGameRoute(activeRoute.gameId, { focus: false, resetScroll: false });
      syncNavHighlight(activeRoute);
    }
  }

  function visibleLibrary() {
    if (activeRoute?.name === 'recent') return grid;
    if (activeRoute?.name === 'starred') return $('starredGrid');
    if (activeRoute?.name === 'game') return drilldownGrid;
    if (activeRoute?.name === 'games') return $('gamesGrid');
    return null;
  }

  function libraryScroller(container) {
    if (!container) return document.scrollingElement;
    for (let element = container; element && element !== document.body; element = element.parentElement) {
      if (element.scrollHeight > element.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) return element;
    }
    return document.scrollingElement;
  }

  function savedLibraryPosition(container) {
    if (!container) return null;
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
    if (!position) return;
    const container = visibleLibrary();
    if (!container) return;
    const tiles = [...container.querySelectorAll('[data-library-key]')];
    const find = key => key && tiles.find(tile => tile.dataset.libraryKey === key);
    const anchor = find(position.key);
    if (anchor) libraryScroller(container).scrollBy({ top: anchor.getBoundingClientRect().top - position.top, behavior: 'instant' });
    const focused = find(position.focus);
    const openButton = tile => tile?.querySelector('.tile-open') || tile;
    if (focused) (position.focusedStar ? focused.querySelector('.tile-star') : openButton(focused))?.focus({ preventScroll: true });
    if (position.opener) lightbox._returnFocus = openButton(find(position.opener) || tiles[0]);
  }

  function updateRefreshButton() {
    const busy = !!refreshInFlight || recentLoading;
    if (refreshBtn) {
      const tip = busy ? 'Refreshing captures' : 'Refresh captures';
      refreshBtn.disabled = busy;
      refreshBtn.setAttribute('aria-busy', String(busy));
      refreshBtn.setAttribute('aria-label', tip);
      refreshBtn.setAttribute('data-tooltip', tip);
      refreshBtn.removeAttribute('title');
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
        const previousHealth = libraryHealth;
        updateLibraryHealth(res.headers.get('X-Library-Health') || 'healthy', res.headers.get('X-Library-Stale') === 'true');
        const revision = res.headers.get('X-Capture-Revision');
        const headerCacheRev = Number(res.headers.get('X-Cache-Revision'));
        if (Number.isInteger(headerCacheRev) && headerCacheRev >= 0) {
          if (lastCacheRevision === null) lastCacheRevision = headerCacheRev;
          else if (headerCacheRev > lastCacheRevision) {
            lastCacheRevision = headerCacheRev;
            retryPendingThumbs(lastCacheRevision);
          }
        }
        libraryLoaded = true;
        if (!force && previousHealth === libraryHealth && revision === capturesVersion && recentItems.length === recentTotal) {
          syncActivePanelsAfterReload();
          return;
        }
        allCaptures = games;
        capturesVersion = revision;
        gameMeta = Object.fromEntries(Object.keys(games).map(game => [game, parsePlatform(game)]));
        const items = Object.entries(games).flatMap(([game, files]) => files.map(file => ({ ...file, game }))).sort(compareCaptureDates);
        recentTotal = items.length;
        physicalTotal = items.reduce((count, item) => count + (item.variants ? 2 : 1), 0);
        recentItems = items;
        renderSidebarGames(items);
        renderRecentGrid();
        updateCounts();
        renderPlatformPills();
        renderFilteredGames();
        syncActivePanelsAfterReload();
        syncLightboxQueue();
        restoreLibraryPosition(position);
      } catch {
        libraryLoaded = true;
        updateLibraryHealth('connection');
        if (!recentItems.length) renderRecentGrid();
        syncActivePanelsAfterReload();
      }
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
    el.inert = false;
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
    el.inert = true;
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

  function renderEmptyState(title, copy, { icon = 'Images', actionLabel = '', actionHref = '' } = {}) {
    const actionHtml = actionLabel && actionHref
      ? '<div class="bui-empty-actions"><a class="bui-btn bui-btn-primary bui-btn-sm" href="' + escapeHtml(actionHref) + '"><span class="bui-btn-label">' + escapeHtml(actionLabel) + '</span></a></div>'
      : '';
    return '<div class="bui-empty-state" role="status">' +
      '<span class="bui-empty-icon"><svg class="bui-icon bui-icon-lg" aria-hidden="true"><use href="/assets/library-icons.svg#' + escapeHtml(icon) + '"></use></svg></span>' +
      '<h2 class="bui-empty-title">' + escapeHtml(title) + '</h2>' +
      '<p class="bui-empty-desc">' + escapeHtml(copy) + '</p>' +
      actionHtml +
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
    var tagsKey = JSON.stringify(tags);
    if (pillsEl.dataset.tagsKey !== tagsKey) {
      pillsEl.dataset.tagsKey = tagsKey;
      pillsEl.innerHTML = tags.map(function (p) {
        var brand = platformBrandKey(p);
        var brandClass = brand ? ' platform-pill-branded platform-pill-' + brand : '';
        return '<button class="platform-pill' + brandClass + (p === platformFilter ? ' active' : '') +
               '" type="button" aria-pressed="' + (p === platformFilter ? 'true' : 'false') +
               '" data-brand="' + escapeHtml(brand) +
               '" data-platform="' + escapeHtml(p) + '">' + escapeHtml(p) + '</button>';
      }).join('');
      pillsEl.querySelectorAll('.platform-pill').forEach(function (btn) {
        btn.addEventListener('click', function () {
          platformFilter = btn.dataset.platform;
          pillsEl.querySelectorAll('.platform-pill').forEach(function (el) {
            var active = el.dataset.platform === platformFilter;
            el.classList.toggle('active', active);
            el.setAttribute('aria-pressed', String(active));
          });
          window.StashUI?.syncNavPill?.(pillsEl, '[aria-pressed="true"]');
          renderFilteredGames();
        });
      });
    } else {
      pillsEl.querySelectorAll('.platform-pill').forEach(function (el) {
        var active = el.dataset.platform === platformFilter;
        el.classList.toggle('active', active);
        el.setAttribute('aria-pressed', String(active));
      });
    }
    requestAnimationFrame(() => window.StashUI?.syncNavPill?.(pillsEl, '[aria-pressed="true"]'));
  }

  // ── Recent grid ───────────────────────────────────────────────────────
  const timeline = createRecentTimeline({
    tileHTML: renderTileHTML,
    bindTiles: attachTileEvents,
    onFilter: () => renderRecentGrid({ preserveAnchor: false }),
    onWindowChange: () => updateRecentMoreButton(),
    onBeforeClear: () => {
      if (durObserver) {
        grid.querySelectorAll('[data-dur-badge]').forEach(badge => durObserver.unobserve(badge));
      }
    },
    retry: () => refreshBtn.click(),
    pageSize: RECENT_PAGE_SIZE,
  });

  function renderRecentGrid({ preserveAnchor = true } = {}) {
    timeline.render(recentItems, captureTimezone, libraryHealth, { preserveAnchor });
    updateRecentMoreButton();
  }

  function updateRecentMoreButton() {
    const state = timeline.windowState();
    const more = state.hasMore;
    if (state.start > 0 && state.total > 0) {
      recentShownCount.textContent = 'Showing ' + (state.start + 1).toLocaleString() + '–' +
        state.end.toLocaleString() + ' of ' + state.total.toLocaleString() + ' captures';
    } else if (more) {
      recentShownCount.textContent = state.end.toLocaleString() + ' of ' + state.total.toLocaleString() + ' captures loaded';
    } else {
      recentShownCount.textContent = '';
    }
    recentMoreBtn.hidden = !more;
    recentMoreBtn.disabled = recentLoading;
    const label = recentMoreBtn.querySelector('.bui-btn-label');
    if (label) label.textContent = recentLoading ? 'Loading…' : 'Load more';
    else recentMoreBtn.textContent = recentLoading ? 'Loading…' : 'Load more';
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
    renderCollection($('starredGrid'), items, 'No starred captures yet', 'Star your favorite screenshots and clips to collect them here.', {
      emptyOptions: { icon: 'Star', actionLabel: 'Browse Recent', actionHref: '/recent' },
    });
  }

  function gameItems(game) {
    return (allCaptures[game] || []).map(file => ({ ...file, game })).sort(compareCaptureDates);
  }

  function renderDrilldownPage(start, limit) {
    drilldownShown = Math.min(limit, drilldownItems.length);
    renderCollection(drilldownGrid, drilldownItems, 'No captures yet', 'New captures for this game will appear here.', {
      start, end: drilldownShown, sections: drilldownDays,
    });
    drilldownMore.hidden = drilldownShown >= drilldownItems.length;
    $('drilldownShownCount').textContent = drilldownMore.hidden ? '' :
      drilldownShown + ' of ' + drilldownItems.length + ' captures loaded';
  }

  function renderCollection(container, items, title, message, { start = 0, end = items.length, sections = new Map(), emptyOptions = {} } = {}) {
    const focusedPath = container.contains(document.activeElement) && document.activeElement.closest('[data-library-key]')?.dataset.libraryKey;
    const oldIndex = document.activeElement.closest('[data-index]')?.dataset.index;
    const focusStar = document.activeElement.classList.contains('tile-star');
    if (!start) {
      container.querySelectorAll('[data-dur-badge]').forEach(badge => durObserver && durObserver.unobserve(badge));
      container.replaceChildren();
      sections.clear();
    }
    const days = new Map();
    const added = [];
    const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: captureTimezone || undefined });
    for (let index = start; index < end; index++) {
      const item = items[index];
      const day = format.format(item.capturedAt ?? item.mtime);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(renderTileHTML(item, index));
    }
    for (const [day, tiles] of days) {
      const section = sections.get(day) || createCaptureDay(container, day);
      sections.set(day, section);
      const sectionGrid = section.querySelector('.capture-grid');
      const previousTile = sectionGrid.lastElementChild;
      sectionGrid.insertAdjacentHTML('beforeend', tiles.join(''));
      for (let tile = previousTile ? previousTile.nextElementSibling : sectionGrid.firstElementChild; tile; tile = tile.nextElementSibling) {
        added.push(tile);
      }
      const count = sectionGrid.childElementCount;
      section.querySelector('.day-heading span').textContent = count + (count === 1 ? ' capture' : ' captures');
    }
    if (!items.length) container.innerHTML = renderEmptyState(title, message, emptyOptions);
    attachTileEvents(container, items, added);
    if (!start && focusedPath) {
      const tiles = [...container.querySelectorAll('[data-library-key]')];
      const tile = tiles.find(el => el.dataset.libraryKey === focusedPath) || tiles[Math.min(Number(oldIndex), tiles.length - 1)];
      (tile?.querySelector(focusStar ? '.tile-star' : '.tile-open') || container).focus({ preventScroll: true });
    }
  }

  // ── Shared tile renderer ──────────────────────────────────────────────
  function libraryIcon(name) {
    return '<svg class="ui-icon" aria-hidden="true"><use href="/assets/library-icons.svg#' + name + '"></use></svg>';
  }

  function renderTileHTML(item, i) {
    var thumb320   = thumbUrlFor(item.path, item.sourceRevision, 320);
    var thumb640   = thumbUrlFor(item.path, item.sourceRevision, 640);
    var previewUrl = '/preview/' + encodeURIComponent(item.path) + '?v=' + encodeURIComponent(item.sourceRevision);
    var starred    = isStarred(item);
    const gameLabel = gameMeta[item.game]?.displayName || parsePlatform(item.game).displayName;
    var safeName    = escapeHtml(item.name);
    var safePath    = escapeHtml(item.path);
    var safeRev     = escapeHtml(item.sourceRevision);
    var ariaLabel   = escapeHtml('Open ' + item.name + ' from ' + gameLabel);
    var eager       = i < 8;
    const badge = item.type === 'video'
      ? '<span class="duration" data-dur-badge data-dur-path="' + safePath + '" data-dur-revision="' + safeRev + '">' +
        libraryIcon('Clapperboard') + '<span class="badge-text">Video</span></span>' : '';
    const image = '<img class="tile-thumb" src="' + thumb640 + '" srcset="' + thumb320 + ' 320w, ' + thumb640 + ' 640w" sizes="' + escapeHtml(tileSizesAttr()) +
      '" alt="" loading="' + (eager ? 'eager' : 'lazy') + '" fetchpriority="' + (eager ? 'high' : 'auto') +
      '" decoding="async" data-thumb-path="' + safePath + '" data-thumb-rev="' + safeRev + '">';
    return '<article class="capture-tile" data-index="' + i + '" data-library-key="' + safePath + '"' +
      (item.type === 'video' ? ' data-preview-url="' + escapeHtml(previewUrl) + '"' : '') + '>' +
      '<button type="button" class="tile-open" aria-label="' + ariaLabel + '">' + image + '</button>' +
      '<span class="tile-fallback" hidden>' + libraryIcon('ImageOff') + '<span>Preview unavailable</span></span>' +
      '<span class="tile-caption" aria-hidden="true"><span>' + escapeHtml(gameLabel) + '</span></span>' + badge +
      '<button type="button" class="tile-star' + (starred ? ' is-starred' : '') + '" data-path="' + safePath + '" data-group="' + escapeHtml(item.groupId || '') +
      '" aria-pressed="' + starred + '" aria-label="' + (starred ? 'Unstar ' : 'Star ') + safeName + '">' + libraryIcon('Star') + '</button></article>';
  }

  function attachTileEvents(container, items, tiles = container.querySelectorAll('.tile, .capture-tile')) {
    tiles.forEach(function (tile) {
      if (tile.dataset.tileBound) return;
      tile.dataset.tileBound = '1';
      var idx  = parseInt(tile.dataset.index, 10);
      var item = items[idx];

      var starBtn = tile.querySelector('.tile-star');
      starBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleFavorite(item);
      });

      const img = tile.querySelector('img.tile-thumb');
      const placeholder = tile.querySelector('.tile-fallback');
      if (img && placeholder) {
        const showPlaceholder = () => {
          img.hidden = true;
          img.classList.remove('is-loaded');
          tile.classList.remove('is-loaded');
          tile.classList.add('is-fallback');
          placeholder.hidden = false;
          pendingThumbs.add(tile);
        };
        const showImage = () => {
          img.hidden = false;
          img.classList.add('is-loaded');
          tile.classList.add('is-loaded');
          tile.classList.remove('is-fallback');
          placeholder.hidden = true;
          pendingThumbs.delete(tile);
        };
        img.addEventListener('error', showPlaceholder);
        img.addEventListener('load', showImage);
        if (img.complete) {
          if (img.naturalWidth === 0) showPlaceholder();
          else showImage();
        }
      }

      if (item.type === 'video' && tile.dataset.previewUrl) {
        const previewUrl = tile.dataset.previewUrl;
        tile.addEventListener('pointerenter', function (e) {
          if (e.pointerType === 'touch') return;
          scheduleHoverPreview(tile, previewUrl);
        });
        tile.addEventListener('pointerleave', function () {
          if (activeHover && activeHover.tile === tile) stopHoverPreview();
        });
        tile.addEventListener('pointercancel', function () {
          if (activeHover && activeHover.tile === tile) stopHoverPreview();
        });
      }

      const opener = tile.querySelector('.tile-open') || tile;
      opener.addEventListener('click', () => {
        stopHoverPreview();
        openLightbox(item, container === grid ? timeline.items() : items, idx, container.id, opener);
      });
      const badge = durObserver && tile.querySelector('[data-dur-badge]');
      if (badge) durObserver.observe(badge);
    });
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
          btn.setAttribute('aria-pressed', String(data.starred));
          btn.classList.toggle('is-starred', data.starred);
          btn.setAttribute('aria-label', (data.starred ? 'Unstar ' : 'Star ') + item.name);
          if (data.starred) {
            btn.classList.remove('is-popping');
            void btn.offsetWidth;
            btn.classList.add('is-popping');
          }
        }
      });
      if (currentItem && currentItem.path === filePath && currentItem.groupId === item.groupId) {
        var lbStar = $('lbStar');
        lbStar.setAttribute('aria-pressed', String(data.starred));
        lbStar.classList.toggle('starred', data.starred);
        lbStar.setAttribute('aria-label', data.starred ? 'Unstar capture' : 'Star capture');
        if (data.starred) {
          lbStar.classList.remove('is-popping');
          void lbStar.offsetWidth;
          lbStar.classList.add('is-popping');
        }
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
    renderGamesGrid(games);
  }

  function renderGamesGrid(games) {
    if (platformFilter !== 'All') {
      games = games.filter(function (g) { return gameMeta[g] && gameMeta[g].platform === platformFilter; });
    }
    if (gamesCountEl) {
      gamesCountEl.textContent = games.length + (games.length === 1 ? ' game' : ' games');
    }
    if (games.length === 0) {
      gamesGridEl.innerHTML = renderEmptyState('No games found', 'Try a different search or platform filter.', { icon: 'Gamepad2' });
      return;
    }
    games = [...games].sort((a, b) => compareCaptureDates(allCaptures[a][0], allCaptures[b][0]));
    gamesGridEl.innerHTML = games.map(function (game) {
      var displayName = (gameMeta[game] && gameMeta[game].displayName) || game;
      var items   = allCaptures[game] || [];
      var count   = items.length;
      const art = items.find(item => item.type === 'image') || items[0];
      const src320 = art && thumbUrlFor(art.path, art.sourceRevision, 320);
      const src640 = art && thumbUrlFor(art.path, art.sourceRevision, 640);
      const platform = gameMeta[game]?.platform;
      return '<a class="game-cover" href="' + escapeHtml(router.gamePath(game)) + '" data-library-key="' + escapeHtml(game) + '">' +
        '<span class="cover-art">' + libraryIcon('Gamepad2') +
        (art ? '<img loading="lazy" decoding="async" alt="" src="' + escapeHtml(src320) + '" srcset="' + escapeHtml(src320 + ' 320w, ' + src640 + ' 640w') + '" sizes="(max-width: 759px) 46vw, 320px">' : '') +
        '</span>' +
        '<strong>' + escapeHtml(displayName) + '</strong><small>' + count + (count === 1 ? ' capture' : ' captures') +
        (platform ? ' · ' + escapeHtml(platform) : '') + '</small></a>';
    }).join('');
    gamesGridEl.querySelectorAll('img').forEach(img => {
      const reveal = () => img.classList.add('is-loaded');
      img.addEventListener('load', reveal);
      img.addEventListener('error', () => { img.hidden = true; });
      if (img.complete && img.naturalWidth > 0) reveal();
    });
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
    if (queue !== lightboxQueue) lightboxQueue = queue ? queue.slice() : [];
    lightboxIndex = (idx !== undefined) ? idx : -1;

    const variant = $('lbVariant');
    const variantWrap = $('lbVariantWrap');
    if (variantWrap) variantWrap.hidden = !item.groupId;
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
    $('lbGame').textContent = displayGame;
    $('lbPlatform').textContent = platform;
    $('lbPlatform').hidden = !platform;
    $('lbPlatformSep').hidden = !platform;
    const formattedDate = formatDate(item.capturedAt ?? item.mtime, true);
    const lbDate = $('lbDate');
    lbDate.innerHTML = '<svg class="bui-icon bui-icon-xs" aria-hidden="true"><use href="/assets/library-icons.svg#Calendar"></use></svg><span>' +
      escapeHtml(formattedDate) + '</span>';
    lbDate.setAttribute('aria-label', formattedDate + ', inspect or edit capture date');

    var starred = isStarred(item);
    $('lbStar').setAttribute('aria-pressed', String(starred));
    $('lbStar').classList.toggle('starred', starred);
    $('lbStar').setAttribute('aria-label', starred ? 'Unstar capture' : 'Star capture');

  }

  function syncLightboxQueue() {
    if (!currentItem || !currentVariant) return;
    let queue = timeline.items();
    if (lightboxOrigin === 'starredGrid') queue = starredItems();
    if (lightboxOrigin === 'drilldownGrid') queue = gameItems(currentItem.game);
    const index = queue.findIndex(item => (item.variants ? Object.values(item.variants) : [item])
      .some(file => file.path === currentVariant.path && file.sourceRevision === currentVariant.sourceRevision));
    if (index < 0) return;
    lightboxQueue = queue.slice();
    lightboxIndex = index;
    const item = lightboxQueue[index];
    const selection = Object.entries(item.variants || {}).find(([, file]) => file.path === currentVariant.path);
    currentItem = item;
    currentVariant = selection?.[1] || item;
    const variantWrap = $('lbVariantWrap');
    if (variantWrap) variantWrap.hidden = !item.groupId;
    $('lbVariant').hidden = !item.groupId;
    if (selection) $('lbVariant').value = selection[0];
    $('lbDownload').hidden = false;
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
    download.hidden = false;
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
      const tile = tiles.find(tile => tile.dataset.libraryKey === currentItem.path) || tiles[0];
      lightbox._returnFocus = tile?.querySelector('.tile-open') || tile;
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
    setInlineStatus('dateMsg', 'Loading capture date…', '');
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
      setInlineStatus('dateMsg', '', '');
      $('dateInput').focus();
    } catch {
      if (dateEditor === context) setInlineStatus('dateMsg', 'Capture date unavailable.', 'bad');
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
        const msg = value === null ? 'Detected capture date restored.' : 'Capture date saved.';
        setInlineStatus('dateMsg', msg, 'ok');
        window.StashUI?.toast?.({ variant: 'success', title: msg });
      }
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(false);
    } catch (err) {
      if (dateEditor === context) setInlineStatus('dateMsg', err.message, 'bad');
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
  $('dateCloseIcon')?.addEventListener('click', closeDateEditor);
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
    if ($('navDrawer').open) return;
    const dialog = shareModal.classList.contains('open') ? shareModal : dateModal.classList.contains('open') ? dateModal :
      lightbox.classList.contains('open') ? lightbox : null;
    if (e.key === 'Tab' && dialog) {
      const focusable = [...dialog.querySelectorAll('input, button, select, summary, a[href], [role="slider"]')]
        .filter(element => !element.disabled && element.getClientRects().length);
      const edge = e.shiftKey ? focusable[0] : focusable.at(-1);
      if (edge && (document.activeElement === edge || !dialog.contains(document.activeElement))) {
        e.preventDefault();
        (e.shiftKey ? focusable.at(-1) : focusable[0]).focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (dateModal.classList.contains('open'))          closeDateEditor();
      else if (shareModal.classList.contains('open'))    closeDialog(shareModal);
      else if (lightbox.classList.contains('open') && $('lbTechnical').open) {
        $('lbTechnical').open = false;
        $('lbTechnical').querySelector('summary').focus();
      }
      else if (lightbox.classList.contains('open'))      closeLightbox();
      else if (activeRoute?.name === 'game')             router.navigate('/games');
      return;
    }
    // ←/→ always navigate items; j/l seek video ±5s; space/k play-pause; m mute; f fullscreen
    if (!lightbox.classList.contains('open') || shareModal.classList.contains('open') || dateModal.classList.contains('open')) return;
    var activeTag = document.activeElement && document.activeElement.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || activeTag === 'SUMMARY') return;
    if (document.activeElement && document.activeElement.getAttribute('role') === 'slider') return;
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
      if (!res.ok) {
        window.StashUI?.toast?.({ variant: 'danger', title: 'Could not create share link', description: data.error || 'Request failed.' });
        return;
      }
      shareUrlEl.value = data.url.startsWith('http') ? data.url : window.location.origin + data.url;
      const openLink = $('shareOpenLink');
      if (openLink) openLink.href = shareUrlEl.value;
      openDialog(shareModal, shareUrlEl);
    } catch {
      window.StashUI?.toast?.({ variant: 'danger', title: 'Share failed', description: 'Could not reach the server.' });
    }
  });

  $('copyBtn').addEventListener('click', function () {
    const btn = this;
    shareUrlEl.select();
    navigator.clipboard.writeText(shareUrlEl.value).then(function () {
      const use = btn.querySelector('use');
      const label = btn.querySelector('.bui-btn-label');
      const popIcon = () => {
        btn.classList.remove('is-copied');
        void btn.offsetWidth;
        btn.classList.add('is-copied');
      };
      if (use) use.setAttribute('href', '/assets/library-icons.svg#Check');
      if (label) label.textContent = 'Copied';
      popIcon();
      window.StashUI?.toast?.({ variant: 'success', title: 'Share link copied to clipboard' });
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(function () {
        if (use) use.setAttribute('href', '/assets/library-icons.svg#Copy');
        if (label) label.textContent = 'Copy link';
        popIcon();
      }, 1800);
    }).catch(function () {
      window.StashUI?.toast?.({ variant: 'warning', title: 'Copy unavailable', description: 'Select and copy the link manually.' });
    });
  });

  $('shareClose').addEventListener('click', function () { closeDialog(shareModal); });
  $('shareCloseIcon')?.addEventListener('click', function () { closeDialog(shareModal); });
  shareModal.addEventListener('click', function (e) { if (e.target === shareModal) closeDialog(shareModal); });

  // ── Settings ───────────────────────────────────────────────────────────
  function setInlineStatus(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'bui-inline-status' + (tone ? ' ' + tone : '');
    if (text) {
      void el.offsetWidth;
      el.classList.add('is-entering');
    }
  }

  async function loadRenderCapabilities() {
    var hardwareLabel = $('hardwareLabel');
    var hardwareDesc  = $('hardwareDesc');
    var hardwareSelect = $('hardwareDeviceSelect');
    var aboutPlatform = $('aboutPlatform');
    try {
      var res = await fetch('/api/render-capabilities');
      if (!res.ok) throw new Error('bad response');
      var data = await res.json();
      var hardwareRadio = document.querySelector('input[name="settingsRenderMode"][value="hardware"]');
      var softwareRadio = document.querySelector('input[name="settingsRenderMode"][value="software"]');
      if (aboutPlatform && data.platform) {
        const parts = [data.platform.label || data.platform.id || 'Linux'];
        if (data.platform.arch) parts.push(data.platform.arch);
        aboutPlatform.textContent = parts.join(' · ') + (data.platform.release ? ' (' + data.platform.release + ')' : '');
      }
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
        hardwareLabel.textContent = data.best.label;
        hardwareLabel.className = 'bui-badge bui-badge-accent';
        hardwareDesc.textContent  = 'Detected ' + data.best.name + '. Uses qualified Linux GPU encoding with automatic software fallback.';
        hardwareRadio.disabled = false;
        hardwareSelect.disabled = false;
      } else {
        hardwareLabel.textContent = 'Unavailable';
        hardwareLabel.className = 'bui-badge';
        var ffmpeg = data.mediaTools && data.mediaTools.ffmpeg;
        hardwareDesc.textContent  = ffmpeg && !ffmpeg.available
          ? (ffmpeg.error || 'FFmpeg is not available on the server PATH.')
          : 'No hardware encoder detected on ' + ((data.platform && data.platform.label) || 'this server') + '.';
        hardwareRadio.disabled = true;
        hardwareSelect.disabled = true;
      }
      hardwareSelect.closest('.bui-input-shell')?.classList.toggle('is-disabled', hardwareSelect.disabled);
      hardwareSelect.value = data.hardwareDevice || 'auto';
      if (hardwareSelect.value !== (data.hardwareDevice || 'auto')) hardwareSelect.value = 'auto';
      var current = data.current === 'hardware' && !hardwareRadio.disabled ? 'hardware' : 'software';
      (current === 'hardware' ? hardwareRadio : softwareRadio).checked = true;
      renderCapsLoaded = true;
    } catch {
      if (aboutPlatform) aboutPlatform.textContent = 'Unavailable';
      setInlineStatus('renderMsg', 'Could not load render capabilities.', 'bad');
    }
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      if (initialized) refreshLibrary(true);
      else initialize();
    });
  }

  $('groupCapturesSwitch')?.addEventListener('bui:change', async function (event) {
    const sw = this;
    const enabled = !!event.detail?.checked;
    sw.disabled = true;
    setInlineStatus('groupingMsg', '', '');
    try {
      const res = await fetch('/api/config/grouping', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error('Could not save grouping.');
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(true);
      window.StashUI?.toast?.({
        variant: 'success',
        title: enabled ? 'Capture grouping enabled' : 'Capture grouping disabled',
      });
    } catch {
      sw.setAttribute('aria-checked', String(!enabled));
      setInlineStatus('groupingMsg', 'Could not update capture grouping.', 'bad');
      window.StashUI?.toast?.({ variant: 'danger', title: 'Could not update capture grouping' });
    } finally { sw.disabled = false; }
  });

  $('timezoneForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    const input = $('captureTimezone');
    const btn = $('saveCaptureTimezone');
    btn.disabled = true;
    setInlineStatus('captureTimezoneMsg', '', '');
    try {
      const response = await fetch('/api/config/capture-timezone', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zone: input.value }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save capture timezone.');
      captureTimezone = result.captureTimezone;
      input.value = captureTimezone;
      if (refreshInFlight) await refreshInFlight;
      await refreshLibrary(true);
      const summary = captureTimezone ? 'Capture timezone saved (' + captureTimezone + ').' : 'Capture timezone cleared.';
      setInlineStatus('captureTimezoneMsg', summary, 'ok');
      window.StashUI?.toast?.({ variant: 'success', title: 'Capture timezone updated', description: captureTimezone || 'Cleared' });
    } catch (err) {
      setInlineStatus('captureTimezoneMsg', err.message, 'bad');
    } finally { btn.disabled = false; }
  });

  $('folderForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    var newPath = $('folderInput').value.trim();
    var btn = $('saveFolderBtn');
    btn.disabled = true;
    setInlineStatus('folderMsg', '', '');
    try {
      var res = await fetch('/api/config/path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capturesPath: newPath }),
      });
      var data = await res.json();
      if (res.ok) {
        setInlineStatus('folderMsg', 'Capture folder updated.', 'ok');
        window.StashUI?.toast?.({ variant: 'success', title: 'Capture folder updated', description: newPath });
        await Promise.all([loadConfig(), loadFavorites()]);
        if (refreshInFlight) await refreshInFlight;
        timeline.resetWindow();
        recentItems = [];
        await refreshLibrary(true);
      } else {
        setInlineStatus('folderMsg', data.error || 'Could not update capture folder.', 'bad');
      }
    } catch {
      setInlineStatus('folderMsg', 'Network error — could not reach the server.', 'bad');
    } finally { btn.disabled = false; }
  });

  $('siteUrlInput')?.addEventListener('input', function () {
    updateSiteUrlPreview(this.value);
  });

  $('siteUrlForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    var newUrl = $('siteUrlInput').value.trim();
    var btn = $('saveSiteUrlBtn');
    btn.disabled = true;
    setInlineStatus('siteUrlMsg', '', '');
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
        updateSiteUrlPreview(siteUrl);
        const msgText = siteUrl ? 'Public share URL saved.' : 'Public share URL cleared.';
        setInlineStatus('siteUrlMsg', msgText, 'ok');
        window.StashUI?.toast?.({ variant: 'success', title: msgText });
      } else {
        setInlineStatus('siteUrlMsg', data.error || 'Could not save public share URL.', 'bad');
      }
    } catch {
      setInlineStatus('siteUrlMsg', 'Network error — could not reach the server.', 'bad');
    } finally { btn.disabled = false; }
  });

  $('renderForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    var picked = document.querySelector('input[name="settingsRenderMode"]:checked');
    var mode = picked ? picked.value : 'software';
    var hardwareDevice = $('hardwareDeviceSelect').value || 'auto';
    var btn = $('saveRenderBtn');
    btn.disabled = true;
    setInlineStatus('renderMsg', '', '');
    try {
      var res = await fetch('/api/config/render-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: mode, hardwareDevice: hardwareDevice }),
      });
      var data = await res.json();
      if (res.ok) {
        renderCapsLoaded = false;
        const label = data.mode === 'hardware' ? 'hardware acceleration' : 'software rendering';
        setInlineStatus('renderMsg', 'Rendering engine updated to ' + label + '.', 'ok');
        window.StashUI?.toast?.({ variant: 'success', title: 'Rendering engine saved', description: 'Active mode: ' + label });
      } else {
        setInlineStatus('renderMsg', data.error || 'Could not save rendering settings.', 'bad');
      }
    } catch {
      setInlineStatus('renderMsg', 'Network error — could not reach the server.', 'bad');
    } finally { btn.disabled = false; }
  });

  $('passwordForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    var cur = $('currentPass').value;
    var nw  = $('newPass').value;
    var btn = $('savePassBtn');
    btn.disabled = true;
    setInlineStatus('passMsg', '', '');
    try {
      var res = await fetch('/api/config/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: cur, newPassword: nw }),
      });
      var data = await res.json();
      if (res.ok) {
        setInlineStatus('passMsg', 'Password updated.', 'ok');
        window.StashUI?.toast?.({ variant: 'success', title: 'Password updated' });
        $('currentPass').value = '';
        $('newPass').value = '';
      } else {
        setInlineStatus('passMsg', data.error || 'Could not update password.', 'bad');
      }
    } catch {
      setInlineStatus('passMsg', 'Network error — could not reach the server.', 'bad');
    } finally { btn.disabled = false; }
  });

  $('trustProxySelect')?.addEventListener('change', function () {
    const wrap = $('trustProxyHopsWrap');
    if (wrap) wrap.hidden = this.value !== 'hops';
  });

  $('securityForm')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    setInlineStatus('securityMsg', '', '');
    var btn = $('saveSecurityBtn');
    var restartBanner = $('securityRestartBanner');
    if (restartBanner) restartBanner.hidden = true;
    var tpSel = $('trustProxySelect').value;
    var tpHops = parseInt($('trustProxyHops').value, 10);
    var csSel = $('cookieSecureSelect').value;

    var trustProxy;
    if (tpSel === 'on') trustProxy = true;
    else if (tpSel === 'hops') {
      if (!Number.isInteger(tpHops) || tpHops < 1 || tpHops > 9) {
        setInlineStatus('securityMsg', 'Trusted proxy hops must be a whole number between 1 and 9.', 'bad');
        return;
      }
      trustProxy = tpHops;
    } else trustProxy = false;

    var cookieSecure;
    if (csSel === 'true') cookieSecure = true;
    else if (csSel === 'false') cookieSecure = false;
    else cookieSecure = 'auto';

    btn.disabled = true;
    try {
      var res = await fetch('/api/config/security', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trustProxy: trustProxy, cookieSecure: cookieSecure }),
      });
      var data = await res.json();
      if (res.ok) {
        setInlineStatus('securityMsg', 'Security settings saved.', 'ok');
        if (restartBanner) restartBanner.hidden = false;
        window.StashUI?.toast?.({ variant: 'info', title: 'Security settings saved', description: 'Restart Stash to apply proxy and cookie changes.' });
      } else {
        setInlineStatus('securityMsg', data.error || 'Could not save security settings.', 'bad');
      }
    } catch {
      setInlineStatus('securityMsg', 'Network error — could not reach the server.', 'bad');
    } finally { btn.disabled = false; }
  });

  $('logoutBtn').addEventListener('click', async function () {
    await fetch('/logout', { method: 'POST' });
    window.location.href = '/login';
  });

  let initialized = false;
  let initializing;
  function initialize() {
    if (initializing) return initializing;
    initializing = Promise.all([loadConfig(), loadFavorites()]).then(() => {
      initialized = true;
      return refreshLibrary(false);
    }).catch(() => {
      libraryLoaded = true;
      updateLibraryHealth('connection');
      renderRecentGrid();
      syncActivePanelsAfterReload();
    }).finally(() => { initializing = null; });
    return initializing;
  }

  (async function () {
    router.start(handleRoute);
    await initialize();

    let polling = false;
    setInterval(async function () {
      if (polling || refreshInFlight || document.hidden) return;
      polling = true;
      try {
        if (!initialized) { await initialize(); return; }
        const res = await fetch('/api/captures/version?view=gallery');
        if (res.status === 401) { window.location.href = '/login'; return; }
        if (!res.ok) throw new Error('Could not sync library');
        const version = await res.json();
        if (version.revision !== capturesVersion || (!recentItems.length && libraryHealth !== version.library.status)) {
          await refreshLibrary(false);
        } else updateLibraryHealth(version.library.status, version.library.stale);
        if (Number.isInteger(version.cacheRevision)) {
          if (lastCacheRevision === null) {
            lastCacheRevision = version.cacheRevision;
          } else if (version.cacheRevision > lastCacheRevision) {
            lastCacheRevision = version.cacheRevision;
            retryPendingThumbs(lastCacheRevision);
          }
        }
      } catch { updateLibraryHealth('connection'); }
      finally { polling = false; }
    }, 5000);
  })();
})();
