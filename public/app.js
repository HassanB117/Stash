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
  let recentWindow = 0;
  let captureTimezone = '';
  let dateEditor;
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
    for (const [key, tab, panel] of [['recent', tabRecent, panelRecent], ['games', tabGames, panelGames], ['starred', tabStarred, panelStarred]]) {
      const active = name === key;
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    }
    $('activeSection').textContent = name[0].toUpperCase() + name.slice(1);
    $('recentSearch').parentElement.hidden = name !== 'recent';
    for (const link of $('recentGameLinks').children) link.removeAttribute('aria-current');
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
  const drilldownMore = $('drilldownMoreBtn');

  drilldownMore.addEventListener('click', () => {
    const start = drilldownShown;
    renderDrilldownPage(start, start + GAME_PAGE_SIZE);
    drilldownGrid.querySelector(`[data-index="${start}"] .tile-open`)?.focus();
  });

  function showLibrary() {
    tabGames.setAttribute('aria-current', 'page');
    for (const link of $('recentGameLinks').children) link.removeAttribute('aria-current');
    gamesLibrary.hidden = false;
    gameDrilldown.hidden = true;
    currentDrillGame = null;
  }

  function showDrilldown(game, focus = true) {
    const limit = game === currentDrillGame ? Math.max(GAME_PAGE_SIZE, drilldownShown) : GAME_PAGE_SIZE;
    currentDrillGame = game;
    for (const link of $('recentGameLinks').children) {
      if (link.dataset.game === game) {
        link.setAttribute('aria-current', 'page');
        tabGames.removeAttribute('aria-current');
      } else link.removeAttribute('aria-current');
    }
    gamesLibrary.hidden = true;
    gameDrilldown.hidden = false;
    var dn = (gameMeta[game] && gameMeta[game].displayName) || game;
    $('drilldownTitle').textContent = dn;
    drilldownItems = gameItems(game);
    $('drilldownCount').textContent = drilldownItems.length + (drilldownItems.length === 1 ? ' capture' : ' captures');
    renderDrilldownPage(0, limit);
    if (focus) {
      $('drilldownScroll').scrollTop = 0;
      $('backToGames').focus({ preventScroll: true });
    }
  }

  $('backToGames').addEventListener('click', () => {
    const game = currentDrillGame;
    showLibrary();
    const cover = [...$('gamesGrid').children].find(button => button.dataset.libraryKey === game);
    (cover || $('gamesSearch')).focus();
  });

  // ── Config & captures ─────────────────────────────────────────────────
  async function loadConfig() {
    const res = await fetch('/api/config');
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('Could not load settings');
    const cfg = await res.json();
    siteUrl = cfg.siteUrl || '';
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

  async function loadRecentNextPage() {
    if (recentLoading || recentItems.length >= recentTotal) return;
    const offset = recentItems.length;
    const previousVisible = timeline.items().length;
    const fromButton = document.activeElement === recentMoreBtn;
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
      if (fromButton && recentMoreBtn.hidden && document.activeElement === document.body) {
        const next = grid.querySelectorAll('.tile-open')[previousVisible] || $('recentSearch');
        next.focus();
      }
      updateCounts();
    } catch { updateLibraryHealth('connection'); }
    finally {
      recentLoading = false;
      updateRecentMoreButton();
      updateRefreshButton();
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
      const link = document.createElement('button');
      link.className = 'sidebar-item';
      link.dataset.game = item.game;
      link.type = 'button';
      const art = document.createElement('img');
      art.alt = '';
      art.src = '/thumb/' + encodeURIComponent(item.path) + '?v=' + encodeURIComponent(item.sourceRevision);
      const label = document.createElement('span');
      label.textContent = gameMeta[item.game].displayName;
      link.append(art, label);
      link.title = label.textContent;
      link.addEventListener('click', () => { setTab('games'); showDrilldown(item.game); });
      fragment.append(link);
      if (seen.size === 4) break;
    }
    const focused = links.contains(document.activeElement) ? document.activeElement.dataset.game : null;
    links.replaceChildren(fragment);
    $('recentGames').hidden = !seen.size;
    if (focused) Array.from(links.children).find(link => link.dataset.game === focused)?.focus({ preventScroll: true });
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
    const openButton = tile => tile?.querySelector('.tile-open') || tile;
    if (focused) (position.focusedStar ? focused.querySelector('.tile-star') : openButton(focused))?.focus({ preventScroll: true });
    if (position.opener) lightbox._returnFocus = openButton(find(position.opener) || tiles[0]);
  }

  function updateRefreshButton() {
    const busy = !!refreshInFlight || recentLoading;
    if (refreshBtn) {
      refreshBtn.disabled = busy;
      refreshBtn.setAttribute('aria-busy', String(busy));
      refreshBtn.title = busy ? 'Refreshing captures' : 'Refresh captures';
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
        if (!force && previousHealth === libraryHealth && revision === capturesVersion && recentItems.length >= Math.min(recentWindow, recentTotal)) return;
        allCaptures = games;
        capturesVersion = revision;
        gameMeta = Object.fromEntries(Object.keys(games).map(game => [game, parsePlatform(game)]));
        const items = Object.entries(games).flatMap(([game, files]) => files.map(file => ({ ...file, game }))).sort(compareCaptureDates);
        recentTotal = items.length;
        physicalTotal = items.reduce((count, item) => count + (item.variants ? 2 : 1), 0);
        recentItems = items.slice(0, Math.max(RECENT_PAGE_SIZE, recentWindow, recentItems.length));
        renderSidebarGames(items);
        renderRecentGrid();
        updateCounts();
        renderPlatformPills();
        renderFilteredGames();
        syncActivePanelsAfterReload();
        syncLightboxQueue();
        restoreLibraryPosition(position);
      } catch {
        updateLibraryHealth('connection');
        if (!recentItems.length) renderRecentGrid();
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
  const timeline = createRecentTimeline({
    tileHTML: renderTileHTML,
    bindTiles: attachTileEvents,
    onFilter: () => renderRecentGrid(),
    retry: () => refreshBtn.click(),
  });

  function renderRecentGrid({ append = false } = {}) {
    if (!append && durObserver) {
      grid.querySelectorAll('[data-dur-badge]').forEach(badge => durObserver.unobserve(badge));
    }
    timeline.render(recentItems, recentTotal, captureTimezone, append, libraryHealth);
    updateRecentMoreButton();
  }

  function updateRecentMoreButton() {
    const more = recentItems.length < recentTotal;
    recentShownCount.textContent = more ? recentItems.length + ' of ' + recentTotal + ' captures loaded' : '';
    recentMoreBtn.hidden = !more;
    recentMoreBtn.disabled = recentLoading;
    recentMoreBtn.textContent = recentLoading ? 'Loading…' : 'Load more';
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
    renderCollection($('starredGrid'), items, 'No starred captures yet', 'Star a capture to see it here.');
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

  function renderCollection(container, items, title, message, { start = 0, end = items.length, sections = new Map() } = {}) {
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
    if (!items.length) container.innerHTML = renderEmptyState(title, message);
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
    var fileUrl    = '/files/'   + encodeURIComponent(item.path);
    var thumbUrl   = '/thumb/'   + encodeURIComponent(item.path) + '?v=' + item.sourceRevision;
    var previewUrl = '/preview/' + encodeURIComponent(item.path) + '?v=' + item.sourceRevision;
    var starred    = isStarred(item);
    const gameLabel = gameMeta[item.game]?.displayName || parsePlatform(item.game).displayName;
    var safeName    = escapeHtml(item.name);
    var safePath    = escapeHtml(item.path);
    var ariaLabel   = escapeHtml('Open ' + item.name + ' from ' + gameLabel);
    var jpegXr     = /\.jxr$/i.test(item.path);
    const badge = item.type === 'video'
      ? '<span class="duration" data-dur-badge data-dur-path="' + safePath + '" data-dur-revision="' + item.sourceRevision + '">' +
        libraryIcon('Clapperboard') + '<span class="badge-text">Video</span></span>' : '';
    const image = item.type === 'video'
      ? '<video poster="' + thumbUrl + '" muted loop preload="none" playsinline data-src="' + previewUrl + '"></video>'
      : '<img src="' + thumbUrl + '" alt="" loading="lazy" ' +
        (jpegXr ? 'data-jxr-thumb' : 'data-fallback="' + fileUrl + '"') + '>';
    return '<article class="capture-tile" data-index="' + i + '" data-library-key="' + safePath + '">' +
      '<button type="button" class="tile-open" aria-label="' + ariaLabel + '">' + image + '</button>' +
      '<span class="tile-fallback" hidden>Preview unavailable</span>' +
      '<span class="tile-caption" aria-hidden="true"><span>' + escapeHtml(gameLabel) + '</span></span>' + badge +
      '<button type="button" class="tile-star" data-path="' + safePath + '" data-group="' + escapeHtml(item.groupId || '') +
      '" aria-pressed="' + starred + '" aria-label="Star ' + safeName + '">' + libraryIcon('Star') + '</button></article>';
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

      const jxrThumb = tile.querySelector('[data-jxr-thumb]');
      if (jxrThumb) {
        const showPlaceholder = () => {
          jxrThumb.hidden = true;
          tile.querySelector('.jpeg-xr-placeholder, .tile-fallback').hidden = false;
        };
        jxrThumb.addEventListener('error', showPlaceholder, { once: true });
        if (jxrThumb.complete && jxrThumb.naturalWidth === 0) showPlaceholder();
      }
      var img = tile.querySelector('img[data-fallback]');
      if (img) {
        img.addEventListener('error', function () {
          if (this.hasAttribute('data-fallback')) {
            const fallback = this.dataset.fallback;
            this.removeAttribute('data-fallback');
            this.src = fallback;
          } else {
            const placeholder = tile.querySelector('.tile-fallback');
            if (placeholder) { this.hidden = true; placeholder.hidden = false; }
          }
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
      const opener = tile.querySelector('.tile-open') || tile;
      opener.addEventListener('click', () => openLightbox(item, container === grid ? timeline.items() : items, idx, container.id, opener));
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
        }
      });
      if (currentItem && currentItem.path === filePath && currentItem.groupId === item.groupId) {
        var lbStar = $('lbStar');
        lbStar.setAttribute('aria-pressed', String(data.starred));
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
      gamesGridEl.innerHTML = renderEmptyState('NO GAMES FOUND', 'Try a different search or platform filter.');
      return;
    }
    games = [...games].sort((a, b) => compareCaptureDates(allCaptures[a][0], allCaptures[b][0]));
    gamesGridEl.innerHTML = games.map(function (game) {
      var displayName = (gameMeta[game] && gameMeta[game].displayName) || game;
      var items   = allCaptures[game] || [];
      var count   = items.length;
      const art = items.find(item => item.type === 'image') || items[0];
      const src = art && '/thumb/' + encodeURIComponent(art.path) + '?v=' + encodeURIComponent(art.sourceRevision);
      const platform = gameMeta[game]?.platform;
      return '<button type="button" class="game-cover" data-library-key="' + escapeHtml(game) + '">' +
        '<span class="cover-art">' + libraryIcon('Gamepad2') + (src ? '<img loading="lazy" alt="" src="' + escapeHtml(src) + '">' : '') + '</span>' +
        '<strong>' + escapeHtml(displayName) + '</strong><small>' + count + (count === 1 ? ' capture' : ' captures') +
        (platform ? ' · ' + escapeHtml(platform) : '') + '</small></button>';
    }).join('');
    gamesGridEl.querySelectorAll('img').forEach(img => img.addEventListener('error', () => img.hidden = true));
  }

  gamesGridEl.addEventListener('click', event => {
    const cover = event.target.closest('.game-cover');
    if (cover) showDrilldown(cover.dataset.libraryKey);
  });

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
    $('lbPlatform').textContent = platform.toUpperCase();
    $('lbPlatform').hidden = !platform;
    $('lbPlatformSep').hidden = !platform;
    $('lbDate').textContent = formatDate(item.capturedAt ?? item.mtime, true);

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
    if ($('navDrawer').open) return;
    const dialog = shareModal.classList.contains('open') ? shareModal : dateModal.classList.contains('open') ? dateModal :
      settingsModal.classList.contains('open') ? settingsModal : lightbox.classList.contains('open') ? lightbox : null;
    if (e.key === 'Tab' && dialog) {
      const focusable = [...dialog.querySelectorAll('input, button, select, summary, a[href]')]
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

  function systemView(tasks) {
    settingsModal.dataset.view = tasks ? 'tasks' : 'settings';
    $('settingsModalTitle').textContent = tasks ? 'Background tasks' : 'Settings';
    $('settingsView').setAttribute('aria-pressed', String(!tasks));
    $('tasksView').setAttribute('aria-pressed', String(tasks));
    settingsModal.querySelector('.modal-card').scrollTop = 0;
  }
  $('settingsView').addEventListener('click', () => systemView(false));
  $('tasksView').addEventListener('click', () => systemView(true));

  function openSettings(tasks = false) {
    systemView(tasks);
    $('folderMsg').textContent = '';
    $('passMsg').textContent = '';
    $('renderMsg').textContent = '';
    $('currentPass').value = '';
    $('newPass').value = '';
    openDialog(settingsModal, tasks ? $('backgroundTasksTitle') : $('folderInput'));

    settingsModal.dispatchEvent(new Event('stash:settings-open'));
    loadRenderCapabilities();
  }
  $('settingsBtn').addEventListener('click', () => openSettings());
  $('tasksLink').addEventListener('click', () => openSettings(true));
  $('settingsClose').addEventListener('click', function () { closeDialog(settingsModal); });
  settingsModal.addEventListener('click', function (e) { if (e.target === settingsModal) closeDialog(settingsModal); });

  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      if (initialized) refreshLibrary(true);
      else initialize();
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
      await refreshLibrary(true);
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

  let initialized = false;
  let initializing;
  function initialize() {
    if (initializing) return initializing;
    initializing = Promise.all([loadConfig(), loadFavorites()]).then(() => {
      initialized = true;
      return refreshLibrary(false);
    }).catch(() => {
      updateLibraryHealth('connection');
      renderRecentGrid();
    }).finally(() => { initializing = null; });
    return initializing;
  }

  (async function () {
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
      } catch { updateLibraryHealth('connection'); }
      finally { polling = false; }
    }, 5000);
  })();
})();
