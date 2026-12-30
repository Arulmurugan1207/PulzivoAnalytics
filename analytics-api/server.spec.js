'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, DEFAULT_ORIGINS, parseOrigins, normalizeEvents, dropCrawlerEvents, buildDateFilter } = require('./server');
const { createMemoryDb, matches } = require('./memory-db');
const { extractUtm, classifySource } = require('./query');
const { seedOwner } = require('./test-auth');

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, url: `http://127.0.0.1:${port}` });
    });
    server.on('error', reject);
  });
}

async function withServer(app, fn) {
  const { server, url } = await listen(app);
  try {
    return await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('OPTIONS /analytics/log is 204 with CORS for tabletennistube.com', async () => {
  await withServer(createApp(), async (url) => {
    const res = await fetch(`${url}/analytics/log`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://tabletennistube.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://tabletennistube.com');
    const methods = (res.headers.get('access-control-allow-methods') || '').toUpperCase();
    assert.match(methods, /POST/);
    assert.match(methods, /OPTIONS/);
  });
});

test('OPTIONS /analytics/log allows marketing and local dashboard origins', async () => {
  await withServer(createApp(), async (url) => {
    for (const origin of DEFAULT_ORIGINS) {
      const res = await fetch(`${url}/analytics/log`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(res.status, 204, origin);
      assert.equal(res.headers.get('access-control-allow-origin'), origin, origin);
    }
  });
});

test('OPTIONS and GET /analytics/* allow pulzivo.com and keep apiKey required', async () => {
  const paths = [
    '/analytics/metrics',
    '/analytics/page-views',
    '/analytics/session-stats',
    '/analytics/conversion-funnel',
    '/analytics/geographic',
    '/analytics/device-breakdown',
    '/analytics/top-pages',
  ];
  const db = createMemoryDb({ events: tttDocs() });
  await withServer(createApp({ db }), async (url) => {
    for (const path of paths) {
      const preflight = await fetch(`${url}${path}?apiKey=PULZ-PRD-TTT`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://pulzivo.com',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization',
        },
      });
      assert.equal(preflight.status, 204, path);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://pulzivo.com', path);
      const allowHeaders = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase();
      assert.match(allowHeaders, /authorization/, path);

      const missingKey = await fetch(`${url}${path}`, {
        headers: { Origin: 'https://pulzivo.com', Authorization: 'Bearer session' },
      });
      assert.equal(missingKey.status, 400, path);
      assert.equal(missingKey.headers.get('access-control-allow-origin'), 'https://pulzivo.com', path);
      const missingBody = await missingKey.json();
      assert.equal(missingBody.error, 'apiKey query param required');

      const authed = await fetch(`${url}${path}?apiKey=PULZ-PRD-TTT`, {
        headers: { Origin: 'https://pulzivo.com', Authorization: 'Bearer session' },
      });
      assert.equal(authed.status, 200, path);
      assert.equal(authed.headers.get('access-control-allow-origin'), 'https://pulzivo.com', path);
    }

    const otherKey = await fetch(`${url}/analytics/metrics?apiKey=PULZ-PRD-OTHER`, {
      headers: { Origin: 'https://pulzivo.com' },
    });
    assert.equal(otherKey.status, 200);
    assert.equal((await otherKey.json()).totalPageViews, 0);
  });
});

test('OPTIONS /analytics/* allows http pulzivo and ng serve loopback origins', async () => {
  const origins = [
    'http://pulzivo.com',
    'http://www.pulzivo.com',
    'https://www.pulzivo.com',
    'http://localhost:4201',
    'http://127.0.0.1:4201',
    'http://localhost:4300',
  ];
  await withServer(createApp(), async (url) => {
    for (const origin of origins) {
      const res = await fetch(`${url}/analytics/geographic`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization,content-type',
        },
      });
      assert.equal(res.status, 204, origin);
      assert.equal(res.headers.get('access-control-allow-origin'), origin, origin);
    }
  });
});

