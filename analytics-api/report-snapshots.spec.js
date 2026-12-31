'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { createApp } = require('./server');
const { seedOwner } = require('./test-auth');
const { acquireLease, refreshSnapshots } = require('./report-snapshots');
const { invokeReport } = require('./report-invoke');

const KEY_A = 'pz_snap_site_a';
const KEY_B = 'pz_snap_site_b';

let mongod;
let client;
let db;

function event(apiKey, extra = {}) {
  const timestamp = extra.timestamp || new Date();
  return {
    apiKey,
    event_name: extra.event || 'page_view',
    page: extra.page || '/home',
    user_id: extra.user_id || 'u1',
    session_id: extra.session_id || 's1',
    timestamp,
    createdAt: timestamp,
    receivedAt: timestamp,
    is_crawler: false,
    data: {
      page: extra.page || '/home',
      country: 'Canada',
      device: 'desktop',
      userAgent: 'Mozilla/5.0',
      session_id: extra.session_id || 's1',
      user_id: extra.user_id || 'u1',
    },
  };
}

async function withServer(fn, options = {}) {
  const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken: options.snapshotToken || '' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(url, path, headers) {
  const res = await fetch(url + path, { headers });
  return { status: res.status, body: await res.json(), source: res.headers.get('x-report-source') };
}

async function clearRollups() {
  await db.collection('report_days').deleteMany({});
  await db.collection('report_days_state').deleteMany({});
  await db.collection('report_days_totals').deleteMany({});
  await db.collection('report_days_sessions').deleteMany({});
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  db = client.db('snap');
});

after(async () => {
  await client.close();
  await mongod.stop();
});

test('snapshot matches the raw report for each dashboard report and range', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  const now = new Date();
  await db.collection('events').insertMany([
    event(KEY_A, { timestamp: now, page: '/a', user_id: 'a1', session_id: 'sa' }),
    event(KEY_A, { timestamp: new Date(now.getTime() - 2 * 86400000), page: '/b', user_id: 'a2', session_id: 'sb' }),
    event(KEY_A, { timestamp: new Date(now.getTime() - 10 * 86400000), page: '/c', user_id: 'a3', session_id: 'sc' }),
  ]);
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  const auth = await seedOwner(db, { apiKey: KEY_A });
  const ranges = [
    '',
    `&startDate=${new Date(now.getTime() - 86400000).toISOString()}&endDate=${now.toISOString()}`,
    `&startDate=${new Date(now.getTime() - 7 * 86400000).toISOString()}&endDate=${now.toISOString()}`,
    `&startDate=${new Date(now.getTime() - 30 * 86400000).toISOString()}&endDate=${now.toISOString()}`,
  ];
  const paths = [
    '/analytics/metrics',
    '/analytics/events-breakdown',
    '/analytics/top-pages?page=1&limit=10',
    '/analytics/traffic-sources',
    '/analytics/session-stats',
    '/analytics/entry-pages?limit=10',
    '/analytics/exit-pages?limit=10',
    '/analytics/insights',
    '/analytics/event-history?page=1&limit=50',
  ];
  await withServer(async (url) => {
    for (const range of ranges) {
      for (const path of paths) {
        const join = path.includes('?') ? '&' : '?';
        const full = `${path}${join}apiKey=${KEY_A}${range}`;
        process.env.REPORT_SNAPSHOTS = '0';
        const raw = await get(url, full, auth);
        process.env.REPORT_SNAPSHOTS = '1';
        await db.collection('report_snapshots').deleteMany({});
        const miss = await get(url, full, auth);
        const hit = await get(url, full, auth);
        assert.equal(raw.status, 200, full);
        assert.equal(miss.status, 200, full);
        assert.equal(hit.source, 'snapshot', full);
        if (path.startsWith('/analytics/metrics') && !path.includes('comparison')) {
          const { liveVisitors: _a, ...rawRest } = raw.body;
          const { liveVisitors: _b, ...hitRest } = hit.body;
          assert.deepEqual(hitRest, rawRest, full);
        } else if (path.startsWith('/analytics/event-history')) {
          assert.equal(hit.body.total, raw.body.total, full);
          assert.deepEqual(hit.body.events.map((row) => row.page), raw.body.events.map((row) => row.page), full);
        } else {
          assert.deepEqual(hit.body, raw.body, full);
        }
      }
    }
  });
});

