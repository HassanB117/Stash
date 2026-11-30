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
    function describe(button, label, icon) {
      button.title = label;
      button.setAttribute('aria-label', label);
      button.querySelector('use').setAttribute('href', '/assets/library-icons.svg#' + icon);
    }
    function updateTheme() {
      applyTheme();
      const dark = root.classList.contains('dark');
      describe(themeButton, dark ? 'Switch to light theme' : 'Switch to dark theme', dark ? 'Sun' : 'Moon');
      byId('themeMode').value = theme;
    }
    function setTheme(value) {
      theme = value;
      save('theme', value);
      updateTheme();
    }
    themeButton.addEventListener('click', () => setTheme(root.classList.contains('dark') ? 'light' : 'dark'));
    byId('themeMode').addEventListener('change', event => setTheme(event.target.value));
    scheme.addEventListener('change', updateTheme);
    updateTheme();

    const density = byId('galleryDensity');
    density.value = root.dataset.density;
    density.addEventListener('change', () => {
      root.dataset.density = density.value;
      save('density', density.value);
    });

    function syncSidebar() {
      const small = mobile.matches;
      if (!small && drawer.open) drawer.close();
      (small ? drawer : byId('desktopNav')).append(sidebar);
      sidebar.classList.toggle('is-compact', !small && compact);
      describe(toggle, small ? 'Close navigation' : compact ? 'Expand sidebar' : 'Collapse sidebar',
        small ? 'X' : compact ? 'PanelLeftOpen' : 'PanelLeftClose');
      toggle.setAttribute('aria-expanded', String(small || !compact));
    }
    mobile.addEventListener('change', syncSidebar);
    syncSidebar();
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
    drawer.addEventListener('close', () => menu.setAttribute('aria-expanded', 'false'));
    drawer.addEventListener('click', event => {
      if (event.target === drawer || event.target.closest('.sidebar-item')) drawer.close();
    }, true);

    const search = byId('recentSearch');
    if (/Mac/.test(navigator.platform)) search.nextElementSibling.textContent = '⌘ K';
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' &&
          !byId('panelRecent').hidden && !drawer.open && !document.querySelector('[aria-modal="true"].open')) {
        event.preventDefault();
        search.focus();
        search.select();
      }
    });
  });
})();
