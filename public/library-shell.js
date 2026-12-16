(function () {
  const root = document.documentElement;
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const mobile = matchMedia('(max-width: 759px)');
  function read(key, choices, fallback) {
    try {
      const value = localStorage.getItem('stash.library.' + key);
      return choices.includes(value) ? value : fallback;
    } catch { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem('stash.library.' + key, value); } catch { /* Session-only preference. */ }
  }
  let theme = read('theme', ['system', 'dark', 'light'], 'dark');
  let compact = read('sidebar', ['compact', 'expanded'], 'expanded') === 'compact';
  function applyTheme() {
    root.classList.toggle('dark', theme === 'dark' || (theme === 'system' && scheme.matches));
  }
  applyTheme();
  if (!document.currentScript.hasAttribute('data-library')) {
    scheme.addEventListener('change', applyTheme);
    return;
  }
  root.dataset.density = read('density', ['comfortable', 'compact', 'large'], 'comfortable');

  document.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    const sidebar = byId('libraryNav');
    const drawer = byId('navDrawer');
    const toggle = byId('sidebarToggle');
    const menu = byId('menuButton');
    const themeButton = byId('themeButton');
    const themeSeg = byId('settingsThemeSeg');
    const densitySeg = byId('settingsDensitySeg');
    const sidebarSwitch = byId('settingsSidebarSwitch');
    const densitySelect = byId('galleryDensity');

    function describe(button, label, icon, placement) {
      if (!button) return;
      button.removeAttribute('title');
      button.setAttribute('aria-label', label);
      if (placement) {
        button.setAttribute('data-tooltip', label);
        button.setAttribute('data-tooltip-placement', placement);
      } else {
        button.removeAttribute('data-tooltip');
        button.removeAttribute('data-tooltip-placement');
      }
      button.querySelector('use')?.setAttribute('href', '/assets/library-icons.svg#' + icon);
    }

    function syncSegmentedValue(group, value) {
      if (!group) return;
      group.querySelectorAll('.bui-segmented-item').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.value === value));
      });
      window.StashUI?.syncSegmentedThumb?.(group);
    }

    function updateTheme() {
      applyTheme();
      const dark = root.classList.contains('dark');
      describe(themeButton, dark ? 'Switch to light theme' : 'Switch to dark theme', dark ? 'Sun' : 'Moon', 'bottom');
      syncSegmentedValue(themeSeg, theme);
    }

    function setTheme(value) {
      if (!['system', 'dark', 'light'].includes(value)) return;
      theme = value;
      save('theme', value);
      updateTheme();
      if (themeButton && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        themeButton.classList.remove('is-spinning');
        void themeButton.offsetWidth;
        themeButton.classList.add('is-spinning');
      }
    }

    function setDensity(value) {
      if (!['compact', 'comfortable', 'large'].includes(value)) return;
      root.dataset.density = value;
      save('density', value);
      if (densitySelect) densitySelect.value = value;
      syncSegmentedValue(densitySeg, value);
    }

    themeButton?.addEventListener('click', () => setTheme(root.classList.contains('dark') ? 'light' : 'dark'));
    themeSeg?.addEventListener('bui:change', event => setTheme(event.detail.value));
    scheme.addEventListener('change', updateTheme);
    updateTheme();

    if (densitySelect) {
      densitySelect.value = root.dataset.density;
      densitySelect.addEventListener('change', () => setDensity(densitySelect.value));
    }
    densitySeg?.addEventListener('bui:change', event => setDensity(event.detail.value));
    syncSegmentedValue(densitySeg, root.dataset.density);

    function syncRailTooltips(isCompact) {
      sidebar.querySelectorAll('.sidebar-item').forEach(item => {
        const label = item.dataset.navLabel || item.querySelector('span')?.textContent?.trim() || '';
        item.removeAttribute('title');
        if (isCompact && label) {
          item.setAttribute('data-tooltip', label);
          item.setAttribute('data-tooltip-placement', 'right');
        } else {
          item.removeAttribute('data-tooltip');
          item.removeAttribute('data-tooltip-placement');
        }
      });
    }

    function syncSidebar() {
      const small = mobile.matches;
      if (!small && drawer.open) drawer.close();
      const host = small ? drawer : byId('desktopNav');
      if (sidebar.parentElement !== host) host.append(sidebar);
      const isCompact = !small && compact;
      sidebar.classList.toggle('is-compact', isCompact);
      const recentGames = byId('recentGames');
      if (recentGames) recentGames.inert = isCompact;
      describe(
        toggle,
        small ? 'Close navigation' : compact ? 'Expand sidebar' : 'Collapse sidebar',
        small ? 'X' : compact ? 'PanelLeftOpen' : 'PanelLeftClose',
        small ? null : (compact ? 'right' : 'bottom'),
      );
      toggle.setAttribute('aria-expanded', String(small || !compact));
      if (sidebarSwitch) sidebarSwitch.setAttribute('aria-checked', String(compact));
      syncRailTooltips(isCompact);
      window.StashUI?.hideTooltip?.();
      requestAnimationFrame(() => {
        sidebar.querySelectorAll('.sidebar-group').forEach(group => {
          window.StashUI?.syncNavPill?.(group, '[aria-current="page"]', { fullWidth: true });
        });
      });
    }
    mobile.addEventListener('change', syncSidebar);
    syncSidebar();

    sidebarSwitch?.addEventListener('bui:change', event => {
      compact = Boolean(event.detail.checked);
      save('sidebar', compact ? 'compact' : 'expanded');
      syncSidebar();
    });

    toggle.addEventListener('click', () => {
      if (drawer.open) { drawer.close(); return; }
      compact = !compact;
      save('sidebar', compact ? 'compact' : 'expanded');
      syncSidebar();
      toggle.focus();
    });
    menu.addEventListener('click', () => {
      drawer.showModal();
      menu.setAttribute('aria-expanded', 'true');
      toggle.focus();
    });
    drawer.addEventListener('close', () => {
      menu.setAttribute('aria-expanded', 'false');
      menu.focus({ preventScroll: true });
    });
    drawer.addEventListener('click', event => {
      if (event.target === drawer || event.target.closest('.sidebar-item, .brand')) drawer.close();
    }, true);

    window.StashShell = {
      syncRailTooltips: () => syncRailTooltips(sidebar.classList.contains('is-compact')),
      syncAppearanceControls: () => {
        syncSegmentedValue(themeSeg, theme);
        syncSegmentedValue(densitySeg, root.dataset.density);
        if (sidebarSwitch) sidebarSwitch.setAttribute('aria-checked', String(compact));
      },
      closeDrawer: () => { if (drawer.open) drawer.close(); },
      setTheme,
      getTheme: () => theme,
      setDensity,
      isCompact: () => compact,
      setCompact: value => {
        compact = Boolean(value);
        save('sidebar', compact ? 'compact' : 'expanded');
        syncSidebar();
      },
    };

    const search = byId('recentSearch');
    const searchKbd = search?.closest('.bui-input-shell')?.querySelector('.bui-kbd');
    if (searchKbd && /Mac/.test(navigator.platform)) searchKbd.textContent = '⌘ K';
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' &&
          !drawer.open && !document.querySelector('[aria-modal="true"].open, .bui-modal-overlay.is-open')) {
        if (!byId('panelRecent').hidden && search) {
          event.preventDefault();
          search.focus();
          search.select();
        } else if (!byId('panelGames').hidden && !byId('gamesLibrary').hidden) {
          const gamesSearch = byId('gamesSearch');
          if (gamesSearch) {
            event.preventDefault();
            gamesSearch.focus();
            gamesSearch.select();
          }
        }
      }
    });
  });
})();
