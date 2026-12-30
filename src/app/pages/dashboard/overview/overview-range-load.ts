/**
 * Overview range reloads must refresh every section for the selected window,
 * including Top pages and the previous-period comparison. A later response
 * from an older range must not overwrite the current one.
 */

export const OVERVIEW_RANGE_SECTIONS = [
  'metrics',
  'comparison',
  'pageViews',
  'devices',
  'topPages',
  'geography',
  'sessions',
  'improvements',
  'customEvents',
  'trafficSources',
] as const;

export type OverviewRangeSection = (typeof OVERVIEW_RANGE_SECTIONS)[number];

export function createLoadGate() {
  let current = 0;
  return {
    begin(): number {
      current += 1;
      return current;
    },
    current(): number {
      return current;
    },
    isCurrent(generation: number): boolean {
      return generation === current;
    },
  };
}

export function comparisonTrendPct(current: number, previous: number): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

export function comparisonTrends(
  current: { totalPageViews?: number; uniqueVisitors?: number; bounceRate?: number; avgSessionDuration?: number },
  previous: { totalPageViews?: number; uniqueVisitors?: number; bounceRate?: number; avgSessionDuration?: number },
) {
  return {
    totalPageViews: comparisonTrendPct(current.totalPageViews || 0, previous.totalPageViews || 0),
    uniqueVisitors: comparisonTrendPct(current.uniqueVisitors || 0, previous.uniqueVisitors || 0),
    bounceRate: comparisonTrendPct(current.bounceRate || 0, previous.bounceRate || 0),
    avgSessionDuration: comparisonTrendPct(current.avgSessionDuration || 0, previous.avgSessionDuration || 0),
  };
}
