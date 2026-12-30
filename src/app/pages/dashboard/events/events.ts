import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChartModule } from 'primeng/chart';
import { SelectModule } from 'primeng/select';
import { ButtonModule } from 'primeng/button';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { SkeletonModule } from 'primeng/skeleton';
import { InputTextModule } from 'primeng/inputtext';
import { TagModule } from 'primeng/tag';
import { DialogModule } from 'primeng/dialog';
import { MultiSelectModule } from 'primeng/multiselect';
import { MenuModule } from 'primeng/menu';
import { TooltipModule } from 'primeng/tooltip';
import { DatePickerModule } from 'primeng/datepicker';
import { PopoverModule } from 'primeng/popover';
import { Subscription, Subject } from 'rxjs';
import { takeUntil, switchMap } from 'rxjs/operators';
import { RouterLink } from '@angular/router';
import { AnalyticsAPIService } from '../../../services/analytics-api.service';
import { ApiKeysService, ApiKey } from '../../../services/api-keys.service';
import { AuthService } from '../../../services/auth.service';
import { DemoService } from '../../../services/demo.service';
import { MenuItem } from 'primeng/api';
import { describeVisitSource } from './visit-source';
import { groupUserHistory, UserHistoryView } from './user-history';
import { buildFrictionView, FrictionKind, FrictionView, FRICTION_TITLES, FRICTION_ABOUT } from './friction-detail';
import { buildEventDetail, EventDetailView, streamTime, streamTimeTitle } from './event-detail';
import { isFreePlan } from '../../../growth/usage.logic';
import { FounderOfferComponent } from '../../../growth/founder-offer';
import {
  dashboardPresetRange,
  eventsPresetKey,
  formatDateRangeLabel,
  normalizeCustomRange,
  rangeExportLines,
  viewerTimeZone,
} from '../../../utils/date-range';
import { eventsHistoryEmptyMessage, eventsLoadError } from './events-load-error';

interface UserColor { bg: string; text: string; border: string; }

interface EventSummary {
  rageClicks: number;
  /** JS errors + unhandled rejections (API since friction drill-down). */
  jsErrors?: number;
  deadClicks: number;
  formSubmits: number;
  formAbandons: number;
  formFocuses: number;
  /** Page with the most rage clicks in the range. */
  rageTopPage?: string | null;
  rageTopPageCount?: number;
}

interface EventBreakdown {
  name: string;
  count: number;
  percentage: number;
}

interface TopClick {
  element: string;
  page: string;
  count: number;
  label?: string;
  text?: string;
}

export interface ClickRow {
  key: string;
  label: string;
  chip: string;
  path: string;
  href?: string;
  count: number;
  pct: number;
  grouped: number;
  tooltip: string;
}

export interface EventTypeRow {
  name: string;
  label: string;
  icon: string;
  color: string;
  count: number;
  pct: number;
  share: number;
}

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,}|\d{4,}|[A-Za-z0-9_-]{20,})$/i;

