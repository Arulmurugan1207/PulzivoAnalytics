'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { createApp } = require('./server');
const { seedOwner } = require('./test-auth');
const { withHistoryFields } = require('./history-fields');
const { backfillHistoryFields } = require('./scripts/backfill-history-fields');
const { ensureEventIndexes, EVENT_INDEXES } = require('./indexes');

const KEY = 'pz_hist_filter';

let mongod;
let client;
let db;

function event(extra = {}) {
  const timestamp = extra.timestamp || new Date();
  return withHistoryFields({
    apiKey: KEY,
    event_name: extra.event_name || 'page_view',
    page: extra.page || '/home',
    user_id: extra.user_id || 'u1',
    session_id: extra.session_id || 's1',
    timestamp,
    createdAt: timestamp,
    receivedAt: timestamp,
    is_crawler: false,
    data: {
      page: extra.page || '/home',
      country: extra.country || 'Canada',
      device: extra.device || 'desktop',
      userAgent: 'Mozilla/5.0',
      session_id: extra.session_id || 's1',
      user_id: extra.user_id || 'u1',
    },
  });
}

async function withServer(fn) {
  const app = createApp({ db, reportCacheTtlMs: 0 });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(url, pathName, auth) {
  const res = await fetch(url + pathName, { headers: auth });
  return { status: res.status, body: await res.json(), source: res.headers.get('x-report-source') };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  db = client.db('hist');
});

after(async () => {
  await client.close();
  await mongod.stop();
});

test('event name, page, country, and device filters match the previous normalized results', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('report_snapshots').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  const now = Date.now();
  await db.collection('events').insertMany([
    event({ event_name: 'page_view', page: '/pricing', country: 'Canada', device: 'desktop', timestamp: new Date(now) }),
    event({ event_name: 'click', page: '/pricing', country: 'Canada', device: 'mobile', user_id: 'u2', session_id: 's2', timestamp: new Date(now - 1000) }),
    event({ event_name: 'page_view', page: '/docs', country: 'India', device: 'desktop', user_id: 'u3', session_id: 's3', timestamp: new Date(now - 2000) }),
    event({ event_name: 'scroll', page: '/docs', country: 'India', device: 'tablet', user_id: 'u4', session_id: 's4', timestamp: new Date(now - 3000) }),
  ]);
  const auth = await seedOwner(db, { apiKey: KEY });
  await withServer(async (url) => {
    const named = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&eventType=click`, auth);
    assert.equal(named.status, 200);
    assert.equal(named.source, 'index');
    assert.equal(named.body.total, 1);
    assert.equal(named.body.events[0].event_name, 'click');

    const page = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&pages=${encodeURIComponent('/docs')}`, auth);
    assert.equal(page.source, 'index');
    assert.equal(page.body.total, 2);
    assert.ok(page.body.events.every((row) => row.page === '/docs'));

    const country = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&countries=India`, auth);
    assert.equal(country.source, 'index');
    assert.equal(country.body.total, 2);

    const device = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&devices=mobile`, auth);
    assert.equal(device.source, 'index');
    assert.equal(device.body.total, 1);
    assert.equal(device.body.events[0].device, 'Mobile');
  });
});