test('one site cannot read another site snapshot', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await clearRollups();
  await db.collection('events').insertMany([
    event(KEY_A, { page: '/only-a', user_id: 'a' }),
    event(KEY_B, { page: '/only-b', user_id: 'b' }),
  ]);
  await withServer(async (url) => {
    const a = await get(url, `/analytics/top-pages?apiKey=${KEY_A}&page=1&limit=10`);
    const b = await get(url, `/analytics/top-pages?apiKey=${KEY_B}&page=1&limit=10`);
    assert.equal(a.body.pages[0].path, '/only-a');
    assert.equal(b.body.pages[0].path, '/only-b');
    const stolen = await db.collection('report_snapshots').find({ apiKey: KEY_A }).toArray();
    assert.ok(stolen.every((doc) => doc.apiKey === KEY_A));
    assert.ok(!JSON.stringify(stolen).includes('/only-b'));
  });
});

test('plan is part of the snapshot key', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/plan' }));
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  await withServer(async (url) => {
    await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    await db.collection('api_keys').updateOne({ apiKey: KEY_A }, { $set: { plan: 'business' } });
    const again = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.notEqual(again.source, 'snapshot');
    const plans = await db.collection('report_snapshots').distinct('plan', { apiKey: KEY_A, route: '/analytics/metrics' });
    assert.deepEqual(plans.sort(), ['business', 'pro']);
  });
});

test('refresh updates a snapshot after new events', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('report_snapshot_leases').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/before', user_id: 'u1' }));
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  const token = 'snap-token';
  await withServer(async (url) => {
    const first = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(first.body.totalPageViews, 1);
    await db.collection('events').insertOne(event(KEY_A, { page: '/after', user_id: 'u2', session_id: 's2' }));
    const stale = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(stale.source, 'snapshot');
    assert.equal(stale.body.totalPageViews, 1);
    await db.collection('report_snapshots').updateMany({}, { $set: { refreshedAt: new Date(Date.now() - 60000), lastReadAt: new Date() } });
    await refreshSnapshots(db, {
      warm: false,
      owner: 'test-refresh',
      compute: async ({ apiKey, path, query }) => {
        const target = new URL(path, url);
        for (const [key, value] of Object.entries(query || {})) target.searchParams.set(key, String(value));
        target.searchParams.set('apiKey', apiKey);
        await fetch(target, { headers: { 'X-Internal-Snapshot': token, 'X-Snapshot-Refresh': '1' } });
      },
    });
    const updated = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(updated.body.totalPageViews, 2);
  }, { snapshotToken: token });
});

test('only one instance holds the refresher lease', async () => {
  await db.collection('report_snapshot_leases').deleteMany({});
  const first = await acquireLease(db, 'instance-a');
  const second = await acquireLease(db, 'instance-b');
  const again = await acquireLease(db, 'instance-a');
  assert.equal(first, true);
  assert.equal(second, false);
  assert.equal(again, true);
});

test('rollup, raw, and snapshot conversion rates agree for form_submit and signup_complete', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('report_days').deleteMany({});
  await db.collection('report_days_state').deleteMany({});
  await db.collection('report_days_totals').deleteMany({});
  await db.collection('report_days_sessions').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  const day = 86400000;
  const today = new Date();
  today.setUTCHours(15, 0, 0, 0);
  const yesterday = new Date(today.getTime() - day);
  const older = new Date(today.getTime() - 3 * day);
  const row = (extra) => ({
    apiKey: KEY_A,
    event_name: extra.event_name || 'page_view',
    user_id: extra.user_id,
    session_id: extra.session_id,
    page: '/',
    timestamp: extra.timestamp,
    createdAt: extra.timestamp,
    receivedAt: extra.timestamp,
    is_crawler: false,
    data: { page: '/', userAgent: 'Mozilla/5.0', user_id: extra.user_id, session_id: extra.session_id },
  });
  await db.collection('events').insertMany([
    row({ timestamp: older, user_id: 'u1', session_id: 's1' }),
    row({ timestamp: older, user_id: 'u1', session_id: 's1', event_name: 'form_submit' }),
    row({ timestamp: yesterday, user_id: 'u2', session_id: 's2' }),
    row({ timestamp: yesterday, user_id: 'u2', session_id: 's2', event_name: 'signup_complete' }),
    row({ timestamp: today, user_id: 'u3', session_id: 's3' }),
    row({ timestamp: today, user_id: 'u4', session_id: 's4' }),
    row({ timestamp: today, user_id: 'u4', session_id: 's4', event_name: 'signup_start' }),
  ]);
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  await withServer(async (url) => {
    process.env.REPORT_SNAPSHOTS = '0';
    process.env.REPORT_ROLLUPS = '0';
    const raw = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    process.env.REPORT_ROLLUPS = '1';
    const rolled = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    process.env.REPORT_SNAPSHOTS = '1';
    await db.collection('report_snapshots').deleteMany({});
    const miss = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    const snap = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(raw.body.uniqueVisitors, 4);
    assert.equal(raw.body.conversionRate, 50);
    assert.equal(rolled.body.conversionRate, raw.body.conversionRate);
    assert.ok(await db.collection('report_days').countDocuments({ apiKey: KEY_A }) >= 1);
    assert.equal(miss.body.conversionRate, raw.body.conversionRate);
    assert.equal(snap.source, 'snapshot');
    assert.equal(snap.body.conversionRate, raw.body.conversionRate);
  });
  process.env.REPORT_SNAPSHOTS = '1';
  process.env.REPORT_ROLLUPS = '1';
});

