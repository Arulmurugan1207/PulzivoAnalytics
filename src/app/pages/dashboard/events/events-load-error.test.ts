import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventsHistoryEmptyMessage, eventsLoadError } from './events-load-error.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('a failed Events request is an error, not an empty filter result', () => {
  const unauthorized = eventsLoadError({ status: 401 });
  assert.equal(unauthorized.signInAgain, true);
  assert.match(unauthorized.message, /sign in again/i);
  assert.doesNotMatch(unauthorized.message, /No events match your filters/);

  const failed = eventsLoadError({ status: 500 });
  assert.equal(failed.signInAgain, false);
  assert.match(failed.message, /500/);

  assert.equal(eventsHistoryEmptyMessage(unauthorized.message), unauthorized.message);
  assert.equal(eventsHistoryEmptyMessage(null), 'No events match your filters');
});

test('Events page shows the load error and a retry instead of the empty-filter copy', () => {
  const page = readFileSync(join(here, 'events.ts'), 'utf8');
  const html = readFileSync(join(here, 'events.html'), 'utf8');
  assert.match(page, /eventsLoadError|loadError/);
  assert.match(html, /loadError/);
  assert.match(html, /Try again|Retry/);
  assert.doesNotMatch(
    html,
    /@if \(historyEvents\.length === 0\) \{\s*<tr>\s*<td colspan="7" class="empty-row">[\s\S]*No events match your filters/,
  );
});

test('Overview, Reports, and Goals surface a failed read instead of a silent empty state', () => {
  const overview = readFileSync(join(here, '../overview/overview.ts'), 'utf8');
  const reports = readFileSync(join(here, '../reports/reports.ts'), 'utf8');
  const goals = readFileSync(join(here, '../goals/goals.ts'), 'utf8');
  const goalsHtml = readFileSync(join(here, '../goals/goals.html'), 'utf8');

  assert.match(overview, /sign in again|dashboardReadError/);
  assert.doesNotMatch(reports, /catchError\(\(\) => of\(\{ metrics: \{\}/);
  assert.match(reports, /failReport|dashboardReadError|sign in again/);
  assert.match(goals, /sign in again|dashboardReadError/);
  assert.match(goalsHtml, /Try again|Retry/);
});
