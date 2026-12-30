'use strict';

/**
 * Store hist_page, hist_country, hist_device, and hist_device_lc on existing events.
 * Safe to run again. Prints counts only. Does not print the Mongo URI.
 *
 *   MONGODB_URI=... MONGODB_DB=analytics node analytics-api/scripts/backfill-history-fields.js --confirm
 */

const { MongoClient } = require('mongodb');
const { withHistoryFields } = require('../history-fields');
const { ensureEventIndexes } = require('../indexes');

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

async function backfillHistoryFields(col, { batchSize = BATCH } = {}) {
  const cursor = col.find(
    { $or: [{ hist_page: { $exists: false } }, { hist_ts: { $exists: false } }] },
    { projection: { page: 1, data: 1, country: 1, timezone: 1, timeZone: 1, timestamp: 1, createdAt: 1, receivedAt: 1 } },
  );
  let scanned = 0;
  let updated = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const result = await col.bulkWrite(batch, { ordered: false });
    updated += result.modifiedCount || 0;
    batch = [];
  };

  for await (const doc of cursor) {
    scanned += 1;
    const fields = withHistoryFields(doc);
    batch.push({
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            hist_page: fields.hist_page,
            hist_country: fields.hist_country,
            hist_device: fields.hist_device,
            hist_device_lc: fields.hist_device_lc,
            hist_ts: fields.hist_ts,
          },
        },
      },
    });
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return { scanned, updated };
}

async function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--confirm')) {
    console.error('Refusing to write history fields without --confirm');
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
    const db = client.db(dbName());
    await ensureEventIndexes(db);
    const counts = await backfillHistoryFields(db.collection(eventsCollectionName()));
    console.log(`scanned=${counts.scanned} updated=${counts.updated}`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error('backfill failed');
    process.exitCode = 1;
  });
}

module.exports = { backfillHistoryFields, main };