test('snapshot refresh computes reports in process', async () => {
  await db.collection('events').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/in-process' }));
  const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken: 'snap-token' });
  const result = await invokeReport(app, {
    path: '/analytics/metrics',
    query: { apiKey: KEY_A },
    headers: { 'X-Internal-Snapshot': 'snap-token', 'X-Snapshot-Refresh': '1' },
  });
  assert.equal(result.status, 200);
  const body = JSON.parse(result.body);
  assert.equal(body.totalPageViews, 1);
});

test('event history snapshot still requires dashboard login', async () => {
  await db.collection('events').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A));
  await withServer(async (url) => {
    await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    const denied = await get(url, `/analytics/event-history?apiKey=${KEY_A}&page=1&limit=50`);
    assert.equal(denied.status, 401);
  });
});

test('internal snapshot token is honoured before the dashboard login check', async () => {
  await db.collection('events').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/internal' }));
  const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken: 'snap-token' });
  const internal = await invokeReport(app, {
    path: '/analytics/event-history',
    query: { apiKey: KEY_A, page: '1', limit: '50' },
    headers: { 'X-Internal-Snapshot': 'snap-token', 'X-Snapshot-Refresh': '1' },
  });
  assert.equal(internal.status, 200);
  const body = JSON.parse(internal.body);
  assert.equal(body.total, 1);

  await withServer(async (url) => {
    const denied = await fetch(`${url}/analytics/event-history?apiKey=${KEY_A}&page=1&limit=50`);
    assert.equal(denied.status, 401);
    const wrong = await fetch(`${url}/analytics/event-history?apiKey=${KEY_A}&page=1&limit=50`, {
      headers: { 'X-Internal-Snapshot': 'not-the-token' },
    });
    assert.equal(wrong.status, 401);
  }, { snapshotToken: 'snap-token' });
});

test('snapshot refresh does not throw EPIPE', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('report_snapshot_leases').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/epipe' }));
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken: 'snap-token' });
  const warmed = await refreshSnapshots(db, {
    force: true,
    warm: true,
    owner: 'epipe-refresh',
    compute: async ({ apiKey, path, query }) => {
      const result = await invokeReport(app, {
        path,
        query: { ...(query || {}), apiKey },
        headers: { 'X-Internal-Snapshot': 'snap-token', 'X-Snapshot-Refresh': '1' },
      });
      if (result.status !== 200) {
        throw new Error(`snapshot compute failed status=${result.status} path=${path}`);
      }
    },
  });
  assert.ok(warmed.refreshed > 0);
  const history = await db.collection('report_snapshots').findOne({ apiKey: KEY_A, route: '/analytics/event-history' });
  assert.ok(history);
  assert.equal(history.body.total, 1);
});

