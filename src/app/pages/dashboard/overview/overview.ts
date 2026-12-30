import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, ViewChild } from '@angular/core';
import { buildVitalCards, hasAnyVitals, VitalCard } from './web-vitals-view';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { clearAnalyticsCache } from '../../../services/analytics-request-cache';
import { EchartDirective } from '../../../charts/echart.directive';
import { Observable, Subscription, BehaviorSubject } from 'rxjs';
import { ChartModule } from 'primeng/chart';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { DatePickerModule } from 'primeng/datepicker';
import { PopoverModule, Popover } from 'primeng/popover';
import { ButtonModule } from 'primeng/button';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { SkeletonModule } from 'primeng/skeleton';
import { TooltipModule } from 'primeng/tooltip';
import {
  AnalyticsDataService,
  AnalyticsMetrics,
  DeviceBreakdown,
  PageData,
  GeographicData,
  PageViewsTrendData,
  RealtimeEvent,
  DateRange,
  ConversionFunnel,
  TrafficSource,
  ReferrerDetail,
  UtmSource,
  BrowserData,
  WebVitals,
  WebVitalMetric,
  SiteInsights,
  SessionStats,
  AttributionModel,
  AttributionEntry,
  CohortRow,
  UserPath,
  ErrorEntry,
  RageDeadClick,
  PageVital
} from '../../../services/analytics-data.service';
import { AnalyticsAPIService } from '../../../services/analytics-api.service';
import { metricReadFailureMessage } from '../../../services/analytics-unreachable';
import { dashboardReadError, readErrorStatus } from '../dashboard-read-error';
import { createLoadGate } from './overview-range-load';
import {
  dashboardPresetRange,
  formatDateRangeLabel,
  normalizeCustomRange,
} from '../../../utils/date-range';
import { environment } from '../../../../environments/environment';
import { ApiKeysService, ApiKey } from '../../../services/api-keys.service';
import { AuthService } from '../../../services/auth.service';
import { DemoService } from '../../../services/demo.service';
import { COUNTRY_NAME_TO_GEOJSON } from './country-name-map';
import { FirstEventOnboardingComponent } from '../../../components/first-event-onboarding/first-event-onboarding';
import { InsightsCard } from '../../../growth/insights-card';
import { isFreePlan } from '../../../growth/usage.logic';
import { FounderOfferComponent } from '../../../growth/founder-offer';
import { readApiError } from '../../../auth/signup-payload';
import { BreakdownCard, BreakdownRow } from '../../../components/breakdown-card/breakdown-card';
import { ImproveCard, ImproveReport } from '../../../components/improve-card/improve-card';
import { mergeSourceRows } from '../../../utils/source-name';

// Plan feature access map
const PLAN_FEATURES: Record<string, string[]> = {
  free: ['page_views', 'clicks', 'custom_events', 'scroll_depth', 'page_exit', 'web_vitals'],
  starter: ['page_views', 'clicks', 'auto_clicks', 'scroll_depth', 'page_exit', 'visibility',
            'unique_visitors', 'sessions', 'utm_attribution', 'custom_events', 'web_vitals'],
  pro: ['page_views', 'clicks', 'auto_clicks', 'scroll_depth', 'page_exit', 'visibility',
        'unique_visitors', 'sessions', 'performance', 'utm_attribution', 'user_identity', 'custom_events',
        'web_vitals', 'error_tracking'],
  enterprise: ['page_views', 'clicks', 'auto_clicks', 'scroll_depth', 'page_exit', 'visibility',
               'unique_visitors', 'sessions', 'performance', 'utm_attribution', 'user_identity',
               'custom_events', 'client_hints', 'form_tracking', 'error_tracking', 'rage_clicks',
               'dead_clicks', 'web_vitals', 'resource_timing', 'heatmap_data', 'custom_dimensions'],
};

export interface ClickData {
  label: string;
  clickType: string;
  count: number;
  page?: string;
}

export interface EventData {
  name: string;
  count: number;
  lastSeen?: string;
}

export interface FormInteractionData {
  formId: string;
  submissions: number;
  abandons: number;
  avgTimeToComplete: number;
  conversionRate: number;
  fieldInteractions: number;
}

