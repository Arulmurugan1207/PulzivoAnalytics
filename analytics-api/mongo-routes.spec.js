'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('./server');
const { seedOwner, signLogin, expiredLogin } = require('./test-auth');
const { REDACTED } = require('./mask-secrets');

const KEY = 'PULZ-MONGO-MASK';
const TOKEN_A = 'a1B2c3D4e5F6g7H8i9J0k1L2';
const TOKEN_B = 'z9Y8x7W6v5U4t3S2r1Q0p9O8';

let mongod;
let client;
let db;

before(async () => {
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  db = client.db('analytics');
});

after(async () => {
  if (client) await client.close();
  if (mongod) await mongod.stop();
});

async function withServer(fn) {
  const app = createApp({ db, reportCacheTtlMs: 0 });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function resetEvents(docs) {
  await db.collection('events').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  if (docs.length) await db.collection('events').insertMany(docs);
  return seedOwner(db, { apiKey: KEY });
}

function oldEvent(page, extra = {}) {
  return {
    _id: new ObjectId(),
    event_name: extra.event_name || 'page_view',
    apiKey: KEY,
    user_id: extra.user_id || 'u1',
    user_email: extra.user_email || 'person@example.test',
    session_id: extra.session_id || 'sess-1',
    page,
    timestamp: new Date(),
    data: {
      page,
      session_id: extra.session_id || 'sess-1',
      user_id: extra.user_id || 'u1',
      url: extra.url,
      ...(extra.data || {}),
    },
  };
}

test('real Mongo masks old secret paths and keeps ObjectId event ids', async () => {
  const auth = await resetEvents([
    oldEvent(`/reset-password/${TOKEN_A}`),
    oldEvent(`/reset-password/${TOKEN_B}`, { user_id: 'u2', session_id: 'sess-2' }),
    oldEvent('/tournaments/abc', { user_id: 'u3', session_id: 'sess-3' }),
  ]);

  await withServer(async (url) => {
    const top = await (await fetch(`${url}/analytics/top-pages?apiKey=${KEY}&limit=10`)).json();
    const topBlob = JSON.stringify(top);
    assert.equal(topBlob.includes(TOKEN_A), false, topBlob);
    assert.equal(topBlob.includes(TOKEN_B), false, topBlob);
    const reset = top.pages.find((row) => row.path === `/reset-password/${REDACTED}`);
    assert.ok(reset, topBlob);
    assert.equal(reset.views, 2);
    assert.equal(top.total, 2);
    assert.equal(top.totalPageViews, 3);
    assert.ok(top.pages.some((row) => row.path === '/tournaments/abc'));

    const denied = await fetch(`${url}/analytics/event-history?apiKey=${KEY}`);
    assert.equal(denied.status, 401);

    const history = await (await fetch(`${url}/analytics/event-history?apiKey=${KEY}&limit=10`, { headers: auth })).json();
    const historyBlob = JSON.stringify(history);
    assert.equal(historyBlob.includes(TOKEN_A), false, historyBlob);
    assert.equal(history.events.length, 3);
    for (const event of history.events) {
      assert.match(event.id, /^[a-f0-9]{24}$/);
    }
    assert.ok(history.filterOptions.pages.includes(`/reset-password/${REDACTED}`));
    assert.ok(history.filterOptions.pages.includes('/tournaments/abc'));

    const search = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&search=${encodeURIComponent(TOKEN_A)}`,
      { headers: auth },
    )).json();
    assert.equal(JSON.stringify(search).includes(TOKEN_A), false);
    assert.ok(search.events.every((event) => !String(event.page || '').includes(TOKEN_A)));

    const filtered = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&pages=${encodeURIComponent(`/reset-password/${REDACTED}`)}&limit=1&page=1`,
      { headers: auth },
    )).json();
    assert.equal(filtered.total, 2);
    assert.equal(filtered.events.length, 1);
    assert.equal(filtered.pages, 2);
    assert.ok(filtered.events.every((event) => event.page === `/reset-password/${REDACTED}`));

    const pageTwo = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&pages=${encodeURIComponent(`/reset-password/${REDACTED}`)}&limit=1&page=2`,
      { headers: auth },
    )).json();
    assert.equal(pageTwo.total, 2);
    assert.equal(pageTwo.events.length, 1);
    assert.notEqual(pageTwo.events[0].id, filtered.events[0].id);

    const rawFilter = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&pages=${encodeURIComponent(`/reset-password/${TOKEN_A}`)}`,
      { headers: auth },
    )).json();
    assert.equal(rawFilter.total, 0);

    const session = await (await fetch(
      `${url}/analytics/session-events?apiKey=${KEY}&sessionId=sess-1`,
      { headers: auth },
    )).json();
    assert.equal(JSON.stringify(session).includes(TOKEN_A), false);
    assert.equal(session.events[0].page, `/reset-password/${REDACTED}`);
    assert.match(session.events[0].id, /^[a-f0-9]{24}$/);
  });
});

