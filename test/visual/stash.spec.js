const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

const USERNAME = process.env.STASH_USERNAME || 'tester';
const PASSWORD = process.env.STASH_PASSWORD || 'fixture-password';
const SETUP_URL = process.env.STASH_SETUP_URL || '';

const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
  ultrawide: { width: 2560, height: 1080 },
};

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    localStorage.setItem('stash.library.theme', value);
    document.documentElement.classList.toggle('dark', value === 'dark');
  }, theme);
}

let cachedAuthCookies = null;

async function login(page) {
  if (cachedAuthCookies && cachedAuthCookies.length > 0) {
    await page.context().addCookies(cachedAuthCookies);
    await page.goto('/recent', { waitUntil: 'domcontentloaded' });
    if (!page.url().includes('/login')) {
      return;
    }
  }
  await page.goto('/login');
  if (page.url().includes('/login')) {
    await page.fill('#username', USERNAME);
    await page.fill('#password', PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.startsWith('/login')),
      page.click('#loginForm button[type="submit"]'),
    ]);
  }
  await page.waitForLoadState('networkidle');
  cachedAuthCookies = await page.context().cookies();
}

async function assertNoOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal overflow should be 0').toBeLessThanOrEqual(1);
}

async function assertWcagAA(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 3).map((n) => n.html),
  }));
  expect(summary, `WCAG 2.2 AA violations on ${label}`).toEqual([]);
}

async function waitForGalleryImages(page) {
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('img.tile-thumb')].filter((img) => {
      if (img.offsetParent === null) return false;
      const rect = img.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight + 50;
    });
    return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
  }, { timeout: 15_000 });
}

