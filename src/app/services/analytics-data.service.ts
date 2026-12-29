import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of, interval } from 'rxjs';
import { map, catchError, switchMap } from 'rxjs/operators';
import { AnalyticsAPIService, DateRange } from './analytics-api.service';
import { ApiKeysService } from './api-keys.service';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

export type { DateRange };

export interface AnalyticsMetrics {
  liveVisitors: number;
  totalPageViews: number;
  conversionRate: number | null;
  bounceRate: number;
  avgSessionDuration: number;
  newVsReturning: {
    new: number;
    returning: number;
  };
  uniqueVisitors?: number;
  avgScrollDepth?: number;
  avgTimeOnPage?: number;
  avgPagesPerSession?: number;
}

export interface SessionStats {
  totalSessions: number;
  avgPagesPerSession: number;
  avgSessionDuration: number;
  topEntryPages: { page: string; count: number; percentage: number }[];
  topExitPages:  { page: string; count: number; percentage: number }[];
}

export interface AttributionEntry {
  source: string;
  value: number;
  percentage: number;
}

export interface AttributionModel {
  totalSessions: number;
  firstTouch: AttributionEntry[];
  lastTouch:  AttributionEntry[];
  linear:     AttributionEntry[];
}

export interface CohortRow {
  week: string;   // e.g. "2026-W12"
  label: string;  // e.g. "2026 W12"
  total: number;
  w0: number;     // always 100
  w1: number;     // % retained week +1
  w2: number;
  w3: number;
  w4: number;
}

export interface UserPath {
  from: string;
  to: string;
  count: number;
}

export interface ErrorEntry {
  type: string;
  message: string;
  count: number;
  affectedUsers: number;
  lastSeen: string;
  pageCount?: number;
}

export interface RageDeadClick {
  element: string;
  label: string;
  page: string;
  count: number;
  avgClicks?: number;
  lastSeen: string;
}

export interface PageVital {
  page: string;
  count: number;
  avgLCP: number | null;
  avgFID: number | null;
  avgCLS: number | null;
  avgINP?: number | null;
  inpRating?: 'good' | 'needs-improvement' | 'poor' | 'no-data';
  lcpRating: 'good' | 'needs-improvement' | 'poor' | 'no-data';
  fidRating: 'good' | 'needs-improvement' | 'poor' | 'no-data';
  clsRating: 'good' | 'needs-improvement' | 'poor' | 'no-data';
}

export interface DeviceBreakdown {
  desktop: number;
  mobile: number;
  tablet: number;
  desktopPercentage?: number;
  mobilePercentage?: number;
  tabletPercentage?: number;
}

export interface PageData {
  path: string;
  title?: string;
  views: number;
  percentage: number;
  isEntry?: boolean;
  isExit?: boolean;
  exitRate?: number;
  entrances?: number;
  exits?: number;
  avgTimeOnPage?: number | null;
  avgScrollDepth?: number | null;
}

export interface GeographicData {
  country: string;
  /** Page views for this country (field name kept for API compatibility). */
  visitors: number;
  /** Optional alias from API; same as visitors. */
  views?: number;
  percentage: number;
  flag: string;
}

export interface PageViewsTrendData {
  date: string;
  pageViews: number;
}

export interface ConversionFunnel {
  steps: {
    name: string;
    visitors: number;
    conversion: number;
  }[];
  labels?: string[];
  values?: number[];
}

export interface RealtimeEvent {
  id: string;
  event_name: string;
  user_id: string;
  timestamp: string;
  data: {
    event_category?: string;
    page: string;
    user_type: string;
    country?: string;
    visit_count?: number;
    time_on_page?: number;
    [key: string]: any;
  };
}

export interface TrafficSource {
  source: string;
  visits: number;
  percentage: number;
}

export interface ReferrerDetail {
  name: string;
  channel: string;
  host: string;
  visits: number;
  percentage: number;
}

export interface UtmSource {
  source: string;
  medium: string;
  campaign: string;
  visits: number;
}

export interface BrowserData {
  name: string;
  count: number;
  percentage: number;
}

