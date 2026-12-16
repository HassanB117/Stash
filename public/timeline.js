const TIMELINE_PAGE_SIZE = 120;
const TIMELINE_CONTINUOUS_JUMP_LIMIT = 480;

function createCaptureDay(grid, label) {
  const section = document.createElement('section');
  section.className = 'capture-day';
  section.innerHTML = '<div class="day-heading"><h2></h2><span></span></div><div class="capture-grid"></div>';
  section.querySelector('h2').textContent = label;
  grid.append(section);
  return section;
}

function formatMonthParts(formatter, instant) {
  const parts = formatter.formatToParts(instant);
  let shortMonth = '';
  let year = '';
  for (const part of parts) {
    if (part.type === 'month') shortMonth = part.value;
    else if (part.type === 'year') year = part.value;
  }
  return { shortMonth, year };
}

function buildMonthIndex(items, zone) {
  const options = zone ? { timeZone: zone } : {};
  const monthFmt = new Intl.DateTimeFormat('en-US', { ...options, month: 'short', year: 'numeric' });
  const list = [];
  const byKey = new Map();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const instant = item.capturedAt ?? item.mtime;
    const label = monthFmt.format(instant);
    let entry = byKey.get(label);
    if (!entry) {
      const { shortMonth, year } = formatMonthParts(monthFmt, instant);
      entry = {
        key: label,
        label,
        shortMonth: shortMonth || label.split(' ')[0],
        year,
        firstIndex: i,
        lastIndex: i,
        count: 0,
      };
      byKey.set(label, entry);
      list.push(entry);
    }
    entry.lastIndex = i;
    entry.count++;
  }
  return { list, byKey };
}

function planMonthJump(target, currentStart, currentEnd, total, {
  pageSize = TIMELINE_PAGE_SIZE,
  continuousLimit = TIMELINE_CONTINUOUS_JUMP_LIMIT,
} = {}) {
  if (!target || total <= 0) return null;
  const start = Math.max(0, Math.min(currentStart, total));
  const end = Math.max(start, Math.min(currentEnd, total));
  if (target.firstIndex >= start && target.firstIndex < end) {
    return { mode: 'scroll', start, end };
  }
  if (target.firstIndex >= start && (target.firstIndex - start) <= continuousLimit) {
    return {
      mode: 'append',
      start,
      end: Math.min(total, Math.max(end, target.firstIndex + pageSize)),
    };
  }
  if (target.firstIndex <= continuousLimit) {
    return {
      mode: 'replace',
      start: 0,
      end: Math.min(total, Math.max(pageSize, target.firstIndex + pageSize)),
      scrollToTarget: target.firstIndex > 0,
    };
  }
  return {
    mode: 'replace',
    start: target.firstIndex,
    end: Math.min(total, target.firstIndex + pageSize),
    scrollToTarget: false,
  };
}

