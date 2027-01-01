'use strict';

/**
 * Pulzivo Analytics Node API — ingest, key validate, dashboard metrics.
 *
 * Distinct from Cloud Run service `analytics` (Pulzivo marketing SPA).
 * Matches App Engine analytics-dot-node-server-apis /analytics/log behavior:
 *   OPTIONS -> 204 + CORS
 *   POST    -> 200 {"status":"ok"} after save; 503 when the save must be retried
 *   GET     -> 404
 */

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { MongoClient } = require('mongodb');
const { buildDateFilter, toDate, mergeUtmAttribution, withDerivedCountry, sanitizeIngestUrls, readEventId } = require('./query');
const { registerMetricRoutes, reportScope } = require('./metrics');
const { isCrawlerUserAgent, createRateGuard } = require('./bots');
const { loadExclusionRules, isExcludedEvent, exclusionMatch } = require('./owner-exclusion');
const { ensureEventIndexes } = require('./indexes');
const { persistEvents, lookupStoredEventIds, idKey } = require('./ingest');
const { ensureRollupIndexes } = require('./report-rollups');
const { ensureSnapshotIndexes, startSnapshotRefresher } = require('./report-snapshots');
const { invokeReport } = require('./report-invoke');
const { maskEvent, maskAddress, maskResponse, safeLogValue } = require('./mask-secrets');
const { withHistoryFields } = require('./history-fields');
const { firstPartyProxyIp } = require('./first-party-proxy');

const DEFAULT_ORIGINS = [
  'https://tabletennistube.com',
  'https://www.tabletennistube.com',
  'https://pulzivo.com',
  'http://pulzivo.com',
  'https://www.pulzivo.com',
  'http://www.pulzivo.com',
  // `ng serve` (angular.json port 4201). Other loopback ports are allowed too.
  'http://localhost:4201',
  'http://127.0.0.1:4201',
];

const CORS_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Requested-With',
  'x-api-key',
  'apiKey',
  'Cache-Control',
  'Pragma',
  'Expires',
  'Accept',
];

function parseOrigins(raw) {
  const fromEnv = !raw || !String(raw).trim()
    ? []
    : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  // Marketing origins stay allowed even if CORS_ORIGINS is a partial override.
  return [...new Set([...DEFAULT_ORIGINS, ...fromEnv])];
}