export interface WebVitalMetric {
  avg: number | null;
  p75: number | null;
  count: number;
  rating: 'good' | 'needs-improvement' | 'poor' | 'no-data';
}

export interface WebVitals {
  LCP: WebVitalMetric;
  FID: WebVitalMetric;
  CLS: WebVitalMetric;
  INP?: WebVitalMetric;
  FCP?: WebVitalMetric;
  TTFB?: WebVitalMetric;
}

export interface SiteInsights {
  outbound: { domain: string; count: number }[];
  downloads: { url: string; count: number }[];
  notFound: { page: string; count: number }[];
  searches: { term: string; count: number }[];
  goals: { goal: string; count: number }[];
  revenue: { currency: string; total: number; count: number }[];
  languages: { language: string; count: number }[];
  screens: { screen: string; count: number }[];
}

@Injectable({
  providedIn: 'root'
})
export class AnalyticsDataService {
  /** SSE live events — same Cloud Run event store as dashboard metrics. */
  private baseUrl = environment.analyticsApiUrl;

  constructor(
    private http: HttpClient,
    private analyticsAPI: AnalyticsAPIService,
    private apiKeysService: ApiKeysService,
    private authService: AuthService
  ) { }

  /**
   * Send analytics event with API key validation
   */
  sendAnalyticsEvent(eventData: any, apiKey?: string): Observable<any> {
    return this.analyticsAPI.sendAnalyticsEvent(eventData, apiKey);
  }

  /**
   * Get analytics metrics
   */
  getMetrics(dateRange?: DateRange, apiKey?: string): Observable<AnalyticsMetrics> {
    return this.analyticsAPI.getRealtimeMetrics(dateRange).pipe(
      map((data: any) => ({
        liveVisitors: data.liveVisitors || 0,
        totalPageViews: data.totalPageViews || 0,
        conversionRate: data.conversionRate ?? null,
        bounceRate: data.bounceRate || 0,
        avgSessionDuration: data.avgSessionDuration || 0,
        newVsReturning: data.newVsReturning || { new: 0, returning: 0 },
        uniqueVisitors: data.uniqueVisitors,
        avgScrollDepth: data.avgScrollDepth,
        avgTimeOnPage: data.avgTimeOnPage,
        avgPagesPerSession: data.avgPagesPerSession
      }))
    );
  }

  /**
   * Get device breakdown data
   */
  getDeviceBreakdown(dateRange?: DateRange, apiKey?: string): Observable<DeviceBreakdown> {
    return this.analyticsAPI.getDeviceBreakdown(dateRange).pipe(
      map((data: any) => {
        // Handle new API format: {"devices":[{"device":"Desktop","count":174,"percentage":100}]}
        if (data && data.devices && Array.isArray(data.devices)) {
          const deviceBreakdown: DeviceBreakdown = {
            desktop: 0,
            mobile: 0,
            tablet: 0,
            desktopPercentage: 0,
            mobilePercentage: 0,
            tabletPercentage: 0
          };

          // Transform array format to object format
          data.devices.forEach((deviceData: any) => {
            const deviceName = deviceData.device?.toLowerCase();
            const count = deviceData.count || 0;
            const percentage = deviceData.percentage || 0;

            switch (deviceName) {
              case 'desktop':
                deviceBreakdown.desktop = count;
                deviceBreakdown.desktopPercentage = percentage;
                break;
              case 'mobile':
                deviceBreakdown.mobile = count;
                deviceBreakdown.mobilePercentage = percentage;
                break;
              case 'tablet':
                deviceBreakdown.tablet = count;
                deviceBreakdown.tabletPercentage = percentage;
                break;
            }
          });

          return deviceBreakdown;
        }

        // Fallback for old format or empty data
        return data || {
          desktop: 0,
          mobile: 0,
          tablet: 0,
          desktopPercentage: 0,
          mobilePercentage: 0,
          tabletPercentage: 0
        };
      })
    );
  }

