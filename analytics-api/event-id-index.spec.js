'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { EVENT_ID_INDEX } = require('./indexes');
const { storedEventIdFilter, STORED_EVENT_ID_PROJECTION, lookupStoredEventIds } = require('./ingest');
const { createEventIdIndex } = require('./scripts/create-event-id-index');

const KEY = 'PULZ-INDEX';
const OTHER = 'PULZ-OTHER';
const SCRIPT = path.join(__dirname, 'scripts', 'create-event-id-index.js');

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

function planText(plan) {
  return JSON.stringify(plan || {});
}

test('event id lookup uses events_apiKey_event_id and examines only a handful of documents', async () => {
  const col = db.collection('events');
  await col.deleteMany({});
  const filler = [];
  for (let i = 0; i < 4000; i += 1) {
    filler.push({
      apiKey: i % 2 === 0 ? KEY : OTHER,
      event_name: 'page_view',
      timestamp: new Date(),
      data: { page: `/${i}` },
    });
  }
  filler.push(
    { apiKey: KEY, event_id: 'keep-1', event_name: 'click', timestamp: new Date(), data: { page: '/a' } },
    { apiKey: KEY, event_id: 'keep-2', event_name: 'click', timestamp: new Date(), data: { page: '/b' } },
    { apiKey: OTHER, event_id: 'keep-1', event_name: 'click', timestamp: new Date(), data: { page: '/c' } },
  );
  await col.insertMany(filler);
  await col.createIndex(EVENT_ID_INDEX.key, {
    name: EVENT_ID_INDEX.name,
    unique: EVENT_ID_INDEX.unique,
    partialFilterExpression: EVENT_ID_INDEX.partialFilterExpression,
  });

  const filter = storedEventIdFilter(KEY, ['keep-1', 'keep-2', 'missing']);
  const explained = await col.find(filter).project(STORED_EVENT_ID_PROJECTION).explain('executionStats');
  const winning = explained.queryPlanner && explained.queryPlanner.winningPlan;
  const stats = explained.executionStats || {};
  const blob = planText(winning);
  assert.match(blob, /events_apiKey_event_id/);
  assert.equal(blob.includes('COLLSCAN'), false);
  assert.ok(stats.totalDocsExamined <= 8, `examined ${stats.totalDocsExamined} documents`);
  assert.ok(stats.nReturned <= 3);
  console.log(JSON.stringify({
    index: EVENT_ID_INDEX.name,
    nReturned: stats.nReturned,
    totalDocsExamined: stats.totalDocsExamined,
    totalKeysExamined: stats.totalKeysExamined,
    executionTimeMillis: stats.executionTimeMillis,
  }));

  const seen = await lookupStoredEventIds(col, [
    { apiKey: KEY, event_id: 'keep-1' },
    { apiKey: KEY, event_id: 'keep-2' },
  ]);
  assert.equal(seen.has(`${KEY}\0keep-1`), true);
  assert.equal(seen.has(`${KEY}\0keep-2`), true);
  assert.equal(seen.has(`${OTHER}\0keep-1`), false);
});

test('index script refuses to run without --confirm and does not print the database address', async () => {
  const uri = mongod.getUri();
  const denied = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: 'analytics' },
    encoding: 'utf8',
  });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /--confirm/);
  assert.equal((denied.stdout + denied.stderr).includes(uri), false);
});

test('index script creates the index once and does nothing if it already exists', async () => {
  const col = db.collection('script_events');
  await col.drop().catch(() => {});
  const previous = process.env.EVENTS_COLLECTION;
  process.env.EVENTS_COLLECTION = 'script_events';
  try {
    const first = await createEventIdIndex(db);
    assert.equal(first.created, true);
    const second = await createEventIdIndex(db);
    assert.equal(second.created, false);
    const indexes = await col.indexes();
    const match = indexes.filter((index) => index.name === EVENT_ID_INDEX.name);
    assert.equal(match.length, 1);
    assert.equal(match[0].unique, true);
    assert.deepEqual(match[0].key, { apiKey: 1, event_id: 1 });
    assert.deepEqual(match[0].partialFilterExpression, { event_id: { $type: 'string' } });
  } finally {
    if (previous == null) delete process.env.EVENTS_COLLECTION;
    else process.env.EVENTS_COLLECTION = previous;
  }

  const uri = mongod.getUri();
  await db.collection('events').createIndex(EVENT_ID_INDEX.key, {
    name: EVENT_ID_INDEX.name,
    unique: EVENT_ID_INDEX.unique,
    partialFilterExpression: EVENT_ID_INDEX.partialFilterExpression,
  });
  const run = spawnSync(process.execPath, [SCRIPT, '--confirm'], {
    env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: 'analytics', EVENTS_COLLECTION: 'events' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /already exists/);
  assert.equal((run.stdout + run.stderr).includes(uri), false);
});