test('event-history page queries stay limited to the requested page size', async () => {
  const auth = await resetEvents([
    oldEvent('/a', { session_id: 's1' }),
    oldEvent('/b', { session_id: 's2' }),
    oldEvent('/c', { session_id: 's3' }),
  ]);
  const limits = [];
  const wrapped = {
    collection(name) {
      const col = db.collection(name);
      return {
        find: (...args) => {
          const cursor = col.find(...args);
          const limit = cursor.limit.bind(cursor);
          cursor.limit = (n) => {
            limits.push(n);
            return limit(n);
          };
          return cursor;
        },
        findOne: (...args) => col.findOne(...args),
        countDocuments: (...args) => col.countDocuments(...args),
        insertMany: (...args) => col.insertMany(...args),
        aggregate(pipeline, options) {
          for (const stage of pipeline || []) {
            if (stage && stage.$limit != null) limits.push(stage.$limit);
          }
          return col.aggregate(pipeline, options);
        },
      };
    },
  };
  const app = createApp({ db: wrapped, reportCacheTtlMs: 0 });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const body = await (await fetch(`${url}/analytics/event-history?apiKey=${KEY}&limit=2&page=1`, { headers: auth })).json();
    assert.equal(body.total, 3);
    assert.equal(body.events.length, 2);
    assert.ok(limits.includes(2), `expected a $limit of 2, saw ${limits.join(',')}`);
    assert.equal(limits.includes(100000), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('page-stats counts secret paths with countDocuments and never loads rows', async () => {
  await resetEvents([
    oldEvent(`/reset-password/${TOKEN_A}`),
    oldEvent(`/reset-password/${TOKEN_B}`, { user_id: 'u2' }),
    oldEvent('/pricing'),
  ]);
  let finds = 0;
  const wrapped = {
    collection(name) {
      const col = db.collection(name);
      return {
        find: (...args) => {
          finds += 1;
          return col.find(...args);
        },
        findOne: (...args) => col.findOne(...args),
        countDocuments: (...args) => col.countDocuments(...args),
        insertMany: (...args) => col.insertMany(...args),
        aggregate: (...args) => col.aggregate(...args),
      };
    },
  };
  const app = createApp({ db: wrapped, reportCacheTtlMs: 0 });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const stats = await (await fetch(
      `${url}/analytics/page-stats?apiKey=${KEY}&path=${encodeURIComponent(`/reset-password/${TOKEN_A}`)}`,
    )).json();
    assert.equal(stats.totalPageViews, 2);
    assert.equal(JSON.stringify(stats).includes(TOKEN_A), false);
    assert.equal(finds, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const ORDINARY_IDS = [
  '66f1a2b3c4d5e6f708192a3b',
  '550e8400-e29b-41d4-a716-446655440000',
  'AbCdEf1234567890XyZq',
  '123456789012',
  'spring-open-championship-finals-2026',
];

test('real Mongo keeps ordinary ids on ingest, lists, filters, search, and page-stats', async () => {
  const pages = ORDINARY_IDS.map((id) => `/tournaments/${id}/brackets`);
  const auth = await resetEvents(pages.map((page, index) => oldEvent(page, {
    user_id: `u${index + 1}`,
    session_id: `sess-${index + 1}`,
  })));
  await db.collection('api_keys').updateOne(
    { apiKey: KEY },
    { $set: { allowedDomains: ['https://tabletennistube.com', 'https://www.tabletennistube.com'] } },
  );

  await withServer(async (url) => {
    const ingestPages = ORDINARY_IDS.map((id) => `/players/${id}`);
    const ingest = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ingestPages.map((page) => ({ event_name: 'page_view', page, data: { page } }))),
    });
    assert.equal(ingest.status, 200);
    const stored = await db.collection('events').find({ page: { $in: ingestPages } }).toArray();
    assert.equal(stored.length, ingestPages.length);
    assert.deepEqual(stored.map((row) => row.page).sort(), [...ingestPages].sort());

    const top = await (await fetch(`${url}/analytics/top-pages?apiKey=${KEY}&limit=20`)).json();
    for (const page of [...pages, ...ingestPages]) {
      assert.ok(top.pages.some((row) => row.path === page), page);
    }

    for (const id of ORDINARY_IDS) {
      const page = `/tournaments/${id}/brackets`;
      const filtered = await (await fetch(
        `${url}/analytics/event-history?apiKey=${KEY}&pages=${encodeURIComponent(page)}`,
        { headers: auth },
      )).json();
      assert.equal(filtered.total, 1, page);
      assert.equal(filtered.events[0].page, page);

      const search = await (await fetch(
        `${url}/analytics/event-history?apiKey=${KEY}&search=${encodeURIComponent(id)}`,
        { headers: auth },
      )).json();
      assert.ok(search.total >= 1, id);
      assert.ok(search.events.some((event) => String(event.page).includes(id)), id);

      const stats = await (await fetch(
        `${url}/analytics/page-stats?apiKey=${KEY}&path=${encodeURIComponent(page)}`,
      )).json();
      assert.equal(stats.path, page);
      assert.equal(stats.totalPageViews, 1);
    }

    const missing = await fetch(`${url}/analytics/page-stats?path=${encodeURIComponent(pages[0])}`);
    assert.equal(missing.status, 400);

    const fromOrigin = await fetch(
      `${url}/analytics/page-stats?path=${encodeURIComponent(pages[0])}`,
      { headers: { Origin: 'https://tabletennistube.com' } },
    );
    assert.equal(fromOrigin.status, 200);
    const originBody = await fromOrigin.json();
    assert.equal(originBody.path, pages[0]);
    assert.equal(originBody.totalPageViews, 1);

    const fromWww = await fetch(
      `${url}/analytics/page-stats?path=${encodeURIComponent(pages[0])}`,
      { headers: { Origin: 'https://www.tabletennistube.com' } },
    );
    assert.equal(fromWww.status, 200);
    assert.equal((await fromWww.json()).totalPageViews, 1);
  });
});

test('real Mongo insights, page-stats, ingest, and realtime stay masked', async () => {
  const auth = await resetEvents([
    oldEvent(`/reset-password/${TOKEN_A}`),
    oldEvent(`/reset-password/${TOKEN_B}`, { user_id: 'u2', session_id: 'sess-2' }),
    oldEvent(`/reset-password/${TOKEN_A}`, { event_name: 'not_found' }),
    oldEvent(`/reset-password/${TOKEN_B}`, { event_name: 'not_found', user_id: 'u2' }),
    oldEvent('/missing', {
      event_name: 'file_download',
      url: `https://cdn.test/invite/${TOKEN_A}`,
      data: { url: `https://cdn.test/invite/${TOKEN_A}` },
    }),
  ]);

  await withServer(async (url) => {
    const insights = await (await fetch(`${url}/analytics/insights?apiKey=${KEY}`)).json();
    const insightBlob = JSON.stringify(insights);
    assert.equal(insightBlob.includes(TOKEN_A), false, insightBlob);
    assert.equal(insightBlob.includes(TOKEN_B), false, insightBlob);
    const missing = insights.notFound.find((row) => row.page === `/reset-password/${REDACTED}`);
    assert.ok(missing, insightBlob);
    assert.equal(missing.count, 2);

    const stats = await (await fetch(
      `${url}/analytics/page-stats?apiKey=${KEY}&path=${encodeURIComponent(`/reset-password/${TOKEN_A}`)}`,
    )).json();
    assert.equal(JSON.stringify(stats).includes(TOKEN_A), false);
    assert.equal(stats.path, `/reset-password/${REDACTED}`);
    assert.equal(stats.totalPageViews, 2);

    const ingest = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{
        event_name: 'page_view',
        page: `/verify-email/${TOKEN_A}`,
        data: { page: `/verify-email/${TOKEN_A}`, href: `https://site.test/invite/${TOKEN_B}` },
      }]),
    });
    assert.equal(ingest.status, 200);
    const stored = await db.collection('events').find({ page: `/verify-email/${REDACTED}` }).toArray();
    assert.equal(stored.length, 1);
    assert.ok(stored[0]._id instanceof ObjectId);
    assert.equal(JSON.stringify(stored[0]).includes(TOKEN_A), false);

    const realtime = await fetch(`${url}/analytics/realtime-events?apiKey=${KEY}`, { headers: auth });
    assert.equal(realtime.status, 200);
    const reader = realtime.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    await realtime.body.cancel().catch(() => {});
    const text = new TextDecoder().decode(value);
    assert.equal(text.includes(TOKEN_A), false, text);
    assert.equal(text.includes(TOKEN_B), false, text);
  });
});