  /**
   * Get top pages data with server-side pagination
   */
  getTopPages(dateRange?: DateRange, page = 1, limit = 10): Observable<{ pages: PageData[]; total: number }> {
    return this.analyticsAPI.getTopPages(dateRange, page, limit).pipe(
      map((data: any) => ({
        pages: Array.isArray(data?.pages) ? data.pages.map((p: any) => {
          let path = p.path;
          if (typeof path === 'string') {
            try { path = decodeURIComponent(path); } catch { /* keep raw */ }
            path = path.replace(/%0A/gi, '').replace(/%0D/gi, '').replace(/[\r\n\t]/g, '').trim();
            if (path.length > 1) path = path.replace(/\/+$/, '');
          }
          return { ...p, path };
        }) : [],
        total: data?.total ?? 0
      }))
    );
  }

  /**
   * Get geographic data
   */
  getGeographicData(dateRange?: DateRange, apiKey?: string): Observable<GeographicData[]> {
    return this.analyticsAPI.getGeographicData(dateRange).pipe(
      map((data: any) => {
        // Handle new API format: {"geographic": [{"country": "Unknown", "visitors": 172, "percentage": 98.85, "flag": "🏳️"}, ...]}
        if (data && data.geographic && Array.isArray(data.geographic)) {
          return data.geographic;
        }

        // Fallback for old format or empty data
        return Array.isArray(data) ? data : [];
      })
    );
  }

  /**
   * Get page views trend data
   */
  getPageViewsTrend(dateRange?: DateRange, period?: string, apiKey?: string): Observable<PageViewsTrendData[]> {
    return this.analyticsAPI.getPageViewsTrend(dateRange, period).pipe(
      map((data: any) => {
        // Handle API format: {"trend":[{"date":"2025-11-30","pageViews":37}],"period":"daily"}
        if (data && data.trend && Array.isArray(data.trend)) {
          return data.trend;
        }

        // Fallback for old format or empty data
        return Array.isArray(data) ? data : [];
      })
    );
  }

  /**
   * Get funnel events for a specific step
   */
  getFunnelEvents(stepEvent: string, limit: number = 20): Observable<RealtimeEvent[]> {
    return this.analyticsAPI.getFunnelEvents(stepEvent, limit).pipe(
      map((data: any) => {
        // Handle API format: {"step": "page_view", "eventName": "page_view", "events": [...], "pagination": {...}}
        if (data && data.events && Array.isArray(data.events)) {
          return data.events;
        }

        // Fallback for old format or empty data
        return Array.isArray(data) ? data : [];
      }),
      catchError(() => of([]))
    );
  }

  /**
   * Get conversion funnel data
   */
  getConversionFunnel(dateRange?: DateRange, apiKey?: string): Observable<ConversionFunnel> {
    return this.analyticsAPI.getConversionFunnel().pipe(
      map((data: any) => {
        // New API format: { steps: [{ label, count, percentage }] }
        if (data && data.steps && Array.isArray(data.steps) && data.steps[0]?.label !== undefined) {
          const steps = data.steps.map((s: any) => ({
            name:       s.label      || '',
            visitors:   s.count      ?? 0,
            conversion: s.percentage ?? 0
          }));
          return {
            steps,
            labels: steps.map((s: any) => s.name),
            values: steps.map((s: any) => s.visitors)
          };
        }

        // Legacy format: { funnel: [{ step, visitors, conversionRate }] }
        if (data && data.funnel && Array.isArray(data.funnel)) {
          const steps = data.funnel.map((s: any) => ({
            name:       s.step           || '',
            visitors:   s.visitors       ?? 0,
            conversion: s.conversionRate ?? 0
          }));
          return {
            steps,
            labels: steps.map((s: any) => s.name),
            values: steps.map((s: any) => s.visitors)
          };
        }

        return data || { steps: [], labels: [], values: [] };
      }),
      catchError(() => of({ steps: [], labels: [], values: [] }))
    );
  }