function isLoopbackOrigin(origin) {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function originAllowed(origin, allowedOrigins) {
  if (!origin) return true;
  if (allowedOrigins.has(origin)) return true;
  return isLoopbackOrigin(origin);
}

function mongoUri() {
  return process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL || '';
}

function mongoDbName() {
  return process.env.MONGODB_DB || process.env.MONGO_DB || 'analytics';
}

function apiKeysCollectionName() {
  return process.env.API_KEYS_COLLECTION || 'api_keys';
}

function eventsCollectionName() {
  return process.env.EVENTS_COLLECTION || 'events';
}


function normalizePagePath(page) {
  if (typeof page !== 'string') return page;
  let p = page;
  for (let i = 0; i < 3; i++) {
    p = p
      .replace(/%0A/gi, '')
      .replace(/%0D/gi, '')
      .replace(/%09/gi, '')
      .replace(/\r/g, '')
      .replace(/\n/g, '')
      .replace(/\t/g, '');
  }
  p = p.trim();
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p || '/';
}

// Date matching lives in query.js so numeric ingest timestamps are included.

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hostnameFromOrigin(origin) {
  if (!origin) return '';
  try {
    return new URL(origin).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return String(origin).replace(/^www\./, '').toLowerCase();
  }
}

async function resolveApiKeyFromRequest(db, req) {
  const q = String(req.query.apiKey || req.query.apikey || req.headers['x-api-key'] || '').trim();
  if (q && q !== 'unknown') return q;
  if (!db) return '';
  const host = hostnameFromOrigin(req.headers.origin || req.headers.referer || req.headers.referrer || '');
  if (!host) return '';
  const doc = await db.collection(apiKeysCollectionName()).findOne({
    isActive: { $ne: false },
    isDeleted: { $ne: true },
    allowedDomains: {
      $elemMatch: {
        $regex: `^(https?://)?(www\\.)?${escapeRegex(host)}/?$`,
        $options: 'i',
      },
    },
  });
  return doc?.apiKey || '';
}

function createApp(options = {}) {
  const allowedOrigins = new Set(options.origins || parseOrigins(process.env.CORS_ORIGINS));
  const db = options.db || null;
  const snapshotToken = options.snapshotToken || '';

  const app = express();
  // Cloud Run may freeze CPU between requests, so the minute timer alone
  // cannot keep snapshot refresh moving. Incoming traffic starts a refresh
  // while the request still has CPU, without waiting for that refresh.
  app.use((req, res, next) => {
    if (typeof options.kickSnapshotRefresh === 'function') options.kickSnapshotRefresh();
    next();
  });
  // Cloud Run sits behind a single Google Frontend hop.
  app.set('trust proxy', 1);
  // First-party proxy: trust X-PZ-Client-IP only with the site's derived proxy key.
  app.use(firstPartyProxyIp);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'https:', 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
        upgradeInsecureRequests: [],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }));
  // Restore Express signature to match AE analytics (x-powered-by: Express).
  app.use((_req, res, next) => {
    res.setHeader('X-Powered-By', 'Express');
    next();
  });

  // Dynamic options so preflight echoes whatever headers the dashboard sends
  // (Authorization from the auth interceptor, plus the fixed list).
  app.use(cors((req, callback) => {
    const origin = req.headers.origin;
    const allowed = originAllowed(origin, allowedOrigins);
    const requested = String(req.headers['access-control-request-headers'] || '')
      .split(',')
      .map((header) => header.trim())
      .filter(Boolean);
    const seen = new Set(CORS_HEADERS.map((header) => header.toLowerCase()));
    const allowedHeaders = [...CORS_HEADERS];
    for (const header of requested) {
      if (!seen.has(header.toLowerCase())) {
        seen.add(header.toLowerCase());
        allowedHeaders.push(header);
      }
    }
    callback(null, {
      origin: allowed,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders,
      optionsSuccessStatus: 204,
      maxAge: 86400,
      credentials: false,
    });
  }));

  app.use(express.json({ limit: '1mb' }));
  app.use(express.text({ type: ['text/plain', 'text/*'], limit: '1mb' }));

  app.use(rateLimit({
    windowMs: 60 * 1000,
    limit: Number(process.env.RATE_LIMIT_PER_MINUTE || 200),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { trustProxy: false },
  }));

  // cors() ends allowed preflights. This catches every other OPTIONS (including
  // /analytics/* when the origin is not allowlisted) so the browser gets 204
  // instead of an HTML 404 with no CORS headers.
  app.use((req, res, next) => {
    if (req.method !== 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (origin && originAllowed(origin, allowedOrigins)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', CORS_HEADERS.join(','));
    res.setHeader('Access-Control-Max-Age', '86400');
    res.status(204).end();
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'pulzivo-analytics-api',
      mongo: Boolean(db),
    });
  });

  app.get('/', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'pulzivo-analytics-api',
      endpoints: [
        '/analytics/log',
        '/analytics/public-stats',
        '/analytics/page-stats',
        '/analytics/metrics',
        '/analytics/page-views',
        '/analytics/event-history',
        '/api-keys/:apiKey/validate',
        '/health',
      ],
    });
  });

  app.get('/api-keys/:apiKey/validate', async (req, res) => {
    const apiKey = String(req.params.apiKey || '').trim();
    if (!apiKey || apiKey === 'unknown') {
      return res.status(401).json({ valid: false, message: 'Invalid API key' });
    }

    if (!db) {
      return res.status(503).json({ valid: false, message: 'API key store unavailable' });
    }

    try {
      const doc = await db.collection(apiKeysCollectionName()).findOne({
        apiKey,
        isActive: { $ne: false },
        isDeleted: { $ne: true },
      });
      if (!doc) {
        return res.status(401).json({ valid: false, message: 'Invalid API key' });
      }
      return res.status(200).json({
        valid: true,
        plan: doc.plan || 'free',
        userId: doc.userId || null,
        name: doc.name || '',
        limits: doc.limits || { daily: null, monthly: null, rateLimitPerMinute: null },
      });
    } catch (err) {
      console.error('[analytics-api] validate failed', safeLogValue(err));
      return res.status(503).json({ valid: false, message: 'API key store unavailable' });
    }
  });


  // Site-wide public counters (footer / header visits)
  app.get('/analytics/public-stats', async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: 'stats unavailable' });
      }
      const apiKey = await resolveApiKeyFromRequest(db, req);
      if (!apiKey) {
        return res.status(400).json({ error: 'apiKey query param required' });
      }
      const rules = await loadExclusionRules(db, apiKey, { keysCollection: apiKeysCollectionName() });
      const events = reportScope(db.collection(eventsCollectionName()), exclusionMatch(rules));
      const [totalPageViews, scriptCopied] = await Promise.all([
        events.countDocuments({ apiKey, event_name: 'page_view' }),
        events.countDocuments({ apiKey, event_name: 'script_copied' }),
      ]);
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=60');
      return res.json({ totalPageViews, scriptCopied });
    } catch (err) {
      console.error('[analytics-api] public-stats failed', safeLogValue(err));
      return res.status(500).json({ error: 'stats failed' });
    }
  });

  // Per-path counters (articles / tournaments). Tournament root paths use prefix match.
  app.get('/analytics/page-stats', async (req, res) => {
    try {
      if (!db) {
        return res.status(503).json({ error: 'stats unavailable' });
      }
      const apiKey = await resolveApiKeyFromRequest(db, req);
      const rawPath = String(req.query.path || '').trim();
      if (!rawPath) {
        return res.status(400).json({ error: 'path query param required' });
      }

      let decodedPath = rawPath;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        decodedPath = rawPath;
      }
      const normalizedPath = maskAddress(normalizePagePath(decodedPath.split('?')[0]));

      const truthy = (value) => {
        const v = String(value ?? '').trim().toLowerCase();
        return v === '1' || v === 'true' || v === 'yes' || v === 'prefix' || v === 'recursive';
      };
      const matchRaw = String(req.query.match || '').trim().toLowerCase();
      const wantsPrefix =
        matchRaw === 'prefix' ||
        truthy(req.query.prefix) ||
        truthy(req.query.includeChildren) ||
        truthy(req.query.recursive);
      const isTournamentRoot = /^\/tournaments\/[^/]+$/.test(normalizedPath);
      const usePrefix = matchRaw === 'exact' ? false : (wantsPrefix || isTournamentRoot);
      const matchMode = usePrefix ? 'prefix' : 'exact';

      if (!apiKey) {
        return res.status(400).json({ error: 'apiKey query param required' });
      }
      const dateFilter = buildDateFilter(req);
      const rules = await loadExclusionRules(db, apiKey, { keysCollection: apiKeysCollectionName() });
      const events = reportScope(db.collection(eventsCollectionName()), exclusionMatch(rules));
      const secretPath = String(normalizedPath).includes('[redacted]');
      const readablePrefix = secretPath ? normalizedPath.split('[redacted]')[0] : normalizedPath;
      const countMasked = async (eventName) => {
        const base = { apiKey, event_name: eventName, ...dateFilter };
        if (secretPath) {
          // Count in Mongo. Do not load page rows into Node on this public route.
          const prefixRegex = usePrefix
            ? `^${escapeRegex(readablePrefix)}`
            : `^${escapeRegex(readablePrefix)}[^/?#]+/?$`;
          return events.countDocuments({ ...base, 'data.page': { $regex: prefixRegex, $options: 'i' } });
        }
        if (usePrefix) {
          const prefixRegex = `^${escapeRegex(normalizedPath)}(?:/.*)?$`;
          return events.countDocuments({ ...base, 'data.page': { $regex: prefixRegex, $options: 'i' } });
        }
        return events.countDocuments({
          ...base,
          'data.page': { $in: [normalizedPath, `${normalizedPath}/`] },
        });
      };
      const [totalPageViews, totalShares] = await Promise.all([
        countMasked('page_view'),
        countMasked('article_share'),
      ]);

      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.set('Pragma', 'no-cache');
      return res.json(maskResponse({
        path: normalizedPath,
        match: matchMode,
        totalPageViews,
        pageViews: totalPageViews,
        count: totalPageViews,
        totalShares,
        shares: totalShares,
      }));
    } catch (err) {
      console.error('[analytics-api] page-stats failed', safeLogValue(err));
      return res.status(500).json({ error: 'stats failed' });
    }
  });

  registerMetricRoutes(app, { db, reportCacheTtlMs: options.reportCacheTtlMs, snapshotToken });

  const rateGuard = createRateGuard({
    limit: Number.parseInt(process.env.VISITOR_EVENT_LIMIT_PER_MIN, 10) || 300,
  });
  const persistIngest = async (req, res) => {
    const { kept: uaFree, dropped } = dropCrawlerEvents(normalizeEvents(req), req.get('user-agent'));
    if (dropped) console.log(`[analytics-api] dropped ${dropped} crawler event(s)`);
    let storedIds = new Set();
    if (db) {
      try {
        storedIds = await lookupStoredEventIds(db.collection(eventsCollectionName()), uaFree);
      } catch (err) {
        console.error('[analytics-api] stored event id lookup failed', safeLogValue(err));
        return res.status(503).json({ status: 'error', retry: true, error: 'event store unavailable' });
      }
    }
    const { fresh, replayed } = splitStoredRetries(uaFree, storedIds);
    const { kept: botFree, dropped: flooded } = rateGuard(fresh);
    if (flooded) console.log(`[analytics-api] dropped ${flooded} event(s) over the per-visitor rate limit`);
    const events = await dropExcludedEvents(db, [...replayed, ...botFree]);
    if (events.length) {
      if (!db) {
        return res.status(503).json({ status: 'error', retry: true, error: 'event store unavailable' });
      }
      try {
        const now = new Date();
        const docs = events.map(withDerivedCountry).map((event) => withHistoryFields(maskEvent({
          ...event,
          receivedAt: now,
          createdAt: event.createdAt ? new Date(event.createdAt) : now,
        })));
        await persistEvents(db, docs, storedIds);
      } catch (err) {
        console.error('[analytics-api] event insert failed', safeLogValue(err));
        return res.status(503).json({ status: 'error', retry: true, error: 'event save failed' });
      }
    }
    if (flooded) {
      return res.status(429).json({ status: 'error', retry: true, error: 'rate limited' });
    }
    return res.status(200).json({ status: 'ok' });
  };

  app.post('/analytics/log', persistIngest);
  app.post('/analytics/events', persistIngest);

  app.use((req, res) => {
    res.status(404).type('html').send(
      `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Error</title>
</head>
<body>
<pre>Cannot ${req.method} ${req.path}</pre>
</body>
</html>`
    );
  });

  return app;
}

