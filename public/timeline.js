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
  let visible = [];
  let frame = 0;

  function filterChanged() {
    for (const button of filters.children) button.setAttribute('aria-pressed', String(button.dataset.type === type));
    scroller.scrollTop = 0;
    onFilter();
  }
  search.addEventListener('input', filterChanged);
  filters.addEventListener('click', event => {
    const button = event.target.closest('[data-type]');
    if (!button || type === button.dataset.type) return;
    type = button.dataset.type;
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

  function state(title, message, action, callback) {
    const box = document.createElement('div');
    box.className = 'collection-state';
    box.setAttribute('role', 'status');
    const heading = document.createElement('h2');
    heading.textContent = title;
    const copy = document.createElement('p');
    copy.textContent = message;
    box.append(heading, copy);
    if (action) {
      const button = document.createElement('button');
      button.className = 'brand-button';
      button.textContent = action;
      button.addEventListener('click', callback);
      box.append(button);
    }
    grid.replaceChildren(box);
  }
  function addDay(label, month, year) {
    const section = createCaptureDay(grid, label);
    if (!months.has(month)) {
      months.set(month, section);
      picker.add(new Option(month, month));
      const button = document.createElement('button');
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
        state('Couldn’t load captures', 'Check the library connection and try again.', 'Try again', retry);
      } else if (filtered) {
        state('No matching captures', 'Try a different filename, game, or capture type.', 'Clear filters', () => {
          search.value = '';
          type = 'all';
          filterChanged();
          search.focus();
        });
      } else {
        state('Your library is empty', 'New screenshots and videos will appear here.');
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
    picker.hidden = index.hidden = months.size < 2;
    markMonth();
  }
  return { render, items: () => visible };
}