test('parseOrigins keeps marketing origins when CORS_ORIGINS is partial', () => {
  const origins = parseOrigins('https://extra.example');
  assert.ok(origins.includes('https://pulzivo.com'));
  assert.ok(origins.includes('http://pulzivo.com'));
  assert.ok(origins.includes('https://www.pulzivo.com'));
  assert.ok(origins.includes('http://www.pulzivo.com'));
  assert.ok(origins.includes('https://extra.example'));
});

test('OPTIONS /analytics/log does not reflect unknown origins', async () => {
  await withServer(createApp(), async (url) => {
    for (const path of ['/analytics/log', '/analytics/metrics', '/analytics/conversion-funnel']) {
      const res = await fetch(`${url}${path}`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'GET',
        },
      });
      assert.equal(res.status, 204, path);
      assert.equal(res.headers.get('access-control-allow-origin'), null, path);
    }
  });
});

test('POST /analytics/log returns {"status":"ok"} for SDK array payload', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log`, {
      method: 'POST',
      headers: {
        Origin: 'https://pulzivo.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([{
        event_name: 'page_view',
        user_id: 'spec-user',
        data: { page: '/spec' },
        service: 'PULZ-PRD-TEST',
      }]),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://pulzivo.com');
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('POST /analytics/log accepts {apiKey,events} envelope', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://www.tabletennistube.com' },
      body: JSON.stringify({
        apiKey: 'PULZ-PRD-TEST',
        events: [{ event_name: 'page_views', page: '/home' }],
      }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

test('POST /analytics/log drops crawler events but still answers 200', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    // Tracked navigator.userAgent is the AdSense crawler, browser-like header.
    const res = await fetch(`${url}/analytics/log?apiKey=PULZ-PRD-TEST`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER_UA, Origin: 'https://tabletennistube.com' },
      body: JSON.stringify([
        { event_name: 'page_view', data: { page: '/news/a', userAgent: 'Mediapartners-Google' } },
        { event_name: 'page_view', data: { page: '/news/b', userAgent: BROWSER_UA } },
      ]),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
    const stored = await db.collection('events').find({}).toArray();
    assert.deepEqual(stored.map((d) => d.page), ['/news/b']);

    // Request header itself is a crawler: drop the whole batch, still 200.
    const botHeader = await fetch(`${url}/analytics/log?apiKey=PULZ-PRD-TEST`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; Mediapartners-Google/2.1; +http://www.google.com/bot.html)',
      },
      body: JSON.stringify([{ event_name: 'page_view', data: { page: '/news/c', userAgent: BROWSER_UA } }]),
    });
    assert.equal(botHeader.status, 200);
    assert.deepEqual(await botHeader.json(), { status: 'ok' });
    assert.equal((await db.collection('events').find({}).toArray()).length, 1);
  });
});

test('dropCrawlerEvents keeps in-app browsers and events without a userAgent', () => {
  const events = [
    { event_name: 'page_view', data: { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 [FBAN/FBIOS;FBAV/530.0]' } },
    { event_name: 'page_view', data: { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 Instagram 400.0.0.21.88' } },
    { event_name: 'page_view', data: {} },
    { event_name: 'page_view', data: { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } },
  ];
  const { kept, dropped } = dropCrawlerEvents(events, BROWSER_UA);
  assert.equal(kept.length, 3);
  assert.equal(dropped, 1);
  assert.deepEqual(dropCrawlerEvents(events, 'Mediapartners-Google'), { kept: [], dropped: 4 });
});

test('GET /analytics/log is 404', async () => {
  await withServer(createApp(), async (url) => {
    const res = await fetch(`${url}/analytics/log`);
    assert.equal(res.status, 404);
  });
});

test('GET /health is 200', async () => {
  await withServer(createApp(), async (url) => {
    const res = await fetch(`${url}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'pulzivo-analytics-api');
  });
});

