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

async function existingEventIds(col, docs) {
  const keyed = docs.filter((doc) => doc.event_id);
  if (!keyed.length) return new Set();
  const ids = [...new Set(keyed.map((doc) => doc.event_id))];
  const apiKeys = [...new Set(keyed.map((doc) => doc.apiKey).filter(Boolean))];
  const filter = { event_id: { $in: ids } };
  if (apiKeys.length === 1) filter.apiKey = apiKeys[0];
  else if (apiKeys.length > 1) filter.apiKey = { $in: apiKeys };
  const rows = await col.find(filter).toArray();
  return new Set(rows.filter((row) => row.event_id).map((row) => idKey(row)));
}

async function persistEvents(db, docs) {
  const list = Array.isArray(docs) ? docs : [];
  if (!list.length) return { inserted: 0, skipped: 0 };
  const col = db.collection(eventsCollectionName());
  const seen = await existingEventIds(col, list);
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
  try {
    const result = await col.insertMany(fresh, { ordered: false });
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
};
