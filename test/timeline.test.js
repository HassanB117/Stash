const assert = require('assert/strict');
const test = require('node:test');
const { buildMonthIndex, planMonthJump } = require('../public/timeline');

function makeItems(specs) {
  const items = [];
  for (const { iso, count } of specs) {
    const base = Date.parse(iso);
    for (let i = 0; i < count; i++) {
      items.push({ path: `Game/cap-${items.length}.png`, capturedAt: base - i * 1000 });
    }
  }
  return items;
}

test('buildMonthIndex indexes all months across multiple years with counts and boundaries', () => {
  const items = makeItems([
    { iso: '2026-12-15T12:00:00Z', count: 150 },
    { iso: '2026-10-05T12:00:00Z', count: 40 },
    { iso: '2025-07-20T12:00:00Z', count: 25 },
    { iso: '2024-03-10T12:00:00Z', count: 10 },
  ]);
  const { list, byKey } = buildMonthIndex(items, 'UTC');
  assert.deepEqual(list.map(m => ({
    key: m.key,
    shortMonth: m.shortMonth,
    year: m.year,
    firstIndex: m.firstIndex,
    lastIndex: m.lastIndex,
    count: m.count,
  })), [
    { key: 'Dec 2026', shortMonth: 'Dec', year: '2026', firstIndex: 0, lastIndex: 149, count: 150 },
    { key: 'Oct 2026', shortMonth: 'Oct', year: '2026', firstIndex: 150, lastIndex: 189, count: 40 },
    { key: 'Jul 2025', shortMonth: 'Jul', year: '2025', firstIndex: 190, lastIndex: 214, count: 25 },
    { key: 'Mar 2024', shortMonth: 'Mar', year: '2024', firstIndex: 215, lastIndex: 224, count: 10 },
  ]);
  assert.strictEqual(byKey.get('Mar 2024'), list[3]);
});

test('planMonthJump scrolls loaded months, appends nearby months, and re-anchors deep jumps', () => {
  const total = 2400;
  // Already inside [0, 120) -> scroll directly
  assert.deepEqual(
    planMonthJump({ firstIndex: 45 }, 0, 120, total),
    { mode: 'scroll', start: 0, end: 120 }
  );

  // Unloaded but within continuous limit (480) -> append continuously
  assert.deepEqual(
    planMonthJump({ firstIndex: 200 }, 0, 120, total),
    { mode: 'append', start: 0, end: 320 }
  );

  // Far deep in archive -> re-anchor window at target month start
  assert.deepEqual(
    planMonthJump({ firstIndex: 1850 }, 0, 120, total),
    { mode: 'replace', start: 1850, end: 1970, scrollToTarget: false }
  );

  // From deep archive back to a month near the top -> reset cleanly to start 0
  assert.deepEqual(
    planMonthJump({ firstIndex: 180 }, 1850, 1970, total),
    { mode: 'replace', start: 0, end: 300, scrollToTarget: true }
  );

  // From deep archive back to the very first month -> start 0, no target scroll needed
  assert.deepEqual(
    planMonthJump({ firstIndex: 0 }, 1850, 1970, total),
    { mode: 'replace', start: 0, end: 120, scrollToTarget: false }
  );

  // Near end of archive -> end clamps to total
  assert.deepEqual(
    planMonthJump({ firstIndex: 2380 }, 0, 120, total),
    { mode: 'replace', start: 2380, end: 2400, scrollToTarget: false }
  );
});