test('POST persists events when Mongo db is injected', async () => {
  const inserted = [];
  const fakeDb = {
    collection(name) {
      if (name === 'api_keys') return { async findOne() { return null; } };
      assert.equal(name, 'events');
      return {
        find() { return { project() { return this; }, async toArray() { return []; } }; },
        async insertMany(docs) {
          inserted.push(...docs);
          return { insertedCount: docs.length };
        },
      };
    },
  };
  await withServer(createApp({ db: fakeDb }), async (url) => {
    const res = await fetch(`${url}/analytics/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ event_name: 'click', service: 'PULZ-PRD-TEST', data: { page: '/' } }]),
    });
    assert.equal(res.status, 200);
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].event_name, 'click');
    assert.equal(inserted[0].apiKey, 'PULZ-PRD-TEST');
  });
});

test('GET /api-keys/:key/validate returns 401 for unknown key', async () => {
  const fakeDb = {
    collection() {
      return { async findOne() { return null; } };
    },
  };
  await withServer(createApp({ db: fakeDb }), async (url) => {
    const res = await fetch(`${url}/api-keys/INVALID-KEY/validate`);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.valid, false);
  });
});

test('GET /api-keys/:key/validate returns plan for active key', async () => {
  const fakeDb = {
    collection() {
      return {
        async findOne() {
          return {
            apiKey: 'PULZ-PRD-TEST',
            plan: 'enterprise',
            userId: 'user-1',
            name: 'Prod',
            limits: { daily: null, monthly: null, rateLimitPerMinute: null },
          };
        },
      };
    },
  };
  await withServer(createApp({ db: fakeDb }), async (url) => {
    const res = await fetch(`${url}/api-keys/PULZ-PRD-TEST/validate`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.valid, true);
    assert.equal(body.plan, 'enterprise');
    assert.equal(body.name, 'Prod');
  });
});


test('GET /analytics/public-stats requires apiKey or resolvable origin', async () => {
  const fakeDb = {
    collection(name) {
      return {
        async countDocuments() { return name === 'events' ? 42 : 0; },
        async findOne() { return null; },
      };
    },
  };
  await withServer(createApp({ db: fakeDb }), async (url) => {
    const missing = await fetch(`${url}/analytics/public-stats`);
    assert.equal(missing.status, 400);
    const ok = await fetch(`${url}/analytics/public-stats?apiKey=PULZ-PRD-TEST`);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { totalPageViews: 42, scriptCopied: 42 });
  });
});

test('GET /analytics/page-stats returns counts and prefix for tournament roots', async () => {
  const filters = [];
  const fakeDb = {
    collection() {
      return {
        async countDocuments(filter) {
          filters.push(filter);
          return 7;
        },
        async findOne() { return { apiKey: 'PULZ-PRD-TEST' }; },
      };
    },
  };
  await withServer(createApp({ db: fakeDb }), async (url) => {
    const res = await fetch(`${url}/analytics/page-stats?apiKey=PULZ-PRD-TEST&path=/tournaments/abc`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.totalPageViews, 7);
    assert.equal(body.pageViews, 7);
    assert.equal(body.count, 7);
    assert.equal(body.match, 'prefix');
    assert.equal(body.path, '/tournaments/abc');
    const pageClause = JSON.stringify(filters[0]);
    assert.match(pageClause, /\$regex/);
  });
});

function tttDocs() {
  const now = Date.now();
  return [
    {
      event_name: 'page_view',
      apiKey: 'PULZ-PRD-TTT',
      user_id: 'u1',
      session_id: 's1',
      page: '/',
      timestamp: now - 60 * 60 * 1000,
      data: {
        page: '/',
        session_id: 's1',
        visit_count: 1,
        timezone: 'America/New_York',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
        attribution: { referrer_domain: 'google.com', utm_source: 'google', utm_medium: 'organic', utm_campaign: 'brand' },
        scroll_depth: 40,
        time_on_page: 12,
      },
    },
    {
      event_name: 'page_view',
      apiKey: 'PULZ-PRD-TTT',
      user_id: 'u1',
      session_id: 's1',
      page: '/news',
      timestamp: now - 30 * 60 * 1000,
      data: {
        page: '/news',
        session_id: 's1',
        visit_count: 1,
        timezone: 'America/New_York',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
      },
    },
    {
      event_name: 'click',
      apiKey: 'PULZ-PRD-TTT',
      user_id: 'u1',
      session_id: 's1',
      timestamp: now - 20 * 60 * 1000,
      data: { page: '/news', element: 'a.signup', event_label: 'Join', session_id: 's1' },
    },
    {
      event_name: 'page_view',
      apiKey: 'PULZ-PRD-TTT',
      user_id: 'u2',
      session_id: 's2',
      page: '/',
      timestamp: now - 10 * 60 * 1000,
      data: {
        page: '/',
        session_id: 's2',
        visit_count: 4,
        timezone: 'Europe/Berlin',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile Safari',
      },
    },
    {
      event_name: 'signup_completed',
      apiKey: 'PULZ-PRD-OTHER',
      user_id: 'other',
      timestamp: now,
      data: { page: '/' },
    },
  ];
}

test('normalizeEvents stores timestamp as Date', () => {
  const events = normalizeEvents({
    body: [{ event_name: 'page_view', service: 'K', timestamp: 1_700_000_000_000, data: { page: '/' } }],
    query: {},
  });
  assert.equal(events.length, 1);
  assert.ok(events[0].timestamp instanceof Date);
  assert.equal(events[0].timestamp.getTime(), 1_700_000_000_000);
});

test('buildDateFilter matches numeric ingest timestamps via $or', () => {
  const start = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const end = new Date();
  const filter = buildDateFilter({ query: { startDate: start.toISOString(), endDate: end.toISOString() } });
  assert.ok(Array.isArray(filter.$or));
  assert.ok(filter.$or.some((clause) => typeof clause.timestamp?.$gte === 'number'));
  const numericDoc = { timestamp: Date.now() - 30 * 60 * 1000 };
  const oldDoc = { timestamp: Date.now() - 3 * 24 * 60 * 60 * 1000 };
  assert.equal(matches(numericDoc, filter), true);
  assert.equal(matches(oldDoc, filter), false);
});

test('GET /analytics/metrics requires apiKey', async () => {
  await withServer(createApp({ db: createMemoryDb({ events: [] }) }), async (url) => {
    const res = await fetch(`${url}/analytics/metrics`);
    assert.equal(res.status, 400);
  });
});

test('GET /analytics/metrics reads the same store ingest writes, including numeric timestamps', async () => {
  const db = createMemoryDb({ events: tttDocs() });
  await withServer(createApp({ db }), async (url) => {
    const start = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const end = new Date().toISOString();
    const res = await fetch(`${url}/analytics/metrics?apiKey=PULZ-PRD-TTT&startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.totalPageViews, 3);
    assert.equal(body.uniqueVisitors, 2);
    assert.ok(body.totalSessions >= 2);
  });
});

