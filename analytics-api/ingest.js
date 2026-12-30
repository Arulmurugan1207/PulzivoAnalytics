'use strict';

/**
 * Persist a normalized ingest batch.
 *
 * Events that carry event_id are written once per apiKey. A retry of the same
 * id is ignored. Events without an id (cached trackers) are always inserted,
 * so two genuine repeats stay two rows.
 *
 * Duplicate-key errors (once the owner creates the unique index) count as
 * success. Any other write failure is retryable.
 */

const { withCrawlerFlag } = require('./bots');

const STORED_EVENT_ID_PROJECTION = { apiKey: 1, event_id: 1 };

function eventsCollectionName() {
  return process.env.EVENTS_COLLECTION || 'events';
}

function isDuplicateKeyError(err) {
  if (!err) return false;
  if (err.code === 11000) return true;
  const writes = err.writeErrors || err.errorResponse?.writeErrors || [];
  return writes.length > 0 && writes.every((item) => item && (item.code === 11000 || item.err?.code === 11000));
}

function idKey(doc) {
  return `${doc.apiKey || ''}\0${doc.event_id}`;
}

/**
 * Partial unique index events_apiKey_event_id only covers rows whose event_id
 * is a string. The lookup must repeat that condition, and it must name the
 * site. A missing apiKey skips the lookup so it never searches across sites.
 */
function storedEventIdFilter(apiKey, ids) {
  return {
    apiKey,
    event_id: { $in: ids, $type: 'string' },
  };
}

function siteKey(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

async function lookupStoredEventIds(col, docs) {
  const list = Array.isArray(docs) ? docs : [];
  const bySite = new Map();
  for (const doc of list) {
    if (!doc || typeof doc.event_id !== 'string' || !doc.event_id) continue;
    const apiKey = siteKey(doc.apiKey);
    if (!apiKey) continue;
    if (!bySite.has(apiKey)) bySite.set(apiKey, new Set());
    bySite.get(apiKey).add(doc.event_id);
  }
  const seen = new Set();
  if (!bySite.size || !col || typeof col.find !== 'function') return seen;
  for (const [apiKey, idSet] of bySite) {
    const ids = [...idSet];
    const rows = await col.find(storedEventIdFilter(apiKey, ids))
      .project(STORED_EVENT_ID_PROJECTION)
      .toArray();
    for (const row of rows) {
      if (row && typeof row.event_id === 'string' && row.event_id) seen.add(idKey(row));
    }
  }
  return seen;
}

async function persistEvents(db, docs, knownIds) {
  const list = Array.isArray(docs) ? docs : [];
  if (!list.length) return { inserted: 0, skipped: 0 };
  const col = db.collection(eventsCollectionName());
  const seen = knownIds instanceof Set ? knownIds : await lookupStoredEventIds(col, list);
  const fresh = [];
  let skipped = 0;
  const batchIds = new Set();
  for (const doc of list) {
    if (doc.event_id) {
      const key = idKey(doc);
      if (seen.has(key) || batchIds.has(key)) {
        skipped += 1;
        continue;
      }
      batchIds.add(key);
    }
    fresh.push(doc);
  }
  if (!fresh.length) return { inserted: 0, skipped };
  const flagged = fresh.map(withCrawlerFlag);
  try {
    const result = await col.insertMany(flagged, { ordered: false });
    return { inserted: result?.insertedCount ?? fresh.length, skipped };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const inserted = err.result?.nInserted ?? err.insertedCount ?? 0;
      return { inserted, skipped: skipped + (fresh.length - inserted) };
    }
    throw err;
  }
}

module.exports = {
  persistEvents,
  isDuplicateKeyError,
  lookupStoredEventIds,
  storedEventIdFilter,
  STORED_EVENT_ID_PROJECTION,
  idKey,
};
