process.env.TZ = 'America/New_York';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DASHBOARD_RANGE_PAGES,
  dashboardPresetRange,
  eventsPresetKey,
  formatDateRangeLabel,
  goalsPresetKey,
  lastNCalendarDays,
  localCalendarDate,
  localDaySpan,
  normalizeCustomRange,
  pagePresetRange,
  rangeExportLines,
  csvEscape,
  startOfLocalDay,
  endOfLocalDay,
} from './date-range.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../../..');

function atLocal(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): Date {
  return new Date(year, month - 1, day, hour, minute, second, ms);
}

function assertSameRange(actual: [Date, Date], expectedStart: Date, expectedEnd: Date, label: string): void {
  assert.equal(actual[0].getTime(), expectedStart.getTime(), `${label} start`);
  assert.equal(actual[1].getTime(), expectedEnd.getTime(), `${label} end`);
}

function pagesOffering(preset: string) {
  return DASHBOARD_RANGE_PAGES.filter((page) => {
    try {
      pagePresetRange(page, preset, atLocal(2026, 12, 29, 12));
      return true;
    } catch {
      return false;
    }
  });
}

test('Last 30 Days at mid-day is 30 whole local calendar days including today', () => {
  const noon = atLocal(2026, 12, 29, 12, 0, 0);
  const [start, end] = dashboardPresetRange('last30', noon);

  assert.equal(localCalendarDate(start), '2026-11-30');
  assert.equal(localCalendarDate(end), '2026-12-29');
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  assert.equal(end.getHours(), 23);
  assert.equal(end.getMinutes(), 59);
  assert.equal(end.getSeconds(), 59);
  assert.equal(localDaySpan(start, end), 30);

  // Rolling "now minus 30 days" would start on Nov 29 at noon — the old Reports bug.
  const rollingStart = new Date(noon);
  rollingStart.setDate(rollingStart.getDate() - 30);
  assert.equal(localCalendarDate(rollingStart), '2026-11-29');
  assert.notEqual(start.getTime(), rollingStart.getTime());
});

test('Last 7 Days at mid-day is today plus the previous 6 local days', () => {
  const noon = atLocal(2026, 12, 29, 12, 15, 0);
  const [start, end] = dashboardPresetRange('last7', noon);
  assert.equal(localCalendarDate(start), '2026-12-23');
  assert.equal(localCalendarDate(end), '2026-12-29');
  assert.equal(localDaySpan(start, end), 7);
});

test('every dashboard page returns the same Last 7 and Last 30 range at mid-day in America/New_York', () => {
  const noon = atLocal(2026, 12, 29, 12, 0, 0);
  for (const preset of ['last7', 'last30'] as const) {
    const pages = pagesOffering(preset);
    assert.ok(pages.length >= 2, `${preset} should be offered on more than one page`);
    const expected = dashboardPresetRange(preset, noon);
    for (const page of pages) {
      assertSameRange(pagePresetRange(page, preset, noon), expected[0], expected[1], `${page} ${preset}`);
    }
  }
});

test('pages still agree on Last 30 Days across the November DST fallback', () => {
  // America/New_York falls back on 2026-11-01. Last 30 Days on Nov 15 includes that day.
  const noon = atLocal(2026, 11, 15, 12, 0, 0);
  const expected = dashboardPresetRange('last30', noon);
  assert.equal(localCalendarDate(expected[0]), '2026-10-17');
  assert.equal(localCalendarDate(expected[1]), '2026-11-15');
  assert.equal(localDaySpan(expected[0], expected[1]), 30);
  assert.equal(expected[0].getHours(), 0);
  assert.equal(expected[1].getHours(), 23);

  for (const page of pagesOffering('last30')) {
    assertSameRange(pagePresetRange(page, 'last30', noon), expected[0], expected[1], `${page} last30 DST`);
  }

  const dstDay = dashboardPresetRange('today', atLocal(2026, 11, 1, 12, 0, 0));
  assert.equal(localCalendarDate(dstDay[0]), '2026-11-01');
  assert.equal(dstDay[0].getHours(), 0);
  assert.equal(dstDay[1].getHours(), 23);
  // Fall-back day is 25 hours long; a rolling 24-hour window would miss an hour.
  assert.ok(dstDay[1].getTime() - dstDay[0].getTime() > 24 * 60 * 60 * 1000);
});