const OWNER_KEY = 'PULZ-AUTH-OWNER';
const CUSTOMER_KEY = 'PULZ-AUTH-CUSTOMER';
const OTHER_KEY = 'PULZ-AUTH-OTHER';
const STRING_KEY = 'PULZ-AUTH-STRING';

function rawAuthPaths(apiKey) {
  return [
    `/analytics/event-history?apiKey=${apiKey}`,
    `/analytics/session-events?apiKey=${apiKey}&sessionId=sess-1`,
    `/analytics/users/u1/events?apiKey=${apiKey}`,
    `/analytics/funnel-events/page_view?apiKey=${apiKey}`,
    `/analytics/realtime-events?apiKey=${apiKey}`,
  ];
}

async function authStatus(url, headers) {
  const res = await fetch(url, { headers });
  if (res.body) {
    try { await res.body.cancel(); } catch { /* realtime stream */ }
  }
  return res.status;
}

async function authJson(url, headers) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  return { status: res.status, body };
}

async function resetAuthFixtures() {
  await db.collection('events').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  await db.collection('events').insertMany([{
    event_name: 'page_view',
    apiKey: CUSTOMER_KEY,
    user_id: 'u1',
    session_id: 'sess-1',
    page: '/',
    timestamp: new Date(),
    data: { page: '/', session_id: 'sess-1', user_id: 'u1' },
  }]);
}