// Presentation and windowed paging for the Recent timeline.
function createRecentTimeline({ tileHTML, bindTiles, onFilter, onWindowChange, onBeforeClear, retry, pageSize = TIMELINE_PAGE_SIZE }) {
  const byId = id => document.getElementById(id);
  const grid = byId('grid');
  const scroller = byId('recentScroll');
  const index = byId('monthIndex');
  const search = byId('recentSearch');
  const filters = byId('mediaFilter');
  const picker = byId('monthPicker');
  const pickerWrap = byId('monthPickerWrap');
  const jumpBar = byId('recentJumpBar');
  const jumpSummary = byId('recentJumpSummary');
  const newerBtn = byId('recentNewerBtn');
  const latestBtn = byId('recentLatestBtn');

  let type = 'all';
  const days = new Map();
  const renderedMonths = new Map();
  let allItems = [];
  let matched = [];
  let monthIndex = { list: [], byKey: new Map() };
  let windowStart = 0;
  let windowEnd = 0;
  let currentZone = '';
  let currentHealth = 'healthy';
  let frame = 0;

  function makeDayFormatter(zone) {
    const options = zone ? { timeZone: zone } : {};
    return new Intl.DateTimeFormat('en-US', { ...options, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }

  function makeMonthFormatter(zone) {
    const options = zone ? { timeZone: zone } : {};
    return new Intl.DateTimeFormat('en-US', { ...options, month: 'short', year: 'numeric' });
  }

  function syncFilterButtons() {
    for (const button of filters.querySelectorAll('.bui-segmented-item[data-type]')) {
      button.setAttribute('aria-pressed', String(button.dataset.type === type));
    }
    window.StashUI?.syncSegmentedThumb?.(filters);
  }

  function filterChanged() {
    syncFilterButtons();
    windowStart = 0;
    windowEnd = pageSize;
    scroller.scrollTop = 0;
    onFilter();
  }

  search.addEventListener('input', filterChanged);
  filters.addEventListener('bui:change', event => {
    const nextType = event.detail?.item?.dataset.type || event.detail?.value;
    if (!nextType || type === nextType) return;
    type = nextType;
    filterChanged();
  });

  function scrollBehavior() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  }

  function markMonth() {
    frame = 0;
    const top = scroller.getBoundingClientRect().top + 36;
    let active = renderedMonths.keys().next().value;
    for (const [key, day] of renderedMonths) {
      if (day.getBoundingClientRect().top > top) break;
      active = key;
    }
    if (active && picker.value !== active) picker.value = active;
    let activeButton = null;
    let activeYear = null;
    for (const button of index.querySelectorAll('button[data-month]')) {
      if (button.dataset.month === active) {
        button.setAttribute('aria-current', 'date');
        activeButton = button;
        activeYear = button.dataset.year;
      } else {
        button.removeAttribute('aria-current');
      }
    }
    for (const yearBtn of index.querySelectorAll('button.month-year')) {
      if (yearBtn.dataset.yearJump === activeYear) yearBtn.dataset.active = 'true';
      else delete yearBtn.dataset.active;
    }
    if (activeButton && index.scrollHeight > index.clientHeight) {
      const btnTop = activeButton.offsetTop;
      const btnBottom = btnTop + activeButton.offsetHeight;
      if (btnTop < index.scrollTop + 24) {
        index.scrollTop = Math.max(0, btnTop - 24);
      } else if (btnBottom > index.scrollTop + index.clientHeight - 24) {
        index.scrollTop = btnBottom - index.clientHeight + 24;
      }
    }
  }

  scroller.addEventListener('scroll', () => {
    if (!frame) frame = requestAnimationFrame(markMonth);
  }, { passive: true });

  function updateJumpBar() {
    if (!jumpBar || !jumpSummary) return;
    if (windowStart <= 0 || !matched.length) {
      jumpBar.hidden = true;
      return;
    }
    const firstMonth = makeMonthFormatter(currentZone).format(matched[windowStart].capturedAt ?? matched[windowStart].mtime);
    const newerCount = windowStart.toLocaleString();
    jumpSummary.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = firstMonth;
    jumpSummary.append('Viewing from ', strong, ` · ${newerCount} newer ${windowStart === 1 ? 'capture' : 'captures'} above`);
    jumpBar.hidden = false;
  }

  function rebuildMonthControls() {
    index.replaceChildren();
    picker.replaceChildren();
    const list = monthIndex.list;
    const years = new Set(list.map(m => m.year));
    const useOptgroups = years.size > 1;
    let currentGroup = null;
    let lastYear = null;

    for (const m of list) {
      if (m.year !== lastYear) {
        lastYear = m.year;
        const yearBtn = document.createElement('button');
        yearBtn.type = 'button';
        yearBtn.className = 'month-year';
        yearBtn.dataset.yearJump = m.year;
        yearBtn.dataset.monthTarget = m.key;
        yearBtn.textContent = m.year;
        yearBtn.setAttribute('aria-label', 'Jump to ' + m.year);
        index.append(yearBtn);

        if (useOptgroups) {
          currentGroup = document.createElement('optgroup');
          currentGroup.label = m.year;
          picker.append(currentGroup);
        }
      }

      const countText = m.count.toLocaleString() + (m.count === 1 ? ' capture' : ' captures');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.year = m.year;
      button.dataset.month = m.key;
      button.textContent = m.shortMonth;
      button.setAttribute('aria-label', 'Jump to ' + m.label + ' (' + countText + ')');
      button.setAttribute('data-tooltip', m.label + ' · ' + countText);
      button.setAttribute('data-tooltip-placement', 'left');
      index.append(button);

      const opt = new Option(m.label, m.key);
      opt.dataset.badge = m.count.toLocaleString();
      (currentGroup || picker).append(opt);
    }

    const hideMonths = list.length < 2;
    index.hidden = hideMonths;
    if (pickerWrap) pickerWrap.hidden = hideMonths;
    else picker.hidden = hideMonths;
  }

  function state(iconName, title, message, action, callback) {
    const box = document.createElement('div');
    box.className = 'bui-empty-state';
    box.setAttribute('role', 'status');

    const iconWrap = document.createElement('span');
    iconWrap.className = 'bui-empty-icon';
    iconWrap.innerHTML = `<svg class="bui-icon bui-icon-lg" aria-hidden="true"><use href="/assets/library-icons.svg#${iconName}"></use></svg>`;

    const heading = document.createElement('h2');
    heading.className = 'bui-empty-title';
    heading.textContent = title;

    const copy = document.createElement('p');
    copy.className = 'bui-empty-desc';
    copy.textContent = message;

    box.append(iconWrap, heading, copy);
    if (action) {
      const actions = document.createElement('div');
      actions.className = 'bui-empty-actions';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'bui-btn bui-btn-primary bui-btn-sm';
      const label = document.createElement('span');
      label.className = 'bui-btn-label';
      label.textContent = action;
      button.append(label);
      button.addEventListener('click', callback);
      actions.append(button);
      box.append(actions);
    }
    grid.replaceChildren(box);
  }

  function addDay(label, monthKey) {
    const section = createCaptureDay(grid, label);
    if (!renderedMonths.has(monthKey)) renderedMonths.set(monthKey, section);
    days.set(label, section);
    return section;
  }

  function renderSlice({ appendFrom = null } = {}) {
    const append = appendFrom !== null && days.size > 0;
    const from = append ? appendFrom : windowStart;
    if (!append) {
      onBeforeClear?.();
      grid.replaceChildren();
      days.clear();
      renderedMonths.clear();
    }

    if (!matched.length) {
      const filtered = Boolean(search.value.trim()) || type !== 'all';
      if (!allItems.length && currentHealth !== 'healthy') {
        state('AlertCircle', 'Couldn’t load captures', 'Check the library connection or storage mount and try again.', 'Try again', retry);
      } else if (filtered) {
        state('SearchX', 'No matching captures', 'Try a different filename, game, or capture type.', 'Clear filters', () => {
          search.value = '';
          type = 'all';
          filterChanged();
          search.focus();
        });
      } else {
        state('Images', 'Your library is empty', 'New screenshots and video clips will appear here automatically.');
      }
      updateJumpBar();
      markMonth();
      onWindowChange?.();
      return;
    }

    const dayFmt = makeDayFormatter(currentZone);
    const monthFmt = makeMonthFormatter(currentZone);
    const batches = new Map();
    for (let i = from; i < windowEnd; i++) {
      const item = matched[i];
      const instant = item.capturedAt ?? item.mtime;
      const label = dayFmt.format(instant);
      const section = days.get(label) || addDay(label, monthFmt.format(instant));
      if (!batches.has(section)) batches.set(section, []);
      batches.get(section).push(tileHTML(item, i));
    }
    for (const [section, html] of batches) {
      const row = section.querySelector('.capture-grid');
      row.insertAdjacentHTML('beforeend', html.join(''));
      const n = row.childElementCount;
      section.querySelector('.day-heading span').textContent = n + (n === 1 ? ' capture' : ' captures');
    }
    bindTiles(grid, matched);
    updateJumpBar();
    markMonth();
    onWindowChange?.();
  }

  function jump(key) {
    if (!key) return;
    const target = monthIndex.byKey.get(key);
    if (!target) return;
    const plan = planMonthJump(target, windowStart, windowEnd, matched.length, { pageSize });
    if (!plan) return;
    if (plan.mode === 'scroll') {
      renderedMonths.get(key)?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
      return;
    }
    if (plan.mode === 'append') {
      const prevEnd = windowEnd;
      windowEnd = plan.end;
      renderSlice({ appendFrom: prevEnd });
      renderedMonths.get(key)?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
      return;
    }
    windowStart = plan.start;
    windowEnd = plan.end;
    renderSlice();
    if (plan.scrollToTarget && renderedMonths.has(key)) {
      renderedMonths.get(key).scrollIntoView({ block: 'start', behavior: 'instant' });
    } else {
      scroller.scrollTop = 0;
    }
    markMonth();
  }

  function loadNewer() {
    if (windowStart <= 0 || !matched.length) return;
    const fromButton = document.activeElement === newerBtn;
    const scrollerTop = scroller.getBoundingClientRect().top;
    const tiles = [...grid.querySelectorAll('[data-library-key]')];
    const anchor = tiles.find(tile => tile.getBoundingClientRect().bottom > scrollerTop);
    const anchorKey = anchor?.dataset.libraryKey;
    const anchorTop = anchor?.getBoundingClientRect().top;

    let nextStart = Math.max(0, windowStart - pageSize);
    if (nextStart > 0) {
      const dayFmt = makeDayFormatter(currentZone);
      const dayLabel = dayFmt.format(matched[nextStart].capturedAt ?? matched[nextStart].mtime);
      while (nextStart > 0) {
        const prevLabel = dayFmt.format(matched[nextStart - 1].capturedAt ?? matched[nextStart - 1].mtime);
        if (prevLabel !== dayLabel) break;
        nextStart--;
      }
    }
    windowStart = nextStart;
    renderSlice();
    if (anchorKey) {
      const restored = [...grid.querySelectorAll('[data-library-key]')].find(tile => tile.dataset.libraryKey === anchorKey);
      if (restored) {
        scroller.scrollBy({ top: restored.getBoundingClientRect().top - anchorTop, behavior: 'instant' });
      }
    }
    if (fromButton && windowStart === 0) {
      (grid.querySelector('.tile-open') || search)?.focus({ preventScroll: true });
    }
    markMonth();
  }

  function backToLatest() {
    if (windowStart === 0) {
      scroller.scrollTo({ top: 0, behavior: scrollBehavior() });
      return;
    }
    const fromButton = document.activeElement === latestBtn;
    windowStart = 0;
    windowEnd = Math.min(matched.length, pageSize);
    renderSlice();
    scroller.scrollTop = 0;
    if (fromButton) {
      (grid.querySelector('.tile-open') || search)?.focus({ preventScroll: true });
    }
    markMonth();
  }

  picker.addEventListener('change', () => jump(picker.value));
  index.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    jump(button.dataset.month || button.dataset.monthTarget);
  });
  newerBtn?.addEventListener('click', loadNewer);
  latestBtn?.addEventListener('click', backToLatest);

  function render(items, zone, health, { preserveAnchor = true } = {}) {
    const prevAnchorPath = preserveAnchor && windowStart > 0 ? matched[windowStart]?.path : null;
    const prevSpan = Math.max(pageSize, windowEnd - windowStart);
    allItems = items;
    currentZone = zone;
    currentHealth = health;

    const query = search.value.trim().toLocaleLowerCase();
    matched = allItems.filter(item => (type === 'all' || type === item.type) &&
      (!query || item.name.toLocaleLowerCase().includes(query) || item.game.toLocaleLowerCase().includes(query)));

    const count = matched.length;
    byId('recentSummary').textContent = count.toLocaleString() + (count === 1 ? ' capture' : ' captures');

    if (prevAnchorPath) {
      const found = matched.findIndex(item => item.path === prevAnchorPath);
      windowStart = found >= 0 ? found : Math.min(windowStart, Math.max(0, matched.length - pageSize));
    } else if (!preserveAnchor) {
      windowStart = 0;
    } else {
      windowStart = Math.min(windowStart, Math.max(0, matched.length - pageSize));
    }
    windowEnd = Math.min(matched.length, windowStart + prevSpan);

    monthIndex = buildMonthIndex(matched, currentZone);
    rebuildMonthControls();
    renderSlice();
  }

  function loadMore() {
    if (windowEnd >= matched.length) return 0;
    const prevEnd = windowEnd;
    const previousRendered = grid.querySelectorAll('.tile-open').length;
    windowEnd = Math.min(matched.length, windowEnd + pageSize);
    renderSlice({ appendFrom: prevEnd });
    return previousRendered;
  }

  function resetWindow() {
    windowStart = 0;
    windowEnd = pageSize;
  }

  function windowState() {
    const filtered = Boolean(search.value.trim()) || type !== 'all';
    return {
      start: windowStart,
      end: windowEnd,
      total: matched.length,
      filtered,
      hasMore: windowEnd < matched.length,
    };
  }

  return { render, loadMore, resetWindow, windowState, items: () => matched };
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    TIMELINE_PAGE_SIZE,
    TIMELINE_CONTINUOUS_JUMP_LIMIT,
    buildMonthIndex,
    planMonthJump,
  };
}