test('GET /analytics/page-views and top-pages scope by apiKey', async () => {
  const db = createMemoryDb({ events: tttDocs() });
  await withServer(createApp({ db }), async (url) => {
    const views = await fetch(`${url}/analytics/page-views?apiKey=PULZ-PRD-TTT`);
    assert.equal(views.status, 200);
    const trend = await views.json();
    assert.ok(Array.isArray(trend.trend));
    assert.ok(trend.trend.reduce((sum, row) => sum + row.pageViews, 0) >= 3);

    const pages = await fetch(`${url}/analytics/top-pages?apiKey=PULZ-PRD-TTT&limit=10`);
    const body = await pages.json();
    assert.equal(body.totalPageViews, 3);
    assert.ok(body.pages.some((p) => p.path === '/' && p.views >= 2));
  });
});

test('GET /analytics/event-history returns recent events for the ingest key', async () => {
  const db = createMemoryDb({ events: tttDocs() });
  const auth = await seedOwner(db, { apiKey: 'PULZ-PRD-TTT' });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/event-history?apiKey=PULZ-PRD-TTT&limit=50`, { headers: auth });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 4);
    assert.equal(body.events.length, 4);
    assert.ok(body.eventTypes.includes('page_view'));
    assert.ok(body.filterOptions.countries.includes('United States'));
    assert.ok(body.filterOptions.devices.includes('Desktop'));
  });
});

test('GET /analytics/events-breakdown and geographic use stored events only', async () => {
  const db = createMemoryDb({ events: tttDocs() });
  await withServer(createApp({ db }), async (url) => {
    const breakdown = await (await fetch(`${url}/analytics/events-breakdown?apiKey=PULZ-PRD-TTT`)).json();
    assert.equal(breakdown.totalEvents, 4);
    assert.ok(breakdown.events.some((e) => e.name === 'page_view' && e.count === 3));
    assert.equal(breakdown.topClicks[0].element, 'a.signup');

    const geo = await (await fetch(`${url}/analytics/geographic?apiKey=PULZ-PRD-TTT`)).json();
    const us = geo.geographic.find((row) => row.country === 'United States');
    assert.equal(us.visitors, 1);
    assert.equal(us.views, 2);
  });
});

test('GET /analytics/device-breakdown and traffic-sources derive from event payloads', async () => {
  const db = createMemoryDb({ events: tttDocs() });
  await withServer(createApp({ db }), async (url) => {
    const devices = await (await fetch(`${url}/analytics/device-breakdown?apiKey=PULZ-PRD-TTT`)).json();
    assert.ok(devices.devices.some((d) => d.device === 'Desktop'));
    assert.ok(devices.devices.some((d) => d.device === 'Mobile'));

    const traffic = await (await fetch(`${url}/analytics/traffic-sources?apiKey=PULZ-PRD-TTT`)).json();
    assert.ok(traffic.sources.some((s) => s.source === 'Organic Search'));
    assert.ok(traffic.referrers.some((r) => r.name === 'Google' && r.channel === 'Organic Search' && r.host === 'google.com'));
    assert.ok(traffic.utmSources.some((u) => u.source === 'google' && u.campaign === 'brand'));
  });
});

test('POST /analytics/events aliases ingest and is readable via metrics', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const posted = await fetch(`${url}/analytics/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://pulzivo.com' },
      body: JSON.stringify([{
        event_name: 'page_view',
        service: 'PULZ-PRD-TTT',
        user_id: 'fresh',
        data: { page: '/live', session_id: 's-live' },
      }]),
    });
    assert.equal(posted.status, 200);
    const metrics = await (await fetch(`${url}/analytics/metrics?apiKey=PULZ-PRD-TTT`)).json();
    assert.equal(metrics.totalPageViews, 1);
  });
});