test.describe('Stash v2.1.0 Visual Regressions, WCAG 2.2 AA & Keyboard Audits', () => {
  test('standalone pages: login, expired share, unauthenticated 404, and optional setup', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);

    for (const theme of ['dark', 'light']) {
      await page.goto('/login');
      await setTheme(page, theme);
      await page.reload({ waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await assertWcagAA(page, `/login (${theme})`);
      await expect(page).toHaveScreenshot(`login-desktop-${theme}.png`);

      await page.goto('/s/nonexistent-visual-regression-token');
      await setTheme(page, theme);
      await page.reload({ waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await assertWcagAA(page, `/s/expired (${theme})`);
      await expect(page).toHaveScreenshot(`expired-desktop-${theme}.png`);

      await page.goto('/unauthenticated-not-found-route');
      await setTheme(page, theme);
      await page.reload({ waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await assertWcagAA(page, `404-guest (${theme})`);
      await expect(page).toHaveScreenshot(`not-found-guest-desktop-${theme}.png`);

      if (SETUP_URL) {
        await page.goto(SETUP_URL);
        await setTheme(page, theme);
        await page.reload({ waitUntil: 'networkidle' });
        await assertNoOverflow(page);
        await assertWcagAA(page, `/setup (${theme})`);
        await expect(page).toHaveScreenshot(`setup-desktop-${theme}.png`);
      }
    }
  });

  test('recent gallery across all 4 viewports (mobile, tablet, desktop, ultrawide) and both themes', async ({ page }) => {
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await login(page);

    for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
      await page.setViewportSize(vp);
      for (const theme of ['dark', 'light']) {
        await setTheme(page, theme);
        await page.goto('/recent', { waitUntil: 'networkidle' });
        await waitForGalleryImages(page);
        await assertNoOverflow(page);
        if (vpName === 'desktop' || vpName === 'mobile') {
          await assertWcagAA(page, `/recent (${vpName}, ${theme})`);
        }
        await expect(page).toHaveScreenshot(`recent-${vpName}-${theme}.png`);
      }
    }

    expect(consoleErrors, 'console errors on /recent').toEqual([]);
  });

  test('games, game detail, starred, missing game, and authenticated 404', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await login(page);

    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);

      await page.goto('/games', { waitUntil: 'networkidle' });
      await page.waitForSelector('.game-cover');
      const coverMetrics = await page.evaluate(() => [...document.querySelectorAll('.game-cover .cover-art')].slice(0, 2).map((el) => {
        const r = el.getBoundingClientRect();
        return { width: Math.round(r.width), height: Math.round(r.height), top: Math.round(r.top) };
      }));
      expect(coverMetrics.length).toBeGreaterThanOrEqual(2);
      expect(coverMetrics[0].width).toBeGreaterThan(coverMetrics[0].height);
      expect(Math.abs(coverMetrics[0].top - coverMetrics[1].top)).toBeLessThanOrEqual(2);
      await assertNoOverflow(page);
      await assertWcagAA(page, `/games (${theme})`);
      await expect(page).toHaveScreenshot(`games-desktop-${theme}.png`);

      const firstGameHref = await page.locator('.game-cover').first().getAttribute('href');
      await page.goto(firstGameHref, { waitUntil: 'networkidle' });
      await waitForGalleryImages(page);
      await assertNoOverflow(page);
      await assertWcagAA(page, `${firstGameHref} (${theme})`);
      await expect(page).toHaveScreenshot(`game-detail-desktop-${theme}.png`);

      await page.goto('/starred', { waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await assertWcagAA(page, `/starred (${theme})`);
      await expect(page).toHaveScreenshot(`starred-desktop-${theme}.png`);

      await page.goto('/games/Nonexistent%20Visual%20Game', { waitUntil: 'networkidle' });
      await expect(page.locator('#gameMissing')).toBeVisible();
      await assertWcagAA(page, `missing-game (${theme})`);
      await expect(page).toHaveScreenshot(`missing-game-desktop-${theme}.png`);

      await page.goto('/authenticated-404-route', { waitUntil: 'networkidle' });
      await expect(page.locator('#panelNotFound')).toBeVisible();
      await assertWcagAA(page, `404-auth (${theme})`);
      await expect(page).toHaveScreenshot(`not-found-auth-desktop-${theme}.png`);
    }
  });

  test('lightbox, upgraded video player, share modal, public share, keyboard and reduced-motion checks', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await login(page);
    await setTheme(page, 'dark');
    await page.goto('/recent', { waitUntil: 'networkidle' });
    await waitForGalleryImages(page);

    // Ctrl+K keyboard shortcut focuses search
    await page.keyboard.press('Control+k');
    await expect(page.locator('#recentSearch')).toBeFocused();

    // Starred capture keeps its star visible when not hovering and even when .tile-open is focused
    const firstTile = page.locator('.capture-tile').first();
    const firstStar = firstTile.locator('.tile-star');
    const wasPressed = (await firstStar.getAttribute('aria-pressed')) === 'true';
    if (!wasPressed) {
      await firstTile.hover();
      await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/favorites/toggle') && res.status() === 200),
        firstStar.click(),
      ]);
    }
    await page.mouse.move(0, 0);
    await firstTile.locator('.tile-open').focus();
    const starVis = await firstStar.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        pressed: el.getAttribute('aria-pressed'),
        opacity: getComputedStyle(el).opacity,
        hitSelf: Boolean(topEl && (topEl === el || el.contains(topEl))),
      };
    });
    expect(starVis).toEqual({ pressed: 'true', opacity: '1', hitSelf: true });
    if (!wasPressed) {
      await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/favorites/toggle') && res.status() === 200),
        firstStar.click(),
      ]);
    }

    // Reduced motion prevents hover video playback even after deliberate dwell
    const videoTile = page.locator('.capture-tile[data-preview-url]').first();
    await videoTile.hover();
    await page.waitForTimeout(350);
    await expect(page.locator('.tile-hover-video')).toHaveCount(0);

    // Open video capture in Lightbox
    await videoTile.locator('.tile-open').click();
    await expect(page.locator('#lightbox')).toHaveClass(/open/);
    await expect(page.locator('.vplayer-seek[role="slider"]')).toBeVisible();
    await expect(page.locator('.vplayer-vol')).toBeVisible();

    // Pause video cleanly at t=0 for deterministic visual baseline
    await page.evaluate(() => {
      const v = document.querySelector('#lbContent video.vplayer-video');
      if (v) { v.pause(); v.currentTime = 0; }
    });
    await assertWcagAA(page, 'lightbox video player (dark)');
    await expect(page).toHaveScreenshot('lightbox-video-desktop-dark.png', {
      mask: [page.locator('.vplayer-video')],
    });

    // Expand technical details and verify Escape closes details first, then Lightbox
    await page.locator('#lbTechnical summary').click();
    await expect(page.locator('#lbTechnical')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('#lbTechnical')).not.toHaveAttribute('open', '');
    await expect(page.locator('#lightbox')).toHaveClass(/open/);

    // Create a public share link and verify Share modal + Public Share page
    await page.locator('#lbShare').click();
    await expect(page.locator('#shareModal')).toHaveClass(/open/);
    const shareUrl = await page.locator('#shareUrl').inputValue();
    expect(shareUrl).toContain('/s/');
    await assertWcagAA(page, 'share modal (dark)');
    await expect(page).toHaveScreenshot('share-modal-desktop-dark.png', {
      mask: [page.locator('#shareUrl')],
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('#shareModal')).not.toHaveClass(/open/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#lightbox')).not.toHaveClass(/open/);

    // Public Share page (Dark & Light)
    const sharePath = new URL(shareUrl).pathname;
    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);
      await page.goto(sharePath, { waitUntil: 'networkidle' });
      await expect(page.locator('#shareCard')).toBeVisible();
      await page.evaluate(() => {
        const v = document.querySelector('#mediaWrap video.vplayer-video');
        if (v) { v.pause(); v.currentTime = 0; }
      });
      await assertNoOverflow(page);
      await assertWcagAA(page, `public share (${theme})`);
      await expect(page).toHaveScreenshot(`public-share-desktop-${theme}.png`, {
        mask: [page.locator('#expiry'), page.locator('.vplayer-video')],
      });
    }
  });

  test('all 7 settings categories and standalone background tasks across themes and viewports', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await login(page);

    const categories = ['appearance', 'library', 'rendering', 'storage', 'sharing', 'security', 'about'];
    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);
      for (const cat of categories) {
        await page.goto(`/settings/${cat}`, { waitUntil: 'networkidle' });
        await assertNoOverflow(page);
        await assertWcagAA(page, `/settings/${cat} (${theme})`);
        const masks = cat === 'about'
          ? [page.locator('#diagLastScan'), page.locator('#diagLastRender'), page.locator('#aboutPlatform'), page.locator('#diagFfmpeg'), page.locator('#diagFfprobe')]
          : cat === 'storage'
            ? [page.locator('.stat-strip'), page.locator('.data-row-meta')]
            : [];
        await expect(page).toHaveScreenshot(`settings-${cat}-desktop-${theme}.png`, { mask: masks });
      }

      await page.goto('/tasks', { waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await assertWcagAA(page, `/tasks (${theme})`);
      await expect(page).toHaveScreenshot(`tasks-desktop-${theme}.png`, {
        mask: [page.locator('#scanLastTime'), page.locator('#scanCounters'), page.locator('.task-category-pills')],
      });
    }

    // Mobile & Ultrawide checks for Settings & Background Tasks
    for (const [vpName, vp] of [['mobile', VIEWPORTS.mobile], ['ultrawide', VIEWPORTS.ultrawide]]) {
      await page.setViewportSize(vp);
      await setTheme(page, 'dark');
      await page.goto('/settings/library', { waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await expect(page).toHaveScreenshot(`settings-library-${vpName}-dark.png`);

      await page.goto('/tasks', { waitUntil: 'networkidle' });
      await assertNoOverflow(page);
      await expect(page).toHaveScreenshot(`tasks-${vpName}-dark.png`, {
        mask: [page.locator('#scanLastTime'), page.locator('#scanCounters'), page.locator('.task-category-pills')],
      });
    }
  });
});
