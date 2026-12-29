#!/usr/bin/env node
'use strict';

/**
 * Creates the partial unique event_id index. Does nothing if it already exists.
 *
 * Reads the database address from MONGODB_URI, MONGO_URI, or MONGO_URL.
 * Never prints that address. Requires --confirm. Does not run at API startup.
 *
 *   MONGODB_URI=... MONGODB_DB=analytics node scripts/create-event-id-index.js --confirm
 */

const { MongoClient } = require('mongodb');
const { EVENT_ID_INDEX } = require('../indexes');

function mongoUri() {
  return process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL || '';
}

function redact(text, uri) {
  const raw = text == null ? '' : String(text);
  if (!uri) return raw;
  return raw.split(uri).join('[redacted]');
}

async function createEventIdIndex(db) {
  const name = process.env.EVENTS_COLLECTION || 'events';
  const col = db.collection(name);
  let existing = [];
  try {
    existing = await col.indexes();
  } catch (err) {
    if (!err || err.code !== 26) throw err;
  }
  if (existing.some((index) => index && index.name === EVENT_ID_INDEX.name)) {
    return { created: false, name: EVENT_ID_INDEX.name };
  }
  await col.createIndex(EVENT_ID_INDEX.key, {
    name: EVENT_ID_INDEX.name,
    unique: EVENT_ID_INDEX.unique,
    partialFilterExpression: EVENT_ID_INDEX.partialFilterExpression,
  });
  return { created: true, name: EVENT_ID_INDEX.name };
}

async function main() {
  if (!process.argv.includes('--confirm')) {
    console.error('Refusing to create the index without --confirm.');
    process.exit(1);
  }
  const uri = mongoUri();
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || process.env.MONGO_DB || 'analytics');
    const result = await createEventIdIndex(db);
    if (result.created) console.log(`Created ${result.name}.`);
    else console.log(`${result.name} already exists.`);
  } catch (err) {
    console.error(redact(err && err.message ? err.message : err, uri));
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => {});
  }
}

if (require.main === module) {
  main();
}

module.exports = { createEventIdIndex, mongoUri, redact };