test('real Mongo dashboard login accepts ObjectId users and both api key userId shapes', async () => {
  await resetAuthFixtures();
  const ownerId = new ObjectId();
  const customerId = new ObjectId();
  const stringCustomerId = new ObjectId();
  const otherId = new ObjectId();

  const ownerAuth = await seedOwner(db, { apiKey: OWNER_KEY, userId: ownerId, role: 'owner' });
  await seedOwner(db, { apiKey: CUSTOMER_KEY, userId: customerId, role: 'user' });
  await seedOwner(db, {
    apiKey: STRING_KEY,
    userId: stringCustomerId,
    role: 'user',
    keyUserId: String(stringCustomerId),
  });
  await seedOwner(db, { apiKey: OTHER_KEY, userId: otherId, role: 'user' });

  const storedOwner = await db.collection('users').findOne({ _id: ownerId });
  assert.ok(storedOwner._id instanceof ObjectId);
  const storedCustomerKey = await db.collection('api_keys').findOne({ apiKey: CUSTOMER_KEY });
  assert.ok(storedCustomerKey.userId instanceof ObjectId);
  const storedStringKey = await db.collection('api_keys').findOne({ apiKey: STRING_KEY });
  assert.equal(typeof storedStringKey.userId, 'string');

  const customerAuth = { Authorization: `Bearer ${signLogin({ userId: String(customerId) })}` };
  const stringAuth = { Authorization: `Bearer ${signLogin({ userId: String(stringCustomerId) })}` };
  const otherAuth = { Authorization: `Bearer ${signLogin({ userId: String(otherId) })}` };

  await withServer(async (url) => {
    for (const path of rawAuthPaths(CUSTOMER_KEY)) {
      assert.equal(await authStatus(`${url}${path}`, ownerAuth), 200, `owner ${path}`);
      assert.equal(await authStatus(`${url}${path}`, customerAuth), 200, `customer ${path}`);
      assert.equal(
        await authStatus(`${url}${path.replace(CUSTOMER_KEY, STRING_KEY)}`, stringAuth),
        200,
        `string key ${path}`,
      );
      const foreign = await authJson(`${url}${path}`, otherAuth);
      assert.equal(foreign.status, 403, `foreign ${path}`);
    }

    const history = await fetch(`${url}/analytics/event-history?apiKey=${CUSTOMER_KEY}`, { headers: customerAuth });
    assert.equal(history.status, 200);
    const payload = await history.json();
    assert.equal(payload.events.length, 1);
  });
});