test('extractUtm prefers attribution, then page query, then top-level fields', () => {
  const fromAttribution = extractUtm({
    attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'brand', utm_content: 'ad' },
    page: '/x?utm_source=copy&utm_medium=share&utm_campaign=share_link',
    utm_source: 'top',
  });
  assert.equal(fromAttribution.utm_source, 'google');
  assert.equal(fromAttribution.utm_medium, 'cpc');
  assert.equal(fromAttribution.utm_campaign, 'brand');
  assert.equal(fromAttribution.utm_content, 'ad');

  const fromPage = extractUtm({
    attribution: {},
    page: '/scoreboard?utm_source=copy&utm_medium=share&utm_campaign=share_link&utm_term=final',
  });
  assert.deepEqual(fromPage, {
    utm_source: 'copy',
    utm_medium: 'share',
    utm_campaign: 'share_link',
    utm_term: 'final',
  });

  const mixed = extractUtm({
    attribution: { utm_source: 'rallyto' },
    page: '/?utm_source=ignored&utm_medium=partner_banner&utm_campaign=rallyto_partner',
    utm_content: 'banner',
  });
  assert.equal(mixed.utm_source, 'rallyto');
  assert.equal(mixed.utm_medium, 'partner_banner');
  assert.equal(mixed.utm_campaign, 'rallyto_partner');
  assert.equal(mixed.utm_content, 'banner');

  const none = extractUtm({ page: '/about', attribution: {} });
  assert.deepEqual(none, {});
  assert.equal(classifySource({ page: '/?utm_source=facebook&utm_medium=social&utm_campaign=tournament_share' }), 'Social Media');
  assert.equal(classifySource({ page: '/about' }), 'Direct');
});