test('pages still agree on Last 7 Days across the March DST spring-forward', () => {
  const noon = atLocal(2026, 3, 10, 12, 0, 0);
  const expected = dashboardPresetRange('last7', noon);
  assert.equal(localCalendarDate(expected[0]), '2026-03-04');
  assert.equal(localCalendarDate(expected[1]), '2026-03-10');
  assert.equal(localDaySpan(expected[0], expected[1]), 7);

  for (const page of pagesOffering('last7')) {
    assertSameRange(pagePresetRange(page, 'last7', noon), expected[0], expected[1], `${page} last7 DST`);
  }

  const springDay = dashboardPresetRange('today', atLocal(2026, 3, 8, 15, 0, 0));
  assert.equal(localCalendarDate(springDay[0]), '2026-03-08');
  assert.ok(springDay[1].getTime() - springDay[0].getTime() < 24 * 60 * 60 * 1000);
});

test('custom ranges expand picker midnights to whole local days', () => {
  const start = atLocal(2026, 11, 30, 0, 0, 0);
  const end = atLocal(2026, 12, 29, 0, 0, 0);
  const [from, to] = normalizeCustomRange(start, end);
  assert.equal(from.getTime(), startOfLocalDay(start).getTime());
  assert.equal(to.getTime(), endOfLocalDay(end).getTime());
  assert.equal(localDaySpan(from, to), 30);

  const reversed = normalizeCustomRange(end, start);
  assert.equal(reversed[0].getTime(), from.getTime());
  assert.equal(reversed[1].getTime(), to.getTime());
});

test('custom range across DST keeps local midnight and end of day', () => {
  const [from, to] = normalizeCustomRange(
    atLocal(2026, 10, 31, 0, 0, 0),
    atLocal(2026, 11, 2, 0, 0, 0),
  );
  assert.equal(localCalendarDate(from), '2026-10-31');
  assert.equal(localCalendarDate(to), '2026-11-02');
  assert.equal(from.getHours(), 0);
  assert.equal(to.getHours(), 23);
  assert.equal(localDaySpan(from, to), 3);
});

test('range labels and export lines include the exact dates and time zone', () => {
  const [start, end] = lastNCalendarDays(30, atLocal(2026, 12, 29, 12));
  const label = formatDateRangeLabel(start, end, 'America/New_York');
  assert.match(label, /Nov 30, 2026/);
  assert.match(label, /Dec 29, 2026/);
  assert.match(label, /America\/New_York/);

  const lines = rangeExportLines(start, end, 'America/New_York');
  assert.deepEqual(lines, [
    'Start date,2026-11-30',
    'End date,2026-12-29',
    'Time zone,America/New_York',
    `Range,${csvEscape(label)}`,
  ]);
});

/** Parse one CSV record into fields, honoring quoted commas and doubled quotes. */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

test('CSV Range export line parses back into exactly two columns', () => {
  const [start, end] = lastNCalendarDays(30, atLocal(2026, 12, 29, 12));
  const label = formatDateRangeLabel(start, end, 'America/New_York');
  assert.match(label, /,/);

  const rangeLine = rangeExportLines(start, end, 'America/New_York').find((line) => line.startsWith('Range,'));
  assert.ok(rangeLine);
  const columns = parseCsvLine(rangeLine);
  assert.equal(columns.length, 2);
  assert.equal(columns[0], 'Range');
  assert.equal(columns[1], label);

  const quoted = csvEscape('Nov 30, 2026 "demo"');
  assert.deepEqual(parseCsvLine(`Range,${quoted}`), ['Range', 'Nov 30, 2026 "demo"']);
});

test('events and goals preset names map onto the shared last-N keys', () => {
  assert.equal(eventsPresetKey('Last 7 days'), 'last7');
  assert.equal(eventsPresetKey('Last 30 days'), 'last30');
  assert.equal(eventsPresetKey('Today'), 'today');
  assert.equal(goalsPresetKey('7'), 'last7');
  assert.equal(goalsPresetKey('30'), 'last30');
});

test('dashboard pages import the shared helper instead of rolling clock windows', () => {
  const files: Record<string, string> = {
    overview: 'src/app/pages/dashboard/overview/overview.ts',
    reports: 'src/app/pages/dashboard/reports/reports.ts',
    events: 'src/app/pages/dashboard/events/events.ts',
    goals: 'src/app/pages/dashboard/goals/goals.ts',
    billing: 'src/app/pages/dashboard/billing/billing.ts',
  };

  for (const [page, relative] of Object.entries(files)) {
    const source = readFileSync(join(repoRoot, relative), 'utf8');
    assert.match(source, /from ['"].*date-range['"]/, `${page} should import the shared date-range helper`);
    assert.doesNotMatch(
      source,
      /setDate\([^)]*getDate\(\)\s*-\s*(7|30)\)/,
      `${page} should not subtract 7 or 30 from the current clock time`,
    );
    assert.doesNotMatch(
      source,
      /getTime\(\)\s*-\s*(Number\(this\.range\)|7|30)\s*\*\s*86400000/,
      `${page} should not use a rolling millisecond window`,
    );
  }
});
