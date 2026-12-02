function createCaptureDay(grid, label) {
  const section = document.createElement('section');
  section.className = 'capture-day';
  section.innerHTML = '<div class="day-heading"><h2></h2><span></span></div><div class="capture-grid"></div>';
  section.querySelector('h2').textContent = label;
  grid.append(section);
  return section;
}

// Presentation for the loaded Recent window. Paging and revision ownership stay in app.js.
function createRecentTimeline({ tileHTML, bindTiles, onFilter, retry }) {
  const byId = id => document.getElementById(id);
  const grid = byId('grid');
  const scroller = byId('recentScroll');
  const index = byId('monthIndex');
  const search = byId('recentSearch');
  const filters = byId('mediaFilter');
  let type = 'all';
  const days = new Map();
  const months = new Map();
  const picker = byId('monthPicker');
  const pickerWrap = byId('monthPickerWrap');
  let visible = [];
  let frame = 0;

  function syncFilterButtons() {
    for (const button of filters.querySelectorAll('.bui-segmented-item[data-type]')) {
      button.setAttribute('aria-pressed', String(button.dataset.type === type));
    }
    window.StashUI?.syncSegmentedThumb?.(filters);
  }

  function filterChanged() {
    syncFilterButtons();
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

  function markMonth() {
    frame = 0;
    const top = scroller.getBoundingClientRect().top + 2;
    let active = months.keys().next().value;
    for (const [key, day] of months) {
      if (day.getBoundingClientRect().top > top) break;
      active = key;
    }
    if (active && picker.value !== active) picker.value = active;
    for (const button of index.querySelectorAll('button')) {
      if (button.dataset.month === active) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
    }
  }

  scroller.addEventListener('scroll', () => {
    if (!frame) frame = requestAnimationFrame(markMonth);
  }, { passive: true });

  function jump(key) {
    months.get(key)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  picker.addEventListener('change', () => jump(picker.value));
  index.addEventListener('click', event => jump(event.target.closest('button')?.dataset.month));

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

  function addDay(label, month, year) {
    const section = createCaptureDay(grid, label);
    if (!months.has(month)) {
      months.set(month, section);
      picker.add(new Option(month, month));
      const button = document.createElement('button');
      button.type = 'button';
      if (index.lastElementChild?.dataset.year !== year) {
        const heading = document.createElement('span');
        heading.textContent = year;
        index.append(heading);
      }
      button.dataset.year = year;
      button.textContent = month.split(' ')[0];
      button.dataset.month = month;
      button.setAttribute('aria-label', 'Jump to ' + month);
      index.append(button);
    }
    days.set(label, section);
    return section;
  }

  function render(items, total, zone, append, health) {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = items.filter(item => (type === 'all' || type === item.type) &&
      (!query || item.name.toLocaleLowerCase().includes(query) || item.game.toLocaleLowerCase().includes(query)));
    const start = append ? visible.length : 0;
    if (!append || !visible.length) {
      grid.replaceChildren();
      index.replaceChildren();
      picker.replaceChildren();
      days.clear();
      months.clear();
    }
    visible = matches;
    const filtered = !!query || type !== 'all';
    const count = filtered ? visible.length : total;
    byId('recentSummary').textContent = count + (count === 1 ? ' capture' : ' captures') +
      (filtered && items.length < total ? ' in loaded results' : '');
    if (!visible.length) {
      if (!items.length && health !== 'healthy') {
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
    }
    const options = zone ? { timeZone: zone } : {};
    const day = new Intl.DateTimeFormat('en-US', { ...options, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const month = new Intl.DateTimeFormat('en-US', { ...options, month: 'short', year: 'numeric' });
    const batches = new Map();
    for (let i = start; i < visible.length; i++) {
      const item = visible[i];
      const instant = item.capturedAt ?? item.mtime;
      const label = day.format(instant);
      const section = days.get(label) || addDay(label, month.format(instant), month.formatToParts(instant).find(part => part.type === 'year').value);
      if (!batches.has(section)) batches.set(section, []);
      batches.get(section).push(tileHTML(item, i));
    }
    for (const [section, html] of batches) {
      const row = section.querySelector('.capture-grid');
      row.insertAdjacentHTML('beforeend', html.join(''));
      const n = row.childElementCount;
      section.querySelector('.day-heading span').textContent = n + (n === 1 ? ' capture' : ' captures');
    }
    bindTiles(grid, visible);
    const hideMonths = months.size < 2;
    index.hidden = hideMonths;
    if (pickerWrap) pickerWrap.hidden = hideMonths;
    else picker.hidden = hideMonths;
    markMonth();
  }

  return { render, items: () => visible };
}
