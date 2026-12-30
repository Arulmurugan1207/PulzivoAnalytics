'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { createApp } = require('./server');
const { seedOwner } = require('./test-auth');
const { acquireLease, refreshSnapshots } = require('./report-snapshots');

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
  await db.collection('events').insertOne(event(KEY_A, { page: '/plan' }));
  await db.collection('api_keys').insertOne({ apiKey: KEY_A, plan: 'pro', isActive: true });
  await withServer(async (url) => {
    await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    await db.collection('api_keys').updateOne({ apiKey: KEY_A }, { $set: { plan: 'business' } });
    const again = await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    assert.equal(again.source, 'raw');
    const plans = await db.collection('report_snapshots').distinct('plan', { apiKey: KEY_A, route: '/analytics/metrics' });
    assert.deepEqual(plans.sort(), ['business', 'pro']);
  });
});

test('refresh updates a snapshot after new events', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('report_snapshot_leases').deleteMany({});
  await db.collection('api_keys').deleteMany({});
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

test('event history snapshot still requires dashboard login', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('events').insertOne(event(KEY_A));
  await withServer(async (url) => {
    await get(url, `/analytics/metrics?apiKey=${KEY_A}`);
    const denied = await get(url, `/analytics/event-history?apiKey=${KEY_A}&page=1&limit=50`);
    assert.equal(denied.status, 401);
  });
});
