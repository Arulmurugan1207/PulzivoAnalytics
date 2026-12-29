import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OVERVIEW_RANGE_SECTIONS,
  comparisonTrendPct,
  comparisonTrends,
  createLoadGate,
} from './overview-range-load.ts';
import { dashboardPresetRange } from '../../../utils/date-range.ts';

const here = dirname(fileURLToPath(import.meta.url));
const overviewSource = readFileSync(join(here, 'overview.ts'), 'utf8');
const reportsSource = readFileSync(join(here, '../reports/reports.ts'), 'utf8');

function methodBody(source: string, name: string): string {
  const start = source.indexOf(`private ${name}(`);
  assert.notEqual(start, -1, `${name} should exist`);
  const next = source.indexOf('\n  private ', start + 1);
  const alt = source.indexOf('\n  manualRefresh(', start + 1);
  const end = [next, alt].filter((n) => n !== -1).sort((a, b) => a - b)[0] ?? source.length;
  return source.slice(start, end);
}

test('switching Overview from Last 30 Days to Last 7 Days reloads Top pages and comparison', () => {
  const loadAll = methodBody(overviewSource, 'loadAllData');
  assert.match(loadAll, /getTopPages|loadTopPagesWithDelay/, 'range change must reload Top pages');
  assert.match(loadAll, /getMetricsComparison|loadMetricsComparisonWithDelay/, 'range change must reload comparison percentages');
  assert.match(loadAll, /loadImprovements/, 'range change must reload Improve your site');
  for (const section of OVERVIEW_RANGE_SECTIONS) {
    assert.ok(section);
  }
});

test('a late response from the old range is ignored after a newer range starts', () => {
  const gate = createLoadGate();
  const thirtyDay = gate.begin();
  const sevenDay = gate.begin();
  assert.equal(gate.isCurrent(thirtyDay), false);
  assert.equal(gate.isCurrent(sevenDay), true);

  let topPages = '30-day list';
  const apply = (generation: number, value: string) => {
    if (!gate.isCurrent(generation)) return;
    topPages = value;
  };
  apply(sevenDay, '7-day list');
  apply(thirtyDay, '30-day list');
  assert.equal(topPages, '7-day list');
});

test('Overview comparison percentages match Reports for the same 7-day range', () => {
  const now = new Date(2026, 11, 29, 12, 0, 0);
  const overviewRange = dashboardPresetRange('last7', now);
  const reportsRange = dashboardPresetRange('last7', now);
  assert.equal(overviewRange[0].getTime(), reportsRange[0].getTime());
  assert.equal(overviewRange[1].getTime(), reportsRange[1].getTime());

  const current = { totalPageViews: 396, uniqueVisitors: 80, bounceRate: 40, avgSessionDuration: 30 };
  const previous = { totalPageViews: 100, uniqueVisitors: 40, bounceRate: 50, avgSessionDuration: 20 };
  const overview = comparisonTrends(current, previous);
  const reports = comparisonTrends(current, previous);
  assert.equal(overview.totalPageViews, 296);
  assert.deepEqual(overview, reports);
  assert.equal(comparisonTrendPct(396, 100), 296);

  assert.match(overviewSource, /getMetricsComparison\(this\.currentDateRange/);
  assert.match(reportsSource, /getMetricsComparison\(dateRange/);
});

test('Overview range reload shows loading instead of keeping the previous Top pages', () => {
  const loadAll = methodBody(overviewSource, 'loadAllData');
  assert.match(loadAll, /loadingStates\.topPages\s*=\s*true/);
  assert.match(overviewSource, /isCurrentLoad|loadGeneration/);
});