  /**
   * Get traffic sources / referrers
   */
  getTrafficSources(dateRange?: DateRange): Observable<{ sources: TrafficSource[]; referrers: ReferrerDetail[]; utmSources: UtmSource[]; totalVisits: number }> {
    return this.analyticsAPI.getTrafficSources(dateRange).pipe(
      map((data: any) => ({
        sources: data?.sources || [],
        referrers: data?.referrers || [],
        utmSources: data?.utmSources || [],
        totalVisits: data?.totalVisits || 0
      })),
      catchError(() => of({ sources: [], referrers: [], utmSources: [], totalVisits: 0 }))
    );
  }

  /**
   * Get browser and OS breakdown
   */
  getBrowserBreakdown(dateRange?: DateRange): Observable<{ browsers: BrowserData[]; operatingSystems: BrowserData[] }> {
    return this.analyticsAPI.getBrowserBreakdown(dateRange).pipe(
      map((data: any) => ({
        browsers: data?.browsers || [],
        operatingSystems: data?.operatingSystems || []
      })),
      catchError(() => of({ browsers: [], operatingSystems: [] }))
    );
  }

  /**
   * Get Core Web Vitals
   */
  getWebVitals(dateRange?: DateRange): Observable<WebVitals> {
    const empty: WebVitalMetric = { avg: null, p75: null, count: 0, rating: 'no-data' };
    return this.analyticsAPI.getWebVitals(dateRange).pipe(
      map((data: any) => (data?.vitals || { LCP: empty, FID: empty, CLS: empty }) as WebVitals),
      catchError(() => of({ LCP: empty, FID: empty, CLS: empty } as WebVitals))
    );
  }

  /**
   * Get metrics with previous-period comparison for trend % calculation
   */
  getMetricsComparison(dateRange?: DateRange, apiKey?: string): Observable<{ current: any; previous: any; trends: any }> {
    return this.analyticsAPI.getMetricsComparison(dateRange).pipe(
      map((data: any) => ({
        current:  data?.current  || {},
        previous: data?.previous || {},
        trends:   data?.trends   || {}
      }))
    );
  }

  /**
   * Get entry pages — where users first land
   */
  getEntryPages(dateRange?: DateRange): Observable<{ pages: any[] }> {
    return this.analyticsAPI.getEntryPages(dateRange).pipe(
      map((data: any) => ({ pages: Array.isArray(data?.pages) ? data.pages : [] })),
      catchError(() => of({ pages: [] }))
    );
  }

  /**
   * Get exit pages — where users drop off
   */
  getExitPages(dateRange?: DateRange): Observable<{ pages: any[] }> {
    return this.analyticsAPI.getExitPages(dateRange).pipe(
      map((data: any) => ({ pages: Array.isArray(data?.pages) ? data.pages : [] })),
      catchError(() => of({ pages: [] }))
    );
  }

  /**
   * Get realtime events stream using SSE (Server-Sent Events)
   */
  getRealtimeEvents(): Observable<RealtimeEvent> {
    return new Observable(observer => {
      const apiKey = this.apiKeysService.getSelectedApiKey();
      if (!apiKey) {
        console.error('[Analytics] No API key selected for live events');
        observer.error('No API key selected');
        return;
      }

      const controller = new AbortController();
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;

      const connect = () => {
        if (stopped) return;
        const token = this.authService.getToken();
        const headers: Record<string, string> = { Accept: 'text/event-stream' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        fetch(`${this.baseUrl}/analytics/realtime-events?apiKey=${apiKey}`, {
          headers,
          signal: controller.signal,
        }).then(async (response) => {
          if (response.status === 401 || response.status === 403) {
            observer.error(new Error(`realtime events failed: ${response.status}`));
            return;
          }
          if (!response.ok || !response.body) {
            throw new Error(`realtime events failed: ${response.status}`);
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!stopped) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() || '';
            for (const chunk of chunks) {
              const line = chunk.split('\n').find((entry) => entry.startsWith('data: '));
              if (!line) continue;
              try {
                observer.next(JSON.parse(line.slice(6)));
              } catch (error) {
                console.error('[Analytics] Error parsing SSE data:', error);
              }
            }
          }
          if (!stopped) retryTimer = setTimeout(connect, 3000);
        }).catch((error) => {
          if (stopped || error?.name === 'AbortError') return;
          console.error('[Analytics] SSE connection error:', error);
          retryTimer = setTimeout(connect, 3000);
        });
      };

      connect();

      return () => {
        stopped = true;
        if (retryTimer) clearTimeout(retryTimer);
        controller.abort();
      };
    });
  }

