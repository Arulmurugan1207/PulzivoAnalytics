'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('./server');
const { seedOwner, signLogin, expiredLogin } = require('./test-auth');

const OWNER_KEY = 'PULZ-AUTH-OWNER';
const CUSTOMER_KEY = 'PULZ-AUTH-CUSTOMER';
const OTHER_KEY = 'PULZ-AUTH-OTHER';
const STRING_KEY = 'PULZ-AUTH-STRING';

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

function rawPaths(apiKey) {
  return [
    `/analytics/event-history?apiKey=${apiKey}`,
    `/analytics/session-events?apiKey=${apiKey}&sessionId=sess-1`,
    `/analytics/users/u1/events?apiKey=${apiKey}`,
    `/analytics/funnel-events/page_view?apiKey=${apiKey}`,
    `/analytics/realtime-events?apiKey=${apiKey}`,
  ];
}

async function readStatus(url, headers) {
  const res = await fetch(url, { headers });
  if (res.body) {
    try { await res.body.cancel(); } catch { /* realtime stream */ }
  }
  return { status: res.status, body: res.headers.get('content-type') || '' };
}

async function jsonBody(url, headers) {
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
    for (const path of rawPaths(CUSTOMER_KEY)) {
      const owner = await readStatus(`${url}${path}`, ownerAuth);
      assert.equal(owner.status, 200, `owner ${path}`);

      const own = await readStatus(`${url}${path}`, customerAuth);
      assert.equal(own.status, 200, `customer ${path}`);

      const stringOwn = await readStatus(`${url}${path.replace(CUSTOMER_KEY, STRING_KEY)}`, stringAuth);
      assert.equal(stringOwn.status, 200, `string key ${path}`);

      const foreign = await jsonBody(`${url}${path}`, otherAuth);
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

    const missing = await jsonBody(path);
    assert.equal(missing.status, 401);
    assert.equal(missing.body.message, 'Authentication required');

    const bad = await jsonBody(path, { Authorization: 'Bearer not-a-token' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.message, 'Authentication failed: invalid token');

    const expired = await jsonBody(path, {
      Authorization: `Bearer ${expiredLogin(String(customerId))}`,
    });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.message, 'Authentication failed: invalid token');

    const unknownId = new ObjectId();
    const unknown = await jsonBody(path, {
      Authorization: `Bearer ${signLogin({ userId: String(unknownId) })}`,
    });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.message, 'Authentication failed: account not found');
    assert.equal(JSON.stringify(unknown.body).includes(String(unknownId)), false);
    assert.equal(JSON.stringify(unknown.body).includes('deleted@example.test'), false);

    const deleted = await jsonBody(path, {
      Authorization: `Bearer ${signLogin({ userId: String(deletedId) })}`,
    });
    assert.equal(deleted.status, 401);
    assert.equal(JSON.stringify(deleted.body).includes('deleted@example.test'), false);
    assert.equal(JSON.stringify(deleted.body).includes(String(deletedId)), false);
  });
});