@Component({
  selector: 'app-dashboard-overview',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, ChartModule, TableModule, TagModule, DatePickerModule, PopoverModule, ButtonModule, ProgressSpinnerModule, SkeletonModule, TooltipModule, EchartDirective, FirstEventOnboardingComponent, BreakdownCard, ImproveCard, InsightsCard, FounderOfferComponent],

  templateUrl: './overview.html',
  styleUrl: './overview.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardOverview implements OnInit, OnDestroy {
  creatingSite = false;
  createSiteError = '';
  private dateRangeSubject = new BehaviorSubject<DateRange | null>(null);
  dateRange$ = this.dateRangeSubject.asObservable();

  metrics: AnalyticsMetrics = {
    liveVisitors: 0,
    totalPageViews: 0,
    conversionRate: 0,
    bounceRate: 0,
    avgSessionDuration: 0,
    newVsReturning: { new: 0, returning: 0 }
  };

  deviceBreakdown: DeviceBreakdown = {
    desktop: 0, mobile: 0, tablet: 0,
    desktopPercentage: 0, mobilePercentage: 0, tabletPercentage: 0
  };

  topPages: PageData[] = [];
  topPagesTotal = 0;
  topPagesPage = 1;
  topPagesRows = 10;
  entryPages: PageData[] = [];
  insights: SiteInsights | null = null;
  improvements: ImproveReport | null = null;
  improvementsError: string | null = null;
  exitPages: PageData[] = [];
  geoData: GeographicData[] = [];
  geoDataPage = 1;
  geoDataRows = 10;
  mapOptions: any = null;
  mapReady = false;
  private worldGeoJson: any = null;
  pageViewsTrend: PageViewsTrendData[] = [];
  realtimeEvents: RealtimeEvent[] = [];
  trafficSources: TrafficSource[] = [];
  referrers: ReferrerDetail[] = [];
  sourceRows: Array<ReferrerDetail & { color: string }> = [];
  sourcePieData: any = { labels: [], datasets: [{ data: [], backgroundColor: [], borderWidth: 0 }] };
  sourcePieOptions: any = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          label: (ctx: any) => ` ${ctx.label}: ${Number(ctx.parsed || 0).toLocaleString()} visits`
        }
      }
    },
    cutout: '62%'
  };
  private readonly sourceColors = ['#6d28d9', '#0f766e', '#7c3aed', '#0891b2', '#a855f7', '#0d9488', '#4f46e5', '#14b8a6', '#9333ea', '#0e7490'];
  utmSources: UtmSource[] = [];
  browsers: BrowserData[] = [];
  operatingSystems: BrowserData[] = [];
  webVitals: WebVitals = {
    LCP: { avg: null, p75: null, count: 0, rating: 'no-data' },
    FID: { avg: null, p75: null, count: 0, rating: 'no-data' },
    INP: { avg: null, p75: null, count: 0, rating: 'no-data' },
    CLS: { avg: null, p75: null, count: 0, rating: 'no-data' }
  };
  topClicks: ClickData[] = [];
  topClicksTotal = 0;
  topClicksPage = 1;
  topClicksRows = 10;
  customEvents: EventData[] = [];
  customEventsTotal = 0;
  customEventsPage = 1;
  customEventsRows = 10;
  formInteractions: FormInteractionData[] = [];
  formInteractionsTotal = 0;
  formInteractionsPage = 1;
  formInteractionsRows = 10;
  tooltipInsights: any[] = [];
  tooltipInsightsTotal = 0;
  tooltipInsightsPage = 1;
  tooltipInsightsRows = 10;

  sessionStats: SessionStats = {
    totalSessions: 0,
    avgPagesPerSession: 0,
    avgSessionDuration: 0,
    topEntryPages: [],
    topExitPages: []
  };

  attribution: AttributionModel = {
    totalSessions: 0,
    firstTouch: [],
    lastTouch: [],
    linear: []
  };

  // Which attribution model tab is active in the UI
  activeAttributionModel: 'firstTouch' | 'lastTouch' | 'linear' = 'lastTouch';

  // Phase 3 — Cohort Retention & User Paths
  cohortRetention: CohortRow[] = [];
  userPaths: UserPath[] = [];
  userPathsTotalSessions = 0;

  // Phase 4 — Error Tracking, Rage/Dead Clicks, Per-Page Vitals
  errorTracking: ErrorEntry[] = [];
  errorTrackingTotal = 0;
  rageClicks: RageDeadClick[] = [];
  deadClicks: RageDeadClick[] = [];
  pageVitals: PageVital[] = [];
  activeRageTab: 'rage' | 'dead' = 'rage';

  trends: { totalPageViews: number | null; uniqueVisitors: number | null; bounceRate: number | null; avgSessionDuration: number | null } = {
    totalPageViews: null, uniqueVisitors: null, bounceRate: null, avgSessionDuration: null
  };

  /** Whether the "vs prev period" comparison badges + chart overlay are visible */
  showComparison = false;

  /** Previous-period chart data (filled when comparison is loaded) */
  prevBarChartDataset: any = null;
  isLiveEventsActive = false; // Live events disabled
  showLiveEvents = false;
  isRefreshing = false;
  private liveEventsSubscription?: Subscription;

  // Tab management
  activeTab = 'overview';
  showAdvancedInsights = false;
  overviewTabs = [
    { id: 'overview',     label: 'Overview',     icon: 'pi pi-chart-bar' },
    { id: 'acquisition',  label: 'Acquisition',  icon: 'pi pi-arrow-down-right' },
    // Behaviour + Technical merged into one tab ("behaviour" id kept; ?tab=technical maps here).
    { id: 'behaviour',    label: 'Behaviour & Tech', icon: 'pi pi-users' },
  ];

  /** Tab from ?tab= applied once after the first key load (lazy tabs need a key). */
  private pendingDeepLinkTab: string | null = null;

  /** Old/deep-link tab ids (?tab=technical etc.) -> current tab id. */
  static normalizeTabId(raw: string | null | undefined): string {
    const id = String(raw || '').trim().toLowerCase();
    if (id === 'technical' || id === 'tech' || id === 'behavior' || id === 'behaviour' || id === 'behaviour-tech') return 'behaviour';
    if (id === 'acquisition') return 'acquisition';
    return 'overview';
  }

  /** Compact "Custom events" card on the Overview tab (independent of the Behaviour table's paging). */
  overviewCustomEvents: { name: string; count: number }[] = [];
  private static readonly BUILTIN_EVENTS = new Set([
    'page_view', 'pageview', 'page_views', 'click', 'auto_click', 'clicks', 'scroll', 'scroll_depth',
    'web_vitals', 'vitals', 'performance', 'page_exit', 'visibility', 'session_start', 'session_end',
    'navigation', 'route_change', 'error', 'js_error', 'rage_click', 'dead_click', 'form_submit',
    'form_start', 'form_interaction', 'resource_timing', 'heatmap', 'heatmap_data', 'client_hints',
  ]);

  get customEventCardRows(): BreakdownRow[] {
    return this.memoRows('overviewCustomEvents', [this.overviewCustomEvents], () => this.overviewCustomEvents
      .filter(e => e.name && !DashboardOverview.BUILTIN_EVENTS.has(e.name.toLowerCase()))
      .sort((a, b) => b.count - a.count)
      .map(e => ({ key: e.name, label: e.name, value: e.count || 0 })));
  }

  get eventsPageLink(): string {
    return this.demoService.isDemoMode() ? '/demo/events' : '/dashboard/events';
  }

  private loadOverviewCustomEvents(): Promise<void> {
    this.loadingStates.overviewCustomEvents = true;
    return new Promise(resolve => {
      const generation = this.loadGate.current();
      this.analyticsAPIService.getCustomEventsBreakdown(this.currentDateRange ?? undefined, 1, 50).subscribe({
        next: (res: any) => {
          if (!this.isCurrentLoad(generation)) { resolve(); return; }
          this.overviewCustomEvents = (res?.customEvents || []).map((d: any) => ({
            name: d.name || d.event_name || 'unknown',
            count: d.count || 0,
          }));
          this.loadingStates.overviewCustomEvents = false;
          this.cdr.markForCheck();
          resolve();
        },
        error: () => {
          if (!this.isCurrentLoad(generation)) { resolve(); return; }
          this.overviewCustomEvents = [];
          this.loadingStates.overviewCustomEvents = false;
          this.cdr.markForCheck();
          resolve();
        },
      });
    });
  }

  // Track which tabs have already loaded their data (lazy load per tab)
  private tabLoaded: Record<string, boolean> = {
    overview: false,
    acquisition: false,
    behaviour: false,
  };

  /** False until the first metrics response for the current API key. */
  metricsSettled = false;

  /** Plain-language load failures. Empty string means the last request succeeded. */
  loadErrors: Partial<Record<'metrics' | 'pageViews' | 'devices' | 'geography' | 'topPages' | 'sessions', string>> = {};
  private loadGate = createLoadGate();

  // Loading states
  loadingStates = {
    metrics: false,
    pageViews: false,
    devices: false,
    geography: false,
    topPages: false,
    entryExit: false,
    insights: false,
    improvements: false,
    conversion: false,
    features: false,
    liveEvents: false,
    trafficSources: false,
    browsers: false,
    webVitals: false,
    clicks: false,
    customEvents: false,
    overviewCustomEvents: false,
    formInteractions: false,
    tooltipInsights: false,
    sessionStats: false,
    attribution: false,
    cohortRetention: false,
    userPaths: false,
    errorTracking: false,
    rageDeadClicks: false,
    pageVitals: false
  };
  
  funnelLabels: string[] = [];
  funnelSteps: number[] = [];

  // Plan gating
  userPlan: 'free' | 'pro' | 'enterprise' = 'free';
  readonly isFreePlan = isFreePlan;

  availableApiKeys: ApiKey[] = [];
  selectedApiKey = '';
  isOwner = false;

  // Date range picker
  @ViewChild('datePopover') datePopover!: Popover;
  dateRangeValue: Date[] = [];
  tempDateRange: Date[] = [];
  activePreset = 'Last 30 Days';
  dateRangeLabel = '';

  // Trend period: auto-set based on date range, can be overridden manually
  trendPeriod: 'hourly' | 'daily' | 'weekly' | 'monthly' = 'daily';
  availableTrendPeriods: { label: string; value: 'hourly' | 'daily' | 'weekly' | 'monthly' }[] = [];

  presets = [
    { label: 'Today',         range: () => this.getPresetRange('today') },
    { label: 'Yesterday',     range: () => this.getPresetRange('yesterday') },
    { label: 'This Week',     range: () => this.getPresetRange('thisWeek') },
    { label: 'Last 7 Days',   range: () => this.getPresetRange('last7') },
    { label: 'Last 30 Days',  range: () => this.getPresetRange('last30') },
    { label: 'This Month',    range: () => this.getPresetRange('thisMonth') },
    { label: 'Last Month',    range: () => this.getPresetRange('lastMonth') },
    { label: 'Last 3 Months', range: () => this.getPresetRange('last3months') },
    { label: 'This Year',     range: () => this.getPresetRange('thisYear') },
    { label: 'Last Year',     range: () => this.getPresetRange('lastYear') },
  ];

  // PrimeNG chart data
  barChartData: any = {};
  barChartOptions: any = {};
  doughnutChartData: any = {};
  doughnutChartOptions: any = {};

  private subscriptions = new Subscription();
  private updateInterval: any;
  private currentDateRange: DateRange | null = null;
  
  // Analytics preferences
  enabledFeatures: string[] = [];
  availableFeatures: string[] = [];
  featureDescriptions: Record<string, { label: string; description: string; icon: string }> = {
    page_views: { label: 'Page Views', description: 'Track when users visit pages', icon: 'pi-file' },
    clicks: { label: 'Manual Clicks', description: 'Track clicks you manually trigger', icon: 'pi-hand-point-right' },
    auto_clicks: { label: 'Auto Clicks', description: 'Automatically track all click events', icon: 'pi-hand-point-right' },
    scroll_depth: { label: 'Scroll Depth', description: 'Monitor how far users scroll on pages', icon: 'pi-arrows-v' },
    page_exit: { label: 'Page Exit', description: 'Track when users leave pages', icon: 'pi-sign-out' },
    visibility: { label: 'Page Visibility', description: 'Monitor when page becomes visible/hidden', icon: 'pi-eye' },
    unique_visitors: { label: 'Unique Visitors', description: 'Identify and count unique users', icon: 'pi-users' },
    sessions: { label: 'Sessions', description: 'Track user sessions and duration', icon: 'pi-clock' },
    performance: { label: 'Performance', description: 'Monitor page load times and performance', icon: 'pi-gauge' },
    utm_attribution: { label: 'UTM Tracking', description: 'Track marketing campaign attribution', icon: 'pi-tags' },
    user_identity: { label: 'User Identity', description: 'Link events to identified users', icon: 'pi-id-card' },
    custom_events: { label: 'Custom Events', description: 'Track custom business events', icon: 'pi-star' },
    client_hints: { label: 'Client Hints', description: 'Collect device and browser information', icon: 'pi-mobile' },
    form_tracking: { label: 'Form Tracking', description: 'Monitor form interactions and submissions', icon: 'pi-list' },
    error_tracking: { label: 'Error Tracking', description: 'Capture JavaScript errors and exceptions', icon: 'pi-exclamation-triangle' },
    rage_clicks: { label: 'Rage Clicks', description: 'Detect frustrated user behavior', icon: 'pi-bolt' },
    dead_clicks: { label: 'Dead Clicks', description: 'Track clicks on non-interactive elements', icon: 'pi-times-circle' },
    web_vitals: { label: 'Web Vitals', description: 'Monitor Core Web Vitals (LCP, INP, CLS)', icon: 'pi-chart-line' },
    resource_timing: { label: 'Resource Timing', description: 'Track resource loading performance', icon: 'pi-download' },
    heatmap_data: { label: 'Heatmap Data', description: 'Collect data for click and scroll heatmaps', icon: 'pi-th-large' },
    custom_dimensions: { label: 'Custom Dimensions', description: 'Add custom data to events', icon: 'pi-sliders-h' }
  };

  constructor(
    private analyticsDataService: AnalyticsDataService,
    private analyticsAPIService: AnalyticsAPIService,
    private apiKeysService: ApiKeysService,
    private authService: AuthService,
    private cdr: ChangeDetectorRef,
    public demoService: DemoService,
    private http: HttpClient
  ) {}

  ngOnInit(): void {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab) {
        this.activeTab = DashboardOverview.normalizeTabId(tab);
        this.pendingDeepLinkTab = this.activeTab;
      }
    }
    if (this.demoService.viewingDemo()) {
      this.loadDemoData();
      return;
    }

    console.log('🚀 Overview: Component initializing...');
    
    // Last 30 days. This Month stays in the preset list.
    const openingPreset = this.activePreset;
    const openingRange = this.presets.find(preset => preset.label === openingPreset)?.range()
      ?? this.getPresetRange('last30');
    this.dateRangeSubject.next({
      startDate: openingRange[0],
      endDate: openingRange[1]
    });

    this.initChartOptions();
    this.loadUserPlan();
    this.loadAnalyticsPreferences();
    // Data loads after shared API key is restored/selected
    this.loadWorldGeoJson();
    // this.loadFeaturesDataWithDelay(); // no-op, removed
    // this.loadLiveEventsWithDelay();   // Live events disabled
    this.applyPreset(openingPreset);
    // availableTrendPeriods initialized by applyPreset → emitDateRange → computeAvailablePeriods
    if (!this.availableTrendPeriods.length) {
      this.availableTrendPeriods = this.computeAvailablePeriods(openingRange[0], openingRange[1]);
    }

    // Shared dashboard API key (persisted in localStorage)
    this.availableApiKeys = this.apiKeysService.getAvailableApiKeys();
    this.selectedApiKey = this.apiKeysService.getSelectedApiKey() || '';
    this.subscriptions.add(
      this.apiKeysService.availableApiKeys$.subscribe(keys => {
        this.availableApiKeys = keys;
        this.cdr.markForCheck();
      })
    );
    this.subscriptions.add(
      this.apiKeysService.selectedApiKey$.subscribe(key => {
        const next = key || '';
        if (next === this.selectedApiKey) {
          // Still load once on init when key was restored from cache/localStorage
          if (next && !this.tabLoaded['overview']) {
            this.handleSharedApiKeyChange();
          }
          return;
        }
        this.selectedApiKey = next;
        this.handleSharedApiKeyChange();
      })
    );
    this.subscriptions.add(
      this.apiKeysService.loadAvailableApiKeys().subscribe()
    );

    this.subscriptions.add(
      this.dateRange$.subscribe(dateRange => {
        this.currentDateRange = dateRange;
        // Skip the initial emit; key binding owns the first load.
        // Subsequent date changes reload once overview data has been loaded.
        if (this.selectedApiKey && this.tabLoaded['overview']) {
          this.loadAllData();
        }
      })
    );

    // this.startRealtimeEvents(); // Live events disabled

    // Funnel: track first time a signed-up user reaches the dashboard (activation)
    const firstVisitKey = 'pulzivo_dashboard_visited';
    if (typeof (window as any).PulzivoAnalytics !== 'undefined' && !localStorage.getItem(firstVisitKey)) {
      localStorage.setItem(firstVisitKey, '1');
      (window as any).PulzivoAnalytics('event', 'dashboard_first_visit', {});
    }
  }

  ngOnDestroy(): void {
    this.stopLiveEvents();
    this.subscriptions.unsubscribe();
    if (this.updateInterval) clearInterval(this.updateInterval);
  }

  loadWorldGeoJson(): void {
    if (this.worldGeoJson) {
      this.buildMapOptions();
      return;
    }
    this.http.get('/world.geojson').subscribe({
      next: (geoJson: any) => {
        import('../../../charts/echarts-world').then(({ echarts }) => {
          echarts.registerMap('world', geoJson);
          this.worldGeoJson = geoJson;
          // Now that GeoJSON is ready, build (geoData may already be loaded)
          this.buildMapOptions();
          this.cdr.markForCheck();
        });
      },
      error: (err) => console.warn('Failed to load world.geojson', err)
    });
  }

  buildMapOptions(): void {
    // Wait until BOTH are available
    if (!this.worldGeoJson || !this.geoData.length) return;

    // Map: GeoJSON name → original country name + page views (for tooltip)
    const geoJsonToDisplay: Record<string, { label: string; views: number }> = {};
    const seriesData = this.geoData.map(g => {
      const geoName = COUNTRY_NAME_TO_GEOJSON[g.country] ?? g.country;
      // Multiple countries may map to the same GeoJSON polygon (e.g. territories → England)
      // Keep highest page-view count for the polygon tooltip
      if (!geoJsonToDisplay[geoName] || g.visitors > geoJsonToDisplay[geoName].views) {
        geoJsonToDisplay[geoName] = { label: g.country, views: g.visitors };
      }
      return { name: geoName, value: g.visitors };
    });

    const max = this.geoData[0]?.visitors || 1;

    // Always assign a NEW object so Angular/ECharts detects the change
    this.mapOptions = {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        formatter: (p: any) => {
          const info = geoJsonToDisplay[p.name];
          if (info) {
            return `<b>${info.label}</b><br/>${info.views.toLocaleString()} views`;
          }
          return p.data
            ? `<b>${p.name}</b><br/>${p.data.value.toLocaleString()} views`
            : `<b>${p.name}</b>`;
        }
      },
      visualMap: {
        min: 0,
        max,
        show: false,
        inRange: { color: ['#c7d2fe', '#4f46e5'] }
      },
      series: [{
        name: 'Page Views',
        type: 'map',
        map: 'world',
        roam: true,
        scaleLimit: { min: 1, max: 8 },
        emphasis: {
          label: { show: false },
          itemStyle: { areaColor: '#818cf8' }
        },
        itemStyle: {
          areaColor: '#f1f5f9',
          borderColor: '#cbd5e1',
          borderWidth: 0.5
        },
        data: seriesData
      }]
    };

    this.mapReady = true;
    this.cdr.markForCheck();
  }



  private loadDemoData(): void {
    const d = this.demoService;
    this.userPlan = 'enterprise'; // demo shows full enterprise view
    this.isOwner = false;
    this.availableApiKeys = [{ apiKey: 'DEMO-KEY', name: 'demo-site.com', isActive: true } as any];
    this.selectedApiKey = 'DEMO-KEY';
    this.apiKeysService.setDemoApiKeys(this.availableApiKeys, this.selectedApiKey);
    const [demoStart, demoEnd] = this.getPresetRange('last30');
    this.dateRangeValue = [demoStart, demoEnd];
    this.updateDateLabel();
    this.metricsSettled = true;
    this.loadErrors = {};
    this.trendPeriod = this.autoTrendPeriod(demoStart, demoEnd);
    this.availableTrendPeriods = this.computeAvailablePeriods(demoStart, demoEnd);

    // ── Overview tab ──────────────────────────────────────────────────────────
    this.metrics = { ...d.overviewMetrics } as any;
    this.deviceBreakdown = d.deviceBreakdown as any;
    this.topPages = d.topPages as any;
    this.topPagesTotal = d.topPages.length;
    this.geoData = d.geoData as any;
    this.geoDataPage = 1;
    this.trends = { ...d.overviewTrends };
    this.prevBarChartDataset = d.prevBarChartDataset ?? null;
    this.sessionStats = { ...d.sessionStats } as any;
    this.improvements = d.improvements as ImproveReport;
    this.improvementsError = null;
    const demoCounts = (d.barChartData?.datasets?.[0]?.data as number[]) || [];
    const demoEndDay = new Date();
    demoEndDay.setHours(0, 0, 0, 0);
    this.trendPeriod = 'daily';
    this.pageViewsTrend = demoCounts.map((pageViews, index) => {
      const date = new Date(demoEndDay);
      date.setDate(demoEndDay.getDate() - (demoCounts.length - 1 - index));
      const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      return { date: iso, pageViews };
    });
    this.initChartOptions();
    this.updateBarChart();
    this.doughnutChartData = d.doughnutChartData;
    this.funnelLabels = d.funnelData.labels;
    this.funnelSteps = d.funnelData.steps;
    this.realtimeEvents = d.realtimeEvents as any;

    // ── Acquisition tab ───────────────────────────────────────────────────────
    this.trafficSources = d.trafficSources as any;
    this.referrers = d.referrers as any;
    this.applySourceBreakdown();
    this.utmSources = d.utmSources as any;
    this.entryPages = d.entryPages as any;
    this.exitPages = d.exitPages as any;
    this.attribution = d.attribution as any;

    // ── Behaviour tab ─────────────────────────────────────────────────────────
    this.cohortRetention = d.cohortRetention as any;
    this.userPaths = d.userPaths as any;
    this.userPathsTotalSessions = d.userPathsTotalSessions;
    this.errorTracking = d.errorTracking as any;
    this.errorTrackingTotal = d.errorTracking.length;
    this.rageClicks = d.rageClicks as any;
    this.deadClicks = d.deadClicks as any;
    this.topClicks = d.topClicks as any;
    this.topClicksTotal = d.topClicks.length;
    this.customEvents = d.customEvents as any;
    this.customEventsTotal = d.customEvents.length;
    this.overviewCustomEvents = (d.customEvents as any[]).map((e: any) => ({ name: e.name, count: e.count || 0 }));
    this.formInteractions = d.formInteractions as any;
    this.formInteractionsTotal = d.formInteractions.length;
    this.tooltipInsights = d.tooltipInsights as any;
    this.tooltipInsightsTotal = d.tooltipInsights.length;

    // ── Technical tab ─────────────────────────────────────────────────────────
    this.webVitals = d.webVitals as any;
    this.browsers = d.browsers as any;
    this.operatingSystems = d.operatingSystems as any;
    this.pageVitals = d.pageVitals as any;

    // ── Plan features (enterprise shows everything) ────────────────────────────
    this.enabledFeatures = [
      'page_views', 'clicks', 'auto_clicks', 'scroll_depth', 'page_exit',
      'visibility', 'unique_visitors', 'sessions', 'performance', 'utm_attribution',
      'user_identity', 'custom_events', 'client_hints', 'form_tracking',
      'error_tracking', 'rage_clicks', 'dead_clicks', 'web_vitals',
      'resource_timing', 'heatmap_data', 'custom_dimensions'
    ];
    this.availableFeatures = [...this.enabledFeatures];

    // ── Mark all tabs as already loaded (no lazy API calls in demo) ───────────
    this.tabLoaded = { overview: true, acquisition: true, behaviour: true };

    // ── Clear all loading spinners ────────────────────────────────────────────
    Object.keys(this.loadingStates).forEach(k => (this.loadingStates as any)[k] = false);

    // ── Load world GeoJSON so the map renders in demo mode ────────────────────
    this.loadWorldGeoJson();

    this.cdr.markForCheck();
  }

  private loadUserPlan(): void {
    const user = this.authService.getUserData();
    console.log('🔍 Overview: Loading user data:', user);
    console.log('🔍 Overview: User role:', user?.role);
    console.log('🔍 Overview: User plan:', user?.plan);
    
    if (user && user.plan) {
      this.userPlan = user.plan;
      console.log('✅ Overview: User plan set to:', this.userPlan);
    } else {
      console.log('⚠️ Overview: No user plan found, defaulting to free');
      this.userPlan = 'free';
    }
    
    // Special handling for owner role
    if (user?.role === 'owner') {
      console.log('👑 Overview: Owner detected - granting enterprise access');
      this.userPlan = 'enterprise';
      this.isOwner = true;
    }
  }

  private loadAnalyticsPreferences(): void {
    // Get available features for the plan (module-level map, kept in sync with the SDK)
    
    this.availableFeatures = PLAN_FEATURES[this.userPlan] || PLAN_FEATURES['free'];
    
    // Load enabled preferences from localStorage
    const savedPreferences = localStorage.getItem('analytics_preferences');
    if (savedPreferences) {
      try {
        this.enabledFeatures = JSON.parse(savedPreferences).filter((feature: string) => 
          this.availableFeatures.includes(feature)
        );
      } catch (e) {
        console.warn('Failed to parse analytics preferences from localStorage');
        this.enabledFeatures = [...this.availableFeatures];
      }
    } else {
      // Default to all available features enabled
      this.enabledFeatures = [...this.availableFeatures];
    }
    
    console.log('📊 Overview: Loaded analytics preferences:', {
      plan: this.userPlan,
      available: this.availableFeatures.length,
      enabled: this.enabledFeatures.length,
      features: this.enabledFeatures
    });
  }

  private initChartOptions(): void {
    const documentStyle = getComputedStyle(document.documentElement);

    this.barChartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1e293b',
          titleFont: { size: 12 },
          bodyFont: { size: 13 },
          padding: 10,
          cornerRadius: 8,
          callbacks: {
            label: (ctx: any) => ` ${ctx.parsed.y.toLocaleString()} views`
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { precision: 0, color: '#94a3b8', font: { size: 11 }, maxTicksLimit: 5 },
          grid: { color: '#f1f5f9' },
          border: { display: false }
        },
        x: {
          ticks: { maxTicksLimit: 7, color: '#94a3b8', font: { size: 11 } },
          grid: { display: false },
          border: { display: false }
        }
      }
    };

    this.doughnutChartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      cutout: '65%'
    };

    // Initial empty data
    this.barChartData = {
      labels: [],
      datasets: [{
        label: 'This Period',
        data: [],
        borderColor: '#1d9bf0',
        backgroundColor: 'rgba(29, 155, 240, 0.14)',
        fill: true,
        tension: 0.35,
        pointRadius: 0,
        pointHoverRadius: 3,
        borderWidth: 2
      }]
    };

    this.doughnutChartData = {
      labels: ['Desktop', 'Mobile', 'Tablet'],
      datasets: [{
        data: [0, 0, 0],
        backgroundColor: ['#2a6df6', '#6f41ff', '#f59e0b'],
        hoverBackgroundColor: ['#1d5fd6', '#5a32d6', '#d97706'],
        borderWidth: 0
      }]
    };
  }

  /** React to shared topbar API key changes without tearing down date-range subscriptions. */
  private handleSharedApiKeyChange(): void {
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = null;
    }

    // Reset tab-loaded state so each tab reloads fresh data for the new key
    this.tabLoaded = { overview: false, acquisition: false, behaviour: false };
    this.activeTab = 'overview';
    const deepLinkTab = this.pendingDeepLinkTab;
    this.pendingDeepLinkTab = null;
    if (deepLinkTab && deepLinkTab !== 'overview' && this.selectedApiKey) {
      setTimeout(() => this.setActiveTab(deepLinkTab));
    }
    this.metricsSettled = false;
    this.loadErrors = {};

    if (this.selectedApiKey) {
      this.clearAllData();
      this.loadAnalyticsDataWithLoading();
    } else {
      this.clearAllData();
    }
    this.cdr.markForCheck();
  }

  private isCurrentLoad(generation: number): boolean {
    return this.loadGate.isCurrent(generation);
  }

  private beginOverviewReload(): number {
    const generation = this.loadGate.begin();
    this.metricsSettled = false;
    this.loadErrors = {};
    this.loadingStates.metrics = true;
    this.loadingStates.pageViews = true;
    this.loadingStates.devices = true;
    this.loadingStates.topPages = true;
    this.loadingStates.geography = true;
    this.loadingStates.sessionStats = true;
    this.topPages = [];
    this.topPagesTotal = 0;
    this.trends = { totalPageViews: null, uniqueVisitors: null, bounceRate: null, avgSessionDuration: null };
    this.cdr.markForCheck();
    return generation;
  }

  private loadAllData(): void {
    if (!this.selectedApiKey) return;
    const generation = this.beginOverviewReload();

    // Load metrics
    this.subscriptions.add(
      this.analyticsAPIService.getRealtimeMetrics(this.currentDateRange ?? undefined).subscribe({
        next: data => {
          if (!this.isCurrentLoad(generation)) return;
          if (data && Object.keys(data).length > 0) {
            this.metrics = data;
            // Fire once when the first real event is detected (activation milestone)
            const firstEventKey = 'pulzivo_first_event_tracked';
            if (!localStorage.getItem(firstEventKey) && (data.totalPageViews || 0) > 0) {
              localStorage.setItem(firstEventKey, '1');
              if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
                (window as any).PulzivoAnalytics('event', 'first_event_tracked', {
                  total_page_views: data.totalPageViews,
                });
              }
            }
          }
          delete this.loadErrors.metrics;
          this.metricsSettled = true;
          this.loadingStates.metrics = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (!this.isCurrentLoad(generation)) return;
          this.loadErrors.metrics = this.metricError('Couldn’t load metrics for this site.', err);
          this.metricsSettled = true;
          this.loadingStates.metrics = false;
          this.cdr.markForCheck();
        }
      })
    );

    this.subscriptions.add(
      this.analyticsDataService.getMetricsComparison(this.currentDateRange ?? undefined).subscribe({
        next: (data) => {
          if (!this.isCurrentLoad(generation)) return;
          if (data?.trends) {
            this.trends = {
              totalPageViews:     data.trends.totalPageViews     ?? null,
              uniqueVisitors:     data.trends.uniqueVisitors     ?? null,
              bounceRate:         data.trends.bounceRate         ?? null,
              avgSessionDuration: data.trends.avgSessionDuration ?? null,
            };
          }
          this.cdr.markForCheck();
        },
        error: () => {
          if (!this.isCurrentLoad(generation)) return;
          this.trends = { totalPageViews: null, uniqueVisitors: null, bounceRate: null, avgSessionDuration: null };
          this.cdr.markForCheck();
        }
      })
    );

    // Load page views trend
    this.loadingStates.pageViews = true;
    this.subscriptions.add(
      this.analyticsDataService.getPageViewsTrend(this.currentDateRange ?? undefined, this.trendPeriod).subscribe({
        next: data => {
          if (!this.isCurrentLoad(generation)) return;
          this.pageViewsTrend = Array.isArray(data) ? data : [];
          delete this.loadErrors.pageViews;
          this.updateBarChart();
          this.loadingStates.pageViews = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (!this.isCurrentLoad(generation)) return;
          this.pageViewsTrend = [];
          this.loadErrors.pageViews = this.metricError('Couldn’t load the page view chart.', err);
          this.loadingStates.pageViews = false;
          this.cdr.markForCheck();
        }
      })
    );

    // Load device breakdown
    this.loadingStates.devices = true;
    this.subscriptions.add(
      this.analyticsDataService.getDeviceBreakdown(this.currentDateRange || undefined, this.selectedApiKey).subscribe({
        next: data => {
          if (!this.isCurrentLoad(generation)) return;
          this.deviceBreakdown = data;
          delete this.loadErrors.devices;
          this.updateDoughnutChart();
          this.loadingStates.devices = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (!this.isCurrentLoad(generation)) return;
          this.loadErrors.devices = this.metricError('Couldn’t load the device breakdown.', err);
          this.loadingStates.devices = false;
          this.cdr.markForCheck();
        }
      })
    );

    this.loadingStates.topPages = true;
    this.subscriptions.add(
      this.analyticsDataService.getTopPages(this.currentDateRange ?? undefined, 1, this.topPagesRows).subscribe({
        next: (res) => {
          if (!this.isCurrentLoad(generation)) return;
          this.topPages = res.pages;
          this.topPagesTotal = res.total;
          this.topPagesPage = 1;
          delete this.loadErrors.topPages;
          this.loadingStates.topPages = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (!this.isCurrentLoad(generation)) return;
          this.topPages = [];
          this.topPagesTotal = 0;
          this.loadErrors.topPages = this.metricError('Couldn’t load top pages.', err);
          this.loadingStates.topPages = false;
          this.cdr.markForCheck();
        }
      })
    );

    this.loadImprovements();
    if (this.hasFeature('custom_events')) this.loadOverviewCustomEvents();

    // Load geo data
    if (this.hasFeature('sessions')) {
      this.loadingStates.geography = true;
      this.loadingStates.sessionStats = true;
      this.loadSessionStatsWithDelay();
    }
    this.subscriptions.add(
      this.analyticsDataService.getGeographicData(this.currentDateRange || undefined, this.selectedApiKey).subscribe({
        next: data => {
          if (!this.isCurrentLoad(generation)) return;
          this.geoData = Array.isArray(data) ? data : [];
          delete this.loadErrors.geography;
          this.buildMapOptions();
          this.loadingStates.geography = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (!this.isCurrentLoad(generation)) return;
          this.geoData = [];
          this.loadErrors.geography = this.metricError('Couldn’t load country data.', err);
          this.loadingStates.geography = false;
          this.cdr.markForCheck();
        }
      })
    );

    // Load funnel
    this.subscriptions.add(
      this.analyticsDataService.getConversionFunnel(this.currentDateRange || undefined, this.selectedApiKey).subscribe(data => {
        if (!this.isCurrentLoad(generation)) return;
        this.funnelLabels = data.labels || [];
        this.funnelSteps = data.steps?.map((s: any) => s.conversion) || [];
        this.cdr.markForCheck();
      })
    );

    // Reload already-visited lazy tabs so date-range changes stay in sync
    if (this.tabLoaded['behaviour']) {
      this.loadingStates.sessionStats = true;
      this.cdr.markForCheck();
      this.loadSessionStatsWithDelay();
      this.loadClicksWithDelay();
      this.loadCohortRetentionWithDelay();
      this.loadUserPathsWithDelay();
      if (this.hasFeature('custom_events')) this.loadCustomEventsWithDelay();
      if (this.hasFeature('form_tracking')) this.loadFormInteractionsWithDelay();
      if (this.hasFeature('custom_dimensions')) this.loadTooltipInsightsWithDelay();
      if (this.hasFeature('error_tracking')) this.loadErrorTrackingWithDelay();
      if (this.hasFeature('rage_clicks') || this.hasFeature('dead_clicks')) this.loadRageDeadClicksWithDelay();
    }
    if (this.hasFeature('utm_attribution')) {
      this.loadingStates.trafficSources = true;
      this.loadTrafficSourcesWithDelay();
    }
    if (this.tabLoaded['acquisition']) {
      if (this.hasFeature('utm_attribution')) {
        this.loadAttributionWithDelay();
      }
      if (this.hasFeature('page_exit')) this.loadEntryExitPagesWithDelay();
      this.loadInsights();
    }
    if (this.tabLoaded['behaviour']) {
      if (this.hasFeature('web_vitals')) {
        this.loadWebVitalsWithDelay();
        this.loadPageVitalsWithDelay();
      }
      if (this.hasFeature('client_hints')) this.loadBrowsersWithDelay();
    }

    // Start periodic refresh
    this.startRealtimeUpdates();
  }

  private startRealtimeUpdates(): void {
    if (this.demoService.isDemoMode()) return;
    if (this.updateInterval) clearInterval(this.updateInterval);
    this.updateInterval = setInterval(() => {
      if (this.selectedApiKey) {
        this.subscriptions.add(
          this.analyticsAPIService.getRealtimeMetrics(this.currentDateRange ?? undefined).subscribe({
            next: data => {
              if (data && Object.keys(data).length > 0) { this.metrics = data; this.cdr.markForCheck(); }
            },
            error: () => { /* keep the last successful metrics on a background refresh */ }
          })
        );
      }
    }, 30000);
  }

  manualRefresh(): void {
    if (this.demoService.isDemoMode() || this.isRefreshing || !this.selectedApiKey) return;
    
    this.isRefreshing = true;
    clearAnalyticsCache(); // manual refresh always hits the API
    this.showComparison = false;  // reset compare on refresh
    this.prevBarChartDataset = null;
    this.loadErrors = {};
    this.metricsSettled = false;
    this.cdr.markForCheck();

    this.loadAnalyticsDataWithLoading();
    if (this.tabLoaded['acquisition']) this.loadAcquisitionTab();
    if (this.tabLoaded['behaviour']) this.loadBehaviourTab();
    if (this.tabLoaded['behaviour']) this.loadTechnicalTab();

    // Reset the auto-refresh timer (restart the 30s countdown)
    this.startRealtimeUpdates();

    // Stop the loading spinner after a brief delay
    setTimeout(() => {
      this.isRefreshing = false;
      this.cdr.markForCheck();
    }, 1000);
  }

  private startRealtimeEvents(): void {
    if (!this.isLiveEventsActive) return;
    
    this.liveEventsSubscription = this.analyticsDataService.getRealtimeEvents().subscribe({
      next: (event) => {
        // Add new event to the beginning of the array
        this.realtimeEvents.unshift(event);
        // Keep only the latest 15 events
        if (this.realtimeEvents.length > 15) {
          this.realtimeEvents = this.realtimeEvents.slice(0, 15);
        }
        this.cdr.markForCheck();
        console.log('[Dashboard] Live event received:', event);
      },
      error: (error) => {
        console.error('[Dashboard] SSE error:', error);
      }
    });
    
    this.subscriptions.add(this.liveEventsSubscription);
  }

  toggleLiveEvents(): void {
    this.isLiveEventsActive = !this.isLiveEventsActive;
    
    if (this.isLiveEventsActive) {
      this.startRealtimeEvents();
    } else {
      this.stopLiveEvents();
    }
    
    this.cdr.markForCheck();
  }

  private stopLiveEvents(): void {
    if (this.liveEventsSubscription) {
      this.liveEventsSubscription.unsubscribe();
      this.liveEventsSubscription = undefined;
    }
  }

  toggleLiveEventsVisibility(): void {
    this.showLiveEvents = !this.showLiveEvents;
    this.cdr.markForCheck();
  }

  clearLiveEvents(): void {
    this.realtimeEvents = [];
    this.cdr.markForCheck();
  }

  private clearAllData(): void {
    this.metrics = {
      liveVisitors: 0, totalPageViews: 0, conversionRate: 0,
      bounceRate: 0, avgSessionDuration: 0, newVsReturning: { new: 0, returning: 0 }
    };
    this.deviceBreakdown = { desktop: 0, mobile: 0, tablet: 0, desktopPercentage: 0, mobilePercentage: 0, tabletPercentage: 0 };
    this.topPages = [];
    this.geoData = [];
    this.geoDataPage = 1;
    this.funnelLabels = [];
    this.funnelSteps = [];
    this.realtimeEvents = [];
    this.trafficSources = [];
    this.referrers = [];
    this.applySourceBreakdown();
    this.utmSources = [];
    this.browsers = [];
    this.operatingSystems = [];
    this.webVitals = {
      LCP: { avg: null, p75: null, count: 0, rating: 'no-data' },
      FID: { avg: null, p75: null, count: 0, rating: 'no-data' },
      INP: { avg: null, p75: null, count: 0, rating: 'no-data' },
      CLS: { avg: null, p75: null, count: 0, rating: 'no-data' }
    };
    this.topClicks = [];
    this.customEvents = [];
    this.tooltipInsights = [];
    this.tooltipInsightsTotal = 0;
    this.formInteractions = [];
    this.sessionStats = { totalSessions: 0, avgPagesPerSession: 0, avgSessionDuration: 0, topEntryPages: [], topExitPages: [] };
    this.attribution = { totalSessions: 0, firstTouch: [], lastTouch: [], linear: [] };
    this.cohortRetention = [];
    this.userPaths = [];
    this.userPathsTotalSessions = 0;
    this.errorTracking = [];
    this.errorTrackingTotal = 0;
    this.rageClicks = [];
    this.deadClicks = [];
    this.pageVitals = [];
    this.updateBarChart();
    this.updateDoughnutChart();
  }

  // Tab management methods
  setActiveTab(tabId: string): void {
    tabId = DashboardOverview.normalizeTabId(tabId);
    this.activeTab = tabId;
    this.cdr.markForCheck();

    // In demo mode all tabs are pre-loaded — no API calls needed
    if (this.demoService.isDemoMode()) return;

    // Lazy-load tab data only on first visit
    if (!this.tabLoaded[tabId] && this.selectedApiKey) {
      this.tabLoaded[tabId] = true;
      switch (tabId) {
        case 'overview':
          // Already loaded on init — nothing to do
          break;
        case 'acquisition':
          this.loadAcquisitionTab();
          break;
        case 'behaviour':
          this.loadBehaviourTab();
          this.loadTechnicalTab();
          break;
      }
    }
  }

  private loadAcquisitionTab(): void {
    if (this.hasFeature('utm_attribution')) {
      this.loadingStates.trafficSources = true;
      this.loadingStates.attribution = true;
      this.cdr.markForCheck();
      this.loadTrafficSourcesWithDelay();
      this.loadAttributionWithDelay();
    }
    if (this.hasFeature('page_exit')) {
      this.loadingStates.entryExit = true;
      this.cdr.markForCheck();
      this.loadEntryExitPagesWithDelay();
    }
    this.loadInsights();
  }

  /** "Improve your site" card on Overview (all plans; one cached API call). */
  private loadImprovements(): Promise<void> {
    this.loadingStates.improvements = true;
    this.improvementsError = null;
    return new Promise(resolve => {
      const generation = this.loadGate.current();
      this.analyticsAPIService.getImprovements(this.currentDateRange ?? undefined).subscribe({
        next: (data) => {
          if (!this.isCurrentLoad(generation)) { resolve(); return; }
          this.improvements = data;
          this.loadingStates.improvements = false;
          this.cdr.markForCheck();
          resolve();
        },
        error: () => {
          if (!this.isCurrentLoad(generation)) { resolve(); return; }
          this.improvements = null;
          this.improvementsError = 'Couldn’t load suggestions right now. Try refreshing in a minute.';
          this.loadingStates.improvements = false;
          this.cdr.markForCheck();
          resolve();
        },
      });
    });
  }

  /** Outbound/downloads/404/search/goals/revenue/language/screen card (all plans). */
  private loadInsights(): void {
    this.loadingStates.insights = true;
    this.cdr.markForCheck();
    this.analyticsAPIService.getInsights(this.currentDateRange ?? undefined).subscribe(data => {
      this.insights = data;
      this.loadingStates.insights = false;
      this.cdr.markForCheck();
    });
  }

  get vitalCards(): VitalCard[] { return buildVitalCards(this.webVitals as any); }
  hasVitals(cards: VitalCard[]): boolean { return hasAnyVitals(cards); }

  /** INP replaced FID as a Core Web Vital; show FID only for sites with old data. */
  get responsivenessVital(): { name: string; desc: string; threshold: string; metric: WebVitalMetric } {
    const inp = this.webVitals.INP;
    if (inp && (inp.count > 0 || !this.webVitals.FID?.count)) {
      return { name: 'INP', desc: 'Interaction to Next Paint', threshold: '< 200ms is good', metric: inp };
    }
    return { name: 'FID', desc: 'First Input Delay (legacy)', threshold: '< 100ms is good', metric: this.webVitals.FID };
  }

  private loadBehaviourTab(): void {
    this.loadingStates.clicks = true;
    this.loadingStates.cohortRetention = true;
    this.loadingStates.userPaths = true;
    this.loadingStates.sessionStats = true;
    this.cdr.markForCheck();
    this.loadClicksWithDelay();
    this.loadCohortRetentionWithDelay();
    this.loadUserPathsWithDelay();
    this.loadSessionStatsWithDelay();

    if (this.hasFeature('error_tracking')) {
      this.loadingStates.errorTracking = true;
      this.cdr.markForCheck();
      this.loadErrorTrackingWithDelay();
    }
    if (this.hasFeature('rage_clicks') || this.hasFeature('dead_clicks')) {
      this.loadingStates.rageDeadClicks = true;
      this.cdr.markForCheck();
      this.loadRageDeadClicksWithDelay();
    }

    if (this.hasFeature('custom_events')) {
      this.loadingStates.customEvents = true;
      this.cdr.markForCheck();
      this.loadCustomEventsWithDelay();
    }
    if (this.hasFeature('form_tracking')) {
      this.loadingStates.formInteractions = true;
      this.cdr.markForCheck();
      this.loadFormInteractionsWithDelay();
    }
    if (this.hasFeature('custom_dimensions')) {
      this.loadingStates.tooltipInsights = true;
      this.cdr.markForCheck();
      this.loadTooltipInsightsWithDelay();
    }
  }

  private loadTechnicalTab(): void {
    if (this.hasFeature('web_vitals')) {
      this.loadingStates.webVitals = true;
      this.loadingStates.pageVitals = true;
      this.cdr.markForCheck();
      this.loadWebVitalsWithDelay();
      this.loadPageVitalsWithDelay();
    }
    if (this.hasFeature('client_hints')) {
      this.loadingStates.browsers = true;
      this.cdr.markForCheck();
      this.loadBrowsersWithDelay();
    }
  }

  // Loading management
  private async loadAnalyticsDataWithLoading(): Promise<void> {
    // Only load Overview tab data on init — other tabs load lazily on first visit
    this.beginOverviewReload();
    this.loadingStates.metrics = true;
    this.loadingStates.pageViews = true;
    this.loadingStates.devices = true;
    this.loadingStates.topPages = true;
    this.cdr.markForCheck();

    const promises: Promise<void>[] = [
      this.loadMetricsWithDelay(),
      this.loadMetricsComparisonWithDelay(),
      this.loadPageViewsWithDelay(),
      this.loadDevicesWithDelay(),
      this.loadTopPagesWithDelay(),
      this.loadImprovements(),
    ];
    if (this.hasFeature('custom_events')) promises.push(this.loadOverviewCustomEvents());

    if (this.hasFeature('utm_attribution')) {
      this.loadingStates.trafficSources = true;
      promises.push(this.loadTrafficSourcesWithDelay());
    }

    if (this.hasFeature('sessions')) {
      this.loadingStates.geography = true;
      this.loadingStates.sessionStats = true;
      promises.push(this.loadGeographyWithDelay(), this.loadSessionStatsWithDelay());
    }

    this.cdr.markForCheck();
    this.tabLoaded['overview'] = true;

    try {
      await Promise.all(promises);
    } catch (error) {
      console.error('Error loading analytics data:', error);
    }
  }

  private async loadMetricsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getMetrics(this.currentDateRange ?? undefined).subscribe({
          next: (data: AnalyticsMetrics) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.metrics = data;
            delete this.loadErrors.metrics;
            this.metricsSettled = true;
            this.loadingStates.metrics = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.loadErrors.metrics = this.metricError('Couldn’t load metrics for this site.', err);
            this.metricsSettled = true;
            this.loadingStates.metrics = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 800 + Math.random() * 1000); // 800-1800ms delay
    });
  }

  private async loadMetricsComparisonWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getMetricsComparison(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            if (data?.trends) {
              this.trends = {
                totalPageViews:     data.trends.totalPageViews     ?? null,
                uniqueVisitors:     data.trends.uniqueVisitors     ?? null,
                bounceRate:         data.trends.bounceRate         ?? null,
                avgSessionDuration: data.trends.avgSessionDuration ?? null,
              };
              // Store prev-period chart dataset if backend provides it
              if ((data as any).prevPageViews) {
                this.prevBarChartDataset = {
                  label: 'Prev. Period',
                  data: (data as any).prevPageViews,
                  borderColor: '#94a3b8',
                  backgroundColor: 'transparent',
                  fill: false,
                  tension: 0.35,
                  pointRadius: 0,
                  borderWidth: 1.5,
                  borderDash: [4, 4]
                };
              }
            }
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.trends = { totalPageViews: null, uniqueVisitors: null, bounceRate: null, avgSessionDuration: null };
            resolve();
          }
        });
      }, 700 + Math.random() * 400);
    });
  }

  private async loadPageViewsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getPageViewsTrend(this.currentDateRange ?? undefined, this.trendPeriod).subscribe({
          next: (data: PageViewsTrendData[]) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.pageViewsTrend = data;
            delete this.loadErrors.pageViews;
            this.updateBarChart();
            this.loadingStates.pageViews = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.pageViewsTrend = [];
            this.loadErrors.pageViews = this.metricError('Couldn’t load the page view chart.', err);
            this.loadingStates.pageViews = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 600 + Math.random() * 800);
    });
  }

  private async loadDevicesWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getDeviceBreakdown(this.currentDateRange ?? undefined).subscribe({
          next: (data: DeviceBreakdown) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.deviceBreakdown = data;
            delete this.loadErrors.devices;
            this.updateDoughnutChart();
            this.loadingStates.devices = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.loadErrors.devices = this.metricError('Couldn’t load the device breakdown.', err);
            this.loadingStates.devices = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 700 + Math.random() * 900);
    });
  }

  private async loadGeographyWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getGeographicData(this.currentDateRange ?? undefined).subscribe({
          next: (data: GeographicData[]) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.geoData = data;
            this.geoDataPage = 1;
            delete this.loadErrors.geography;
            this.buildMapOptions();
            this.loadingStates.geography = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.geoData = [];
            this.loadErrors.geography = this.metricError('Couldn’t load country data.', err);
            this.loadingStates.geography = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 500 + Math.random() * 700);
    });
  }

  private async loadTopPagesWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getTopPages(this.currentDateRange ?? undefined, 1, this.topPagesRows).subscribe({
          next: (res) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.topPages = res.pages;
            this.topPagesTotal = res.total;
            this.topPagesPage = 1;
            delete this.loadErrors.topPages;
            this.loadingStates.topPages = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.topPages = [];
            this.loadErrors.topPages = this.metricError('Couldn’t load top pages.', err);
            this.loadingStates.topPages = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 400 + Math.random() * 600);
    });
  }

  private async loadSessionStatsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        const generation = this.loadGate.current();
        this.analyticsDataService.getSessionStats(this.currentDateRange ?? undefined).subscribe({
          next: (data: SessionStats) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.sessionStats = data;
            delete this.loadErrors.sessions;
            this.loadingStates.sessionStats = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (err) => {
            if (!this.isCurrentLoad(generation)) { resolve(); return; }
            this.loadErrors.sessions = this.metricError('Couldn’t load sessions.', err);
            this.loadingStates.sessionStats = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 600 + Math.random() * 800);
    });
  }

  private async loadEntryExitPagesWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        // Load real entry and exit pages from API
        Promise.all([
          this.analyticsAPIService.getEntryPages(this.currentDateRange ?? undefined, 5).toPromise(),
          this.analyticsAPIService.getExitPages(this.currentDateRange ?? undefined, 5).toPromise()
        ]).then(([entryData, exitData]) => {
          this.entryPages = entryData?.pages || [];
          this.exitPages = exitData?.pages || [];
          this.loadingStates.entryExit = false;
          this.cdr.markForCheck();
          resolve();
        }).catch(() => {
          // Fallback to empty arrays on error
          this.entryPages = [];
          this.exitPages = [];
          this.loadingStates.entryExit = false;
          this.cdr.markForCheck();
          resolve();
        });
      }, 500 + Math.random() * 700);
    });
  }

  private async loadAttributionWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getAttributionModel(this.currentDateRange ?? undefined).subscribe({
          next: (data: AttributionModel) => {
            this.attribution = data;
            this.loadingStates.attribution = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.attribution = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 500 + Math.random() * 700);
    });
  }

  private async loadCohortRetentionWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getCohortRetention(this.currentDateRange ?? undefined).subscribe({
          next: (data: CohortRow[]) => {
            this.cohortRetention = data;
            this.loadingStates.cohortRetention = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.cohortRetention = [];
            this.loadingStates.cohortRetention = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 700 + Math.random() * 900);
    });
  }

  private async loadUserPathsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getUserPaths(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.userPaths = data.paths;
            this.userPathsTotalSessions = data.totalSessions;
            this.loadingStates.userPaths = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.userPaths = [];
            this.userPathsTotalSessions = 0;
            this.loadingStates.userPaths = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 600 + Math.random() * 800);
    });
  }

  private async loadErrorTrackingWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getErrorTracking(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.errorTracking = data.errors;
            this.errorTrackingTotal = data.total;
            this.loadingStates.errorTracking = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.errorTracking = [];
            this.errorTrackingTotal = 0;
            this.loadingStates.errorTracking = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 800 + Math.random() * 700);
    });
  }

  private async loadRageDeadClicksWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getRageDeadClicks(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.rageClicks = data.rageClicks;
            this.deadClicks = data.deadClicks;
            this.loadingStates.rageDeadClicks = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.rageClicks = [];
            this.deadClicks = [];
            this.loadingStates.rageDeadClicks = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 700 + Math.random() * 600);
    });
  }

  private async loadPageVitalsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getPageVitals(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.pageVitals = data.pages;
            this.loadingStates.pageVitals = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.pageVitals = [];
            this.loadingStates.pageVitals = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 900 + Math.random() * 800);
    });
  }

  onTopPageChange(event: any): void {
    const page = Math.floor(event.first / event.rows) + 1;
    const rows = event.rows;
    this.topPagesPage = page;
    this.topPagesRows = rows;
    this.loadingStates.topPages = true;
    this.cdr.markForCheck();
    const generation = this.loadGate.current();
    this.analyticsDataService.getTopPages(this.currentDateRange ?? undefined, page, rows).subscribe({
      next: (res) => {
        if (!this.isCurrentLoad(generation)) return;
        this.topPages = res.pages;
        this.topPagesTotal = res.total ?? this.topPagesTotal;
        this.loadingStates.topPages = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        if (!this.isCurrentLoad(generation)) return;
        this.loadErrors.topPages = this.metricError('Couldn’t load top pages.', err);
        this.loadingStates.topPages = false;
        this.cdr.markForCheck();
      }
    });
  }

  min(a: number, b: number): number {
    return Math.min(a, b);
  }

  // ── Breakdown card rows (memoised so OnPush inputs keep a stable reference) ──
  private rowCache = new Map<string, { deps: unknown[]; rows: BreakdownRow[] }>();
  private memoRows(key: string, deps: unknown[], build: () => BreakdownRow[]): BreakdownRow[] {
    const hit = this.rowCache.get(key);
    if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.rows;
    const rows = build();
    this.rowCache.set(key, { deps, rows });
    return rows;
  }

  /** Bare domain of the selected site (from the key's allowed domains, or a domain-like site name). */
  get selectedSiteDomain(): string | null {
    const key = this.availableApiKeys.find(k => k.apiKey === this.selectedApiKey);
    const raw = (key?.allowedDomains?.find(d => !!d && !d.includes('*')) || key?.name || '').trim().toLowerCase();
    const host = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host) ? host : null;
  }

  private externalHostUrl(host?: string): string | undefined {
    const h = this.faviconDomain(host);
    return h ? `https://${h}` : undefined;
  }

  /** Hostname safe to use as a favicon domain. Empty for Direct / Email. */
  private faviconDomain(host?: string): string | undefined {
    const h = (host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : undefined;
  }

  get topPageRows(): BreakdownRow[] {
    const domain = this.selectedSiteDomain;
    const start = (this.topPagesPage - 1) * this.topPagesRows;
    return this.memoRows('pages', [this.topPages, domain, this.topPagesPage, this.topPagesRows], () => this.topPages.map((page, index) => {
      const extra = [
        `${(page.percentage ?? 0).toFixed(1)}% of views`,
        page.avgTimeOnPage != null ? `avg time ${this.formatDuration(page.avgTimeOnPage)}` : '',
        page.avgScrollDepth != null ? `scroll ${Math.round(page.avgScrollDepth)}%` : '',
      ].filter(Boolean).join(' · ');
      return {
        key: page.path,
        label: (typeof page.title === 'string' && page.title.trim()) || page.path,
        secondary: typeof page.title === 'string' && page.title.trim() ? page.path : undefined,
        href: domain && page.path?.startsWith('/') ? `https://${domain}${page.path}` : undefined,
        value: page.views || 0,
        share: page.percentage,
        rank: start + index + 1,
        tooltip: `${page.title ? page.title + '\n' : ''}${page.path}\n${extra}`,
      };
    }));
  }

  get sourceBreakdownRows(): BreakdownRow[] {
    return this.memoRows('sources', [this.sourceRows], () => this.sourceRows.map(src => {
      const channel = this.channelLabel(src.channel);
      return {
        key: `${src.name}|${src.host}`,
        label: src.name,
        secondary: src.host || undefined,
        secondaryHref: src.host ? this.externalHostUrl(src.host) : undefined,
        iconDomain: this.faviconDomain(src.host),
        value: src.visits || 0,
        share: src.percentage,
        color: src.color,
        tooltip: [channel && channel !== src.name ? `${channel}: ${this.channelHint(src.channel)}` : '', `${(src.percentage ?? 0).toFixed(0)}% of visits`]
          .filter(Boolean).join('\n'),
      };
    }));
  }

  get geoRows(): BreakdownRow[] {
    const paged = this.pagedGeoData;
    return this.memoRows('geo', [this.geoData, this.geoDataPage, this.geoDataRows], () => paged.map(geo => ({
      key: geo.country,
      label: geo.country,
      flag: (geo as any).flag || this.getFlagEmoji(geo.country),
      value: geo.visitors || 0,
      share: geo.percentage,
      tooltip: `${(geo.percentage ?? 0).toFixed(1)}% of views`,
    })));
  }

  get pagedGeoData(): GeographicData[] {
    const start = (this.geoDataPage - 1) * this.geoDataRows;
    return this.geoData.slice(start, start + this.geoDataRows);
  }

  onGeoPageChange(page: number): void {
    const maxPage = Math.max(1, Math.ceil(this.geoData.length / this.geoDataRows));
    this.geoDataPage = Math.min(Math.max(1, page), maxPage);
    this.cdr.markForCheck();
  }

  private async loadConversionWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getConversionFunnel().subscribe({
          next: (data: ConversionFunnel) => {
            this.funnelLabels = data.labels || [];
            this.funnelSteps = data.values || [];
            this.loadingStates.conversion = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.conversion = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 900 + Math.random() * 1100);
    });
  }

  private async loadTrafficSourcesWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getTrafficSources(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.trafficSources = data.sources || [];
            this.referrers = data.referrers || [];
            this.applySourceBreakdown();
            this.utmSources = (data.utmSources || []).filter((utm: any) =>
              !!utm?.source && !!utm?.medium && !!utm?.campaign
            );
            this.loadingStates.trafficSources = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.trafficSources = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 600 + Math.random() * 800);
    });
  }

  private async loadBrowsersWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getBrowserBreakdown(this.currentDateRange ?? undefined).subscribe({
          next: (data) => {
            this.browsers = data.browsers || [];
            this.operatingSystems = data.operatingSystems || [];
            this.loadingStates.browsers = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.browsers = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 700 + Math.random() * 900);
    });
  }

  private async loadWebVitalsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsDataService.getWebVitals(this.currentDateRange ?? undefined).subscribe({
          next: (data: WebVitals) => {
            this.webVitals = data;
            this.loadingStates.webVitals = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.webVitals = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 1000 + Math.random() * 1000);
    });
  }

  private async loadClicksWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsAPIService.getClicksBreakdown(this.currentDateRange ?? undefined, 1, this.topClicksRows).subscribe({
          next: (res) => {
            this.topClicks = res.clicks.map((d: any) => ({
              label: d.label ? `${d.element || 'ELEMENT'}["${d.label}"]` : (d.element || 'unknown'),
              clickType: 'click',
              count: d.count || 0,
              page: d.page || ''
            }));
            this.topClicksTotal = res.total;
            this.topClicksPage = 1;
            this.loadingStates.clicks = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.clicks = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 800 + Math.random() * 700);
    });
  }

  onTopClicksChange(event: any): void {
    if (!this.hasFeature('clicks')) return;
    const page = Math.floor(event.first / event.rows) + 1;
    this.topClicksPage = page;
    this.topClicksRows = event.rows;
    this.loadingStates.clicks = true;
    this.cdr.markForCheck();
    this.analyticsAPIService.getClicksBreakdown(this.currentDateRange ?? undefined, page, event.rows).subscribe({
      next: (res) => {
        this.topClicks = res.clicks.map((d: any) => ({
          label: d.label ? `${d.element || 'ELEMENT'}["${d.label}"]` : (d.element || 'unknown'),
          clickType: 'click',
          count: d.count || 0,
          page: d.page || ''
        }));
        this.loadingStates.clicks = false;
        this.cdr.markForCheck();
      },
      error: () => { this.loadingStates.clicks = false; this.cdr.markForCheck(); }
    });
  }

  private async loadCustomEventsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.analyticsAPIService.getCustomEventsBreakdown(this.currentDateRange ?? undefined, 1, this.customEventsRows).subscribe({
          next: (res) => {
            this.customEvents = res.customEvents.map((d: any) => ({
              name: d.name || d.event_name || 'unknown',
              count: d.count || 0,
              lastSeen: d.last_seen || d.lastSeen
            }));
            this.customEventsTotal = res.total;
            this.customEventsPage = 1;
            this.loadingStates.customEvents = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.loadingStates.customEvents = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 900 + Math.random() * 800);
    });
  }

  onCustomEventsChange(event: any): void {
    if (!this.hasFeature('custom_events')) return;
    const page = Math.floor(event.first / event.rows) + 1;
    this.customEventsPage = page;
    this.customEventsRows = event.rows;
    this.loadingStates.customEvents = true;
    this.cdr.markForCheck();
    this.analyticsAPIService.getCustomEventsBreakdown(this.currentDateRange ?? undefined, page, event.rows).subscribe({
      next: (res) => {
        this.customEvents = res.customEvents.map((d: any) => ({
          name: d.name || d.event_name || 'unknown',
          count: d.count || 0,
          lastSeen: d.last_seen || d.lastSeen
        }));
        this.loadingStates.customEvents = false;
        this.cdr.markForCheck();
      },
      error: () => { this.loadingStates.customEvents = false; this.cdr.markForCheck(); }
    });
  }

  private async loadFormInteractionsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.loadingStates.formInteractions = true;
        
        // Use real API call instead of mock data
        this.analyticsAPIService.getFormInteractions(
          this.currentDateRange || undefined,
          this.formInteractionsPage,
          this.formInteractionsRows
        ).subscribe({
          next: (response) => {
            this.formInteractions = response.forms || [];
            this.formInteractionsTotal = response.total || 0;
            this.loadingStates.formInteractions = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: (error) => {
            console.error('Error loading form interactions:', error);
            this.formInteractions = [];
            this.formInteractionsTotal = 0;
            this.loadingStates.formInteractions = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 850 + Math.random() * 750);
    });
  }

  private async loadTooltipInsightsWithDelay(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(() => {
        this.loadingStates.tooltipInsights = true;
        this.analyticsAPIService.getTooltipInsights(
          this.currentDateRange || undefined,
          this.tooltipInsightsPage,
          this.tooltipInsightsRows
        ).subscribe({
          next: (response) => {
            this.tooltipInsights = response.tooltips || [];
            this.tooltipInsightsTotal = response.total || 0;
            this.loadingStates.tooltipInsights = false;
            this.cdr.markForCheck();
            resolve();
          },
          error: () => {
            this.tooltipInsights = [];
            this.tooltipInsightsTotal = 0;
            this.loadingStates.tooltipInsights = false;
            this.cdr.markForCheck();
            resolve();
          }
        });
      }, 900 + Math.random() * 500);
    });
  }

  onTooltipInsightsChange(event: any): void {
    if (!this.hasFeature('custom_dimensions')) return;
    const page = Math.floor(event.first / event.rows) + 1;
    this.tooltipInsightsPage = page;
    this.tooltipInsightsRows = event.rows;
    this.loadingStates.tooltipInsights = true;
    this.cdr.markForCheck();

    this.analyticsAPIService.getTooltipInsights(
      this.currentDateRange || undefined,
      page,
      event.rows
    ).subscribe({
      next: (response) => {
        this.tooltipInsights = response.tooltips || [];
        this.tooltipInsightsTotal = response.total || 0;
        this.loadingStates.tooltipInsights = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.tooltipInsights = [];
        this.tooltipInsightsTotal = 0;
        this.loadingStates.tooltipInsights = false;
        this.cdr.markForCheck();
      }
    });
  }

  onFormInteractionsChange(event: any): void {
    if (!this.hasFeature('form_tracking')) return;
    const page = Math.floor(event.first / event.rows) + 1;
    this.formInteractionsPage = page;
    this.formInteractionsRows = event.rows;
    this.loadingStates.formInteractions = true;
    this.cdr.markForCheck();
    
    // Call API with new pagination parameters
    this.analyticsAPIService.getFormInteractions(
      this.currentDateRange || undefined,
      page,
      event.rows
    ).subscribe({
      next: (response) => {
        this.formInteractions = response.forms || [];
        this.formInteractionsTotal = response.total || 0;
        this.loadingStates.formInteractions = false;
        this.cdr.markForCheck();
      },
      error: (error) => {
        console.error('Error loading form interactions:', error);
        this.loadingStates.formInteractions = false;
        this.cdr.markForCheck();
      }
    });
  }

  private async loadFeaturesDataWithDelay(): Promise<void> {
    this.loadingStates.features = true;
    this.cdr.markForCheck();
    
    return new Promise(resolve => {
      setTimeout(() => {
        // Simulate loading features data
        this.loadingStates.features = false;
        this.cdr.markForCheck();
        resolve();
      }, 1200 + Math.random() * 800);
    });
  }

  private async loadLiveEventsWithDelay(): Promise<void> {
    this.loadingStates.liveEvents = true;
    this.cdr.markForCheck();
    
    return new Promise(resolve => {
      setTimeout(() => {
        this.loadingStates.liveEvents = false;
        this.cdr.markForCheck();
        resolve();
      }, 600 + Math.random() * 400);
    });
  }

  private updateBarChart(): void {
    const labels = this.pageViewsTrend.map(item => {
      const raw = item.date;
      if (this.trendPeriod === 'hourly') {
        const d = new Date(raw + ':00');
        return d.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true });
      }
      if (this.trendPeriod === 'weekly') {
        const parts = raw.split('-W');
        return parts.length === 2 ? `W${parts[1]}` : raw;
      }
      if (this.trendPeriod === 'monthly') {
        const [y, m] = raw.split('-');
        const d = new Date(Number(y), Number(m) - 1, 1);
        return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      }
      const date = new Date(raw + 'T00:00:00');
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    });

    const currentDataset = {
      ...this.barChartData.datasets?.[0],
      label: 'This Period',
      data: this.pageViewsTrend.map(item => item.pageViews)
    };

    const datasets = this.showComparison && this.prevBarChartDataset
      ? [currentDataset, this.prevBarChartDataset]
      : [currentDataset];

    this.barChartData = { ...this.barChartData, labels, datasets };
  }

  /** Toggle the "vs previous period" comparison overlay on/off */
  toggleComparison(): void {
    this.showComparison = !this.showComparison;
    this.updateBarChart();
    this.cdr.markForCheck();
  }

  private updateDoughnutChart(): void {
    this.doughnutChartData = {
      ...this.doughnutChartData,
      datasets: [{
        ...this.doughnutChartData.datasets[0],
        data: [
          this.deviceBreakdown.desktopPercentage || 0,
          this.deviceBreakdown.mobilePercentage || 0,
          this.deviceBreakdown.tabletPercentage || 0
        ]
      }]
    };
  }

  // Helpers
  formatNumber(num: number): string {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toString();
  }

  formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  getTimeAgo(timestamp: Date | string): string {
    const now = new Date();
    const date = typeof timestamp === 'string' ? new Date(timestamp) : timestamp;
    const diff = Math.floor((now.getTime() - date.getTime()) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  getEventIcon(eventName: string): string {
    switch (eventName) {
      case 'page_view': case 'navigation': return 'pi pi-eye';
      case 'click': return 'pi pi-mouse';
      case 'scroll': return 'pi pi-arrows-v';
      case 'form_submit': return 'pi pi-pencil';
      case 'purchase': return 'pi pi-shopping-cart';
      case 'user_sign_in': case 'user_login': return 'pi pi-sign-in';
      case 'user_sign_up': case 'user_register': return 'pi pi-user-plus';
      case 'user_sign_in_failed': case 'user_login_failed': return 'pi pi-times-circle';
      case 'user_sign_out': case 'user_logout': return 'pi pi-sign-out';
      default: return 'pi pi-bolt';
    }
  }

  isAuthEvent(eventName: string): boolean {
    const authEvents = [
      'user_sign_in', 'user_login', 
      'user_sign_up', 'user_register',
      'user_sign_in_failed', 'user_login_failed',
      'user_sign_out', 'user_logout'
    ];
    return authEvents.includes(eventName);
  }

  // Date range picker
  private getPresetRange(key: string): Date[] {
    return dashboardPresetRange(key);
  }

  applyPreset(label: string): void {
    this.activePreset = label;
    const preset = this.presets.find(p => p.label === label);
    if (preset) {
      const range = preset.range();
      if (range) {
        this.tempDateRange = [...range];
        this.dateRangeValue = [...range];
        this.updateDateLabel();
        this.emitDateRange();
      }
    }
  }

  onCalendarSelect(): void {
    this.activePreset = 'Custom Range';
    if (this.tempDateRange.length === 2 && this.tempDateRange[1]) {
      this.dateRangeValue = normalizeCustomRange(this.tempDateRange[0], this.tempDateRange[1]);
    }
  }

  onDateRangeChange(date: any): void {
    this.tempDateRange = date;
  }

  applyCustomDateRange(): void {
    this.applyDateRange();
  }

  applyDateRange(): void {
    if (this.tempDateRange.length === 2 && this.tempDateRange[1]) {
      this.dateRangeValue = normalizeCustomRange(this.tempDateRange[0], this.tempDateRange[1]);
      this.tempDateRange = [...this.dateRangeValue];
      this.updateDateLabel();
      this.emitDateRange();
      this.datePopover.hide();
    }
  }

  cancelDateRange(): void {
    this.tempDateRange = [...this.dateRangeValue];
    this.datePopover.hide();
  }

  clearDateRange(): void {
    this.tempDateRange = [];
    this.dateRangeValue = [];
    this.activePreset = '';
    this.dateRangeLabel = '';
  }

  private updateDateLabel(): void {
    if (this.dateRangeValue.length === 2 && this.dateRangeValue[0] && this.dateRangeValue[1]) {
      const start = this.dateRangeValue[0];
      const end = this.dateRangeValue[1];
      this.dateRangeLabel = formatDateRangeLabel(start, end);
    }
  }

  private emitDateRange(): void {
    if (this.dateRangeValue.length === 2 && this.dateRangeValue[0] && this.dateRangeValue[1]) {
      this.currentDateRange = {
        startDate: this.dateRangeValue[0],
        endDate: this.dateRangeValue[1]
      };
      this.trendPeriod = this.autoTrendPeriod(this.dateRangeValue[0], this.dateRangeValue[1]);
      this.availableTrendPeriods = this.computeAvailablePeriods(this.dateRangeValue[0], this.dateRangeValue[1]);
      // Reset compare — new date range means new comparison context
      this.showComparison = false;
      this.prevBarChartDataset = null;
      if (this.selectedApiKey) {
        this.loadAllData();
      }
      this.cdr.markForCheck();
    }
  }

  /** Returns the best default period for a given date range span */
  private autoTrendPeriod(start: Date, end: Date): 'hourly' | 'daily' | 'weekly' | 'monthly' {
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    if (days <= 2)   return 'hourly';
    if (days <= 90)  return 'daily';
    if (days <= 365) return 'weekly';
    return 'monthly';
  }

  /** Returns which period buttons should be shown for a given span */
  private computeAvailablePeriods(start: Date, end: Date): { label: string; value: 'hourly' | 'daily' | 'weekly' | 'monthly' }[] {
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    const all: { label: string; value: 'hourly' | 'daily' | 'weekly' | 'monthly'; minDays: number; maxDays: number }[] = [
      { label: 'Hour',  value: 'hourly',  minDays: 0,   maxDays: 7 },
      { label: 'Day',   value: 'daily',   minDays: 0,   maxDays: 180 },
      { label: 'Week',  value: 'weekly',  minDays: 14,  maxDays: 730 },
      { label: 'Month', value: 'monthly', minDays: 60,  maxDays: Infinity },
    ];
    return all
      .filter(p => days >= p.minDays && days <= p.maxDays)
      .map(({ label, value }) => ({ label, value }));
  }

  setTrendPeriod(period: 'hourly' | 'daily' | 'weekly' | 'monthly'): void {
    this.trendPeriod = period;
    this.loadPageViewsWithDelay();
  }

  toggleDatePopover(event: Event): void {
    this.tempDateRange = [...this.dateRangeValue];
    this.datePopover.toggle(event);
  }

  // Plan gating helpers
  /** Top countries from recent realtime events, shown as flag pills on the Live Visitors card */
  get liveCountries(): { country: string; flag: string; count: number }[] {    // Build counts from recent realtime events first
    const countMap: Record<string, number> = {};
    const flagMap: Record<string, string> = {};
    for (const e of this.realtimeEvents) {
      const c = (e as any).country;
      if (c) countMap[c] = (countMap[c] || 0) + 1;
      if (c && (e as any).flag) flagMap[c] = (e as any).flag;
    }
    if (Object.keys(countMap).length) {
      return Object.entries(countMap)
        .sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([country, count]) => ({ country, count, flag: flagMap[country] || this.getFlagEmoji(country) }));
    }
    // Fallback: top 5 from geoData
    return this.geoData.slice(0, 5).map(g => ({
      country: g.country,
      count: g.visitors,
      flag: (g as any).flag || this.getFlagEmoji(g.country)
    }));
  }

  private getFlagEmoji(country: string): string {
    const flags: Record<string, string> = {
      'United States': '🇺🇸', 'India': '🇮🇳', 'United Kingdom': '🇬🇧',
      'Canada': '🇨🇦', 'Australia': '🇦🇺', 'Germany': '🇩🇪',
      'France': '🇫🇷', 'Japan': '🇯🇵', 'Netherlands': '🇳🇱',
      'Singapore': '🇸🇬', 'Brazil': '🇧🇷', 'Spain': '🇪🇸',
      'Italy': '🇮🇹', 'Poland': '🇵🇱', 'Sweden': '🇸🇪',
      'US': '🇺🇸', 'GB': '🇬🇧', 'DE': '🇩🇪', 'FR': '🇫🇷',
      'IN': '🇮🇳', 'CA': '🇨🇦', 'AU': '🇦🇺', 'NL': '🇳🇱',
    };
    if (flags[country]) return flags[country];
    if (/^[A-Za-z]{2}$/.test(country || '')) {
      return String.fromCodePoint(...[...country.toUpperCase()].map(ch => 127397 + ch.charCodeAt(0)));
    }
    return '🌐';
  }

  /** CSS class for cohort retention cell heat-map colouring */
  cohortCellClass(pct: number): string {
    if (pct >= 40) return 'cohort-high';
    if (pct >= 25) return 'cohort-mid';
    if (pct >= 10) return 'cohort-low';
    return 'cohort-none';
  }

  /** Max path count (used to compute bar widths in user-paths card) */
  get maxPathCount(): number {
    return this.userPaths.length ? Math.max(...this.userPaths.map(p => p.count)) : 1;
  }

  hasFeature(feature: string): boolean {    const user = this.authService.getUserData();
    if (user?.role === 'owner') return true;
    return (PLAN_FEATURES[this.userPlan] || []).includes(feature);
  }

  isPlanAtLeast(plan: 'free' | 'starter' | 'pro' | 'enterprise'): boolean {
    const user = this.authService.getUserData();
    if (user?.role === 'owner') return true;
    const order: Record<string, number> = { free: 0, starter: 1, pro: 2, enterprise: 3 };
    return (order[this.userPlan] ?? 0) >= order[plan];
  }

  upgradeRequired(feature: string): 'pro' | 'enterprise' {
    const enterpriseOnly = ['client_hints', 'form_tracking', 'error_tracking', 'rage_clicks',
      'dead_clicks', 'web_vitals', 'resource_timing', 'heatmap_data', 'custom_dimensions'];
    return enterpriseOnly.includes(feature) ? 'enterprise' : 'pro';
  }

  getUpgradePlan(): string {
    return this.userPlan === 'free' ? 'Pro' : 'Enterprise';
  }

  // ── Feature Analytics Methods ──
  isFeatureEnabled(feature: string): boolean {
    return this.enabledFeatures.includes(feature);
  }

  getPageViewsTrend(): { value: number; percentage: number }[] {
    if (!this.pageViewsTrend.length) {
      return Array(7).fill(0).map(() => ({ value: 0, percentage: 0 }));
    }
    
    const maxValue = Math.max(...this.pageViewsTrend.map(item => item.pageViews));
    return this.pageViewsTrend.slice(-7).map(item => ({
      value: item.pageViews,
      percentage: maxValue > 0 ? (item.pageViews / maxValue) * 100 : 0
    }));
  }

  getClicksData(): { total: number; rate: number } {
    const totalViews = this.metrics.totalPageViews || 1;
    const estimatedClicks = Math.floor(totalViews * 0.15); // Simulate 15% click rate
    return {
      total: estimatedClicks,
      rate: parseFloat(((estimatedClicks / totalViews) * 100).toFixed(1))
    };
  }

  getTopClickElements(): { selector: string; clicks: number }[] {
    return [
      { selector: '.cta-button', clicks: 1247 },
      { selector: '.nav-link', clicks: 892 },
      { selector: '.product-card', clicks: 678 },
      { selector: '.header-logo', clicks: 234 }
    ].slice(0, 4);
  }

  getScrollData(): { average: number; fullScroll: number } {
    return {
      average: 67,
      fullScroll: 23
    };
  }

  getScrollDepthDistribution(): { range: string; percentage: number }[] {
    return [
      { range: '0-25%', percentage: 85 },
      { range: '25-50%', percentage: 72 },
      { range: '50-75%', percentage: 45 },
      { range: '75-100%', percentage: 23 }
    ];
  }

  getSessionData(): { total: number } {
    return {
      total: Math.floor((this.metrics.totalPageViews || 0) * 0.7)
    };
  }

  getSessionDurationSegments(): { label: string; percentage: number; count: number }[] {
    const total = this.getSessionData().total;
    return [
      { label: '0-30s', percentage: 35, count: Math.floor(total * 0.35) },
      { label: '30s-2m', percentage: 28, count: Math.floor(total * 0.28) },
      { label: '2-5m', percentage: 22, count: Math.floor(total * 0.22) },
      { label: '5m+', percentage: 15, count: Math.floor(total * 0.15) }
    ];
  }

  getCustomEventsData(): { total: number; types: number } {
    return {
      total: 3420,
      types: 8
    };
  }

  getTopCustomEvents(): { name: string; count: number; percentage: number }[] {
    const events = [
      { name: 'button_click', count: 1205 },
      { name: 'form_submit', count: 892 },
      { name: 'video_play', count: 634 },
      { name: 'download', count: 384 },
      { name: 'signup', count: 305 }
    ];
    
    const maxCount = Math.max(...events.map(e => e.count));
    return events.map(event => ({
      ...event,
      percentage: (event.count / maxCount) * 100
    }));
  }

  getErrorData(): { total: number; rate: number } {
    return {
      total: 12,
      rate: 0.3
    };
  }

  getRecentErrors(): { id: string; message: string; timestamp: string; count: number }[] {
    return [
      {
        id: '1',
        message: 'TypeError: Cannot read property of undefined',
        timestamp: new Date(Date.now() - 1000 * 60 * 15).toISOString(),
        count: 3
      },
      {
        id: '2', 
        message: 'ReferenceError: analytics is not defined',
        timestamp: new Date(Date.now() - 1000 * 60 * 45).toISOString(),
        count: 2
      }
    ].slice(0, 3);
  }

  getDataCollectionRate(): number {
    return 94; // Simulate 94% data collection rate
  }

  getFeatureCategory(feature: string): string {
    const categories: Record<string, string> = {
      page_views: 'core',
      clicks: 'core', 
      auto_clicks: 'core',
      scroll_depth: 'engagement',
      page_exit: 'engagement',
      visibility: 'engagement',
      unique_visitors: 'users',
      sessions: 'users',
      performance: 'technical',
      utm_attribution: 'marketing',
      user_identity: 'users',
      custom_events: 'business',
      client_hints: 'technical',
      form_tracking: 'engagement',
      error_tracking: 'technical',
      rage_clicks: 'engagement',
      dead_clicks: 'engagement',
      web_vitals: 'technical',
      resource_timing: 'technical',
      heatmap_data: 'engagement',
      custom_dimensions: 'business'
    };
    return categories[feature] || 'other';
  }

  getRandomMetricValue(): number {
    return Math.round(Math.random() * 10000 + 1000);
  }

  private metricError(summary: string, err: unknown): string {
    const status = err instanceof HttpErrorResponse ? err.status : readErrorStatus(err);
    if (status === 401 || status === 403) {
      return dashboardReadError(summary, status).message;
    }
    const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
    return metricReadFailureMessage(summary, status, {
      production: environment.production,
      hostname,
    });
  }

  get insightsStart(): Date | null { return this.currentDateRange?.startDate ?? null; }
  get insightsEnd(): Date | null { return this.currentDateRange?.endDate ?? null; }

  get selectedSiteName(): string {
    const match = this.availableApiKeys.find(key => key.apiKey === this.selectedApiKey);
    return match?.name?.trim() || 'Unnamed site';
  }

  get selectedKeyHint(): string {
    const key = this.selectedApiKey || '';
    if (!key) return '';
    if (key.length <= 12) return key;
    return `${key.slice(0, 4)}…${key.slice(-4)}`;
  }

  get sessionDurationSeconds(): number {
    return this.sessionStats?.avgSessionDuration || this.metrics.avgSessionDuration || 0;
  }

  get pagesPerSession(): number {
    return this.sessionStats?.avgPagesPerSession || this.metrics.avgPagesPerSession || 0;
  }

  get newVisitorPercent(): number | null {
    const split = this.metrics.newVsReturning;
    const total = (split?.new || 0) + (split?.returning || 0);
    if (!total) return null;
    return (split.new / total) * 100;
  }

  createFirstSite(name: string): void {
    const site = name.trim() || 'My website';
    this.creatingSite = true;
    this.createSiteError = '';
    this.apiKeysService.createApiKey(site, 'First site').subscribe({
      next: () => {
        this.creatingSite = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.creatingSite = false;
        this.createSiteError = readApiError(err, 'Could not create a site. Try again, or create a key from API Keys.');
        this.cdr.markForCheck();
      },
    });
  }

  get showSetupEmpty(): boolean {
    if (this.demoService.isDemoMode() || !this.metricsSettled || this.loadingStates.metrics || this.loadErrors.metrics) {
      return false;
    }
    return (this.metrics.totalPageViews || 0) === 0
      && (this.metrics.liveVisitors || 0) === 0
      && (this.metrics.uniqueVisitors || 0) === 0;
  }

  get deviceTotal(): number {
    return (this.deviceBreakdown.desktop || 0)
      + (this.deviceBreakdown.mobile || 0)
      + (this.deviceBreakdown.tablet || 0);
  }

  get trendTotal(): number {
    return this.pageViewsTrend.reduce((sum, point) => sum + (point.pageViews || 0), 0);
  }

  formatTrend(value: number | null, invertPositive = false): { label: string; cssClass: string } {
    if (value === null) return { label: '—', cssClass: 'neutral' };
    const sign = value >= 0 ? '+' : '';
    const label = `${sign}${value.toFixed(1)}% vs prev. period`;
    // For bounce rate, a decrease is good (invertPositive = true)
    const isPositive = invertPositive ? value < 0 : value > 0;
    const isNeutral = value === 0;
    return {
      label,
      cssClass: isNeutral ? 'neutral' : isPositive ? 'positive' : 'negative'
    };
  }


  channelLabel(channel: string): string {
    if (channel === 'Social Media') return 'Social';
    if (channel === 'Organic Search') return 'Search';
    if (channel === 'Paid Search') return 'Paid';
    return channel || '';
  }

  channelHint(channel: string): string {
    switch (channel) {
      case 'Direct':
        return 'No referring site. They typed the address, used a bookmark, or the browser hid the previous page.';
      case 'Referral':
        return 'Another website linked here. The name on this row is that site.';
      case 'Social Media':
        return 'A social app, such as Facebook, WhatsApp, X, Instagram, LinkedIn, YouTube, Reddit, or TikTok.';
      case 'AI Assistant':
        return 'An AI assistant, such as ChatGPT, Perplexity, Claude, Gemini, or Copilot.';
      case 'Organic Search':
        return 'A search engine, without a paid tag.';
      case 'Paid Search':
        return 'A paid search ad.';
      case 'Email':
        return 'A link in an email.';
      default:
        return channel;
    }
  }

  private applySourceBreakdown(): void {
    // mergeSourceRows: same canonical mapping as the API (analytics-api/sources.js), so
    // duplicates like "ig" + Instagram collapse even against an older API build.
    const detailed = this.referrers.length
      ? mergeSourceRows(this.referrers)
      : this.trafficSources.map(source => ({
          name: source.source,
          channel: source.source,
          host: '',
          visits: source.visits || 0,
          percentage: source.percentage || 0,
        }));
    this.sourceRows = detailed.map((row, index) => ({
      ...row,
      color: this.sourceColors[index % this.sourceColors.length],
    }));
    const pie = this.sourceRows.length > 8
      ? [
          ...this.sourceRows.slice(0, 7),
          {
            name: 'Other',
            channel: '',
            host: '',
            visits: this.sourceRows.slice(7).reduce((sum, row) => sum + (row.visits || 0), 0),
            percentage: this.sourceRows.slice(7).reduce((sum, row) => sum + (row.percentage || 0), 0),
            color: '#94a3b8',
          },
        ]
      : this.sourceRows;
    this.sourcePieData = {
      labels: pie.map(row => row.name),
      datasets: [{
        data: pie.map(row => row.visits),
        backgroundColor: pie.map(row => row.color),
        borderWidth: 0,
        hoverOffset: 4,
      }],
    };
  }

  /** Page-view series as an SVG polyline. Empty until at least two points exist. */
  get pageViewSparkline(): string {
    const values = this.pageViewsTrend.map(point => point.pageViews || 0);
    if (values.length < 2) return '';
    const max = Math.max(...values);
    const min = Math.min(...values);
    const span = Math.max(max - min, 1);
    const width = 100;
    const height = 28;
    return values.map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - 2 - ((value - min) / span) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  }

  /** Compact delta for KPI chips. Full sentence stays on the tooltip. */
  formatTrendChip(value: number | null, invertPositive = false): { label: string; cssClass: string; title: string } {
    const trend = this.formatTrend(value, invertPositive);
    if (value === null) {
      return { label: '—', cssClass: 'neutral', title: 'Not enough data in the previous period.' };
    }
    const sign = value > 0 ? '+' : '';
    return {
      label: `${sign}${value.toFixed(1)}%`,
      cssClass: trend.cssClass,
      title: trend.label
    };
  }
}