  /**
   * Get Session Stats — accurate session-level metrics using session_id grouping
   */
  getSessionStats(dateRange?: DateRange): Observable<SessionStats> {
    return this.analyticsAPI.getSessionStats(dateRange).pipe(
      map((data: any) => ({
        totalSessions:       data.totalSessions       ?? 0,
        avgPagesPerSession:  data.avgPagesPerSession  ?? 0,
        avgSessionDuration:  data.avgSessionDuration  ?? 0,
        topEntryPages:       data.topEntryPages        ?? [],
        topExitPages:        data.topExitPages         ?? []
      }))
    );
  }

  /**
   * Get Attribution Model — First Touch / Last Touch / Linear per source
   */
  getAttributionModel(dateRange?: DateRange): Observable<AttributionModel> {
    return this.analyticsAPI.getAttributionModel(dateRange).pipe(
      map((data: any) => ({
        totalSessions: data.totalSessions ?? 0,
        firstTouch:    data.firstTouch    ?? [],
        lastTouch:     data.lastTouch     ?? [],
        linear:        data.linear        ?? []
      })),
      catchError(() => of({ totalSessions: 0, firstTouch: [], lastTouch: [], linear: [] }))
    );
  }

  /**
   * Get Cohort Retention — weekly cohort rows (W0–W4 return rates)
   */
  getCohortRetention(dateRange?: DateRange): Observable<CohortRow[]> {
    return this.analyticsAPI.getCohortRetention(dateRange).pipe(
      map((data: any) => Array.isArray(data?.cohorts) ? data.cohorts : []),
      catchError(() => of([]))
    );
  }

  /**
   * Get User Paths — top page-to-page session flows
   */
  getUserPaths(dateRange?: DateRange, limit = 15): Observable<{ paths: UserPath[]; totalSessions: number }> {
    return this.analyticsAPI.getUserPaths(dateRange, limit).pipe(
      map((data: any) => ({
        paths: Array.isArray(data?.paths) ? data.paths : [],
        totalSessions: data?.totalSessions ?? 0
      })),
      catchError(() => of({ paths: [], totalSessions: 0 }))
    );
  }

  /**
   * Get Error Tracking — JS errors by type/message
   */
  getErrorTracking(dateRange?: DateRange): Observable<{ errors: ErrorEntry[]; total: number }> {
    return this.analyticsAPI.getErrorTracking(dateRange).pipe(
      map((data: any) => ({
        errors: Array.isArray(data?.errors) ? data.errors : [],
        total: data?.total ?? 0
      })),
      catchError(() => of({ errors: [], total: 0 }))
    );
  }

  /**
   * Get Rage & Dead Clicks — per-element frustration signals
   */
  getRageDeadClicks(dateRange?: DateRange): Observable<{ rageClicks: RageDeadClick[]; deadClicks: RageDeadClick[] }> {
    return this.analyticsAPI.getRageDeadClicks(dateRange).pipe(
      map((data: any) => ({
        rageClicks: Array.isArray(data?.rageClicks) ? data.rageClicks : [],
        deadClicks: Array.isArray(data?.deadClicks) ? data.deadClicks : []
      })),
      catchError(() => of({ rageClicks: [], deadClicks: [] }))
    );
  }

  /**
   * Get Per-Page Web Vitals — LCP/FID/CLS per page
   */
  getPageVitals(dateRange?: DateRange): Observable<{ pages: PageVital[]; total: number }> {
    return this.analyticsAPI.getPageVitals(dateRange).pipe(
      map((data: any) => ({
        pages: Array.isArray(data?.pages) ? data.pages : [],
        total: data?.total ?? 0
      })),
      catchError(() => of({ pages: [], total: 0 }))
    );
  }


}