test('real Mongo dashboard login refuses missing, bad, expired, and deleted accounts', async () => {
  await resetAuthFixtures();
  const customerId = new ObjectId();
  const deletedId = new ObjectId();
  await seedOwner(db, { apiKey: CUSTOMER_KEY, userId: customerId, role: 'user' });
  await db.collection('users').insertMany([{
    _id: deletedId,
    role: 'user',
    email: 'deleted@example.test',
    isDeleted: true,
  }]);

  await withServer(async (url) => {
    const path = `${url}/analytics/event-history?apiKey=${CUSTOMER_KEY}`;

    const missing = await authJson(path);
    assert.equal(missing.status, 401);
    assert.equal(missing.body.message, 'Authentication required');

    const bad = await authJson(path, { Authorization: 'Bearer not-a-token' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.message, 'Authentication failed: invalid token');

    const expired = await authJson(path, {
      Authorization: `Bearer ${expiredLogin(String(customerId))}`,
    });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.message, 'Authentication failed: invalid token');

    const unknownId = new ObjectId();
    const unknown = await authJson(path, {
      Authorization: `Bearer ${signLogin({ userId: String(unknownId) })}`,
    });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.message, 'Authentication failed: account not found');
    assert.equal(JSON.stringify(unknown.body).includes(String(unknownId)), false);
    assert.equal(JSON.stringify(unknown.body).includes('deleted@example.test'), false);

    const deleted = await authJson(path, {
      Authorization: `Bearer ${signLogin({ userId: String(deletedId) })}`,
    });
    assert.equal(deleted.status, 401);
    assert.equal(JSON.stringify(deleted.body).includes('deleted@example.test'), false);
    assert.equal(JSON.stringify(deleted.body).includes(String(deletedId)), false);
  });
});

test('real Mongo crawler flag matches the old user-agent filter and ingest stores it', async () => {
  const { isCrawlerUserAgent, eventUserAgent } = require('./bots');
  const { backfillIsCrawler } = require('./scripts/backfill-is-crawler');
  await db.collection('events').deleteMany({});
  await db.collection('users').deleteMany({});
  await db.collection('api_keys').deleteMany({});
  const rows = [
    { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', field: 'userAgent' },
    { ua: 'Mozilla/5.0 (Linux; Android 12; CUBOT P50) Chrome/120.0.0.0', field: 'userAgent' },
    { ua: null, field: null },
    { ua: 'Mozilla/5.0 Chrome/120.0.0.0', field: 'userAgent' },
    { ua: 'Mozilla/5.0 (compatible; bingbot/2.0)', field: 'ua' },
  ].map((row, index) => ({
    apiKey: KEY,
    event_name: 'page_view',
    user_id: `u${index}`,
    session_id: `s${index}`,
    page: `/${index}`,
    timestamp: new Date(),
    data: {
      page: `/${index}`,
      ...(row.field ? { [row.field]: row.ua } : {}),
    },
  }));
  await db.collection('events').insertMany(rows);

  const oldKept = rows.filter((row) => !isCrawlerUserAgent(eventUserAgent(row))).length;
  const first = await backfillIsCrawler(db.collection('events'), { batchSize: 2 });
  assert.equal(first.matched, 2);
  assert.equal(first.updated, 2);
  const second = await backfillIsCrawler(db.collection('events'), { batchSize: 2 });
  assert.equal(second.updated, 0);

  const flagged = await db.collection('events').find({ is_crawler: true }).toArray();
  assert.equal(flagged.length, 2);
  for (const doc of flagged) {
    assert.equal(doc.event_name, 'page_view');
    assert.equal(Object.keys(doc).includes('page'), true);
  }
  const kept = await db.collection('events').countDocuments({ apiKey: KEY, is_crawler: { $ne: true } });
  assert.equal(kept, oldKept);

  await withServer(async (url) => {
    const metrics = await (await fetch(`${url}/analytics/metrics?apiKey=${KEY}`)).json();
    assert.equal(metrics.totalPageViews, oldKept);

    const ingest = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0' },
      body: JSON.stringify([
        { event_name: 'page_view', page: '/ua-bot', data: { page: '/ua-bot', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } },
        { event_name: 'page_view', page: '/cubot', data: { page: '/cubot', userAgent: 'Mozilla/5.0 (Linux; Android 12; CUBOT P50) Chrome/120.0.0.0' } },
        { event_name: 'page_view', page: '/human', data: { page: '/human', userAgent: 'Mozilla/5.0 Chrome/120.0.0.0' } },
      ]),
    });
    assert.equal(ingest.status, 200);
  });

  const uaBot = await db.collection('events').findOne({ page: '/ua-bot' });
  assert.equal(uaBot.is_crawler, true);
  const cubot = await db.collection('events').findOne({ page: '/cubot' });
  assert.equal(cubot.is_crawler, undefined);
  const human = await db.collection('events').findOne({ page: '/human' });
  assert.equal(human.is_crawler, undefined);
});
