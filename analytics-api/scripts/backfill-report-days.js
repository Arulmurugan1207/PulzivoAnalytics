'use strict';

/**
 * Build closed-day report summaries for all-time dashboard reads.
 * Safe to run again. Prints counts only. Does not print the Mongo URI.
 *
 *   MONGODB_URI=... MONGODB_DB=analytics node analytics-api/scripts/backfill-report-days.js --confirm
 */

const { MongoClient } = require('mongodb');
const { backfillReportDays, ensureRollupIndexes } = require('../report-rollups');
const { ensureEventIndexes } = require('../indexes');
const { ensureSnapshotIndexes, refreshSnapshots } = require('../report-snapshots');
const { createApp } = require('../server');
const { invokeReport } = require('../report-invoke');
const crypto = require('crypto');

function mongoUri() {
  return String(process.env.MONGODB_URI || process.env.MONGO_URI || '').trim();
}

function dbName() {
  return String(process.env.MONGODB_DB || 'analytics').trim() || 'analytics';
}

async function main() {
  if (!process.argv.includes('--confirm')) {
    console.error('Refusing to write report rollups without --confirm');
    process.exit(1);
  }
  const uri = mongoUri();
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db(dbName());
    await ensureEventIndexes(db);
    await ensureRollupIndexes(db);
    await ensureSnapshotIndexes(db);
    const started = Date.now();
    const result = await backfillReportDays(db);
    const snapshotToken = crypto.randomBytes(16).toString('hex');
    const app = createApp({ db, reportCacheTtlMs: 0, snapshotToken });
    const warmed = await refreshSnapshots(db, {
      force: true,
      owner: `backfill-${process.pid}`,
      compute: async ({ apiKey, path, query }) => {
        const result = await invokeReport(app, {
          path,
          query: { ...(query || {}), apiKey },
          headers: { 'X-Internal-Snapshot': snapshotToken, 'X-Snapshot-Refresh': '1' },
        });
        if (result.status !== 200) throw new Error(`snapshot compute failed status=${result.status}`);
      },
    });
    console.log(`sites=${result.sites} built=${result.built} days=${result.days} snapshots=${warmed.refreshed} ms=${Date.now() - started}`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : 'backfill failed');
    process.exit(1);
  });
}

module.exports = { main };
