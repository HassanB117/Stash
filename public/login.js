(function () {
  const SETTINGS_CATEGORIES = new Set([
    'appearance', 'library', 'rendering', 'storage', 'sharing', 'security', 'about',
  ]);

  function sanitizeNext(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 512) return '/recent';
    if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\r\n\0]/.test(raw)) return '/recent';
    try {
      const parsed = new URL(raw, window.location.origin);
      if (parsed.origin !== window.location.origin) return '/recent';
      const p = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
      if (p === '/' || p === '/recent') return '/recent';
      if (p === '/games' || p === '/starred' || p === '/tasks') return p;
      if (p === '/settings') return '/settings/appearance';
      if (p.startsWith('/settings/')) {
        return SETTINGS_CATEGORIES.has(p.slice('/settings/'.length)) ? p : '/recent';
      }
      if (p.startsWith('/games/')) {
        const seg = p.slice('/games/'.length);
        if (seg && !seg.includes('/')) {
          decodeURIComponent(seg);
          return p;
        }
      }
    } catch {}
    return '/recent';
  }

  const nextParam = new URLSearchParams(window.location.search).get('next');

  document.getElementById('loginForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = document.getElementById('error');
    err.textContent = '';
    try {
      const res = await fetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('username').value,
          password: document.getElementById('password').value,
          next: nextParam || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        window.location.href = sanitizeNext(data.redirectTo || nextParam);
      } else {
        err.textContent = data.error || 'Login failed';
      }
    } catch {
      err.textContent = 'Network error';
    }
  });
})();
