'use strict';

const {
  PAGE_VIEW_EVENTS,
  CONVERSION_EVENTS,
  EVENT_CATEGORIES,
  composeMatch,
  requireApiKey,
  eventTime,
  eventPage,
  percent,
  trendPct,
  vitalRating,
  percentile,
  avg,
  extractUtm,
  attributionHasSignal,
  classifySource,
  funnelEventNames,
  referrerIdentity,
  formatHistoryEvent,
  sessionIdOf,
  userIdOf,
  isPageView,
  clampInt,
  previousRange,
  reqWithRange,
} = require('./query');
const { loadExclusionRules, exclusionMatch } = require('./owner-exclusion');
const { registerGoalRoutes } = require('./goals');
const { loadImprovements } = require('./improve');
const { maskEvent, maskResponse, maskAddress, safeLogValue, mergeTopPageRows, mergeCountRows } = require('./mask-secrets');
const { requireDashboardLogin } = require('./dashboard-auth');
const {
  rollupsEnabled,
  allTimeRequest,
  loadAllTime,
  loadMergedReport,
  loadHistoryRollup,
  metricsFacet,
  breakdownFacet,
  rankPages,
} = require('./report-rollups');
const {
  snapshotsEnabled,
  snapshotEligible,
  snapshotId,
  readSnapshot,
  writeSnapshot,
  snapshotAge,
  FRESH_MS,
  STALE_MS,
  MAX_STALE_MS,
} = require('./report-snapshots');
const {
  searchScanLimit,
  historyStoredMatch,
  docMatchesSearch,
  sortHistoryDocs,
  newestHistoryDocs,
  withHistoryFields,
} = require('./history-fields');

const historyFieldMemo = new Map();

async function historyFieldsReady(col, apiKey) {
  const hit = historyFieldMemo.get(apiKey);
  if (hit && hit.expires > Date.now()) return hit.ready;
  const missing = await col.findOne(
    {
      apiKey,
      $or: [
        { hist_page: { $exists: false } },
        { hist_ts: { $exists: false } },
        { hist_country: { $exists: false } },
        { hist_device_lc: { $exists: false } },
      ],
    },
    { projection: { _id: 1 } },
  );
  const ready = !missing;
  historyFieldMemo.set(apiKey, { ready, expires: Date.now() + (ready ? 300000 : 15000) });
  return ready;
}

function andMatch(match, extra) {
  if (!extra || !Object.keys(extra).length) return match;
  if (!match || !Object.keys(match).length) return extra;
  return { $and: [match, extra] };
}

function shapeHistoryOptions(facet) {
  const ids = (list) => (list || []).map((row) => row._id).filter((value) => value != null && value !== '');
  return {
    eventTypes: ids(facet.eventTypes).sort(),
    filterOptions: {
      countries: ids(facet.countries).sort(),
      devices: ids(facet.devices).sort(),
      pages: [...new Set(ids(facet.pages).map((value) => maskAddress(String(value))))].sort(),
    },
  };
}

async function withLiveVisitors(db, apiKey, exclusion, body) {
  const col = reportScope(db.collection(process.env.EVENTS_COLLECTION || 'events'), exclusion);
  const since = new Date(Date.now() - 5 * 60 * 1000);
  const native = await datesAreNative(col, apiKey);
  const live = native
    ? await aggregate(col, [
      { $match: { apiKey, timestamp: { $gte: since } } },
      { $group: { _id: { $ifNull: ['$session_id', '$data.session_id'] } } },
      { $match: { _id: { $nin: [null, ''] } } },
      { $count: 'n' },
    ])
    : await aggregate(col, liveVisitorsPipeline(apiKey));
  return { ...body, liveVisitors: live[0] ? live[0].n : 0 };
}

const nativeDateMemo = new Map();

async function datesAreNative(col, apiKey) {
  const hit = nativeDateMemo.get(apiKey);
  if (hit && hit.expires > Date.now()) return hit.native;
  const odd = await col.findOne({
    apiKey,
    $or: [
      { timestamp: { $exists: true, $not: { $type: 'date' } } },
      { createdAt: { $exists: true, $not: { $type: 'date' } } },
      { receivedAt: { $exists: true, $not: { $type: 'date' } } },
    ],
  }, { projection: { _id: 1 } });
  const native = !odd;
  nativeDateMemo.set(apiKey, { native, expires: Date.now() + 60000 });
  return native;
}

const RAW_EVENT_ROUTES = new Set([
  '/analytics/event-history',
  '/analytics/session-events',
  '/analytics/users/:userId/events',
  '/analytics/funnel-events/:stepEvent',
  '/analytics/realtime-events',
]);

/** Report-time filter: hide owner-excluded rows without deleting them. */
function withExclusion(col, exclusion) {
  if (!exclusion || !Object.keys(exclusion).length) return col;
  const scope = (filter) => (filter && Object.keys(filter).length ? { $and: [filter, exclusion] } : exclusion);
  return {
    find: (filter, ...rest) => col.find(scope(filter), ...rest),
    findOne: (filter, ...rest) => col.findOne(scope(filter), ...rest),
    countDocuments: (filter, ...rest) => col.countDocuments(scope(filter), ...rest),
    // Aggregations: hide excluded rows before any other stage runs.
    aggregate: (pipeline = [], ...rest) => col.aggregate([{ $match: exclusion }, ...pipeline], ...rest),
  };
}

/**
 * Reports skip crawlers and owner-excluded people. Rows stay in the database.
 * A missing is_crawler field is not a crawler, so the flag must be backfilled
 * before this filter replaces the old user-agent expression.
 */
function reportScope(col, exclusion) {
  const crawler = { is_crawler: { $ne: true } };
  const parts = [crawler];
  if (exclusion && Object.keys(exclusion).length) parts.push(exclusion);
  return withExclusion(col, parts.length === 1 ? parts[0] : { $and: parts });
}

/**
 * Events without an email but with a user_id get the user's last known email from
 * earlier events for the same apiKey (flagged email_inferred). One read-only aggregate
 * per request, served by the partial events_apiKey_user_email_ts index.
 */
async function attachKnownEmails(col, apiKey, events) {
  const ids = [...new Set(events.filter((e) => !e.user_email && e.user_id).map((e) => e.user_id))];
  if (!ids.length) return events;
  try {
    const rows = await aggregate(col, [
      { $match: { apiKey, user_id: { $in: ids.slice(0, 500) }, user_email: { $type: 'string' } } },
      { $sort: { user_id: 1, timestamp: -1 } },
      { $group: { _id: '$user_id', email: { $first: '$user_email' } } },
    ]);
    const byId = new Map(rows.filter((r) => r.email).map((r) => [r._id, r.email]));
    for (const e of events) {
      if (!e.user_email && byId.has(e.user_id)) {
        e.user_email = byId.get(e.user_id);
        e.email_inferred = true;
      }
    }
  } catch (err) {
    // Best effort: the event list still renders without inferred emails.
  }
  return events;
}

