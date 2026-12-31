'use strict';

/**
 * Small precomputed dashboard responses.
 *
 * A request reads one snapshot document. The background refresher recomputes
 * snapshots about once a minute. A missing or very stale snapshot is computed
 * on the request and stored. Snapshot keys include the site, report, range,
 * owner-exclusion variant, and plan.
 */

const SNAPSHOT_COLLECTION = 'report_snapshots';
const LEASE_COLLECTION = 'report_snapshot_leases';
const FRESH_MS = 60 * 1000;
const STALE_MS = 5 * 60 * 1000;
const MAX_STALE_MS = 30 * 60 * 1000;
const LEASE_MS = 90 * 1000;

const SNAPSHOT_REPORTS = new Set([
  '/analytics/metrics',
  '/analytics/metrics-comparison',
  '/analytics/events-breakdown',
  '/analytics/top-pages',
  '/analytics/traffic-sources',
  '/analytics/session-stats',
  '/analytics/entry-pages',
  '/analytics/exit-pages',
  '/analytics/event-history',
  '/analytics/insights',
]);

function snapshotsEnabled(db) {
  if (String(process.env.REPORT_SNAPSHOTS || '1') === '0') return false;
  const col = db && typeof db.collection === 'function' ? db.collection('events') : null;
  return Boolean(col && col.dbName);
}

function snapshotCol(db) {
  return db.collection(SNAPSHOT_COLLECTION);
}

function rangeKey(query) {
  const start = query && query.startDate ? String(query.startDate) : '';
  const end = query && query.endDate ? String(query.endDate) : '';
  if (!start && !end) return 'all';
  return `${start}|${end}`;
}

function queryKey(query) {
  return Object.keys(query || {})
    .filter((key) => key !== 'apiKey' && key !== 'apikey')
    .sort()
    .map((key) => `${key}=${JSON.stringify(query[key])}`)
    .join('&');
}

function snapshotEligible(route, query) {
  if (!SNAPSHOT_REPORTS.has(route)) return false;
  if (route !== '/analytics/event-history') return true;
  const q = query || {};
  const page = String(q.page || '1');
  const limit = String(q.limit || '50');
  const filtered = ['search', 'pages', 'countries', 'devices', 'categories', 'eventType']
    .some((key) => String(q[key] || '').trim());
  return page === '1' && limit === '50' && !filtered;
}

function snapshotId({ apiKey, route, query, exclusion, plan }) {
  return [
    apiKey,
    route,
    rangeKey(query),
    queryKey(query),
    JSON.stringify(exclusion || {}),
    plan || 'none',
  ].join('\n');
}

async function ensureSnapshotIndexes(db) {
  if (!snapshotsEnabled(db)) return;
  await snapshotCol(db).createIndex({ apiKey: 1, refreshedAt: -1 }, { name: 'report_snapshots_site_refreshed' });
}

async function readSnapshot(db, id) {
  const doc = await snapshotCol(db).findOne({ _id: id });
  if (doc) {
    snapshotCol(db).updateOne({ _id: id }, { $set: { lastReadAt: new Date() } }).catch(() => {});
  }
  return doc;
}

async function writeSnapshot(db, doc) {
  await snapshotCol(db).updateOne(
    { _id: doc._id },
    { $set: doc },
    { upsert: true },
  );
}

function snapshotAge(doc, now = Date.now()) {
  if (!doc || !doc.refreshedAt) return Infinity;
  return now - new Date(doc.refreshedAt).getTime();
}

