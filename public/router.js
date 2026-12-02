(function () {
  'use strict';

  const SETTINGS_CATEGORIES = [
    { id: 'appearance', label: 'Appearance', icon: 'Palette' },
    { id: 'library', label: 'Library', icon: 'Folder' },
    { id: 'rendering', label: 'Rendering', icon: 'Cpu' },
    { id: 'storage', label: 'Storage & cache', icon: 'HardDrive' },
    { id: 'sharing', label: 'Sharing', icon: 'Link2' },
    { id: 'security', label: 'Security', icon: 'Shield' },
    { id: 'about', label: 'About & diagnostics', icon: 'Info' },
  ];

  const CATEGORY_MAP = new Map(SETTINGS_CATEGORIES.map(cat => [cat.id, cat]));

  function normalizePathname(pathname) {
    if (!pathname || pathname === '/') return '/';
    return pathname.replace(/\/+$/, '') || '/';
  }

  function gamePath(gameKey) {
    return '/games/' + encodeURIComponent(gameKey);
  }

  function settingsPath(category = 'appearance') {
    const id = CATEGORY_MAP.has(category) ? category : 'appearance';
    return '/settings/' + id;
  }

  function parse(rawPathname) {
    const pathname = normalizePathname(rawPathname || window.location.pathname);

    if (pathname === '/') {
      return { name: 'recent', path: '/recent', canonical: '/recent', key: 'recent' };
    }
    if (pathname === '/recent') {
      return { name: 'recent', path: '/recent', key: 'recent' };
    }
    if (pathname === '/games') {
      return { name: 'games', path: '/games', key: 'games' };
    }
    if (pathname.startsWith('/games/')) {
      const rawSegment = pathname.slice('/games/'.length);
      if (rawSegment && !rawSegment.includes('/')) {
        try {
          const gameId = decodeURIComponent(rawSegment);
          if (gameId) {
            return { name: 'game', gameId, path: pathname, key: 'game:' + gameId };
          }
        } catch {
          // Fall through to not-found for malformed percent-encoding.
        }
      }
      return { name: 'not-found', path: pathname, key: 'not-found:' + pathname };
    }
    if (pathname === '/starred') {
      return { name: 'starred', path: '/starred', key: 'starred' };
    }
    if (pathname === '/settings') {
      return {
        name: 'settings',
        category: 'appearance',
        categoryMeta: CATEGORY_MAP.get('appearance'),
        path: '/settings/appearance',
        canonical: '/settings/appearance',
        key: 'settings:appearance',
      };
    }
    if (pathname.startsWith('/settings/')) {
      const category = pathname.slice('/settings/'.length);
      if (CATEGORY_MAP.has(category)) {
        return {
          name: 'settings',
          category,
          categoryMeta: CATEGORY_MAP.get(category),
          path: '/settings/' + category,
          key: 'settings:' + category,
        };
      }
      return { name: 'not-found', path: pathname, key: 'not-found:' + pathname };
    }
    if (pathname === '/tasks') {
      return { name: 'tasks', path: '/tasks', key: 'tasks' };
    }
    return { name: 'not-found', path: pathname, key: 'not-found:' + pathname };
  }

  function isAppLink(url) {
    if (url.origin !== window.location.origin) return false;
    const p = normalizePathname(url.pathname);
    if (p === '/' || p === '/recent' || p === '/games' || p === '/starred' || p === '/settings' || p === '/tasks') {
      return true;
    }
    if (p.startsWith('/games/') || p.startsWith('/settings/')) return true;
    return false;
  }

  let activeRoute = parse(window.location.pathname);
  const listeners = new Set();
  let started = false;

  function emit(nextRoute, prevRoute, source) {
    activeRoute = nextRoute;
    for (const listener of listeners) {
      listener(nextRoute, prevRoute, { source });
    }
  }

  function navigate(targetPath, { replace = false, force = false } = {}) {
    const next = parse(targetPath);
    const destUrl = next.canonical || next.path;
    const sameUrl = normalizePathname(window.location.pathname) === normalizePathname(destUrl);
    const prev = activeRoute;

    if (!sameUrl) {
      if (replace) window.history.replaceState({ routeKey: next.key }, '', destUrl);
      else window.history.pushState({ routeKey: next.key }, '', destUrl);
    } else if (!force && prev.key === next.key) {
      return next;
    }

    emit(next, prev, replace ? 'replace' : 'push');
    return next;
  }

  function start(listener) {
    if (typeof listener === 'function') listeners.add(listener);
    if (!started) {
      started = true;

      window.addEventListener('popstate', () => {
        const next = parse(window.location.pathname);
        if (next.canonical) {
          window.history.replaceState({ routeKey: next.key }, '', next.canonical);
        }
        emit(next, activeRoute, 'pop');
      });

      document.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const anchor = event.target?.closest?.('a[href]');
        if (!anchor) return;
        if (anchor.hasAttribute('download')) return;
        const target = anchor.getAttribute('target');
        if (target && target !== '_self') return;
        let url;
        try {
          url = new URL(anchor.href, window.location.origin);
        } catch {
          return;
        }
        if (!isAppLink(url)) return;
        event.preventDefault();
        navigate(url.pathname);
      });
    }

    const initial = parse(window.location.pathname);
    if (initial.canonical) {
      window.history.replaceState({ routeKey: initial.key }, '', initial.canonical);
    }
    activeRoute = initial;
    if (typeof listener === 'function') {
      listener(initial, null, { source: 'init' });
    }
    return initial;
  }

  window.StashRouter = {
    SETTINGS_CATEGORIES,
    CATEGORY_MAP,
    gamePath,
    settingsPath,
    parse,
    current: () => activeRoute,
    navigate,
    start,
  };
})();