function parseMaybeJson(body) {
  if (body == null) return null;
  if (typeof body === 'object') return body;
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

/** Visible click text: short, never email-like or digits-only (defence in depth; the tracker already filters). */
function safeClickText(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!text || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(text) || /^[\d\s()+.,:/#-]+$/.test(text)) return '';
  return text;
}

function normalizeEvents(req) {
  const parsed = parseMaybeJson(req.body);
  const queryKey = req.query && (req.query.apiKey || req.query.apikey);
  let list = [];
  let envelopeKey = queryKey;

  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && Array.isArray(parsed.events)) {
    list = parsed.events;
    envelopeKey = parsed.apiKey || parsed.service || envelopeKey;
  } else if (parsed && parsed.event_name) {
    list = [parsed];
    envelopeKey = parsed.apiKey || parsed.service || envelopeKey;
  }

  return list
    .filter((event) => event && typeof event === 'object')
    .map((event) => {
      const service = event.service || event.apiKey || envelopeKey || null;
      const rawData = event.data && typeof event.data === 'object' && !Array.isArray(event.data) ? event.data : event;
      const page = event.page || rawData.page || null;
      const data = mergeUtmAttribution(rawData, {
        page,
        url: event.url || event.href || rawData.url || rawData.href || null,
        href: event.href || null,
        route: event.route || null,
        utm_source: event.utm_source,
        utm_medium: event.utm_medium,
        utm_campaign: event.utm_campaign,
        utm_content: event.utm_content,
        utm_term: event.utm_term,
      });
      if (Object.prototype.hasOwnProperty.call(data, 'text')) data.text = safeClickText(data.text);
      const masked = maskEvent({
        event_name: event.event_name || event.eventType || event.name || 'unknown',
        user_id: event.user_id || event.userId || null,
        user_email: event.user_email || event.userEmail || null,
        data,
        service,
        apiKey: service,
        page,
        session_id: event.session_id || data.session_id || null,
        timestamp: toDate(event.timestamp || data.timestamp) || new Date(),
      });
      const eventId = readEventId(event);
      if (eventId) masked.event_id = eventId;
      return sanitizeIngestUrls(masked);
    });
}

/**
 * Known crawlers never count in stats. If the request itself comes from a
 * crawler every event is dropped; otherwise drop events whose tracked
 * data.userAgent is a crawler. The caller still answers 200 so trackers
 * do not retry.
 */
/** Drop owner/internal events (by email or user_id) before they are stored. */
async function dropExcludedEvents(db, events) {
  const list = Array.isArray(events) ? events : [];
  if (!list.length) return list;
  const rulesByKey = new Map();
  const kept = [];
  for (const event of list) {
    const key = event.apiKey || '';
    if (!rulesByKey.has(key)) {
      rulesByKey.set(key, await loadExclusionRules(db, key, { keysCollection: apiKeysCollectionName() }));
    }
    if (!isExcludedEvent(event, rulesByKey.get(key))) kept.push(event);
  }
  const excluded = list.length - kept.length;
  if (excluded) console.log(`[analytics-api] dropped ${excluded} owner-excluded event(s)`);
  return kept;
}

/**
 * A retry of an event_id that is already stored must not count again toward
 * the per-visitor rate limit. New or unknown ids still count, so a client
 * cannot get past the limit by inventing ids. Events with no id always count.
 */
function splitStoredRetries(events, storedIds) {
  const list = Array.isArray(events) ? events : [];
  const seen = storedIds instanceof Set ? storedIds : new Set();
  if (!list.length || !seen.size) return { fresh: list, replayed: [] };
  const fresh = [];
  const replayed = [];
  for (const event of list) {
    if (event && event.event_id && seen.has(idKey(event))) replayed.push(event);
    else fresh.push(event);
  }
  return { fresh, replayed };
}

function dropCrawlerEvents(events, requestUserAgent) {
  const list = Array.isArray(events) ? events : [];
  if (isCrawlerUserAgent(requestUserAgent)) return { kept: [], dropped: list.length };
  const kept = list.filter((event) => !isCrawlerUserAgent(event?.data?.userAgent));
  return { kept, dropped: list.length - kept.length };
}

async function connectMongo() {
  const uri = mongoUri();
  if (!uri) {
    console.warn('[analytics-api] No MONGODB_URI/MONGO_URI — ingest will return a retryable error');
    return { client: null, db: null };
  }
  const client = new MongoClient(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db(mongoDbName());
  console.log(`[analytics-api] Mongo connected db=${mongoDbName()}`);
  return { client, db };
}

async function start() {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  let client = null;
  let db = null;
  try {
    ({ client, db } = await connectMongo());
  } catch (err) {
    console.error('[analytics-api] Mongo connect failed; ingest will return a retryable error', safeLogValue(err));
  }
  const snapshotToken = crypto.randomBytes(16).toString('hex');
  const refreshHook = { kick: null };
  const app = createApp({
    db,
    snapshotToken,
    kickSnapshotRefresh: () => {
      if (refreshHook.kick) refreshHook.kick();
    },
  });
  if (db) {
    // Do not await: index builds must not hold the startup probe.
    // createIndex is idempotent and does not rewrite event documents.
    ensureEventIndexes(db).catch((err) => {
      console.error('[analytics-api] ensure indexes failed', safeLogValue(err));
    });
    ensureRollupIndexes(db).catch((err) => {
      console.error('[analytics-api] ensure rollup indexes failed', safeLogValue(err));
    });
    ensureSnapshotIndexes(db).catch((err) => {
      console.error('[analytics-api] ensure snapshot indexes failed', safeLogValue(err));
    });
  }
  const server = app.listen(port, host, () => {
    console.log(`[analytics-api] listening on ${host}:${port}`);
  });
  if (db) {
    const refresher = startSnapshotRefresher(db, async ({ apiKey, path, query }) => {
      const result = await invokeReport(app, {
        path,
        query: { ...(query || {}), apiKey },
        headers: { 'X-Internal-Snapshot': snapshotToken, 'X-Snapshot-Refresh': '1' },
      });
      if (result.status !== 200) {
        const err = new Error(`snapshot compute failed status=${result.status}`);
        err.cause = result.body.slice(0, 180);
        throw err;
      }
    });
    refreshHook.kick = refresher && refresher.kick;
  }
  const shutdown = async () => {
    server.close();
    if (client) await client.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error(safeLogValue(err));
    process.exit(1);
  });
}

module.exports = {
  createApp,
  start,
  parseOrigins,
  originAllowed,
  DEFAULT_ORIGINS,
  normalizeEvents,
  dropCrawlerEvents,
  dropExcludedEvents,
  buildDateFilter,
  toDate,
  persistEvents,
};