async function acquireLease(db, owner, now = new Date()) {
  const leases = db.collection(LEASE_COLLECTION);
  try {
    const result = await leases.findOneAndUpdate(
      {
        _id: 'refresher',
        $or: [{ expiresAt: { $lte: now } }, { owner }],
      },
      { $set: { owner, expiresAt: new Date(now.getTime() + LEASE_MS), updatedAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    const doc = result && result.value ? result.value : result;
    return Boolean(doc && doc.owner === owner);
  } catch (err) {
    if (err && err.code === 11000) return false;
    throw err;
  }
}

function zonedYmd(timeZone, now) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return fmt.format(now);
}

function addYmd(ymd, days) {
  const [year, month, day] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

function zonedMidnightForYmd(timeZone, ymd) {
  const noon = new Date(`${ymd}T12:00:00.000Z`);
  for (let shift = -36; shift <= 36; shift += 1) {
    const candidate = new Date(noon.getTime() + shift * 3600000);
    if (zonedYmd(timeZone, candidate) !== ymd) continue;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(candidate);
    const hour = Number(parts.find((part) => part.type === 'hour').value);
    const minute = Number(parts.find((part) => part.type === 'minute').value);
    const second = Number(parts.find((part) => part.type === 'second').value);
    if (hour === 0 && minute === 0 && second === 0) return candidate;
  }
  return zonedMidnightUtc(timeZone, noon);
}

function zonedRange(timeZone, days, now = new Date()) {
  const today = zonedYmd(timeZone, now);
  const startDay = addYmd(today, -(days - 1));
  const start = zonedMidnightForYmd(timeZone, startDay);
  const end = new Date(zonedMidnightForYmd(timeZone, addYmd(today, 1)).getTime() - 1);
  return { startDate: start.toISOString(), endDate: end.toISOString() };
}

function zonedMidnightUtc(timeZone, now) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offset = asUtc - now.getTime();
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - offset);
}

function warmupQueries(now = new Date()) {
  const ranges = [{}];
  for (const zone of ['UTC', 'America/Toronto']) {
    ranges.push(zonedRange(zone, 1, now));
    ranges.push(zonedRange(zone, 7, now));
    ranges.push(zonedRange(zone, 30, now));
  }
  return ranges;
}

const WARM_REPORTS = [
  { path: '/analytics/metrics', query: {} },
  { path: '/analytics/metrics-comparison', query: {} },
  { path: '/analytics/events-breakdown', query: {} },
  { path: '/analytics/top-pages', query: { page: '1', limit: '10' } },
  { path: '/analytics/traffic-sources', query: {} },
  { path: '/analytics/session-stats', query: {} },
  { path: '/analytics/entry-pages', query: { limit: '10' } },
  { path: '/analytics/exit-pages', query: { limit: '10' } },
  { path: '/analytics/insights', query: {} },
  { path: '/analytics/event-history', query: { page: '1', limit: '50' } },
];

async function listWarmTargets(db) {
  const keys = await db.collection(process.env.API_KEYS_COLLECTION || 'api_keys').find(
    {},
    { projection: { apiKey: 1, plan: 1 } },
  ).toArray();
  const fromEvents = await db.collection(process.env.EVENTS_COLLECTION || 'events').distinct('apiKey');
  const byKey = new Map();
  for (const key of fromEvents.filter(Boolean)) byKey.set(key, { apiKey: key, plan: 'none' });
  for (const doc of keys) {
    if (!doc.apiKey) continue;
    byKey.set(doc.apiKey, { apiKey: doc.apiKey, plan: doc.plan ? String(doc.plan) : 'none' });
  }
  return [...byKey.values()];
}

function yieldToLiveRequests() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function snapshotIsFresh(db, { apiKey, path, query, plan, now }) {
  const doc = await snapshotCol(db).findOne({
    apiKey,
    route: path,
    plan: plan || 'none',
    query,
  }, { projection: { refreshedAt: 1 } });
  if (!doc || !doc.refreshedAt) return false;
  return now.getTime() - new Date(doc.refreshedAt).getTime() < FRESH_MS;
}

async function refreshSnapshots(db, { compute, owner = `pid-${process.pid}`, now = new Date(), force = false, warm = true } = {}) {
  if (!snapshotsEnabled(db)) return { refreshed: 0, skipped: true };
  const leased = force || await acquireLease(db, owner, now);
  if (!leased) return { refreshed: 0, leased: false };
  let refreshed = 0;
  const runOne = async (job) => {
    if (!force && await snapshotIsFresh(db, { ...job, now })) return;
    await acquireLease(db, owner, new Date());
    await compute(job);
    refreshed += 1;
    await yieldToLiveRequests();
  };
  if (warm) {
    const targets = await listWarmTargets(db);
    const ranges = warmupQueries(now);
    for (const target of targets) {
      for (const report of WARM_REPORTS) {
        for (const range of ranges) {
          const query = { apiKey: target.apiKey, ...report.query, ...range };
          await runOne({ apiKey: target.apiKey, path: report.path, query, plan: target.plan });
        }
      }
    }
  }
  const recent = await snapshotCol(db).find({
    lastReadAt: { $gte: new Date(now.getTime() - 24 * 3600 * 1000) },
    refreshedAt: { $lte: new Date(now.getTime() - 50 * 1000) },
  }).toArray();
  for (const doc of recent) {
    await runOne({ apiKey: doc.apiKey, path: doc.route, query: doc.query || { apiKey: doc.apiKey }, plan: doc.plan });
  }
  return { refreshed, leased: true };
}

function startSnapshotRefresher(db, compute) {
  if (!snapshotsEnabled(db)) return null;
  let warmed = false;
  let running = false;
  let lastStarted = 0;
  const tick = () => {
    if (running) return;
    if (Date.now() - lastStarted < FRESH_MS && warmed) return;
    running = true;
    lastStarted = Date.now();
    const warm = !warmed;
    warmed = true;
    refreshSnapshots(db, { compute, warm }).catch((err) => {
      const cause = err && err.cause ? (err.cause.code || err.cause.message || String(err.cause)) : '';
      console.error('[analytics-api] snapshot refresh failed', err && err.message ? err.message : err, cause);
    }).finally(() => {
      running = false;
    });
  };
  tick();
  const timer = setInterval(tick, FRESH_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return { timer, kick: tick };
}

module.exports = {
  SNAPSHOT_COLLECTION,
  FRESH_MS,
  STALE_MS,
  MAX_STALE_MS,
  snapshotsEnabled,
  snapshotEligible,
  snapshotId,
  rangeKey,
  ensureSnapshotIndexes,
  readSnapshot,
  writeSnapshot,
  snapshotAge,
  acquireLease,
  refreshSnapshots,
  startSnapshotRefresher,
  warmupQueries,
  WARM_REPORTS,
};
