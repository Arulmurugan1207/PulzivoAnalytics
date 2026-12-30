'use strict';

/**
 * Set is_crawler: true on stored events whose user agent matches isCrawlerUserAgent.
 * Safe to run again: rows already flagged are left alone. Prints counts only.
 *
 *   MONGODB_URI=... MONGODB_DB=analytics node analytics-api/scripts/backfill-is-crawler.js --confirm
 */

const { MongoClient } = require('mongodb');
const { isCrawlerUserAgent, eventUserAgent } = require('../bots');

const BATCH = 500;

function mongoUri() {
  return String(process.env.MONGODB_URI || process.env.MONGO_URI || '').trim();
}

function dbName() {
  return String(process.env.MONGODB_DB || 'analytics').trim() || 'analytics';
}

function eventsCollectionName() {
  return String(process.env.EVENTS_COLLECTION || 'events').trim() || 'events';
}

async function backfillIsCrawler(col, { batchSize = BATCH } = {}) {
  const cursor = col.find(
    { is_crawler: { $ne: true } },
    { projection: { _id: 1, is_crawler: 1, 'data.userAgent': 1, 'data.ua': 1 } },
  );
  let scanned = 0;
  let matched = 0;
  let updated = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const result = await col.updateMany(
      { _id: { $in: batch }, is_crawler: { $ne: true } },
      { $set: { is_crawler: true } },
    );
    updated += result.modifiedCount || 0;
    batch = [];
  };

  for await (const doc of cursor) {
    scanned += 1;
    if (!isCrawlerUserAgent(eventUserAgent(doc))) continue;
    matched += 1;
    batch.push(doc._id);
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return { scanned, matched, updated };
}

async function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--confirm')) {
    console.error('Refusing to run without --confirm');
    process.exitCode = 1;
    return;
  }
  const uri = mongoUri();
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exitCode = 1;
    return;
  }
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const col = client.db(dbName()).collection(eventsCollectionName());
    const counts = await backfillIsCrawler(col);
    console.log(`scanned=${counts.scanned} matched=${counts.matched} updated=${counts.updated}`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('backfill failed');
    process.exitCode = 1;
  });
}

module.exports = { backfillIsCrawler, main };
