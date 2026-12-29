/**
 * Shared dashboard date ranges.
 *
 * Presets use whole local calendar days in the viewer's time zone, including
 * today. "Last 30 Days" is today plus the previous 29 days, from local
 * midnight on the first day through 23:59:59.999 on the last day.
 *
 * Pure helper (no Angular imports) so it runs under `node --test`.
 */

export type DatePresetKey =
  | 'today'
  | 'yesterday'
  | 'thisWeek'
  | 'last7'
  | 'last30'
  | 'last90'
  | 'thisMonth'
  | 'lastMonth'
  | 'last3months'
  | 'thisYear'
  | 'lastYear';

export interface LocalDateRange {
  startDate: Date;
  endDate: Date;
}

/** Pages that expose a Last 7 / Last 30 (or 7 days / 30 days) preset. */
export const DASHBOARD_RANGE_PAGES = [
  'overview',
  'reports',
  'events',
  'goals',
  'billing',
] as const;

export type DashboardRangePage = (typeof DASHBOARD_RANGE_PAGES)[number];

const PAGE_PRESETS: Record<DashboardRangePage, readonly string[]> = {
  overview: [
    'today', 'yesterday', 'thisWeek', 'last7', 'last30',
    'thisMonth', 'lastMonth', 'last3months', 'thisYear', 'lastYear',
  ],
  reports: ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth'],
  events: ['today', 'last7', 'last30', 'last90'],
  goals: ['last7', 'last30'],
  billing: ['last30'],
};

export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function startOfLocalDay(value: Date): Date {
  const next = new Date(value.getTime());
  next.setHours(0, 0, 0, 0);
  return next;
}

export function endOfLocalDay(value: Date): Date {
  const next = new Date(value.getTime());
  next.setHours(23, 59, 59, 999);
  return next;
}

export function addLocalDays(value: Date, days: number): Date {
  const next = new Date(value.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

export function localCalendarDate(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Inclusive local calendar-day count between two instants. */
export function localDaySpan(start: Date, end: Date): number {
  const a = startOfLocalDay(start).getTime();
  const b = startOfLocalDay(end).getTime();
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Last N local calendar days, including today.
 * N = 30 → today plus the previous 29 days.
 */
export function lastNCalendarDays(days: number, now: Date = new Date()): [Date, Date] {
  const count = Math.max(1, Math.floor(days));
  const today = startOfLocalDay(now);
  return [addLocalDays(today, -(count - 1)), endOfLocalDay(now)];
}

export function dashboardPresetRange(key: string, now: Date = new Date()): [Date, Date] {
  const today = startOfLocalDay(now);
  const end = endOfLocalDay(now);

  switch (key) {
    case 'today':
      return [new Date(today), end];
    case 'yesterday': {
      const start = addLocalDays(today, -1);
      return [start, endOfLocalDay(start)];
    }
    case 'thisWeek': {
      const start = new Date(today);
      const day = start.getDay(); // 0=Sun, 1=Mon...
      start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
      return [start, end];
    }
    case 'last7':
      return lastNCalendarDays(7, now);
    case 'last30':
      return lastNCalendarDays(30, now);
    case 'last90':
      return lastNCalendarDays(90, now);
    case 'thisMonth':
      return [new Date(today.getFullYear(), today.getMonth(), 1), end];
    case 'lastMonth': {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const last = new Date(today.getFullYear(), today.getMonth(), 0);
      return [start, endOfLocalDay(last)];
    }
    case 'last3months': {
      const start = new Date(today);
      start.setMonth(start.getMonth() - 3);
      return [start, end];
    }
    case 'thisYear':
      return [new Date(today.getFullYear(), 0, 1), end];
    case 'lastYear': {
      const start = new Date(today.getFullYear() - 1, 0, 1);
      const last = new Date(today.getFullYear() - 1, 11, 31);
      return [start, endOfLocalDay(last)];
    }
    default:
      return [new Date(today), end];
  }
}

export function dashboardPresetDateRange(key: string, now: Date = new Date()): LocalDateRange {
  const [startDate, endDate] = dashboardPresetRange(key, now);
  return { startDate, endDate };
}

/**
 * Custom picker values are calendar days. Expand them to the full local day
 * so a range that ends on Dec 29 includes every event that day, including
 * across daylight-saving changes.
 */
export function normalizeCustomRange(start: Date, end: Date): [Date, Date] {
  const startDay = startOfLocalDay(start);
  const endDay = endOfLocalDay(end);
  if (startDay.getTime() <= endDay.getTime()) return [startDay, endDay];
  return [startOfLocalDay(end), endOfLocalDay(start)];
}

export function formatDateRangeLabel(
  start: Date,
  end: Date,
  timeZone: string = viewerTimeZone(),
): string {
  const startText = start.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  const endText = end.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  return `${startText} – ${endText} (${timeZone})`;
}

export function pageSupportsPreset(page: DashboardRangePage, preset: string): boolean {
  return PAGE_PRESETS[page].includes(preset);
}

/** Range a dashboard page uses for a named preset. All pages share one rule. */
export function pagePresetRange(
  page: DashboardRangePage,
  preset: string,
  now: Date = new Date(),
): [Date, Date] {
  if (!pageSupportsPreset(page, preset)) {
    throw new Error(`${page} does not offer preset ${preset}`);
  }
  return dashboardPresetRange(preset, now);
}

export function eventsPresetKey(label: string): DatePresetKey | null {
  switch (label) {
    case 'Today':
      return 'today';
    case 'Last 7 days':
    case 'Last 7 Days':
      return 'last7';
    case 'Last 30 days':
    case 'Last 30 Days':
      return 'last30';
    case 'Last 90 days':
    case 'Last 90 Days':
      return 'last90';
    default:
      return null;
  }
}

export function goalsPresetKey(range: '7' | '30' | string): DatePresetKey {
  return range === '7' ? 'last7' : 'last30';
}

/** Quote a CSV field and escape embedded quotes by doubling them. */
export function csvEscape(value: string): string {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export function rangeExportLines(
  start: Date,
  end: Date,
  timeZone: string = viewerTimeZone(),
): string[] {
  return [
    `Start date,${localCalendarDate(start)}`,
    `End date,${localCalendarDate(end)}`,
    `Time zone,${timeZone}`,
    `Range,${csvEscape(formatDateRangeLabel(start, end, timeZone))}`,
  ];
}