test('normalizeEvents copies UTMs from the page query onto attribution', () => {
  const [fromQuery] = normalizeEvents({
    body: [{
      event_name: 'navigation',
      service: 'K',
      data: {
        page: '/scoreboard?utm_source=copy&utm_medium=share&utm_campaign=share_link&utm_content=btn&utm_term=final',
        attribution: {},
      },
    }],
    query: {},
  });
  assert.equal(fromQuery.data.attribution.utm_source, 'copy');
  assert.equal(fromQuery.data.attribution.utm_medium, 'share');
  assert.equal(fromQuery.data.attribution.utm_campaign, 'share_link');
  assert.equal(fromQuery.data.attribution.utm_content, 'btn');
  assert.equal(fromQuery.data.attribution.utm_term, 'final');

  const [kept] = normalizeEvents({
    body: [{
      event_name: 'page_view',
      service: 'K',
      data: {
        page: '/x?utm_source=copy&utm_medium=share&utm_campaign=share_link',
        attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'brand', referrer_domain: 'google.com' },
      },
    }],
    query: {},
  });
  assert.equal(kept.data.attribution.utm_source, 'google');
  assert.equal(kept.data.attribution.utm_campaign, 'brand');
  assert.equal(kept.data.attribution.referrer_domain, 'google.com');

  const [bare] = normalizeEvents({
    body: [{ event_name: 'page_view', service: 'K', data: { page: '/about', attribution: {} } }],
    query: {},
  });
  assert.deepEqual(bare.data.attribution, {});
});

test('GET /analytics/traffic-sources counts UTMs from attribution, page query, or navigation URL', async () => {
  const now = Date.now();
  const db = createMemoryDb({
    events: [
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-attr',
        timestamp: now,
        data: {
          page: '/',
          session_id: 's-attr',
          attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'brand' },
        },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-query',
        timestamp: now,
        page: '/scoreboard?utm_source=copy&utm_medium=share&utm_campaign=share_link',
        data: {
          page: '/scoreboard?utm_source=copy&utm_medium=share&utm_campaign=share_link',
          session_id: 's-query',
          attribution: {},
        },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-mixed',
        timestamp: now,
        data: {
          page: '/news?utm_source=copy&utm_medium=share&utm_campaign=share_link',
          session_id: 's-mixed',
          utm_source: 'ignored-top',
          attribution: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring' },
        },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-gap',
        timestamp: now,
        data: {
          page: '/?utm_medium=partner_banner&utm_campaign=rallyto_partner',
          session_id: 's-gap',
          attribution: { utm_source: 'rallyto' },
          utm_content: 'banner',
        },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-none',
        timestamp: now,
        data: { page: '/about', session_id: 's-none', attribution: {} },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-nav',
        timestamp: now,
        data: { page: '/scoreboard', session_id: 's-nav', attribution: {} },
      },
      {
        event_name: 'navigation',
        apiKey: 'K',
        session_id: 's-nav',
        timestamp: now,
        data: {
          page: '/scoreboard?utm_source=facebook&utm_medium=social&utm_campaign=tournament_share&utm_content=abc',
          route: '/scoreboard?utm_source=facebook&utm_medium=social&utm_campaign=tournament_share&utm_content=abc',
          session_id: 's-nav',
          attribution: {},
        },
      },
      {
        event_name: 'page_view',
        apiKey: 'K',
        session_id: 's-once',
        timestamp: now,
        data: {
          page: '/clubs',
          session_id: 's-once',
          attribution: { utm_source: 'youtube', utm_medium: 'social', utm_campaign: 'tournament_share' },
        },
      },
      {
        event_name: 'navigation',
        apiKey: 'K',
        session_id: 's-once',
        timestamp: now,
        data: {
          page: '/clubs?utm_source=youtube&utm_medium=social&utm_campaign=tournament_share',
          session_id: 's-once',
          attribution: {},
        },
      },
    ],
  });
  await withServer(createApp({ db }), async (url) => {
    const traffic = await (await fetch(`${url}/analytics/traffic-sources?apiKey=K`)).json();
    const row = (source, campaign) => traffic.utmSources.find((u) => u.source === source && u.campaign === campaign);
    assert.equal(row('google', 'brand').medium, 'cpc');
    assert.equal(row('google', 'brand').visits, 1);
    assert.equal(row('copy', 'share_link').medium, 'share');
    assert.equal(row('copy', 'share_link').visits, 1);
    assert.equal(row('newsletter', 'spring').medium, 'email');
    assert.equal(row('newsletter', 'spring').visits, 1);
    assert.equal(row('rallyto', 'rallyto_partner').medium, 'partner_banner');
    assert.equal(row('facebook', 'tournament_share').medium, 'social');
    assert.equal(row('facebook', 'tournament_share').visits, 1);
    assert.equal(row('youtube', 'tournament_share').visits, 1);
    assert.equal(traffic.utmSources.some((u) => u.source === 'ignored-top'), false);
    assert.equal(traffic.utmSources.length, 6);

    const attribution = await (await fetch(`${url}/analytics/attribution?apiKey=K`)).json();
    assert.ok(attribution.firstTouch.some((entry) => entry.source === 'Social Media'));
  });
});