test('free-text search is bounded and reports the scan window', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  const now = Date.now();
  const docs = [];
  for (let i = 0; i < 20; i += 1) {
    docs.push(event({
      page: i < 3 ? '/needle' : `/other-${i}`,
      user_id: `u${i}`,
      session_id: `s${i}`,
      timestamp: new Date(now - i * 1000),
    }));
  }
  await db.collection('events').insertMany(docs);
  const auth = await seedOwner(db, { apiKey: KEY });
  process.env.HISTORY_SEARCH_SCAN = '5';
  await withServer(async (url) => {
    const found = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&search=needle`, auth);
    assert.equal(found.source, 'search');
    assert.equal(found.body.truncated, true);
    assert.match(found.body.searchNote, /showing first/);
    assert.ok(found.body.events.every((row) => String(row.page).includes('needle')));
  });
  delete process.env.HISTORY_SEARCH_SCAN;
});

test('ingest stores history fields and the crawler flag through persistEvents', async () => {
  await db.collection('events').deleteMany({});
  await withServer(async (url) => {
    const ingest = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0' },
      body: JSON.stringify([
        { event_name: 'page_view', event_id: 'hist1', page: '/ingest', data: { page: '/ingest', country: 'Canada', device: 'mobile', userAgent: 'Mozilla/5.0 Chrome/120.0.0.0' } },
        { event_name: 'page_view', event_id: 'bot1', page: '/bot', data: { page: '/bot', userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } },
      ]),
    });
    assert.equal(ingest.status, 200);
  });
  const human = await db.collection('events').findOne({ event_id: 'hist1' });
  assert.equal(human.hist_page, '/ingest');
  assert.equal(human.hist_country, 'Canada');
  assert.equal(human.hist_device, 'Mobile');
  const replay = await db.collection('events').countDocuments({ event_id: 'hist1' });
  assert.equal(replay, 1);
  const bot = await db.collection('events').findOne({ page: '/bot' });
  assert.equal(bot, null);
});

test('bounded search keeps the newest mixed timestamp matches', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  const now = Date.now();
  const docs = [];
  for (let i = 0; i < 8; i += 1) {
    docs.push({
      apiKey: KEY,
      event_name: 'page_view',
      page: `/old-${i}`,
      user_id: `old${i}`,
      session_id: `old${i}`,
      timestamp: new Date(now - 86400000 - i * 1000),
      is_crawler: false,
      data: { page: `/old-${i}`, country: 'Canada', device: 'desktop', userAgent: 'Mozilla/5.0' },
    });
  }
  for (let i = 0; i < 3; i += 1) {
    docs.push({
      apiKey: KEY,
      event_name: 'page_view',
      page: `/blog-${i}`,
      user_id: `new${i}`,
      session_id: `new${i}`,
      timestamp: now - i * 1000,
      is_crawler: false,
      data: { page: `/blog-${i}`, country: 'Canada', device: 'desktop', userAgent: 'Mozilla/5.0' },
    });
  }
  await db.collection('events').insertMany(docs);
  const auth = await seedOwner(db, { apiKey: KEY });
  process.env.HISTORY_SEARCH_SCAN = '5';
  await withServer(async (url) => {
    const found = await get(url, `/analytics/event-history?apiKey=${KEY}&page=1&limit=50&search=blog`, auth);
    assert.equal(found.source, 'search');
    assert.equal(found.body.total, 3);
    assert.deepEqual(found.body.events.map((row) => row.page).sort(), ['/blog-0', '/blog-1', '/blog-2']);
  });
  delete process.env.HISTORY_SEARCH_SCAN;
});

test('history field backfill refuses to run without --confirm', () => {
  const script = path.join(__dirname, 'scripts', 'backfill-history-fields.js');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, MONGODB_URI: 'mongodb://user:secret@example.invalid:27017' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--confirm/);
  assert.equal(`${result.stdout}${result.stderr}`.includes('secret'), false);
});

test('history field backfill writes normalized fields and indexes exist', async () => {
  await db.collection('events').deleteMany({});
  await db.collection('events').insertOne({
    apiKey: KEY,
    event_name: 'page_view',
    page: '/raw',
    timestamp: new Date(),
    data: { page: '/raw', country: 'Canada', device: 'mobile', userAgent: 'Mozilla/5.0' },
  });
  const first = await backfillHistoryFields(db.collection('events'));
  const second = await backfillHistoryFields(db.collection('events'));
  const stored = await db.collection('events').findOne({ apiKey: KEY });
  assert.equal(first.updated, 1);
  assert.equal(second.scanned, 0);
  assert.equal(stored.hist_page, '/raw');
  assert.equal(stored.hist_country, 'Canada');
  assert.equal(stored.hist_device, 'Mobile');
  assert.equal(typeof stored.hist_ts, 'number');
  const names = await ensureEventIndexes(db);
  assert.ok(EVENT_INDEXES.some((spec) => spec.name === 'events_apiKey_hist_page_timestamp'));
  assert.ok(EVENT_INDEXES.some((spec) => spec.name === 'events_apiKey_hist_page_hist_ts'));
  assert.ok(EVENT_INDEXES.some((spec) => spec.name === 'events_apiKey_hist_country_hist_ts'));
  assert.ok(names.includes('events_apiKey_event_timestamp'));
  assert.ok(names.includes('events_apiKey_hist_page_hist_ts'));
});