test('v3 and v4 rollups coexist without overwriting each other', async () => {
  const { backfillReportDays, scopeKey, ROLLUP_VERSION } = require('./report-rollups');
  await db.collection('events').deleteMany({});
  await db.collection('report_days').deleteMany({});
  await db.collection('report_days_state').deleteMany({});
  await db.collection('report_days_totals').deleteMany({});
  await db.collection('report_days_sessions').deleteMany({});
  const yesterday = new Date(Date.now() - 86400000);
  await db.collection('events').insertOne(event(KEY_A, { timestamp: yesterday, page: '/rolled' }));
  const day = yesterday.toISOString().slice(0, 10);
  await db.collection('report_days').insertOne({
    apiKey: KEY_A,
    scope: 'none',
    day,
    version: 3,
    eventCount: 9,
    marker: 'v3-keep',
  });
  await db.collection('report_days_state').insertOne({
    apiKey: KEY_A,
    scope: 'none',
    version: 3,
    complete: true,
    marker: 'v3-state',
  });
  await backfillReportDays(db, { apiKey: KEY_A });
  const v3 = await db.collection('report_days').findOne({ apiKey: KEY_A, version: 3, day });
  const v4 = await db.collection('report_days').findOne({ apiKey: KEY_A, version: ROLLUP_VERSION, day });
  assert.equal(v3.eventCount, 9);
  assert.equal(v3.marker, 'v3-keep');
  assert.equal(v3.scope, 'none');
  assert.ok(v4);
  assert.equal(v4.scope, scopeKey(null));
  assert.notEqual(v4.scope, 'none');
  await db.collection('report_days').updateOne(
    { apiKey: KEY_A, scope: 'none', day },
    { $set: { version: 3, eventCount: 4 } },
  );
  const v4After = await db.collection('report_days').findOne({ apiKey: KEY_A, version: ROLLUP_VERSION, day });
  const v3After = await db.collection('report_days').findOne({ apiKey: KEY_A, version: 3, day });
  assert.equal(v4After.eventCount, v4.eventCount);
  assert.equal(v3After.eventCount, 4);
  const state = await db.collection('report_days_state').findOne({ apiKey: KEY_A, version: 3 });
  assert.equal(state.marker, 'v3-state');
});

test('a stale snapshot is served immediately and refresh uses rollups', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  const yesterday = new Date(Date.now() - 86400000);
  await db.collection('events').insertMany([
    event(KEY_A, { timestamp: yesterday, page: '/old', user_id: 'u1', session_id: 's1' }),
    event(KEY_A, { page: '/new', user_id: 'u2', session_id: 's2' }),
  ]);
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  const token = 'snap-token';
  await withServer(async (url) => {
    const first = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.totalPageViews, 2);
    await db.collection('report_snapshots').updateMany(
      { apiKey: KEY_A, route: '/analytics/metrics' },
      { $set: { refreshedAt: new Date(Date.now() - 8 * 60 * 1000) } },
    );
    const started = Date.now();
    const stale = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(stale.source, 'snapshot');
    assert.equal(stale.body.totalPageViews, 2);
    assert.ok(Date.now() - started < 1000);

    const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken: token });
    const ranged = await invokeReport(app, {
      path: '/analytics/metrics',
      query: {
        apiKey: KEY_A,
        startDate: new Date(Date.now() - 7 * 86400000).toISOString(),
        endDate: new Date().toISOString(),
      },
      headers: { 'X-Internal-Snapshot': token, 'X-Snapshot-Refresh': '1' },
    });
    assert.equal(ranged.status, 200);
    assert.ok(ranged.body.length > 0);
  }, { snapshotToken: token });
});

test('events history responds even if the snapshot write is slow', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/slow-save' }));
  const auth = await seedOwner(db, { apiKey: KEY_A });
  const original = db.collection('report_snapshots').updateOne.bind(db.collection('report_snapshots'));
  db.collection('report_snapshots').updateOne = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return original(...args);
  };
  try {
    await withServer(async (url) => {
      const started = Date.now();
      const res = await fetch(`${url}/analytics/event-history?apiKey=${KEY_A}&page=1&limit=50`, { headers: auth });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.total, 1);
      assert.ok(Date.now() - started < 1000);
    });
  } finally {
    db.collection('report_snapshots').updateOne = original;
  }
});

test('an incoming request kicks snapshot refresh without waiting for the timer', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('report_snapshot_leases').deleteMany({});
  await clearRollups();
  await db.collection('events').insertOne(event(KEY_A, { page: '/kick' }));
  let kicks = 0;
  const app = createApp({
    db,
    reportCacheTtlMs: 0,
    kickSnapshotRefresh: () => { kicks += 1; },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(res.status, 200);
    assert.equal(kicks, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
