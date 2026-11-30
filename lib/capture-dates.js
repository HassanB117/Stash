const path = require('node:path');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const FUTURE_TOLERANCE = 48 * HOUR;
const MAX_CACHED_ZONES = 32;
const zoneNames = new Map();
const formatters = new Map();
const offsetsByDay = new Map();
const CLOCK = /([+-]\d{2}:?\d{2}|Z)$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?([+-]\d{2}:?\d{2}|Z)?$/i;

function normalizeZone(input) {
  if (typeof input !== 'string' || input.length > 120) return undefined;
  const name = input.trim();
  if (!name) return '';
  // Reject numeric offsets and ambiguous abbreviations as library settings.
  if (name !== 'UTC' && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(name)) return undefined;
  const known = zoneNames.get(name);
  if (known) return known;
  try {
    const canonical = new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
    if (zoneNames.size >= MAX_CACHED_ZONES) zoneNames.delete(zoneNames.keys().next().value);
    zoneNames.set(name, canonical);
    return canonical;
  }
  catch { return undefined; }
}

function epoch(parts) {
  const [y, m, d, h = 0, min = 0, s = 0, ms = 0] = parts.map(Number);
  if (y < 1970 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31 ||
      h < 0 || h > 23 || min < 0 || min > 59 || s < 0 || s > 59 || ms < 0 || ms > 999 ||
      ![y, m, d, h, min, s, ms].every(Number.isInteger)) return null;
  const result = Date.UTC(y, m - 1, d, h, min, s, ms);
  return new Date(result).getUTCDate() === d ? result : null;
}

function zonedWallMillis(instant, zone) {
  let fmt = formatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    if (formatters.size >= MAX_CACHED_ZONES) formatters.delete(formatters.keys().next().value);
    formatters.set(zone, fmt);
  }
  const fields = Object.fromEntries(fmt.formatToParts(instant).filter(part => part.type !== 'literal')
    .map(part => [part.type, Number(part.value)]));
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second);
}

function candidateOffsets(wall, zone) {
  const day = Math.floor(wall / DAY);
  const key = zone + '/' + day;
  if (offsetsByDay.has(key)) return offsetsByDay.get(key);
  const offsets = new Set();
  // Sampling either side of the civil day finds both offsets at a transition.
  for (let hours = -36; hours <= 60; hours += 12) {
    const instant = day * DAY + hours * HOUR;
    offsets.add(zonedWallMillis(instant, zone) - instant);
  }
  if (offsetsByDay.size >= 1024) offsetsByDay.delete(offsetsByDay.keys().next().value);
  offsetsByDay.set(key, offsets);
  return offsets;
}

function resolveClock(parts, offset, zone, now = Date.now(), earliestYear = 1970) {
  const wall = epoch(parts);
  if (wall === null || Number(parts[0]) < earliestYear) return { status: 'invalid' };
  let instant;
  let effectiveZone;
  if (offset) {
    if (!/^(?:Z|[+-]\d{2}:?\d{2})$/i.test(offset)) return { status: 'invalid' };
    if (offset.toUpperCase() === 'Z') {
      instant = wall;
      effectiveZone = 'UTC';
    } else {
      const digits = offset.slice(1).replace(':', '');
      const hours = Number(digits.slice(0, 2));
      const minutes = Number(digits.slice(2, 4));
      if (hours > 14 || minutes > 59 || (hours === 14 && minutes)) return { status: 'invalid' };
      const total = (hours * 60 + minutes) * (offset[0] === '-' ? -1 : 1);
      instant = wall - total * 60000;
      effectiveZone = offset[0] + digits.slice(0, 2) + ':' + digits.slice(2, 4);
    }
  } else {
    if (!zone) return { status: 'timezone-required' };
    const second = Math.floor(wall / 1000) * 1000;
    const candidates = [...candidateOffsets(wall, zone)].map(delta => second - delta)
      .filter(value => zonedWallMillis(value, zone) === second);
    if (!candidates.length) return { status: 'nonexistent' };
    if (candidates.length !== 1) return { status: 'ambiguous' };
    instant = candidates[0] + (wall - second);
    effectiveZone = zone;
  }
  if (instant > now + FUTURE_TOLERANCE) return { status: 'future' };
  return { status: 'valid', instant, zone: effectiveZone };
}

function parseTimestamp(value, zone, now) {
  const match = typeof value === 'string' && ISO_DATE.exec(value.trim());
  if (!match) return { status: 'invalid' };
  const [, year, month, day, hour, min, sec = '0', fraction = '', offset] = match;
  return resolveClock([year, month, day, hour, min, sec, fraction.padEnd(3, '0').slice(0, 3)], offset, zone, now);
}

function folderPlatform(relative) {
  const directory = path.dirname(relative);
  const suffix = directory.includes(' - ') ? directory.split(' - ').at(-1) : '';
  if (/^xbox\b/i.test(suffix)) return { name: 'Xbox', series: /^xbox series\b/i.test(suffix) };
  if (/^(nintendo switch|switch)\b/i.test(suffix)) return { name: 'Nintendo Switch' };
  if (/^steam(?: deck)?$/i.test(suffix)) return { name: 'Steam' };
  if (/^pc(?: \(windows\))?$/i.test(suffix)) return { name: 'PC' };
  if (/^(playstation|ps[345])\b/i.test(suffix)) return { name: 'PlayStation' };
  return null;
}