async function findEvents(col, filter, options = {}) {
  let cursor = col.find(filter);
  if (options.sort) cursor = cursor.sort(options.sort);
  if (options.skip) cursor = cursor.skip(options.skip);
  if (options.limit) cursor = cursor.limit(options.limit);
  const rows = await cursor.toArray();
  return rows.map((doc) => maskEvent(doc));
}

function sortByTime(docs) {
  return [...docs].sort((a, b) => {
    const ta = eventTime(a)?.getTime() || 0;
    const tb = eventTime(b)?.getTime() || 0;
    return ta - tb;
  });
}

function groupSessions(docs) {
  const sessions = new Map();
  for (const doc of docs) {
    const sid = sessionIdOf(doc);
    if (!sid) continue;
    let session = sessions.get(sid);
    if (!session) {
      session = {
        id: sid,
        events: [],
        pageViews: 0,
        start: null,
        end: null,
        visitCount: 0,
        userId: userIdOf(doc),
        entryPage: null,
        exitPage: null,
        source: 'Direct',
        attribution: null,
      };
      sessions.set(sid, session);
    }
    session.events.push(doc);
    const t = eventTime(doc);
    if (t && (!session.start || t < session.start)) session.start = t;
    if (t && (!session.end || t > session.end)) session.end = t;
    if (isPageView(doc.event_name)) {
      session.pageViews += 1;
      const page = eventPage(doc);
      if (!session.entryPage) session.entryPage = page;
      session.exitPage = page;
    }
    const visit = Number(doc.data?.visit_count);
    if (Number.isFinite(visit)) session.visitCount = Math.max(session.visitCount, visit);
    const rawAttr = doc.data?.attribution && typeof doc.data.attribution === 'object' ? doc.data.attribution : {};
    const extracted = extractUtm(doc.data || {}, doc);
    const mergedAttr = { ...rawAttr };
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
      if (!mergedAttr[key] && extracted[key]) mergedAttr[key] = extracted[key];
    }
    // Skip empty attribution objects so a later event that actually carries
    // UTMs (often only on the page query) can still become the session source.
    if (!attributionHasSignal(session.attribution) && attributionHasSignal(mergedAttr)) {
      session.attribution = mergedAttr;
    }
    session.source = classifySource(doc.data || {}, doc);
    if (!session.userId) session.userId = userIdOf(doc);
  }
  for (const session of sessions.values()) {
    session.events = sortByTime(session.events);
    if (!session.entryPage) {
      const firstPage = session.events.find((e) => eventPage(e));
      session.entryPage = firstPage ? eventPage(firstPage) : '/';
    }
    if (!session.exitPage) {
      const lastPage = [...session.events].reverse().find((e) => eventPage(e));
      session.exitPage = lastPage ? eventPage(lastPage) : session.entryPage;
    }
  }
  return sessions;
}

function durationSec(session) {
  if (!session.start || !session.end) return 0;
  return Math.max(0, (session.end.getTime() - session.start.getTime()) / 1000);
}

function computeCoreMetrics(docs, { liveCount = 0 } = {}) {
  const pageViews = docs.filter((d) => isPageView(d.event_name));
  const unique = new Set(pageViews.map((d) => userIdOf(d)).filter(Boolean));
  const sessions = groupSessions(docs);
  const sessionList = [...sessions.values()];
  const bounced = sessionList.filter((s) => s.pageViews <= 1).length;
  const durations = sessionList.map(durationSec).filter((n) => n > 0);
  const pagesPer = sessionList.map((s) => s.pageViews);
  // Engagement lives on page_exit; repeated exits for one view (hidden, then closed) share data.view_id.
  const views = new Map();
  for (const d of docs) {
    if (d.event_name !== 'page_exit') continue;
    const key = d.data?.view_id != null ? d.data.view_id : d._id || Symbol('view');
    const row = views.get(key) || { scroll: null, time: null };
    const sc = Number(d.data?.scroll_depth);
    const tm = Number(d.data?.time_on_page);
    if (d.data?.scroll_depth != null && Number.isFinite(sc) && sc >= 0) row.scroll = Math.max(row.scroll ?? -1, Math.min(sc, 100));
    if (Number.isFinite(tm) && tm > 0) row.time = Math.max(row.time ?? 0, tm / 1000);
    views.set(key, row);
  }
  const scrolls = [...views.values()].map((r) => r.scroll).filter((n) => n != null);
  const times = [...views.values()].map((r) => r.time).filter((n) => n != null);
  const viewers = new Set(pageViews.map((d) => userIdOf(d)).filter(Boolean));
  const conversions = new Set(
    docs.filter((d) => CONVERSION_EVENTS.includes(d.event_name)).map((d) => userIdOf(d)).filter((id) => id && viewers.has(id)),
  );
  let newUsers = 0;
  let returningUsers = 0;
  for (const session of sessionList) {
    if (session.visitCount > 1) returningUsers += 1;
    else newUsers += 1;
  }
  const visitorTotal = newUsers + returningUsers;
  return {
    liveVisitors: liveCount,
    totalPageViews: pageViews.length,
    uniqueVisitors: unique.size,
    conversionRate: unique.size ? percent(conversions.size, unique.size, 1) : null,
    bounceRate: sessionList.length ? percent(bounced, sessionList.length, 1) : null,
    avgSessionDuration: Math.round(avg(durations) || 0),
    avgPagesPerSession: Math.round(((avg(pagesPer) || 0) * 10)) / 10,
    avgScrollDepth: Math.round((avg(scrolls) || 0) * 10) / 10,
    avgTimeOnPage: Math.round(avg(times) || 0),
    newVsReturning: visitorTotal ? {
      new: percent(newUsers, visitorTotal, 0),
      returning: percent(returningUsers, visitorTotal, 0),
    } : { new: null, returning: null },
    totalSessions: sessionList.length,
  };
}