test('page-stats date filter includes numeric timestamps from ingest', async () => {
  const now = Date.now();
  const db = createMemoryDb({
    events: [{
      event_name: 'page_view',
      apiKey: 'PULZ-PRD-TTT',
      timestamp: now - 15 * 60 * 1000,
      data: { page: '/' },
    }],
  });
  await withServer(createApp({ db }), async (url) => {
    const start = new Date(now - 60 * 60 * 1000).toISOString();
    const end = new Date(now).toISOString();
    const res = await fetch(`${url}/analytics/page-stats?apiKey=PULZ-PRD-TTT&path=/&startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).totalPageViews, 1);
  });
});

test('ingest keeps short click text but drops email-like or number-only text', () => {
  const body = { events: [
    { event_name: 'click', apiKey: 'K', data: { text: '  Start   free trial ' } },
    { event_name: 'click', apiKey: 'K', data: { text: 'jane@example.com' } },
    { event_name: 'click', apiKey: 'K', data: { text: '4111 1111 1111 1111' } },
    { event_name: 'click', apiKey: 'K', data: { text: 'x'.repeat(100) } },
  ] };
  const events = normalizeEvents({ body, query: {} });
  assert.equal(events[0].data.text, 'Start free trial');
  assert.equal(events[1].data.text, '');
  assert.equal(events[2].data.text, '');
  assert.equal(events[3].data.text.length, 60);
});

test('report endpoints are cached for 60s per apiKey + query, including metrics', async () => {
  const { createMemoryDb: mk } = require('./memory-db');
  const db = mk({ events: [{ event_name: 'page_view', apiKey: 'K', timestamp: Date.now(), data: { page: '/' } }] });
  const { server, url } = await listen(createApp({ db, reportCacheTtlMs: 60000 }));
  try {
    const a = await fetch(`${url}/analytics/top-pages?apiKey=K`);
    assert.equal(a.headers.get('x-report-cache'), 'miss');
    assert.match(a.headers.get('cache-control'), /private, max-age=60/);
    const b = await fetch(`${url}/analytics/top-pages?apiKey=K`);
    assert.equal(b.headers.get('x-report-cache'), 'hit');
    assert.deepEqual(await a.json(), await b.json());
    const other = await fetch(`${url}/analytics/top-pages?apiKey=OTHER`);
    assert.equal(other.headers.get('x-report-cache'), 'miss');
    const m = await fetch(`${url}/analytics/metrics?apiKey=K`);
    assert.equal(m.headers.get('x-report-cache'), 'miss');
    const cachedMetrics = await fetch(`${url}/analytics/metrics?apiKey=K`);
    assert.equal(cachedMetrics.headers.get('x-report-cache'), 'hit');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