function filenameDate(relative, zone, now) {
  const file = path.basename(relative);
  const folder = folderPlatform(relative);
  let match;
  let format, platform, earliest;
  let parts;
  let offset;
  let clockEvidence;
  if ((match = /^clip_\d{1,10}_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.mp4$/i.exec(file))) {
    format = 'Steam clip';
    platform = 'Steam';
    earliest = 2024;
  } else if ((match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_[1-9]\d{0,3}\.jpe?g$/i.exec(file))) {
    format = 'Steam screenshot';
    platform = 'Steam';
    earliest = 2011;
  } else if ((match = /^.+-(\d{4})_(\d{2})_(\d{2})-(\d{2})_(\d{2})_(\d{2})\.(?:png|jxr|mp4)$/i.exec(file))) {
    format = folder?.name === 'PC' ? 'PC underscore clock' : 'Xbox-style capture';
    platform = folder?.name === 'PC' ? 'PC' : 'Xbox';
    earliest = 2005;
    if (folder?.series) {
      offset = 'Z';
      clockEvidence = 'Xbox Series folder and verified export clock';
    }
  } else if ((match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\d{2}(?:-([a-f0-9]{32})|_c)\.(?:jpg|mp4)$/i.exec(file))) {
    format = match[7] ? 'Nintendo Switch Album' : 'Nintendo Switch export';
    platform = 'Nintendo Switch';
    earliest = 2017;
  } else if ((match = /^(?:.+ )?(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2})-(\d{2})-(\d{2})(?: (AM|PM)|([+-]\d{2}:?\d{2}|Z))?\.(?:jpe?g|png|jxr|mp4|mov)$/i.exec(file))) {
    format = 'PC date and time';
    platform = 'PC';
    offset = match[8];
    if (match[7]) {
      const hour = parseTwelveHour(match[4], match[7]);
      parts = [...match.slice(1, 4), hour, ...match.slice(5, 7)];
    }
  } else if ((match = /^(?:.+ )?(\d{1,2})_(\d{1,2})_(\d{4}) (\d{1,2})_(\d{2})_(\d{2}) (AM|PM)\.(?:jpe?g|png|jxr|mp4)$/i.exec(file))) {
    format = 'PC month-day-year clock';
    platform = 'PC';
    // The observed PC exporter uses month-first. Ambiguous order outside
    // a PC-labelled folder does not establish this exporter convention.
    if (Number(match[1]) <= 12 && Number(match[2]) <= 12 && folder?.name !== 'PC') {
      return { format, platform, status: 'ambiguous-date-order' };
    }
    parts = [match[3], match[1], match[2], parseTwelveHour(match[4], match[7]), match[5], match[6]];
  } else if ((match = /^(?:.+ )?(\d{4})_(\d{2})_(\d{2})[- _](\d{2})_(\d{2})_(\d{2})\.(?:jpe?g|png|jxr|mp4)$/i.exec(file)) &&
             folder?.name === 'PC') {
    format = 'PC underscore clock';
    platform = 'PC';
  }
  if (!format) return null;
  return { ...resolveClock(parts || match.slice(1, 7), offset, zone, now, earliest || 1990),
    format, platform, ...(clockEvidence && { clockEvidence }) };
}

function parseTwelveHour(raw, period) {
  const hour = Number(raw);
  return hour >= 1 && hour <= 12 ? hour % 12 + (period.toUpperCase() === 'PM' ? 12 : 0) : NaN;
}

function embeddedDate(tags, zone, now) {
  if (!tags) return null;
  const dates = [];
  for (const value of tags.original || []) {
    // EXIF's DateTimeOriginal is meaningful. DateTime and DateTimeDigitized
    // identify file or digitization activity and have different semantics.
    const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value.date);
    if (!match) continue;
    const result = resolveClock(match.slice(1, 7), value.offset, zone, now);
    if (result.status === 'valid') dates.push({ ...result, tag: 'EXIF DateTimeOriginal' });
  }
  for (const raw of tags.quickTime || []) {
    if (!CLOCK.test(raw)) continue;
    const result = parseTimestamp(raw, zone, now);
    if (result.status === 'valid') dates.push({ ...result, tag: 'QuickTime content creation date' });
  }
  if (!dates.length || dates.some(item => Math.abs(item.instant - dates[0].instant) > 1000)) return null;
  return dates[0];
}

function captureDate(file, { zone, tags, override, now = Date.now() } = {}) {
  const filename = filenameDate(file.path, zone, now);
  const selected = filename?.status === 'valid' ? filename : embeddedDate(tags, zone, now);
  const folder = folderPlatform(file.path);
  const detected = selected?.instant ?? file.mtime;
  const detectedSource = selected ? selected === filename ? 'filename' : 'embedded' : 'mtime';
  const dateSource = override ? 'manual' : detectedSource;
  const platform = folder?.name || filename?.platform || null;
  return {
    mtime: file.mtime, capturedAt: override?.instant ?? detected, dateSource,
    dateConfidence: dateSource === 'manual' ? 'user' : dateSource === 'mtime' ? 'low' :
      selected === filename && !selected.clockEvidence ? 'medium' : 'high',
    dateZone: override?.zone ?? selected?.zone ?? null,
    detectedAt: detected, detectedSource, detectedZone: selected?.zone ?? null, platform,
    platformEvidence: folder ? 'folder' : filename ? 'filename' : null,
    dateEvidence: {
      ...(filename && { filenameFormat: filename.format, filenameStatus: filename.status }),
      ...(selected?.clockEvidence && { clockEvidence: selected.clockEvidence }),
      ...(selected?.tag && { embeddedTag: selected.tag }),
    },
  };
}

function compareCaptures(a, b) {
  return (b.capturedAt ?? b.mtime) - (a.capturedAt ?? a.mtime) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

module.exports = { normalizeZone, parseTimestamp, filenameDate, embeddedDate, captureDate, compareCaptures };