function topCounts(items, keyFn) {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

async function loadScopedEvents(col, apiKey, req, extra) {
  return findEvents(col, composeMatch(apiKey, req, extra));
}

function withPercentage(entries, total, nameKey) {
  return entries.map(([key, count]) => ({
    [nameKey]: key,
    count,
    percentage: percent(count, total || 1),
  }));
}

const {
  aggregate,
  coreMetricsPipeline,
  shapeCoreMetrics,
  liveVisitorsPipeline,
  sessionStatsPipeline,
  shapeSessionStats,
  entryPagesPipeline,
  exitPagesPipeline,
  shapeRankedPages,
  funnelPipeline,
  shapeFunnel,
  pageViewsPipeline,
  shapePageViews,
  topPagesPipeline,
  shapeTopPages,
  countRowsPipeline,
  geographicPipeline,
  shapeGeographic,
  shapeNamedCounts,
  countryExpr,
  deviceExpr,
  browserPipeline,
  trafficPipeline,
  shapeTraffic,
  eventsBreakdownPipeline,
  shapeEventsBreakdown,
  eventHistoryOptionsPipeline,
  eventHistoryStoredOptionsPipeline,
  eventHistoryPagePipeline,
  eventHistoryCountPipeline,
  eventTimeExpr,
  historyClientMatch,
  loadVital,
  pageVitalsPipeline,
  shapePageVitals,
  formPipeline,
  shapeForms,
  tooltipPipeline,
  shapeTooltips,
  errorPipeline,
  shapeErrors,
  ragePipeline,
  frictionDetailPipeline,
  shapeFrictionDetail,
  FRICTION_DETAIL_EVENTS,
  eventsTrendPipeline,
  shapeEventsTrend,
  shapeRageRows,
  attributionPipeline,
  shapeAttribution,
  sourceGroupsPipeline,
  utmCandidateMatch,
  attributionInputsPipeline,
  cohortPipeline,
  userPathsPipeline,
  shapeUserPaths,
  ENGAGEMENT_EVENTS,
  FORM_EVENTS,
  ERROR_EVENTS,
  insightsPipeline,
  shapeInsights,
} = require('./aggregate');

function pageViewsTrend(docs, period = 'daily') {
  const buckets = new Map();
  for (const doc of docs.filter((d) => isPageView(d.event_name))) {
    const t = eventTime(doc);
    if (!t) continue;
    let key;
    if (period === 'hourly') {
      key = `${t.toISOString().slice(0, 13)}:00`;
    } else if (period === 'weekly') {
      const tmp = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
      const day = tmp.getUTCDay() || 7;
      tmp.setUTCDate(tmp.getUTCDate() - day + 1);
      key = tmp.toISOString().slice(0, 10);
    } else {
      key = t.toISOString().slice(0, 10);
    }
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, pageViews]) => ({ date, pageViews }));
}

function emptyVital() {
  return { avg: null, p75: null, count: 0, rating: 'no-data' };
}

function vitalsFromDocs(docs) {
  const pick = (name) => {
    const values = docs
      .filter((d) => d.event_name === `web_vital_${name.toLowerCase()}`)
      .map((d) => Number(d.data?.value ?? d.data?.metric_value ?? d.data?.[name] ?? d.data?.[name.toLowerCase()]))
      .filter((n) => Number.isFinite(n));
    if (!values.length) return emptyVital();
    const sorted = [...values].sort((a, b) => a - b);
    const p75 = percentile(sorted, 75);
    const mean = avg(values);
    return {
      avg: mean == null ? null : Math.round(mean * 1000) / 1000,
      p75: p75 == null ? null : Math.round(p75 * 1000) / 1000,
      count: values.length,
      rating: vitalRating(name, p75),
    };
  };
  return { LCP: pick('LCP'), FID: pick('FID'), CLS: pick('CLS') };
}

function isoWeek(date) {
  const t = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((t - yearStart) / 86400000) + 1) / 7);
  const year = t.getUTCFullYear();
  const label = `${year}-W${String(week).padStart(2, '0')}`;
  return { week: label, label: `${year} W${week}`, year, weekNum: week, start: t };
}

function buildCohortRows(userRows) {
  const cohorts = new Map();
  for (const row of userRows || []) {
    const uid = row._id;
    const first = row.first instanceof Date ? row.first : new Date(row.first);
    if (!uid || Number.isNaN(first.getTime())) continue;
    const meta = isoWeek(first);
    let bucket = cohorts.get(meta.week);
    if (!bucket) {
      bucket = { week: meta.week, label: meta.label, users: [], start: meta.start, times: new Map() };
      cohorts.set(meta.week, bucket);
    }
    bucket.users.push(uid);
    bucket.times.set(uid, (row.times || []).map((value) => (value instanceof Date ? value : new Date(value))));
  }
  return [...cohorts.values()]
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((row) => {
      const retained = [0, 0, 0, 0, 0];
      for (const uid of row.users) {
        const times = row.times.get(uid) || [];
        for (let w = 1; w <= 4; w += 1) {
          const start = new Date(row.start.getTime() + w * 7 * 86400000);
          const end = new Date(start.getTime() + 7 * 86400000);
          if (times.some((t) => t >= start && t < end)) retained[w] += 1;
        }
      }
      const total = row.users.length;
      return {
        week: row.week,
        label: row.label,
        total,
        w0: 100,
        w1: percent(retained[1], total || 1, 0),
        w2: percent(retained[2], total || 1, 0),
        w3: percent(retained[3], total || 1, 0),
        w4: percent(retained[4], total || 1, 0),
      };
    });
}

// Short in-memory cache for aggregate report endpoints (keyed by path + full
// query string, which includes apiKey and date range). Dashboards fire many
// requests per load and on every tab switch; 60s staleness is invisible there.
// Not used for /analytics/metrics (live visitor count), drill-downs, or the
// realtime SSE stream. REPORT_CACHE_TTL_MS=0 disables it.
const CACHED_REPORTS = new Set([
  '/analytics/metrics-comparison', '/analytics/page-views', '/analytics/top-pages', '/analytics/geographic',
  '/analytics/device-breakdown', '/analytics/browser-breakdown', '/analytics/traffic-sources',
  '/analytics/web-vitals', '/analytics/page-vitals', '/analytics/insights', '/analytics/session-stats',
  '/analytics/entry-pages', '/analytics/exit-pages', '/analytics/events-trend', '/analytics/events-breakdown',
  '/analytics/conversion-funnel', '/analytics/form-interactions', '/analytics/tooltip-insights',
  '/analytics/attribution', '/analytics/cohort-retention', '/analytics/user-paths', '/analytics/error-tracking',
  '/analytics/rage-dead-clicks', '/analytics/improvements', '/analytics/friction-details',
  '/analytics/goal-conversion',
  '/analytics/metrics',
  '/analytics/event-history',
]);

function createReportCache({ ttlMs, maxEntries = 300 } = {}) {
  const store = new Map();
  return {
    ttlMs,
    key(req, plan) {
      const q = Object.keys(req.query || {}).sort().map((k) => `${k}=${JSON.stringify(req.query[k])}`).join('&');
      const apiKey = String((req.query && (req.query.apiKey || req.query.apikey)) || '');
      return `${apiKey}|${plan || 'none'}|${req.path}?${q}`;
    },
    ttlFor(req) {
      const end = req.query && req.query.endDate ? new Date(req.query.endDate) : null;
      const startToday = new Date();
      startToday.setUTCHours(0, 0, 0, 0);
      const closed = end && !Number.isNaN(end.getTime()) && end < startToday;
      return closed ? Math.max(ttlMs, ttlMs * 10) : ttlMs;
    },
    get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expires <= Date.now()) { store.delete(key); return null; }
      return hit.body;
    },
    set(key, body, ttl = ttlMs) {
      if (store.size >= maxEntries) store.delete(store.keys().next().value);
      store.set(key, { body, expires: Date.now() + ttl });
    },
  };
}