/** Replace ID-like path segments (uuid, long hex, long numeric, long tokens) with '*'. */
export function normalizeClickPath(path: string): string {
  const p = (path || '').split(/[?#]/)[0];
  return p.split('/').map(seg => (seg && ID_SEGMENT.test(seg) && /\d/.test(seg) ? '*' : seg)).join('/');
}

/** 'matches/group' -> 'Matches › Group' (last two non-ID segments). */
export function friendlyPathLabel(path: string): string {
  const segs = (path || '').split(/[?#]/)[0].split('/').filter(s => s && s !== '*');
  if (!segs.length) return 'Home';
  const nice = (s: string) => {
    const t = decodeURIComponent(s).replace(/[-_]+/g, ' ').trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  return segs.slice(-2).map(nice).join(' › ');
}

/** Group clicks whose element + path differ only by ID-like segments; sorted desc. */
export function groupClicks(clicks: TopClick[], domain: string | null): ClickRow[] {
  const map = new Map<string, ClickRow>();
  for (const c of clicks || []) {
    const text = (c.label || c.text || '').trim();
    const el = (c.element || '').trim();
    const looksLikeSelector = /[#.\[]/.test(el);
    const chip = (looksLikeSelector ? el.split(/[#.\[]/)[0] : el).toUpperCase() || 'ELEMENT';
    const rawPath = (c.page || '').trim();
    const path = normalizeClickPath(rawPath);
    const label = text || (looksLikeSelector ? el : (path ? friendlyPathLabel(path) : 'Unknown element'));
    const key = `${label}|${chip}|${path}`;
    const row = map.get(key);
    if (row) { row.count += c.count || 0; row.grouped++; continue; }
    map.set(key, {
      key, label, chip, path, count: c.count || 0, pct: 0, grouped: 1, tooltip: '',
      href: domain && rawPath.startsWith('/') && !path.includes('*') ? `https://${domain}${rawPath}` : undefined,
    });
  }
  const rows = [...map.values()].sort((a, b) => b.count - a.count);
  const max = rows[0]?.count || 1;
  for (const r of rows) {
    r.pct = Math.max(2, (r.count / max) * 100);
    if (r.grouped > 1) r.href = undefined;
    r.tooltip = [r.label, `${r.chip} on ${r.path || '(unknown page)'}`, r.grouped > 1 ? `${r.grouped} pages grouped (ID segment shown as *)` : '', `${r.count.toLocaleString()} clicks`].filter(Boolean).join('\n');
  }
  return rows;
}

interface HistoryEvent {
  id: string;
  event_name: string;
  user_id: string;
  user_email?: string | null;
  email_inferred?: boolean;
  flag?: string | null;
  session_id: string | null;
  timestamp: string;
  page: string | null;
  country: string | null;
  timezone: string | null;
  device: string | null;
  data: any;
}

interface EventCategory {
  name: string;
  label: string;
  events: string[];
  color: string;
  icon: string;
}

interface FilterOptions {
  countries: string[];
  devices: string[];
  pages: string[];
}

@Component({
  selector: 'app-dashboard-events',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    ChartModule,
    SelectModule,
    ButtonModule,
    ProgressSpinnerModule,
    SkeletonModule,
    InputTextModule,
    TagModule,
    DialogModule,
    MultiSelectModule,
    MenuModule,
    TooltipModule,
    DatePickerModule,
    PopoverModule,
    FounderOfferComponent,
  ],
  templateUrl: './events.html',
  styleUrl: './events.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DashboardEvents implements OnInit, OnDestroy {
  readonly isFreePlan = isFreePlan;
  private subscriptions = new Subscription();
  private historyCancel$ = new Subject<void>();
  private destroy$ = new Subject<void>();

  // Plan gating
  userPlan: 'free' | 'pro' | 'enterprise' = 'free';

  availableApiKeys: ApiKey[] = [];
  selectedApiKey = '';

  loading = { breakdown: true, history: true };
  loadError: string | null = null;
  loadErrorSignIn = false;
  readonly eventsHistoryEmptyMessage = eventsHistoryEmptyMessage;

  // Breakdown data
  totalEvents = 0;
  events: EventBreakdown[] = [];
  customEvents: EventBreakdown[] = [];
  topClicks: TopClick[] = [];
  summary: EventSummary = { rageClicks: 0, deadClicks: 0, formSubmits: 0, formAbandons: 0, formFocuses: 0 };

  // History table
  historyEvents: HistoryEvent[] = [];
  historyTotal = 0;
  historySearchNote = '';
  historyPage = 1;
  historyLimit = 50;
  historyPages = 1;
  jumpToPage = '';
  pageSizeOptions = [
    { label: '25 / page',  value: 25 },
    { label: '50 / page',  value: 50 },
    { label: '100 / page', value: 100 },
  ];
  eventTypes: string[] = [];
  filterEventType = '';
  searchQuery = '';
  private searchTimer: any;

  // Advanced Filters
  showAdvancedFilters = false;
  selectedCountries: string[] = [];
  selectedDevices: string[] = [];
  selectedPages: string[] = [];
  selectedCategories: string[] = [];
  dateRange: { start: Date | null; end: Date | null } = { start: null, end: null };
  
  // Date Range Presets
  datePresets = [
    { label: 'All time',    days: -1 },
    { label: 'Today',       days: 0 },
    { label: 'Last 7 days', days: 7 },
    { label: 'Last 30 days', days: 30 },
    { label: 'Last 90 days', days: 90 }
  ];
  activePreset = 'All time';
  
  // Helper for template
  get maxDate(): Date {
    return new Date();
  }

  get siteContextLabel(): string {
    const match = this.availableApiKeys.find(key => key.apiKey === this.selectedApiKey);
    return match?.name?.trim() || 'No site selected';
  }

  // ── Activity cards (Top Event Types / Top Clicks / Form Signals) ──
  readonly cardPageSize = 10;
  typeLimit = 10;
  clickLimit = 10;
  private _typeRowsSrc: unknown; private _typeRows: EventTypeRow[] = [];
  private _clickRowsSrc: unknown[] = []; private _clickRows: ClickRow[] = [];

  // ── Friction drill-down (Form Signals card) ──
  frictionOpen = false;
  frictionKind: FrictionKind = 'rage';
  frictionLoading = false;
  /** null = endpoint not live yet ("details coming soon"). */
  frictionRows: FrictionView[] | null = [];
  frictionTotalGroups = 0;
  frictionShown = 10;
  frictionExpanded: Record<number, boolean> = {};
  readonly frictionAbout = FRICTION_ABOUT;
  private frictionSub?: Subscription;

  get frictionTitle(): string { return FRICTION_TITLES[this.frictionKind]; }

  /** Insight line opens whichever signal it talks about. */
  openFrictionFromInsight(): void {
    const s = this.summary;
    if (s.rageClicks) this.openFriction('rage');
    else if (s.deadClicks) this.openFriction('dead');
    else if (s.formAbandons) this.openFriction('abandon');
    else if (s.jsErrors) this.openFriction('errors');
  }

  openFriction(kind: FrictionKind): void {
    this.frictionKind = kind;
    this.frictionOpen = true;
    this.frictionShown = 10;
    this.frictionExpanded = {};
    this.frictionRows = [];
    this.frictionSub?.unsubscribe();
    const domain = this.selectedSiteDomain || undefined;
    const apply = (data: any) => {
      this.frictionLoading = false;
      if (!data || !Array.isArray(data.rows)) { this.frictionRows = null; this.frictionTotalGroups = 0; }
      else {
        this.frictionRows = data.rows.map((r: any) => buildFrictionView(kind, r, domain));
        this.frictionTotalGroups = data.totalGroups ?? data.rows.length;
      }
      this.cdr.markForCheck();
    };
    if (this.demoService.isDemoMode()) { apply(this.demoService.frictionDetails(kind)); return; }
    this.frictionLoading = true;
    this.cdr.markForCheck();
    const dateRange = this.dateRange.start && this.dateRange.end
      ? { startDate: this.dateRange.start, endDate: this.dateRange.end } : undefined;
    this.frictionSub = this.analyticsAPI.getFrictionDetails(kind, dateRange).subscribe({ next: apply, error: () => apply(null) });
  }

  toggleFrictionRow(i: number): void { this.frictionExpanded = { ...this.frictionExpanded, [i]: !this.frictionExpanded[i] }; }

  get selectedSiteDomain(): string | null {
    const key: any = this.availableApiKeys.find(k => k.apiKey === this.selectedApiKey);
    const raw = (key?.allowedDomains?.find((d: string) => !!d && !d.includes('*')) || key?.name || '').trim().toLowerCase();
    const host = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host) ? host : null;
  }

  get eventTypeRows(): EventTypeRow[] {
    if (this._typeRowsSrc !== this.events) {
      this._typeRowsSrc = this.events;
      const list = [...(this.events || [])].sort((a, b) => b.count - a.count);
      const max = list[0]?.count || 1;
      const total = list.reduce((s, e) => s + (e.count || 0), 0) || 1;
      this._typeRows = list.map(e => ({
        name: e.name,
        label: this.eventFriendlyLabel(e.name),
        icon: this.eventIcon(e.name),
        color: this.getCategoryForEvent(e.name)?.color || '#94a3b8',
        count: e.count || 0,
        pct: Math.max(2, ((e.count || 0) / max) * 100),
        share: ((e.count || 0) / total) * 100,
      }));
    }
    return this._typeRows;
  }

  get clickRows(): ClickRow[] {
    const domain = this.selectedSiteDomain;
    if (this._clickRowsSrc[0] !== this.topClicks || this._clickRowsSrc[1] !== domain) {
      this._clickRowsSrc = [this.topClicks, domain];
      this._clickRows = groupClicks(this.topClicks, domain);
    }
    return this._clickRows;
  }

  /** Hex colour -> rgba() tint for soft bars. */
  tint(hex: string, alpha: number): string {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(148,163,184,${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  formatShare(p: number): string {
    return p >= 10 ? `${Math.round(p)}%` : p >= 0.1 ? `${p.toFixed(1)}%` : '<0.1%';
  }

  /** Category rings for the summary. Slice size follows the counts; the centre is total events. */
  get categoryDonut(): { name: string; color: string; dash: string; offset: string }[] {
    const parts = this.eventCategories
      .map(cat => ({ name: cat.name, color: cat.color, value: this.categoryCounts[cat.name] || 0 }))
      .filter(part => part.value > 0);
    const listed = parts.reduce((sum, part) => sum + part.value, 0);
    const total = Math.max(this.totalEvents || 0, listed);
    if (total > listed) parts.push({ name: 'rest', color: '#ddd6fe', value: total - listed });
    const denom = parts.reduce((sum, part) => sum + part.value, 0) || 1;
    const circumference = 2 * Math.PI * 46;
    const gap = parts.length > 1 ? Math.min(3, (circumference / parts.length) * 0.12) : 0;
    let cursor = 0;
    return parts.map(part => {
      const span = (part.value / denom) * circumference;
      const len = Math.max(0, span - gap);
      const segment = {
        name: part.name,
        color: part.color,
        dash: `${len.toFixed(2)} ${(circumference - len).toFixed(2)}`,
        offset: (-cursor).toFixed(2),
      };
      cursor += span;
      return segment;
    });
  }

  get categoryDonutLabel(): string {
    const bits = this.eventCategories
      .filter(cat => (this.categoryCounts[cat.name] || 0) > 0)
      .map(cat => `${cat.label} ${(this.categoryCounts[cat.name] || 0).toLocaleString()}`);
    return bits.join(', ') || 'No category counts';
  }

  /** Submit rate = submits / (submits + abandons) — only when there is form data. */
  get formCompletionRate(): number | null {
    const s = this.summary.formSubmits || 0, a = this.summary.formAbandons || 0;
    return s + a > 0 ? Math.round((s / (s + a)) * 100) : null;
  }

  formBar(v: number): number {
    const max = Math.max(this.summary.formFocuses || 0, this.summary.formSubmits || 0, this.summary.formAbandons || 0, 1);
    return v > 0 ? Math.max(3, (v / max) * 100) : 0;
  }

  /** One-line insight built only from the summary counts we have. */
  get formInsight(): { tone: 'warn' | 'good' | 'neutral'; text: string } {
    const s = this.summary;
    const rage = s.rageClicks || 0, dead = s.deadClicks || 0, ab = s.formAbandons || 0, sub = s.formSubmits || 0;
    const n = (v: number) => v.toLocaleString();
    if (rage || dead) {
      const where = rage && s.rageTopPage ? `, mostly on ${s.rageTopPage}` : '';
      const parts = [rage ? `${n(rage)} rage click${rage === 1 ? '' : 's'}${where}` : '', dead ? `${n(dead)} dead click${dead === 1 ? '' : 's'}` : ''].filter(Boolean);
      return { tone: 'warn', text: `${parts.join(' and ')} in this period — visitors hit friction.` };
    }
    if (ab) return { tone: 'warn', text: `${n(ab)} form${ab === 1 ? '' : 's'} abandoned in this period.` };
    if (sub) return { tone: 'good', text: `${n(sub)} form submit${sub === 1 ? '' : 's'} and no friction signals in this period.` };
    return { tone: 'neutral', text: 'No form or friction signals in this period.' };
  }

  get rangeContextLabel(): string {
    if (!this.dateRange.start || !this.dateRange.end) return this.activePreset;
    return `${this.activePreset} · ${formatDateRangeLabel(this.dateRange.start, this.dateRange.end)}`;
  }

  // Filter Options
  filterOptions: FilterOptions = {
    countries: [],
    devices: [],
    pages: []
  };

  // Event Categories
  eventCategories: EventCategory[] = [
    {
      name: 'user_actions',
      label: 'User Actions',
      events: ['click', 'scroll', 'hover', 'input'],
      color: '#6d28d9',
      icon: 'pi-hand-point-right'
    },
    {
      name: 'navigation',
      label: 'Navigation',
      events: ['page_view', 'route_change', 'navigation'],
      color: '#0891b2',
      icon: 'pi-compass'
    },
    {
      name: 'forms',
      label: 'Forms',
      events: ['form_submit', 'form_abandon', 'form_focus', 'form_blur', 'form_error'],
      color: '#0d9488',
      icon: 'pi-file-edit'
    },
    {
      name: 'errors',
      label: 'Errors & Issues',
      events: ['error', 'rage_click', 'dead_click', 'javascript_error'],
      color: '#ef4444',
      icon: 'pi-exclamation-triangle'
    },
    {
      name: 'performance',
      label: 'Performance',
      events: ['web_vital_lcp', 'web_vital_fid', 'web_vital_cls', 'resource_timing', 'performance'],
      color: '#14b8a6',
      icon: 'pi-gauge'
    },
    {
      name: 'custom',
      label: 'Custom Events',
      events: [],
      color: '#8b5cf6',
      icon: 'pi-star-fill'
    }
  ];

  // Event Detail Modal
  showEventDetail = false;
  selectedEvent: HistoryEvent | null = null;
  modalTab: 'details' | 'timeline' = 'details';
  detailView: EventDetailView | null = null;
  showRawData = false;
  copiedKey: string | null = null;
  /** Detail-modal rows whose values render as pastel chips. */
  readonly detailChipLabels = new Set(['Event', 'Category', 'Device', 'Browser', 'OS', 'Country', 'How they got here']);
  private copiedKeyTimer: any;

  // Session Timeline
  sessionEvents: HistoryEvent[] = [];
  loadingTimeline = false;
  timelineActiveId: string | null = null;
  showTimelineSummary = false;
  sessionSummary: {
    duration: string;
    eventCount: number;
    uniquePages: string[];
    topEventTypes: { name: string; count: number }[];
    entryPage: string;
    exitPage: string;
    device: string;
    errors: string[];
    frustrations: string[];
    formEvents: { name: string; formId: string }[];
    signalFlags: { signup: boolean; signin: boolean; signinFailed: boolean; formSubmit: boolean; purchase: boolean };
  } | null = null;

  // Export Menu
  exportMenuItems: MenuItem[] = [
    {
      label: 'Export as CSV',
      icon: 'pi pi-file',
      command: () => this.exportData('csv')
    },
    {
      label: 'Export as JSON',
      icon: 'pi pi-code',
      command: () => this.exportData('json')
    },
    {
      label: 'Export Filtered Data',
      icon: 'pi pi-filter',
      command: () => this.exportData('csv', true)
    }
  ];

  // Category counts from backend
  categoryCounts: Record<string, number> = {};

  // Donut chart
  donutChartData: any = {};
  donutChartOptions: any = {};

  // Frequency bar chart
  barChartData: any = {};
  barChartOptions: any = {};

  get eventTypeOptions(): { label: string; value: string }[] {
    return [
      { label: 'All Events', value: '' },
      ...this.eventTypes.map(t => ({ label: this.formatEventName(t), value: t }))
    ];
  }

  get countryOptions(): { label: string; value: string }[] {
    return this.filterOptions.countries.map(c => ({ label: c, value: c }));
  }

  get deviceOptions(): { label: string; value: string }[] {
    return this.filterOptions.devices.map(d => ({ label: d, value: d }));
  }

  get pageOptions(): { label: string; value: string }[] {
    return this.filterOptions.pages.map(p => ({ label: p, value: p }));
  }

  get categoryOptions(): { label: string; value: string }[] {
    return this.eventCategories.map(c => ({ label: c.label, value: c.name }));
  }

  get activeFiltersCount(): number {
    let count = 0;
    if (this.selectedCountries.length) count++;
    if (this.selectedDevices.length) count++;
    if (this.selectedPages.length) count++;
    if (this.selectedCategories.length) count++;
    if (this.filterEventType) count++;
    return count;
  }

  constructor(
    private analyticsAPI: AnalyticsAPIService,
    private apiKeysService: ApiKeysService,
    private cdr: ChangeDetectorRef,
    public demoService: DemoService,
    private authService: AuthService
  ) {}

  ngOnInit(): void {
    if (this.demoService.viewingDemo()) {
      this.userPlan = 'pro'; // demo shows pro-level
      this.loadDemoData();
      return;
    }
    const user = this.authService.getUserData();
    if (user?.role === 'owner') {
      this.userPlan = 'enterprise';
    } else {
      this.userPlan = user?.plan || 'free';
    }
    this.initChart();
    this.initDateRange();
    this.bindSharedApiKey();
  }

  isPlanAtLeast(plan: 'free' | 'starter' | 'pro' | 'enterprise'): boolean {
    const order: Record<string, number> = { free: 0, starter: 1, pro: 2, enterprise: 3 };
    return (order[this.userPlan] ?? 0) >= order[plan];
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.frictionSub?.unsubscribe();
    this.historyCancel$.complete();
    this.destroy$.next();
    this.destroy$.complete();
    clearTimeout(this.searchTimer);
  }

  private loadDemoData(): void {
    const d = this.demoService;
    this.availableApiKeys = [{ apiKey: 'DEMO-KEY', name: 'demo-site.com', isActive: true } as any];
    this.selectedApiKey = 'DEMO-KEY';
    this.apiKeysService.setDemoApiKeys(this.availableApiKeys, this.selectedApiKey);
    this.totalEvents = 21859;
    this.events = d.eventsBreakdown as any;
    this.customEvents = d.customEvents as any;
    this.topClicks = d.eventsTopClicks as any;
    this.summary = d.eventsSummary;
    // Use explicit category counts from demo service
    this.categoryCounts = { ...d.eventsCategoryCounts };
    this.historyEvents = d.eventsHistory as any;
    this.historyTotal = d.eventsHistory.length;
    this.historyPages = Math.ceil(d.eventsHistory.length / this.historyLimit);
    this.eventTypes = [...new Set(d.eventsHistory.map(e => e.event_name))];
    this.filterOptions = {
      countries: ['US', 'GB', 'DE', 'IN', 'CA', 'FR', 'AU', 'NL'],
      devices: ['Desktop', 'Mobile', 'Tablet'],
      pages: ['/', '/pricing', '/docs', '/features', '/contact', '/blog', '/why-pulzivo', '/use-cases', '/blog']
    };
    this.initChart();
    this.barChartData = d.eventsBarChart;
    this.updateDonutChart();
    this.loading.breakdown = false;
    this.loading.history = false;
    this.cdr.markForCheck();
  }

  private initDateRange(): void {
    // Default to "All time" — no date filter, show everything
    this.dateRange = { start: null, end: null };
    this.activePreset = 'All time';
  }

  applyDatePreset(preset: string): void {
    this.activePreset = preset;
    const presetConfig = this.datePresets.find(p => p.label === preset);
    if (presetConfig) {
      if (presetConfig.days === -1) {
        // All time — clear the date filter
        this.dateRange = { start: null, end: null };
      } else {
        const key = eventsPresetKey(preset) ?? (presetConfig.days === 0 ? 'today' : `last${presetConfig.days}`);
        const [start, end] = dashboardPresetRange(key);
        this.dateRange = { start, end };
      }
      this.onAdvancedFilterChange();
    }
  }

  onDateRangeChange(): void {
    if (this.dateRange.start && this.dateRange.end) {
      const [start, end] = normalizeCustomRange(this.dateRange.start, this.dateRange.end);
      const changed = start.getTime() !== this.dateRange.start.getTime()
        || end.getTime() !== this.dateRange.end.getTime();
      if (changed) this.dateRange = { start, end };
      this.activePreset = 'Custom';
      this.onAdvancedFilterChange();
    }
  }

  private initChart(): void {
    this.barChartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } },
        x: { ticks: { maxRotation: 30 }, grid: { display: false } }
      }
    };
    this.donutChartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '72%',
      plugins: { legend: { display: false }, tooltip: { enabled: true } }
    };
  }

  private bindSharedApiKey(): void {
    this.availableApiKeys = this.apiKeysService.getAvailableApiKeys();
    this.selectedApiKey = this.apiKeysService.getSelectedApiKey() || '';
    let initialLoadDone = false;

    this.subscriptions.add(
      this.apiKeysService.availableApiKeys$.subscribe(keys => {
        this.availableApiKeys = keys;
        this.cdr.markForCheck();
      })
    );
    this.subscriptions.add(
      this.apiKeysService.selectedApiKey$.subscribe(key => {
        const next = key || '';
        const changed = next !== this.selectedApiKey;
        this.selectedApiKey = next;
        if (this.selectedApiKey && (changed || !initialLoadDone)) {
          initialLoadDone = true;
          this.loadAll();
        }
        this.cdr.markForCheck();
      })
    );
    this.subscriptions.add(
      this.apiKeysService.loadAvailableApiKeys().subscribe()
    );
  }

  private loadAll(): void {
    // Free users: entire page is gated — skip all API calls
    if (!this.isPlanAtLeast('pro')) {
      this.loading.breakdown = false;
      this.loading.history = false;
      this.cdr.markForCheck();
      return;
    }
    this.loadError = null;
    this.loadErrorSignIn = false;
    this.loadBreakdown();
    this.loadHistory();
  }

  retryLoad(): void {
    this.loadAll();
  }

  private loadBreakdown(): void {
    this.loading.breakdown = true;
    this.cdr.markForCheck();

    // Build date range object
    const dateRange = this.dateRange.start && this.dateRange.end ? {
      startDate: this.dateRange.start,
      endDate: this.dateRange.end
    } : undefined;

    this.subscriptions.add(
      this.analyticsAPI.getEventsBreakdownWithDateRange(dateRange).subscribe({
        next: (data: any) => {
          this.events = data.events || [];
          this.customEvents = data.customEvents || [];
          this.topClicks = data.topClicks || [];
          this.totalEvents = data.totalEvents || 0;
          this.categoryCounts = data.categoryCounts || {};
          this.summary = data.summary || this.summary;
          this.updateChart();
          this.updateDonutChart();
          this.loading.breakdown = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          const failure = eventsLoadError(err);
          this.loadError = failure.message;
          this.loadErrorSignIn = failure.signInAgain;
          this.loading.breakdown = false;
          this.cdr.markForCheck();
        }
      })
    );
  }

  private loadHistory(): void {
    this.loading.history = true;
    this.cdr.markForCheck();

    // Cancel previous in-flight request, then create a fresh cancel signal for this request
    this.historyCancel$.next();
    const cancelSignal$ = new Subject<void>();
    this.historyCancel$ = cancelSignal$;

    const dateRange = this.dateRange.start && this.dateRange.end ? {
      startDate: this.dateRange.start,
      endDate: this.dateRange.end
    } : undefined;

    this.analyticsAPI.getEventHistory(
      this.historyPage,
      this.historyLimit,
      this.filterEventType,
      this.searchQuery,
      this.selectedCountries,
      this.selectedDevices,
      this.selectedPages,
      this.selectedCategories,
      dateRange
    ).pipe(
      takeUntil(cancelSignal$)
    ).subscribe({
      next: (data: any) => {
        this.historyEvents = data.events || [];
        this.historyTotal = data.total || 0;
        this.historyPages = data.pages || 1;
        this.historySearchNote = data.searchNote || '';
        if (data.eventTypes?.length) {
          this.eventTypes = data.eventTypes;
        }
        if (data.filterOptions) {
          this.filterOptions = data.filterOptions;
        }
        this.loading.history = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('[Events] loadHistory error:', err?.status, err?.message, err);
        const failure = eventsLoadError(err);
        this.loadError = failure.message;
        this.loadErrorSignIn = failure.signInAgain;
        this.historyEvents = [];
        this.historyTotal = 0;
        this.loading.history = false;
        this.cdr.markForCheck();
      }
    });
  }

  private updateChart(): void {
    const top15 = this.events.slice(0, 15);
    this.barChartData = {
      labels: top15.map(e => e.name.replace(/_/g, ' ')),
      datasets: [{
        data: top15.map(e => e.count),
        backgroundColor: top15.map((_, i) => {
          const colors = ['#2a6df6', '#6f41ff', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
          return colors[i % colors.length];
        }),
        borderRadius: 6,
        borderSkipped: false
      }]
    };
  }

  private updateDonutChart(): void {
    const CATEGORY_COLORS: Record<string, string> = {
      user_actions: '#6d28d9',
      navigation:   '#0891b2',
      forms:        '#0d9488',
      errors:       '#ef4444',
      performance:  '#14b8a6',
      custom:       '#8b5cf6',
    };
    const cats = this.eventCategories;
    const labels = cats.map(c => c.label);
    const data = cats.map(c => this.categoryCounts[c.name] || 0);
    const colors = cats.map(c => CATEGORY_COLORS[c.name] || '#94a3b8');

    this.donutChartData = {
      labels,
      datasets: [{ data, backgroundColor: colors, borderWidth: 2, borderColor: '#ffffff', hoverOffset: 6 }]
    };
    this.donutChartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '72%',
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx: any) => {
              const val = ctx.raw ?? 0;
              const pct = this.totalEvents > 0 ? ((val / this.totalEvents) * 100).toFixed(1) : '0';
              return ` ${val.toLocaleString()} events (${pct}%)`;
            }
          }
        }
      }
    };
  }

  onFilterChange(): void {
    this.historyPage = 1;
    this.loadHistory();
  }

  onSearch(): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.historyPage = 1;
      this.loadHistory();
    }, 400);
  }

  clearSearch(): void {
    this.searchQuery = '';
    this.filterEventType = '';
    this.historyPage = 1;
    this.loadHistory();
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.historyPages) return;
    this.historyPage = page;
    this.loadHistory();
    this.scrollToHistory();
  }

  onPageSizeChange(): void {
    this.historyPage = 1;
    this.jumpToPage = '';
    this.loadHistory();
  }

  onJumpToPage(event: Event): void {
    if ((event as KeyboardEvent).key !== 'Enter') return;
    const p = parseInt(this.jumpToPage);
    if (!isNaN(p)) this.goToPage(p);
    this.jumpToPage = '';
  }

  scrollToHistory(): void {
    setTimeout(() => {
      document.getElementById('event-history')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  get showingFrom(): number {
    if (this.historyTotal === 0) return 0;
    return (this.historyPage - 1) * this.historyLimit + 1;
  }

  get showingTo(): number {
    return Math.min(this.historyPage * this.historyLimit, this.historyTotal);
  }

  getEventTagStyle(name: string): 'success' | 'secondary' | 'info' | 'warn' | 'danger' | 'contrast' | null | undefined {
    const system = ['page_view', 'click', 'scroll', 'dead_click'];
    const forms = ['form_submit', 'form_abandon', 'form_focus'];
    const perf = ['performance', 'web_vital_lcp', 'web_vital_fid', 'web_vital_cls', 'resource_timing'];
    if (name === 'rage_click') return 'danger';
    if (system.includes(name)) return 'info';
    if (forms.includes(name)) return 'warn';
    if (perf.includes(name)) return 'secondary';
    return 'success';
  }

  formatEventName(name: string): string {
    return name.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  streamTime(ts: string): string { return streamTime(ts); }
  streamTimeTitle(ts: string): string { return streamTimeTitle(ts); }

  formatTime(ts: string): string {
    const d = new Date(ts);
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  getDeviceIcon(device: string | null): string {
    if (device === 'Mobile') return 'pi pi-mobile';
    if (device === 'Tablet') return 'pi pi-tablet';
    return 'pi pi-desktop';
  }

  get pagesArray(): number[] {
    const total = this.historyPages;
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages: number[] = [1];
    let start = Math.max(2, this.historyPage - 1);
    let end = Math.min(total - 1, this.historyPage + 1);
    if (start > 2) pages.push(-1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (end < total - 1) pages.push(-1);
    pages.push(total);
    return pages;
  }

  // Advanced Filter Methods
  toggleAdvancedFilters(): void {
    this.showAdvancedFilters = !this.showAdvancedFilters;
  }

  toggleCategory(categoryName: string): void {
    const index = this.selectedCategories.indexOf(categoryName);
    if (index > -1) {
      this.selectedCategories.splice(index, 1);
    } else {
      this.selectedCategories.push(categoryName);
    }
    this.onAdvancedFilterChange();
  }

  onAdvancedFilterChange(): void {
    this.historyPage = 1;
    this.loadHistory();
  }

  clearAllFilters(): void {
    this.searchQuery = '';
    this.filterEventType = '';
    this.selectedCountries = [];
    this.selectedDevices = [];
    this.selectedPages = [];
    this.selectedCategories = [];
    this.historyPage = 1;
    this.loadHistory();
  }

  // Event Detail Modal Methods
  openEventDetail(event: HistoryEvent): void {
    this.selectedEvent = event;
    this.modalTab = 'details';
    this.sessionEvents = [];
    this.timelineActiveId = event.id;
    this.sessionSummary = null;
    this.showTimelineSummary = false;
    this.showEventDetail = true;
    this.showRawData = false;
    this.refreshDetail();
    // Load the session up front so "How they got here" can use its first touch.
    if (event.session_id) this.loadSessionTimeline();
  }

  /** Rebuild the grouped Details view (after the event or its session changes). */
  refreshDetail(): void {
    this.detailView = buildEventDetail(this.selectedEvent, this.selectedEvent ? this.getVisitSource() : '');
    this.cdr.markForCheck();
  }

  /** Timeline click: show that event in the Details tab (same session, no reload). */
  viewTimelineEvent(evt: HistoryEvent): void {
    const prev = this.selectedEvent;
    this.selectedEvent = {
      ...evt,
      // The session endpoint may lack the email the list row had; keep the known one.
      user_email: evt.user_email || (prev && prev.user_id === evt.user_id ? prev.user_email : null),
      email_inferred: evt.user_email ? evt.email_inferred : prev?.email_inferred,
    };
    this.timelineActiveId = evt.id;
    this.modalTab = 'details';
    this.showRawData = false;
    this.refreshDetail();
  }

  copyText(key: string, text: string): void {
    if (!text || !navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      this.copiedKey = key;
      this.cdr.markForCheck();
      clearTimeout(this.copiedKeyTimer);
      this.copiedKeyTimer = setTimeout(() => { this.copiedKey = null; this.cdr.markForCheck(); }, 1500);
    });
  }

  /** Time with seconds in the viewer's local timezone (timeline rows). */
  formatClock(ts: string): string {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }

  /** "How they got here": crawler, referrer host + UTMs, Direct, or Not recorded. */
  getVisitSource(): string {
    return describeVisitSource(this.selectedEvent, this.sessionEvents);
  }

  // ── User history (read-only) ──
  showUserHistory = false;
  loadingUserHistory = false;
  userHistoryError = false;
  userHistoryUserId = '';
  userHistoryEmail: string | null = null;
  userHistoryEmailInferred = false;
  userHistory: UserHistoryView<HistoryEvent> | null = null;
  private userHistorySub?: Subscription;

  openUserHistory(userId: string, email: string | null, emailInferred: boolean): void {
    if (!userId) return;
    this.userHistoryUserId = userId;
    this.userHistoryEmail = email || null;
    this.userHistoryEmailInferred = !!email && !!emailInferred;
    this.closeEventDetail();
    this.showUserHistory = true;
    this.loadUserHistory();
  }

  loadUserHistory(): void {
    this.userHistorySub?.unsubscribe();
    this.loadingUserHistory = true;
    this.userHistoryError = false;
    this.userHistory = null;
    this.cdr.markForCheck();
    const uid = this.userHistoryUserId;
    this.userHistorySub = this.analyticsAPI.getUserEvents(uid).pipe(takeUntil(this.destroy$)).subscribe({
      next: (events) => {
        if (uid !== this.userHistoryUserId) return;
        this.userHistory = groupUserHistory(events as HistoryEvent[]);
        // Prefer an email the API attached if we didn't have one.
        if (!this.userHistoryEmail && this.userHistory.email) {
          this.userHistoryEmail = this.userHistory.email;
          this.userHistoryEmailInferred = this.userHistory.emailInferred;
        }
        this.loadingUserHistory = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loadingUserHistory = false;
        this.userHistoryError = true;
        this.cdr.markForCheck();
      },
    });
  }

  openFromUserHistory(evt: HistoryEvent): void {
    const email = evt.user_email ? null : this.userHistoryEmail;
    this.closeUserHistory();
    this.openEventDetail(email ? { ...evt, user_email: email, email_inferred: true } : evt);
  }

  closeUserHistory(): void {
    this.userHistorySub?.unsubscribe();
    this.showUserHistory = false;
    this.loadingUserHistory = false;
    this.cdr.markForCheck();
  }

  closeEventDetail(): void {
    this.showEventDetail = false;
    this.selectedEvent = null;
    this.detailView = null;
    this.copiedEventData = false;
    this.sessionEvents = [];
    this.sessionSummary = null;
    this.showTimelineSummary = false;
    this.loadingTimeline = false;
    this.modalTab = 'details';
  }

  switchModalTab(tab: 'details' | 'timeline'): void {
    this.modalTab = tab;
    if (tab === 'timeline' && this.selectedEvent && !this.sessionEvents.length && !this.loadingTimeline) {
      this.loadSessionTimeline();
    }
  }

  private loadSessionTimeline(): void {
    const sessionId = this.selectedEvent?.session_id;
    if (!sessionId) return;
    this.loadingTimeline = true;
    this.cdr.markForCheck();

    if (this.demoService.isDemoMode()) {
      const events = this.demoService.getSessionEvents(sessionId);
      this.sessionEvents = events as any;
      this.buildSessionSummary();
      this.refreshDetail();
      this.loadingTimeline = false;
      this.cdr.markForCheck();
      return;
    }

    this.analyticsAPI.getSessionEvents(sessionId).subscribe({
      next: (events: any[]) => {
        // Ignore a late response for an event the user already closed or replaced.
        if (this.selectedEvent?.session_id !== sessionId) return;
        this.sessionEvents = events;
        this.buildSessionSummary();
        this.refreshDetail();
        this.loadingTimeline = false;
        this.cdr.markForCheck();
      },
      error: () => {
        if (this.selectedEvent?.session_id !== sessionId) return;
        this.loadingTimeline = false;
        this.cdr.markForCheck();
      }
    });
  }

  jumpToTimelineEvent(event: HistoryEvent): void {
    this.timelineActiveId = event.id;
    this.cdr.markForCheck();

    // Scroll the list item into view
    setTimeout(() => {
      const el = document.querySelector('.tl-item.tl-active');
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
  }

  setTimelineActive(id: string): void {
    this.timelineActiveId = id;
    this.cdr.markForCheck();
  }

  toggleTimelineSummary(): void {
    this.showTimelineSummary = !this.showTimelineSummary;
    this.cdr.markForCheck();
  }

  private buildSessionSummary(): void {
    const evts = this.sessionEvents;
    if (!evts.length) { this.sessionSummary = null; return; }

    // Duration
    const duration = this.sessionDuration(evts);

    // Unique pages
    const uniquePages = [...new Set(evts.map(e => e.page).filter(Boolean))] as string[];

    // Top event types (sorted by count desc)
    const typeCounts: Record<string, number> = {};
    evts.forEach(e => { typeCounts[e.event_name] = (typeCounts[e.event_name] || 0) + 1; });
    const topEventTypes = Object.entries(typeCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    // Entry / exit page
    const entryPage = evts[0]?.page || '—';
    const exitPage = evts[evts.length - 1]?.page || '—';

    // Device
    const device = evts[0]?.device || '—';

    // Errors
    const errorKeywords = ['error', 'fail', 'crash', 'exception'];
    const errors = evts
      .filter(e => errorKeywords.some(k => e.event_name.toLowerCase().includes(k)))
      .map(e => this.eventFriendlyLabel(e.event_name));

    // Frustrations
    const frustrationNames = ['rage_click', 'dead_click', 'exit_intent', 'form_abandon'];
    const frustrations = evts
      .filter(e => frustrationNames.includes(e.event_name))
      .map(e => this.eventFriendlyLabel(e.event_name));

    // Form events
    const formEventNames = ['form_start', 'form_submit', 'form_abandon', 'form_field_interaction'];
    const formEvents = evts
      .filter(e => formEventNames.includes(e.event_name))
      .map(e => ({ name: this.eventFriendlyLabel(e.event_name), formId: e.data?.formId || '' }));

    // Signal flags
    const nameSet = new Set(evts.map(e => e.event_name));
    const signalFlags = {
      signup: nameSet.has('signup_started') || nameSet.has('signup_start') || nameSet.has('signup_completed') || nameSet.has('signup_complete') || nameSet.has('user_sign_up'),
      signin: nameSet.has('signin_started') || nameSet.has('user_sign_in'),
      signinFailed: nameSet.has('user_sign_in_failed'),
      formSubmit: nameSet.has('form_submit'),
      purchase: nameSet.has('purchase') || nameSet.has('checkout_completed')
    };

    this.sessionSummary = {
      duration,
      eventCount: evts.length,
      uniquePages,
      topEventTypes,
      entryPage,
      exitPage,
      device,
      errors: [...new Set(errors)],
      frustrations: [...new Set(frustrations)],
      formEvents,
      signalFlags
    };

    // Auto-show summary if timeline is big
    if (evts.length >= 15) {
      this.showTimelineSummary = true;
    }
  }

  copiedEventData = false;
  private copiedTimer: any;

  copyEventData(): void {
    if (!this.selectedEvent) return;
    const text = this.formatEventData(this.selectedEvent.data);
    navigator.clipboard.writeText(text).then(() => {
      this.copiedEventData = true;
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => {
        this.copiedEventData = false;
      }, 2000);
    });
  }

  // Event label mapping
  private readonly EVENT_LABELS: Record<string, string> = {
    page_view:                    'Page View',
    click:                        'Click',
    scroll:                       'Scroll',
    hover:                        'Hover',
    input:                        'Input',
    interaction:                  'Interaction',
    route_change:                 'Route Change',
    navigation:                   'Navigation',
    page_exit:                    'Page Exit',
    page_hidden:                  'Page Hidden',
    form_submit:                  'Form Submit',
    form_abandon:                 'Form Abandon',
    form_focus:                   'Form Focus',
    form_blur:                    'Form Blur',
    form_error:                   'Form Error',
    form_field_interaction:       'Form Field',
    error:                        'JS Error',
    javascript_error:             'JS Error',
    rage_click:                   'Rage Click',
    dead_click:                   'Dead Click',
    web_vital_lcp:                'Page Speed (LCP)',
    web_vital_fid:                'Input Delay (FID)',
    web_vital_cls:                'Layout Shift (CLS)',
    web_vital_fcp:                'First Paint (FCP)',
    web_vital_ttfb:               'Server Response (TTFB)',
    resource_timing:              'Resource Load',
    performance:                  'Performance',
    page_load_complete:           'Page Load',
    session_start:                'Session Start',
    unique_visitor_daily:         'New Visitor',
    unique_visitor_session:       'Session',
    return_visit:                 'Return Visit',
    impression:                   'Impression',
    promo_impression:             'Promo Impression',
    promo_click:                  'Promo Click',
    visibility:                   'Visibility',
    scroll_depth:                 'Scroll Depth',
  };

  private readonly EVENT_ICONS: Record<string, string> = {
    page_view:             'pi pi-file',
    click:                 'pi pi-bullseye',
    scroll:                'pi pi-arrows-v',
    hover:                 'pi pi-eye',
    input:                 'pi pi-pencil',
    interaction:           'pi pi-hand-point-right',
    route_change:          'pi pi-compass',
    navigation:            'pi pi-compass',
    page_exit:             'pi pi-sign-out',
    page_hidden:           'pi pi-eye-slash',
    form_submit:           'pi pi-check-circle',
    form_abandon:          'pi pi-times-circle',
    form_focus:            'pi pi-align-left',
    form_blur:             'pi pi-align-left',
    form_error:            'pi pi-exclamation-circle',
    form_field_interaction:'pi pi-align-left',
    error:                 'pi pi-exclamation-triangle',
    javascript_error:      'pi pi-exclamation-triangle',
    rage_click:            'pi pi-bolt',
    dead_click:            'pi pi-ban',
    web_vital_lcp:         'pi pi-gauge',
    web_vital_fid:         'pi pi-gauge',
    web_vital_cls:         'pi pi-gauge',
    web_vital_fcp:         'pi pi-gauge',
    web_vital_ttfb:        'pi pi-gauge',
    resource_timing:       'pi pi-download',
    performance:           'pi pi-gauge',
    page_load_complete:    'pi pi-flag',
    session_start:         'pi pi-user',
    unique_visitor_daily:  'pi pi-user-plus',
    unique_visitor_session:'pi pi-user',
    return_visit:          'pi pi-refresh',
    impression:            'pi pi-eye',
    promo_impression:      'pi pi-tag',
    promo_click:           'pi pi-tag',
    visibility:            'pi pi-eye',
    scroll_depth:          'pi pi-arrows-v',
  };

  eventFriendlyLabel(name: string): string {
    return this.EVENT_LABELS[name] ?? this.formatEventName(name);
  }

  eventIcon(name: string): string {
    return this.EVENT_ICONS[name] ?? 'pi pi-sparkles';
  }

  sessionDuration(events: HistoryEvent[]): string {
    if (events.length < 2) return '< 1s';
    const ms = new Date(events[events.length - 1].timestamp).getTime() - new Date(events[0].timestamp).getTime();
    const secs = Math.floor(ms / 1000);
    if (secs < 60) return `${secs}s`;
    return `${Math.floor(secs / 60)}m ${secs % 60}s`;
  }

  timelineOffset(event: HistoryEvent, events: HistoryEvent[]): number {
    if (events.length < 2) return 0;
    const start = new Date(events[0].timestamp).getTime();
    const end   = new Date(events[events.length - 1].timestamp).getTime();
    const curr  = new Date(event.timestamp).getTime();
    return end === start ? 0 : ((curr - start) / (end - start)) * 100;
  }

  getCategoryCount(categoryName: string): number {
    return this.categoryCounts[categoryName] || 0;
  }

  getCategoryPercent(categoryName: string): number {
    if (!this.totalEvents) return 0;
    return Math.round((this.getCategoryCount(categoryName) / this.totalEvents) * 100);
  }

  private readonly USER_COLORS = [
    { bg: '#eff6ff', text: '#2563eb', border: '#bfdbfe' }, // blue
    { bg: '#f0fdf4', text: '#16a34a', border: '#bbf7d0' }, // green
    { bg: '#fdf4ff', text: '#9333ea', border: '#e9d5ff' }, // purple
    { bg: '#fff7ed', text: '#ea580c', border: '#fed7aa' }, // orange
    { bg: '#fdf2f8', text: '#db2777', border: '#fbcfe8' }, // pink
    { bg: '#f0fdfa', text: '#0d9488', border: '#99f6e4' }, // teal
    { bg: '#fefce8', text: '#ca8a04', border: '#fef08a' }, // yellow
    { bg: '#fff1f2', text: '#e11d48', border: '#fecdd3' }, // rose
  ];

  private userColorCache = new Map<string, UserColor>();

  userColor(userId: string | null | undefined): UserColor {
    if (!userId) return { bg: '#f8fafc', text: '#94a3b8', border: '#e2e8f0' };
    if (this.userColorCache.has(userId)) return this.userColorCache.get(userId)!;
    // Deterministic hash so the same user always gets the same colour
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
      hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
    }
    const color = this.USER_COLORS[hash % this.USER_COLORS.length];
    this.userColorCache.set(userId, color);
    return color;
  }

  userInitials(userId: string | null | undefined): string {
    if (!userId) return '?';
    // Take up to 2 meaningful chars — skip common prefix "anon_"
    const clean = userId.replace(/^anon_/i, '').toUpperCase();
    return clean.slice(0, 2);
  }

  getEventCategoryInfo(eventName: string): EventCategory | undefined {
    return this.eventCategories.find(cat => 
      cat.events.includes(eventName) || 
      (cat.name === 'custom' && !this.eventCategories.some(c => c.events.includes(eventName)))
    );
  }

  formatEventData(data: any): string {
    if (!data) return 'No additional data';
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);
    }
  }

  // Export Methods
  exportData(format: 'csv' | 'json', onlyFiltered: boolean = false): void {
    const dataToExport = onlyFiltered ? this.historyEvents : this.historyEvents;
    const timestamp = new Date().toISOString().split('T')[0];
    
    if (format === 'csv') {
      this.exportToCSV(dataToExport, `pulzivo-events-${timestamp}.csv`);
    } else {
      this.exportToJSON(dataToExport, `pulzivo-events-${timestamp}.json`);
    }
  }

  private exportRangeMeta(): { startDate: string | null; endDate: string | null; timeZone: string; label: string } {
    const timeZone = viewerTimeZone();
    if (!this.dateRange.start || !this.dateRange.end) {
      return { startDate: null, endDate: null, timeZone, label: this.activePreset || 'All time' };
    }
    return {
      startDate: this.dateRange.start.toISOString(),
      endDate: this.dateRange.end.toISOString(),
      timeZone,
      label: formatDateRangeLabel(this.dateRange.start, this.dateRange.end, timeZone),
    };
  }

  private exportToCSV(data: HistoryEvent[], filename: string): void {
    const headers = ['Time', 'Event', 'User ID', 'Page', 'Country', 'Device', 'Data'];
    const rows = data.map(evt => [
      evt.timestamp,
      evt.event_name,
      evt.user_id || '',
      evt.page || '',
      evt.country || '',
      evt.device || '',
      JSON.stringify(evt.data || {})
    ]);

    const meta = this.dateRange.start && this.dateRange.end
      ? rangeExportLines(this.dateRange.start, this.dateRange.end)
      : [`Range,${this.activePreset || 'All time'}`, `Time zone,${viewerTimeZone()}`];

    const csvContent = [
      ...meta,
      '',
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(','))
    ].join('\n');

    this.downloadFile(csvContent, filename, 'text/csv');
  }

  private exportToJSON(data: HistoryEvent[], filename: string): void {
    const jsonContent = JSON.stringify({
      dateRange: this.exportRangeMeta(),
      events: data,
    }, null, 2);
    this.downloadFile(jsonContent, filename, 'application/json');
  }

  private downloadFile(content: string, filename: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }

  // Category Badge Methods
  getCategoryForEvent(eventName: string): EventCategory | null {
    const category = this.eventCategories.find(cat => 
      cat.events.includes(eventName)
    );
    return category || this.eventCategories.find(c => c.name === 'custom') || null;
  }

  getCategoryBadgeClass(eventName: string): string {
    const category = this.getCategoryForEvent(eventName);
    return category ? `cat-badge-${category.name}` : 'cat-badge-custom';
  }
}
