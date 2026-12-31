'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('./server');
const { seedOwner, signLogin } = require('./test-auth');
const { ensureEventIndexes } = require('./indexes');

const KEY = 'PULZ-ROLLUP';
const OTHER = 'PULZ-OTHER';

let mongod;
let client;
let db;

before(async () => {
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  db = client.db('analytics');
  await ensureEventIndexes(db);
});

after(async () => {
  if (client) await client.close();
  if (mongod) await mongod.stop();
});

async function withServer(fn, cacheMs = 0) {
  const app = createApp({ db, reportCacheTtlMs: cacheMs });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function event(apiKey, extra) {
  const ts = extra.timestamp;
  return {
    apiKey,
    event_name: extra.event_name || 'page_view',
    user_id: extra.user_id,
    session_id: extra.session_id,
    page: extra.page || '/',
    timestamp: ts,
    createdAt: extra.createdAt || ts,
    receivedAt: extra.receivedAt || ts,
    user_email: extra.user_email,
    is_crawler: extra.is_crawler,
    data: {
      page: extra.page || '/',
      country: extra.country || 'Canada',
      device: extra.device || 'desktop',
      userAgent: extra.userAgent || 'Mozilla/5.0 Chrome/120.0.0.0',
      session_id: extra.session_id,
      user_id: extra.user_id,
      visit_count: extra.visit_count || 1,
      scroll_depth: extra.scroll_depth,
      time_on_page: extra.time_on_page,
      view_id: extra.view_id,
      element: extra.element,
      text: extra.text,
    },
  };
}

async function reset(docs, keyDoc = {}) {
  await db.collection('events').deleteMany({});
  await db.collection('report_days').deleteMany({});
  await db.collection('report_days_state').deleteMany({});
  await db.collection('report_days_totals').deleteMany({});
  await db.collection('report_days_sessions').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  if (docs.length) await db.collection('events').insertMany(docs);
  await seedOwner(db, { apiKey: KEY });
  if (Object.keys(keyDoc).length) {
    await db.collection('api_keys').updateOne({ apiKey: KEY }, { $set: keyDoc });
  }
}

async function get(url, path, auth) {
  const res = await fetch(url + path, auth ? { headers: auth } : undefined);
  return { status: res.status, body: await res.json(), cache: res.headers.get('x-report-cache'), source: res.headers.get('x-report-source') };
}

test('all-time rollups match the raw report for metrics, breakdown, sessions, and event totals', async () => {
  const day = 86400000;
  const today = new Date();
  today.setUTCHours(15, 0, 0, 0);
  const yesterday = new Date(today.getTime() - day);
  const older = new Date(today.getTime() - 3 * day);
  await reset([
    event(KEY, { timestamp: older, user_id: 'u1', session_id: 's1', page: '/a', visit_count: 1 }),
    event(KEY, { timestamp: new Date(older.getTime() + 1000), user_id: 'u1', session_id: 's1', event_name: 'page_exit', page: '/a', view_id: 'v1', scroll_depth: 40, time_on_page: 2000 }),
    event(KEY, { timestamp: yesterday, user_id: 'u1', session_id: 's1', page: '/b', visit_count: 2 }),
    event(KEY, { timestamp: new Date(yesterday.getTime() + 5000), user_id: 'u2', session_id: 's2', page: '/b', country: 'India', device: 'mobile' }),
    event(KEY, { timestamp: today, user_id: 'u2', session_id: 's2', event_name: 'click', page: '/b', element: 'button', text: 'Go' }),
    event(KEY, { timestamp: today, user_id: 'u3', session_id: 's3', event_name: 'signup_completed', page: '/b' }),
    event(KEY, { timestamp: today, user_id: 'bot', session_id: 'bot', is_crawler: true, userAgent: 'Googlebot' }),
    event(KEY, { timestamp: yesterday, user_id: 'owner', session_id: 'own', user_email: 'owner@example.test', page: '/secret' }),
  ], { excludedEmails: ['owner@example.test'] });

  const auth = { Authorization: `Bearer ${signLogin()}` };
  await withServer(async (url) => {
    process.env.REPORT_SNAPSHOTS = '0';
    process.env.REPORT_ROLLUPS = '0';
    const rawMetrics = await get(url, `/analytics/metrics?apiKey=${KEY}`);
    const rawBreakdown = await get(url, `/analytics/events-breakdown?apiKey=${KEY}`);
    const rawSessions = await get(url, `/analytics/session-stats?apiKey=${KEY}`);
    const rawEntry = await get(url, `/analytics/entry-pages?apiKey=${KEY}&limit=10`);
    const rawHistory = await get(url, `/analytics/event-history?apiKey=${KEY}&limit=50`, auth);
    process.env.REPORT_ROLLUPS = '1';
    await db.collection('report_days').deleteMany({});
    await db.collection('report_days_state').deleteMany({});
    await db.collection('report_days_totals').deleteMany({});
  await db.collection('report_days_sessions').deleteMany({});
    const rolledMetrics = await get(url, `/analytics/metrics?apiKey=${KEY}`);
    const rolledBreakdown = await get(url, `/analytics/events-breakdown?apiKey=${KEY}`);
    const rolledSessions = await get(url, `/analytics/session-stats?apiKey=${KEY}`);
    const rolledEntry = await get(url, `/analytics/entry-pages?apiKey=${KEY}&limit=10`);
    const rolledHistory = await get(url, `/analytics/event-history?apiKey=${KEY}&limit=50`, auth);

    assert.equal(rawMetrics.status, 200);
    assert.deepEqual(rolledMetrics.body, rawMetrics.body);
    assert.deepEqual(rolledBreakdown.body, rawBreakdown.body);
    assert.deepEqual(rolledSessions.body, rawSessions.body);
    assert.deepEqual(rolledEntry.body, rawEntry.body);
    assert.equal(rolledHistory.body.total, rawHistory.body.total);
    assert.deepEqual(rolledHistory.body.eventTypes, rawHistory.body.eventTypes);
    assert.deepEqual(rolledHistory.body.filterOptions, rawHistory.body.filterOptions);
    assert.deepEqual(rolledHistory.body.events.map((row) => row.id), rawHistory.body.events.map((row) => row.id));
    assert.equal(rolledHistory.body.total, 6);
    assert.equal(rolledMetrics.body.totalPageViews, 3);
  });
  process.env.REPORT_SNAPSHOTS = '1';
});

test('ranged metrics and traffic sources match the raw report', async () => {
  const today = new Date();
  today.setUTCHours(15, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const older = new Date(today.getTime() - 3 * 86400000);
  await reset([
    event(KEY, { timestamp: older, user_id: 'u1', session_id: 's1', page: '/a' }),
    event(KEY, { timestamp: yesterday, user_id: 'u2', session_id: 's2', page: '/b' }),
    event(KEY, { timestamp: today, user_id: 'u3', session_id: 's3', page: '/c' }),
  ]);
  const start = new Date(today.getTime() - 4 * 86400000).toISOString();
  const end = new Date(today.getTime() + 1000).toISOString();
  const range = `startDate=${start}&endDate=${end}`;
  await withServer(async (url) => {
    process.env.REPORT_ROLLUPS = '0';
    process.env.REPORT_SNAPSHOTS = '0';
    const rawMetrics = await get(url, `/analytics/metrics?apiKey=${KEY}&${range}`);
    const rawSources = await get(url, `/analytics/traffic-sources?apiKey=${KEY}&${range}`);
    const rawPages = await get(url, `/analytics/top-pages?apiKey=${KEY}&${range}&limit=10`);
    process.env.REPORT_ROLLUPS = '1';
    await db.collection('report_days').deleteMany({});
    await db.collection('report_days_state').deleteMany({});
    await db.collection('report_days_totals').deleteMany({});
    await db.collection('report_days_sessions').deleteMany({});
    const rolledMetrics = await get(url, `/analytics/metrics?apiKey=${KEY}&${range}`);
    const rolledSources = await get(url, `/analytics/traffic-sources?apiKey=${KEY}&${range}`);
    const rolledPages = await get(url, `/analytics/top-pages?apiKey=${KEY}&${range}&limit=10`);
    assert.equal(rolledMetrics.source, 'rollup');
    assert.equal(rolledMetrics.body.totalPageViews, rawMetrics.body.totalPageViews);
    assert.equal(rolledMetrics.body.uniqueVisitors, rawMetrics.body.uniqueVisitors);
    assert.deepEqual(rolledSources.body.sources, rawSources.body.sources);
    assert.equal(rolledSources.body.totalVisits, rawSources.body.totalVisits);
    assert.deepEqual(rolledPages.body, rawPages.body);
  });
  process.env.REPORT_SNAPSHOTS = '1';
});

test('date-range edges keep receivedAt matches when closed days come from rollups', async () => {
  const now = new Date();
  const old = new Date(now.getTime() - 10 * 86400000);
  await reset([
    event(KEY, { timestamp: old, createdAt: old, receivedAt: now, user_id: 'late', session_id: 'late', page: '/late' }),
    event(KEY, { timestamp: now, user_id: 'now', session_id: 'now', page: '/now' }),
  ]);
  const start = new Date(now.getTime() - 2 * 86400000).toISOString();
  const end = new Date(now.getTime() + 1000).toISOString();
  await withServer(async (url) => {
    const ranged = await get(url, `/analytics/metrics?apiKey=${KEY}&startDate=${start}&endDate=${end}`);
    assert.equal(ranged.body.totalPageViews, 2);
    assert.equal(ranged.source, 'rollup');
  });
});

test('event history still requires the site-key dashboard login', async () => {
  await reset([event(KEY, { timestamp: new Date(), user_id: 'u1', session_id: 's1' })]);
  await withServer(async (url) => {
    const denied = await fetch(`${url}/analytics/event-history?apiKey=${KEY}`);
    assert.equal(denied.status, 401);
    const ok = await fetch(`${url}/analytics/event-history?apiKey=${KEY}`, {
      headers: { Authorization: `Bearer ${signLogin()}` },
    });
    assert.equal(ok.status, 200);
  });
});

test('report cache never returns one site payload for another site', async () => {
  await reset([
    event(KEY, { timestamp: new Date(), user_id: 'u1', session_id: 's1', page: '/one' }),
    event(OTHER, { timestamp: new Date(), user_id: 'u2', session_id: 's2', page: '/two' }),
    event(OTHER, { timestamp: new Date(), user_id: 'u3', session_id: 's3', page: '/two' }),
  ]);
  await seedOwner(db, { apiKey: OTHER, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' });
  await withServer(async (url) => {
    const first = await get(url, `/analytics/metrics?apiKey=${KEY}`);
    const second = await get(url, `/analytics/metrics?apiKey=${OTHER}`);
    const again = await get(url, `/analytics/metrics?apiKey=${KEY}`);
    assert.equal(first.body.totalPageViews, 1);
    assert.equal(second.body.totalPageViews, 2);
    assert.equal(again.body.totalPageViews, 1);
    assert.notEqual(again.body.totalPageViews, second.body.totalPageViews);
    const otherHistory = await fetch(`${url}/analytics/event-history?apiKey=${OTHER}`, {
      headers: { Authorization: `Bearer ${signLogin({ userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' })}` },
    });
    assert.equal(otherHistory.status, 200);
    const stolen = await fetch(`${url}/analytics/event-history?apiKey=${OTHER}`);
    assert.equal(stolen.status, 401);
  }, 60000);
});

test('mixed timestamp types match the raw all-time reports', async () => {
  const today = new Date();
  today.setUTCHours(15, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const older = new Date(today.getTime() - 3 * 86400000);
  await reset([
    event(KEY, { timestamp: older.getTime(), user_id: 'n1', session_id: 'n1', page: '/num' }),
    event(KEY, { timestamp: String(yesterday.getTime()), user_id: 'n2', session_id: 'n2', page: '/num-string' }),
    event(KEY, { timestamp: yesterday.toISOString(), user_id: 'n3', session_id: 'n3', page: '/iso', country: 'India' }),
    event(KEY, { timestamp: Math.floor(older.getTime() / 1000), user_id: 'n4', session_id: 'n4', page: '/seconds' }),
    event(KEY, { timestamp: today, user_id: 'n5', session_id: 'n5', page: '/today', event_name: 'page_exit', view_id: 'v5', scroll_depth: 20, time_on_page: 1000 }),
    event(KEY, { timestamp: today, user_id: 'n5', session_id: 'n5', page: '/today' }),
  ]);
  const auth = { Authorization: `Bearer ${signLogin()}` };
  const paths = [
    `/analytics/metrics?apiKey=${KEY}`,
    `/analytics/events-breakdown?apiKey=${KEY}`,
    `/analytics/session-stats?apiKey=${KEY}`,
    `/analytics/entry-pages?apiKey=${KEY}&limit=10`,
    `/analytics/exit-pages?apiKey=${KEY}&limit=10`,
    `/analytics/top-pages?apiKey=${KEY}&limit=10`,
    `/analytics/event-history?apiKey=${KEY}&limit=50`,
  ];
  await withServer(async (url) => {
    process.env.REPORT_SNAPSHOTS = '0';
    process.env.REPORT_ROLLUPS = '0';
    const raw = [];
    for (const path of paths) raw.push(await get(url, path, path.includes('event-history') ? auth : undefined));
    process.env.REPORT_ROLLUPS = '1';
    await db.collection('report_days').deleteMany({});
    await db.collection('report_days_state').deleteMany({});
    await db.collection('report_days_totals').deleteMany({});
    await db.collection('report_days_sessions').deleteMany({});
    for (let i = 0; i < paths.length; i += 1) {
      const rolled = await get(url, paths[i], paths[i].includes('event-history') ? auth : undefined);
      if (paths[i].includes('event-history')) {
        assert.equal(rolled.body.total, raw[i].body.total);
        assert.deepEqual(rolled.body.eventTypes, raw[i].body.eventTypes);
        assert.deepEqual(rolled.body.filterOptions, raw[i].body.filterOptions);
        assert.deepEqual(rolled.body.events.map((row) => row.page), raw[i].body.events.map((row) => row.page));
      } else {
        assert.deepEqual(rolled.body, raw[i].body);
      }
    }
    assert.equal(raw[0].body.totalPageViews, 5);
    process.env.REPORT_SNAPSHOTS = '1';
    await get(url, `/analytics/metrics?apiKey=${KEY}`);
    const snaps = await db.collection('report_snapshots').countDocuments({ apiKey: KEY });
    assert.ok(snaps >= 1, `expected snapshots for mixed timestamps, saw ${snaps}`);
  });
  process.env.REPORT_SNAPSHOTS = '1';
});

test('rollup backfill refuses to run without --confirm', async () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, ['scripts/backfill-report-days.js'], {
    cwd: __dirname,
    encoding: 'utf8',
    env: { ...process.env, MONGODB_URI: 'mongodb://user:secret@example.invalid:27017' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--confirm/);
  assert.equal(result.stderr.includes('mongodb://'), false);
  assert.equal((result.stdout || '').includes('secret'), false);
});