function registerMetricRoutes(app, { db, reportCacheTtlMs, snapshotToken }) {
  const envTtl = Number.parseInt(process.env.REPORT_CACHE_TTL_MS, 10);
  const ttlMs = reportCacheTtlMs != null ? reportCacheTtlMs : (Number.isFinite(envTtl) ? envTtl : 60000);
  const cache = createReportCache({ ttlMs });
  const guarded = (handler) => async (req, res) => {
    try {
      if (!db) return res.status(503).json({ error: 'stats unavailable' });
      const apiKey = requireApiKey(req, res);
      if (!apiKey) return;
      const route = req.route && req.route.path;
      const remote = String(req.socket && req.socket.remoteAddress || '');
      const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
      // In-process snapshot compute has no dashboard JWT. Honour that token
      // before the login check. External callers are not loopback, so a copied
      // header cannot skip auth.
      if (snapshotToken && loopback && req.get('X-Internal-Snapshot') === snapshotToken) {
        req.internalSnapshot = true;
        if (req.get('X-Snapshot-Refresh') === '1') req.skipSnapshot = true;
      }
      if (RAW_EVENT_ROUTES.has(route) && !req.internalSnapshot) {
        const login = await requireDashboardLogin(req, res, db, apiKey);
        if (!login) return;
        req.dashboardUser = login;
      }
      const rules = await loadExclusionRules(db, apiKey, { keysCollection: process.env.API_KEYS_COLLECTION || 'api_keys' });
      const exclusion = exclusionMatch(rules);
      const snapshotQuery = { ...(req.query || {}) };
      const useSnapshot = snapshotsEnabled(db) && req.method === 'GET' && snapshotEligible(route, snapshotQuery);
      const readSnapshotNow = useSnapshot && !req.skipSnapshot;
      let plan = 'none';
      if (useSnapshot || route === '/analytics/event-history' || (cache.ttlMs > 0 && req.method === 'GET' && CACHED_REPORTS.has(route))) {
        try {
          const keyDoc = await db.collection(process.env.API_KEYS_COLLECTION || 'api_keys').findOne(
            { apiKey },
            { projection: { plan: 1 } },
          );
          if (keyDoc && keyDoc.plan) plan = String(keyDoc.plan);
        } catch (err) {
          plan = 'none';
        }
      }
      if (readSnapshotNow) {
        const id = snapshotId({ apiKey, route, query: snapshotQuery, exclusion, plan });
        const started = Date.now();
        const snap = await readSnapshot(db, id);
        const age = snapshotAge(snap);
        if (snap && age <= MAX_STALE_MS) {
          res.set('X-Report-Source', 'snapshot');
          res.set('X-Report-Ms', String(Date.now() - started));
          if (age > FRESH_MS) {
            req.skipSnapshot = true;
            setImmediate(() => {
              const fake = {
                statusCode: 200,
                status(code) { this.statusCode = code; return this; },
                set() { return this; },
                json(body) { this.body = body; return this; },
              };
              Promise.resolve(handler(req, fake, apiKey, reportScope(db.collection(process.env.EVENTS_COLLECTION || 'events'), exclusion)))
                .then(() => fake.body && writeSnapshot(db, {
                  _id: id,
                  apiKey,
                  route,
                  query: snapshotQuery,
                  plan,
                  body: maskResponse(fake.body),
                  refreshedAt: new Date(),
                  warm: false,
                }))
                .catch(() => {});
            });
          }
          const body = route === '/analytics/metrics'
            ? await withLiveVisitors(db, apiKey, exclusion, snap.body)
            : snap.body;
          return res.json(maskResponse(body));
        }
      }
      if (!req.skipSnapshot && cache.ttlMs > 0 && req.method === 'GET' && CACHED_REPORTS.has(route)) {
        const key = `${cache.key(req, plan)}|${JSON.stringify(exclusion)}`;
        const hit = cache.get(key);
        const ttl = cache.ttlFor(req);
        res.set('Cache-Control', `private, max-age=${Math.floor(ttl / 1000)}`);
        if (hit) {
          res.set('X-Report-Cache', 'hit');
          return res.json(hit);
        }
        res.set('X-Report-Cache', 'miss');
        const json = res.json.bind(res);
        const started = Date.now();
        res.json = (body) => {
          const masked = maskResponse(body);
          if (res.statusCode === 200) cache.set(key, masked, ttl);
          if (!res.get('X-Report-Source')) {
            res.set('X-Report-Source', 'raw');
          }
          if (!res.get('X-Report-Ms')) res.set('X-Report-Ms', String(Date.now() - started));
          console.log(`[analytics-api] report source=${res.get('X-Report-Source')} ms=${res.get('X-Report-Ms')} route=${route}`);
          if (useSnapshot && res.statusCode === 200) {
            const save = writeSnapshot(db, {
              _id: snapshotId({ apiKey, route, query: snapshotQuery, exclusion, plan }),
              apiKey,
              route,
              query: snapshotQuery,
              plan,
              body: masked,
              refreshedAt: new Date(),
              warm: false,
            });
            if (route === '/analytics/event-history') {
              json(masked);
              save.catch(() => {});
            } else {
              save.then(() => json(masked), () => json(masked));
            }
            return res;
          }
          return json(masked);
        };
      } else {
        const json = res.json.bind(res);
        const started = Date.now();
        res.json = (body) => {
          const masked = maskResponse(body);
          if (!res.get('X-Report-Source')) {
            res.set('X-Report-Source', 'raw');
          }
          if (!res.get('X-Report-Ms')) res.set('X-Report-Ms', String(Date.now() - started));
          console.log(`[analytics-api] report source=${res.get('X-Report-Source')} ms=${res.get('X-Report-Ms')} route=${route}`);
          if (useSnapshot && res.statusCode === 200) {
            const save = writeSnapshot(db, {
              _id: snapshotId({ apiKey, route, query: snapshotQuery, exclusion, plan }),
              apiKey,
              route,
              query: snapshotQuery,
              plan,
              body: masked,
              refreshedAt: new Date(),
              warm: false,
            });
            if (route === '/analytics/event-history') {
              json(masked);
              save.catch(() => {});
            } else {
              save.then(() => json(masked), () => json(masked));
            }
            return res;
          }
          return json(masked);
        };
      }
      const rawCol = db.collection(process.env.EVENTS_COLLECTION || 'events');
      const col = reportScope(rawCol, exclusion);
      req.reportDb = db;
      req.reportExclusion = exclusion;
      req.reportPlan = plan;
      await handler(req, res, apiKey, col);
    } catch (err) {
      console.error('[analytics-api] metrics failed', req.method, req.path, safeLogValue(err));
      return res.status(500).json({ error: 'metrics failed' });
    }
  };

  registerGoalRoutes(app, { guarded, findEvents, composeMatch, previousRange, reqWithRange });

  app.get('/analytics/metrics', guarded(async (req, res, apiKey, col) => {
    const livePromise = aggregate(col, liveVisitorsPipeline(apiKey));
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        const live = await livePromise;
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeCoreMetrics(metricsFacet(merged), live[0] ? live[0].n : 0));
      }
    }
    const [core, live] = await Promise.all([
      aggregate(col, coreMetricsPipeline(composeMatch(apiKey, req))),
      livePromise,
    ]);
    const liveCount = live[0] ? live[0].n : 0;
    return res.json(shapeCoreMetrics(core[0], liveCount));
  }));

  app.get('/analytics/metrics-comparison', guarded(async (req, res, apiKey, col) => {
    const prev = previousRange(req);
    let current;
    let previous;
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        current = shapeCoreMetrics(metricsFacet(merged), 0);
        res.set('X-Report-Source', 'rollup');
      }
    }
    if (!current) {
      const [currentRows, prevRows] = await Promise.all([
        aggregate(col, coreMetricsPipeline(composeMatch(apiKey, req))),
        prev
          ? aggregate(col, coreMetricsPipeline(composeMatch(apiKey, reqWithRange(prev.start, prev.end))))
          : Promise.resolve(null),
      ]);
      current = shapeCoreMetrics(currentRows[0], 0);
      previous = prevRows ? shapeCoreMetrics(prevRows[0], 0) : {};
    } else if (prev && rollupsEnabled(req.reportDb)) {
      const prevMerged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, reqWithRange(prev.start, prev.end));
      previous = prevMerged ? shapeCoreMetrics(metricsFacet(prevMerged), 0) : {};
    } else if (prev) {
      const prevRows = await aggregate(col, coreMetricsPipeline(composeMatch(apiKey, reqWithRange(prev.start, prev.end))));
      previous = shapeCoreMetrics(prevRows[0], 0);
    } else {
      previous = {};
    }
    return res.json({
      current,
      previous,
      trends: {
        totalPageViews: trendPct(current.totalPageViews, previous.totalPageViews),
        uniqueVisitors: trendPct(current.uniqueVisitors, previous.uniqueVisitors),
        bounceRate: trendPct(current.bounceRate, previous.bounceRate),
        avgSessionDuration: trendPct(current.avgSessionDuration, previous.avgSessionDuration),
      },
    });
  }));

  app.get('/analytics/page-views', guarded(async (req, res, apiKey, col) => {
    const period = String(req.query.period || req.query.range || 'daily').replace(/^\d+/, '') || 'daily';
    const normalized = period === 'hourly' || period === 'weekly' ? period : 'daily';
    const rows = await aggregate(col, pageViewsPipeline(
      composeMatch(apiKey, req, { event_name: { $in: PAGE_VIEW_EVENTS } }),
      normalized,
    ));
    return res.json(shapePageViews(rows, normalized));
  }));

  app.get('/analytics/top-pages', guarded(async (req, res, apiKey, col) => {
    const page = clampInt(req.query.page, 1, 1, 10000);
    const limit = clampInt(req.query.limit, 10, 1, 100);
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeTopPages(mergeTopPageRows(merged.topPageRows), page, limit));
      }
    }
    const rows = mergeTopPageRows(await aggregate(col, topPagesPipeline(
      composeMatch(apiKey, req, { event_name: { $in: [...PAGE_VIEW_EVENTS, ...ENGAGEMENT_EVENTS] } }),
    )));
    return res.json(shapeTopPages(rows, page, limit));
  }));

  app.get('/analytics/geographic', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, geographicPipeline(
      composeMatch(apiKey, req, { event_name: { $in: PAGE_VIEW_EVENTS } }),
    ));
    return res.json(shapeGeographic(rows));
  }));

  app.get('/analytics/device-breakdown', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, countRowsPipeline(
      composeMatch(apiKey, req, { event_name: { $in: PAGE_VIEW_EVENTS } }),
      deviceExpr(),
    ));
    return res.json({ devices: shapeNamedCounts(rows, 'device') });
  }));

  app.get('/analytics/browser-breakdown', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, browserPipeline(
      composeMatch(apiKey, req, { event_name: { $in: PAGE_VIEW_EVENTS } }),
    ));
    const facet = rows[0] || {};
    return res.json({
      browsers: shapeNamedCounts(facet.browsers, 'name'),
      operatingSystems: shapeNamedCounts(facet.operatingSystems, 'name'),
    });
  }));

  app.get('/analytics/traffic-sources', guarded(async (req, res, apiKey, col) => {
    // Grouped server-side by the few fields the classifiers read; classification
    // itself stays in JS (classifySource / referrerIdentity / extractUtm) so the
    // numbers are identical to the old per-event loop.
    const pvMatch = composeMatch(apiKey, req, { event_name: { $in: PAGE_VIEW_EVENTS } });
    const navMatch = composeMatch(apiKey, req, { event_name: { $in: ['navigation', 'route_change'] } });
    let groups;
    let pvUtmGroups;
    let navGroups;
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged && Array.isArray(merged.sourceGroups)) {
        groups = merged.sourceGroups;
        pvUtmGroups = merged.pvUtmGroups || [];
        navGroups = merged.navGroups || [];
        res.set('X-Report-Source', 'rollup');
      }
    }
    if (!groups) {
      [groups, pvUtmGroups, navGroups] = await Promise.all([
        aggregate(col, sourceGroupsPipeline(pvMatch)),
        aggregate(col, sourceGroupsPipeline({ $and: [pvMatch, utmCandidateMatch()] }, { withSession: true })),
        aggregate(col, sourceGroupsPipeline({ $and: [navMatch, utmCandidateMatch()] }, { withSession: true })),
      ]);
    }
    const asDoc = (g) => g._id || {};
    const totalVisits = groups.reduce((n, g) => n + (g.n || 0), 0);
    const srcMap = new Map();
    const refMap = new Map();
    for (const g of groups) {
      const doc = asDoc(g);
      const source = classifySource(doc.data || {}, doc);
      srcMap.set(source, (srcMap.get(source) || 0) + g.n);
      const id = referrerIdentity(doc.data || {}, doc);
      // Rows are keyed by canonical name (sources.js), so "ig" + l.instagram.com
      // merge; the grey hint shows the busiest host.
      const prev = refMap.get(id.name) || { name: id.name, channel: id.channel, visits: 0, hosts: new Map() };
      prev.visits += g.n;
      if (id.host) prev.hosts.set(id.host, (prev.hosts.get(id.host) || 0) + g.n);
      refMap.set(id.name, prev);
    }
    const topKey = (m) => [...m.entries()].reduce((best, e) => (e[1] > best[1] ? e : best), ['', 0])[0];
    const sources = withPercentage([...srcMap.entries()].sort((a, b) => b[1] - a[1]), totalVisits, 'source')
      .map((row) => ({ source: row.source, visits: row.count, percentage: row.percentage }));
    const referrers = [...refMap.values()]
      .map((row) => ({ name: row.name, channel: row.channel, host: topKey(row.hosts), visits: row.visits }))
      .sort((a, b) => b.visits - a.visits)
      .map((row) => ({ ...row, percentage: percent(row.visits, totalVisits || 1) }));
    const utmKeyOf = (doc) => {
      const utm = extractUtm(doc.data || {}, doc);
      if (!utm.utm_source || !utm.utm_medium || !utm.utm_campaign) return null;
      return { source: utm.utm_source, medium: utm.utm_medium, campaign: utm.utm_campaign,
        key: `${utm.utm_source}|${utm.utm_medium}|${utm.utm_campaign}` };
    };
    const utmMap = new Map();
    const addVisits = (u, n) => {
      const prev = utmMap.get(u.key) || { source: u.source, medium: u.medium, campaign: u.campaign, visits: 0 };
      prev.visits += n;
      utmMap.set(u.key, prev);
    };
    for (const g of groups) {
      const u = utmKeyOf(asDoc(g));
      if (u) addVisits(u, g.n);
    }
    const pageViewCampaigns = new Set();
    for (const g of pvUtmGroups) {
      const doc = asDoc(g);
      const u = utmKeyOf(doc);
      const sid = sessionIdOf(doc);
      if (u && sid) pageViewCampaigns.add(`${sid}|${u.key}`);
    }
    // Share links often land as navigation/route events whose page path still
    // contains ?utm_* while the paired page_view stored only the pathname.
    for (const g of navGroups) {
      const doc = asDoc(g);
      const u = utmKeyOf(doc);
      if (!u) continue;
      const sid = sessionIdOf(doc);
      if (sid && pageViewCampaigns.has(`${sid}|${u.key}`)) continue;
      addVisits(u, g.n);
    }
    return res.json({
      sources,
      referrers,
      utmSources: [...utmMap.values()].sort((a, b) => b.visits - a.visits),
      totalVisits,
    });
  }));

  app.get('/analytics/web-vitals', guarded(async (req, res, apiKey, col) => {
    const names = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB', 'FID'];
    const vitals = {};
    await Promise.all(names.map(async (name) => {
      vitals[name] = await loadVital(
        col,
        composeMatch(apiKey, req, { event_name: `web_vital_${name.toLowerCase()}` }),
        name,
      );
    }));
    return res.json({ vitals });
  }));

  app.get('/analytics/page-vitals', guarded(async (req, res, apiKey, col) => {
    const limit = clampInt(req.query.limit, 15, 1, 100);
    const rows = await aggregate(col, pageVitalsPipeline(composeMatch(apiKey, req, {
      event_name: { $in: ['web_vital_lcp', 'web_vital_inp', 'web_vital_fid', 'web_vital_cls'] },
    })));
    return res.json(shapePageVitals(rows, limit));
  }));

  // Outbound clicks, downloads, 404s, site search, goals, revenue, languages, screen sizes.
  app.get('/analytics/insights', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, insightsPipeline(composeMatch(apiKey, req)));
    const shaped = shapeInsights(rows[0] || {});
    shaped.downloads = mergeCountRows(shaped.downloads, 'url');
    shaped.notFound = mergeCountRows(shaped.notFound, 'page');
    return res.json(shaped);
  }));

  // "Improve your site": rules-only top fixes + improved items (all plans).
  app.get('/analytics/improvements', guarded(async (req, res, apiKey, col) => {
    const report = await loadImprovements(col, apiKey, req);
    if (report.error) return res.status(400).json(report);
    return res.json(report);
  }));

  app.get('/analytics/session-stats', guarded(async (req, res, apiKey, col) => {
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeSessionStats({
          summary: [merged.sessions],
          entry: rankPages(merged.sessionRows, 'entryPage').slice(0, 10),
          exit: rankPages(merged.sessionRows, 'exitPage').slice(0, 10),
        }));
      }
    }
    const rows = await aggregate(col, sessionStatsPipeline(composeMatch(apiKey, req)));
    return res.json(shapeSessionStats(rows[0] || {}));
  }));

  app.get('/analytics/entry-pages', guarded(async (req, res, apiKey, col) => {
    const limit = clampInt(req.query.limit, 10, 1, 100);
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeRankedPages(rankPages(merged.sessionRows, 'entryPage'), limit, 'entrances'));
      }
    }
    const rows = await aggregate(col, entryPagesPipeline(composeMatch(apiKey, req)));
    return res.json(shapeRankedPages(rows, limit, 'entrances'));
  }));

  app.get('/analytics/exit-pages', guarded(async (req, res, apiKey, col) => {
    const limit = clampInt(req.query.limit, 10, 1, 100);
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeRankedPages(rankPages(merged.sessionRows, 'exitPage'), limit, 'exits'));
      }
    }
    const rows = await aggregate(col, exitPagesPipeline(composeMatch(apiKey, req)));
    return res.json(shapeRankedPages(rows, limit, 'exits'));
  }));

  app.get('/analytics/events-trend', guarded(async (req, res, apiKey, col) => {
    // Default to the last 7 days; previous period is the same length immediately before.
    const end = req.query.endDate ? new Date(req.query.endDate) : new Date();
    const start = req.query.startDate ? new Date(req.query.startDate) : new Date(end.getTime() - 7 * 86400000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
      return res.status(400).json({ error: 'invalid date range' });
    }
    const prevStart = new Date(start.getTime() - (end.getTime() - start.getTime()));
    const rows = await aggregate(col, eventsTrendPipeline(composeMatch(apiKey, reqWithRange(prevStart, end)), start));
    return res.json(shapeEventsTrend(rows[0] || {}, { start, end }));
  }));

  app.get('/analytics/events-breakdown', guarded(async (req, res, apiKey, col) => {
    if (rollupsEnabled(req.reportDb)) {
      const merged = await loadMergedReport(col, req.reportDb, apiKey, req.reportExclusion, req);
      if (merged) {
        res.set('X-Report-Source', 'rollup');
        return res.json(shapeEventsBreakdown(breakdownFacet(merged), {
          clicksPage: clampInt(req.query.clicksPage, 1, 1, 10000),
          clicksLimit: clampInt(req.query.clicksLimit, 10, 1, 100),
          customPage: clampInt(req.query.customEventsPage, 1, 1, 10000),
          customLimit: clampInt(req.query.customEventsLimit, 10, 1, 100),
        }));
      }
    }
    const rows = await aggregate(col, eventsBreakdownPipeline(composeMatch(apiKey, req)));
    return res.json(shapeEventsBreakdown(rows[0] || {}, {
      clicksPage: clampInt(req.query.clicksPage, 1, 1, 10000),
      clicksLimit: clampInt(req.query.clicksLimit, 10, 1, 100),
      customPage: clampInt(req.query.customEventsPage, 1, 1, 10000),
      customLimit: clampInt(req.query.customEventsLimit, 10, 1, 100),
    }));
  }));

  app.get('/analytics/event-history', guarded(async (req, res, apiKey, col) => {
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const match = composeMatch(apiKey, req);
    const query = { ...(req.query || {}) };
    const search = String(query.search || '').trim();
    const pages = String(query.pages || '').split(',').map((value) => value.trim()).filter(Boolean);
    const secretSearch = Boolean(search) && maskAddress(search) !== search;
    const secretPage = pages.some((value) => !value.includes('[redacted]') && maskAddress(value) !== value);
    if (secretSearch || secretPage) {
      return res.json({
        events: [],
        total: 0,
        pages: 1,
        eventTypes: [],
        filterOptions: { countries: [], devices: [], pages: [] },
      });
    }
    const clientMatch = historyClientMatch(query);
    const unfiltered = !clientMatch || !Object.keys(clientMatch).length;
    const fieldsReady = await historyFieldsReady(col, apiKey);
    const needsStoredFields = Boolean(String(query.pages || '').trim() || String(query.countries || '').trim() || String(query.devices || '').trim());
    const loadOptions = async () => {
      if (snapshotsEnabled(req.reportDb)) {
        const optionQuery = { apiKey, page: '1', limit: '50' };
        if (req.query.startDate) optionQuery.startDate = req.query.startDate;
        if (req.query.endDate) optionQuery.endDate = req.query.endDate;
        const snap = await readSnapshot(req.reportDb, snapshotId({
          apiKey,
          route: '/analytics/event-history',
          query: optionQuery,
          exclusion: req.reportExclusion,
          plan: req.reportPlan || 'none',
        }));
        if (snap && snapshotAge(snap) <= STALE_MS && snap.body && snap.body.filterOptions) {
          return { eventTypes: snap.body.eventTypes || [], filterOptions: snap.body.filterOptions };
        }
      }
      if (allTimeRequest(req) && rollupsEnabled(req.reportDb)) {
        const rolled = await loadHistoryRollup(col, req.reportDb, apiKey, req.reportExclusion);
        if (rolled) {
          return shapeHistoryOptions({
            eventTypes: (rolled.eventTypes || []).map((value) => ({ _id: value })),
            countries: (rolled.countries || []).map((value) => ({ _id: value })),
            devices: (rolled.devices || []).map((value) => ({ _id: value })),
            pages: (rolled.pages || []).map((value) => ({ _id: value })),
          });
        }
      }
      const pipeline = fieldsReady ? eventHistoryStoredOptionsPipeline(match) : eventHistoryOptionsPipeline(match);
      const optionRows = await aggregate(col, pipeline);
      return shapeHistoryOptions(optionRows[0] || {});
    };
    const pageByIndex = async (filter, ready) => {
      if (ready) {
        return col.find(filter).sort({ hist_ts: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray();
      }
      const native = await datesAreNative(col, apiKey);
      if (native) {
        return col.find(filter).sort({ timestamp: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray();
      }
      return aggregate(col, [
        { $match: filter },
        { $addFields: { _t: eventTimeExpr() } },
        { $sort: { _t: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ]);
    };

    if (search) {
      const scanLimit = searchScanLimit();
      const stored = fieldsReady ? historyStoredMatch(query, EVENT_CATEGORIES) : {};
      const nameOnly = !fieldsReady ? historyStoredMatch({ eventType: query.eventType, categories: query.categories }, EVENT_CATEGORIES) : stored;
      const scanMatch = andMatch(match, fieldsReady ? stored : nameOnly);
      const scanned = await newestHistoryDocs(col, scanMatch, scanLimit + 1);
      const truncated = scanned.length > scanLimit;
      const window = scanned.slice(0, scanLimit).filter((doc) => {
        if (!fieldsReady && needsStoredFields) {
          const shaped = withHistoryFields(doc);
          if (query.countries && !String(query.countries).split(',').map((v) => v.trim()).includes(shaped.hist_country)) return false;
          if (query.devices && !String(query.devices).split(',').map((v) => v.trim().toLowerCase()).includes(shaped.hist_device_lc)) return false;
          if (query.pages && !String(query.pages).split(',').map((v) => v.trim()).includes(shaped.hist_page)) return false;
        }
        return docMatchesSearch(doc, search);
      });
      const total = window.length;
      const pageRows = window.slice((page - 1) * limit, page * limit);
      const options = await loadOptions();
      res.set('X-Report-Source', 'search');
      return res.json({
        events: await attachKnownEmails(col, apiKey, pageRows.map(formatHistoryEvent)),
        total,
        pages: Math.max(1, Math.ceil(total / limit) || 1),
        truncated,
        scanLimit,
        searchNote: truncated ? `showing first ${scanLimit} matches` : undefined,
        ...options,
      });
    }

    if (unfiltered || (!needsStoredFields || fieldsReady)) {
      const stored = unfiltered ? {} : historyStoredMatch(query, EVENT_CATEGORIES);
      const filter = andMatch(match, stored);
      const [pageRows, counted, options] = await Promise.all([
        pageByIndex(filter, fieldsReady),
        col.countDocuments(filter),
        loadOptions(),
      ]);
      res.set('X-Report-Source', 'index');
      return res.json({
        events: await attachKnownEmails(col, apiKey, pageRows.map(formatHistoryEvent)),
        total: counted,
        pages: Math.max(1, Math.ceil(counted / limit) || 1),
        ...options,
      });
    }

    const [optionRows, pageRows, countRows] = await Promise.all([
      aggregate(col, eventHistoryOptionsPipeline(match)),
      aggregate(col, eventHistoryPagePipeline(match, { skip: (page - 1) * limit, limit, clientMatch })),
      aggregate(col, eventHistoryCountPipeline(match, clientMatch)),
    ]);
    const total = countRows[0] ? countRows[0].n : 0;
    const options = shapeHistoryOptions(optionRows[0] || {});
    res.set('X-Report-Source', 'raw');
    return res.json({
      events: await attachKnownEmails(col, apiKey, pageRows.map(formatHistoryEvent)),
      total,
      pages: Math.max(1, Math.ceil(total / limit) || 1),
      ...options,
    });
  }));

  app.get('/analytics/session-events', guarded(async (req, res, apiKey, col) => {
    const sessionId = String(req.query.sessionId || '').trim();
    if (!sessionId) return res.json({ events: [] });
    const docs = await findEvents(col, composeMatch(apiKey, req, {
      $or: [{ session_id: sessionId }, { 'data.session_id': sessionId }],
    }), { sort: { timestamp: 1, createdAt: 1 }, limit: 500 });
    return res.json({ events: await attachKnownEmails(col, apiKey, docs.map(formatHistoryEvent)) });
  }));

  app.get('/analytics/users/:userId/events', guarded(async (req, res, apiKey, col) => {
    const userId = String(req.params.userId || '').trim();
    const docs = await findEvents(col, composeMatch(apiKey, req, {
      $or: [{ user_id: userId }, { 'data.user_id': userId }],
    }), { sort: { timestamp: -1 }, limit: 200 });
    return res.json(await attachKnownEmails(col, apiKey, docs.map(formatHistoryEvent)));
  }));

  app.get('/analytics/conversion-funnel', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, funnelPipeline(composeMatch(apiKey, req)));
    return res.json(shapeFunnel(rows));
  }));

  app.get('/analytics/funnel-events/:stepEvent', guarded(async (req, res, apiKey, col) => {
    const stepEvent = String(req.params.stepEvent || '').trim();
    const limit = clampInt(req.query.limit, 20, 1, 1000);
    const names = funnelEventNames(stepEvent);
    const filter = composeMatch(apiKey, req, { event_name: { $in: names } });
    const [total, docs] = await Promise.all([
      col.countDocuments(filter),
      findEvents(col, filter, { sort: { timestamp: -1 }, limit }),
    ]);
    const uniqueVisitors = new Set(docs.map(userIdOf).filter(Boolean)).size;
    return res.json({
      step: stepEvent,
      eventName: stepEvent,
      count: uniqueVisitors || total,
      uniqueVisitors: uniqueVisitors || total,
      events: docs.map(formatHistoryEvent),
      pagination: { page: 1, limit, total },
    });
  }));

  app.get('/analytics/form-interactions', guarded(async (req, res, apiKey, col) => {
    const page = clampInt(req.query.page, 1, 1, 10000);
    const limit = clampInt(req.query.limit, 10, 1, 100);
    const rows = await aggregate(col, formPipeline(composeMatch(apiKey, req, {
      event_name: { $in: FORM_EVENTS },
    })));
    return res.json(shapeForms(rows, page, limit));
  }));

  app.get('/analytics/tooltip-insights', guarded(async (req, res, apiKey, col) => {
    const page = clampInt(req.query.page, 1, 1, 10000);
    const limit = clampInt(req.query.limit, 10, 1, 100);
    const rows = await aggregate(col, tooltipPipeline(composeMatch(apiKey, req, { event_name: 'tooltip_view' })));
    return res.json(shapeTooltips(rows, page, limit));
  }));

  app.get('/analytics/attribution', guarded(async (req, res, apiKey, col) => {
    // Compact projection (source/UTM inputs + session + time) instead of full
    // documents; the session logic below is unchanged.
    const docs = await aggregate(col, attributionInputsPipeline(composeMatch(apiKey, req)));
    const sessions = [...groupSessions(docs).values()];
    const firstTouch = topCounts(sessions, (s) => {
      const first = s.events[0];
      const fromFirst = classifySource(first?.data || {}, first);
      if (fromFirst !== 'Direct') return fromFirst;
      return classifySource(s.attribution || {});
    });
    const lastTouch = topCounts(sessions, (s) => {
      const last = s.events.at(-1);
      const fromLast = classifySource(last?.data || {}, last);
      if (fromLast !== 'Direct') return fromLast;
      return classifySource(s.attribution || {});
    });
    const linearMap = new Map();
    for (const session of sessions) {
      const sources = [...new Set(session.events.map((e) => classifySource(e.data || {}, e)))];
      const share = sources.length ? 1 / sources.length : 0;
      for (const source of sources) {
        linearMap.set(source, (linearMap.get(source) || 0) + share);
      }
    }
    const toEntries = (ranked, total) => ranked.map(([source, value]) => ({
      source,
      value: Math.round(value * 10) / 10,
      percentage: percent(value, total || 1),
    }));
    return res.json({
      totalSessions: sessions.length,
      firstTouch: toEntries(firstTouch, sessions.length),
      lastTouch: toEntries(lastTouch, sessions.length),
      linear: [...linearMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([source, value]) => ({
          source,
          value: Math.round(value * 10) / 10,
          percentage: percent(value, sessions.length || 1),
        })),
    });
  }));

  app.get('/analytics/cohort-retention', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, cohortPipeline(composeMatch(apiKey, req, {
      event_name: { $in: PAGE_VIEW_EVENTS },
    })));
    return res.json({ cohorts: buildCohortRows(rows) });
  }));

  app.get('/analytics/user-paths', guarded(async (req, res, apiKey, col) => {
    const limit = clampInt(req.query.limit, 15, 1, 100);
    const rows = await aggregate(col, userPathsPipeline(composeMatch(apiKey, req, {
      event_name: { $in: PAGE_VIEW_EVENTS },
    })));
    return res.json(shapeUserPaths(rows, limit));
  }));

  app.get('/analytics/error-tracking', guarded(async (req, res, apiKey, col) => {
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const rows = await aggregate(col, errorPipeline(composeMatch(apiKey, req, {
      event_name: { $in: ERROR_EVENTS },
    })));
    return res.json(shapeErrors(rows, limit));
  }));

  app.get('/analytics/rage-dead-clicks', guarded(async (req, res, apiKey, col) => {
    const rows = await aggregate(col, ragePipeline(composeMatch(apiKey, req, {
      event_name: { $in: ['rage_click', 'dead_click'] },
    })));
    const facet = rows[0] || {};
    return res.json({
      rageClicks: shapeRageRows(facet.rage),
      deadClicks: shapeRageRows(facet.dead),
    });
  }));

  // Drill-down for the Events page friction tiles: kind=rage|dead|abandon|errors.
  app.get('/analytics/friction-details', guarded(async (req, res, apiKey, col) => {
    const kind = String(req.query.kind || '');
    if (!FRICTION_DETAIL_EVENTS[kind]) return res.status(400).json({ error: 'kind must be rage, dead, abandon or errors' });
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const rows = await aggregate(col, frictionDetailPipeline(composeMatch(apiKey, req, {
      event_name: { $in: FRICTION_DETAIL_EVENTS[kind] },
    }), kind));
    return res.json(shapeFrictionDetail(rows[0] || {}, kind, { limit }));
  }));

  app.get('/analytics/realtime-events', guarded(async (req, res, apiKey, col) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const recent = await findEvents(col, composeMatch(apiKey, { query: {} }), {
      sort: { timestamp: -1, createdAt: -1 },
      limit: 15,
    });
    for (const doc of recent.slice().reverse()) {
      res.write(`data: ${JSON.stringify(formatHistoryEvent(doc))}\n\n`);
    }
    const timer = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);
    if (typeof timer.unref === 'function') timer.unref();
    const stop = () => {
      clearInterval(timer);
      if (!res.writableEnded) res.end();
    };
    req.on('close', stop);
    res.on('close', stop);
  }));
}

module.exports = {
  registerMetricRoutes,
  computeCoreMetrics,
  pageViewsTrend,
  groupSessions,
  reportScope,
};
