'use strict';

/**
 * Dashboard reads are equality on apiKey plus a timestamp range.
 * Ingest (server.js normalizeEvents) stores timestamp, createdAt, and receivedAt
 * as Date. Older rows may still use epoch numbers or ISO strings on timestamp,
 * so the same { apiKey, timestamp } index serves each $or branch of buildDateFilter.
 *
 * createIndex is idempotent and does not rewrite event documents.
 */

/**
 * Unique per-site event id. Partial so older rows without event_id stay valid.
 * Do not create this from process startup. The owner creates it after #106
 * is merged and before the API that writes event_id is deployed:
 *
 *   db.events.createIndex(
 *     { apiKey: 1, event_id: 1 },
 *     {
 *       name: 'events_apiKey_event_id',
 *       unique: true,
 *       partialFilterExpression: { event_id: { $type: 'string' } },
 *     },
 *   )
 *
 * Cost: event_id is a short string (tracker sends 16 hex chars). BSON storage
 * is about 30 bytes per new event. The partial unique index is about 40–60
 * bytes per indexed event. Rows without event_id are not indexed.
 */
const EVENT_ID_INDEX = {
  key: { apiKey: 1, event_id: 1 },
  name: 'events_apiKey_event_id',
  unique: true,
  partialFilterExpression: { event_id: { $type: 'string' } },
};

const EVENT_INDEXES = [
  { key: { apiKey: 1, timestamp: 1 }, name: 'events_apiKey_timestamp' },
  { key: { apiKey: 1, event_name: 1, timestamp: 1 }, name: 'events_apiKey_event_timestamp' },
  { key: { apiKey: 1, hist_page: 1, timestamp: -1 }, name: 'events_apiKey_hist_page_timestamp' },
  { key: { apiKey: 1, hist_country: 1, timestamp: -1 }, name: 'events_apiKey_hist_country_timestamp' },
  { key: { apiKey: 1, hist_device_lc: 1, timestamp: -1 }, name: 'events_apiKey_hist_device_timestamp' },
  { key: { apiKey: 1, event_name: 1, timestamp: -1, _id: -1 }, name: 'events_apiKey_event_timestamp_desc' },
  { key: { apiKey: 1, hist_page: 1, timestamp: -1, _id: -1 }, name: 'events_apiKey_hist_page_timestamp_desc' },
  { key: { apiKey: 1, hist_country: 1, timestamp: -1, _id: -1 }, name: 'events_apiKey_hist_country_timestamp_desc' },
  { key: { apiKey: 1, hist_device_lc: 1, timestamp: -1, _id: -1 }, name: 'events_apiKey_hist_device_timestamp_desc' },
  { key: { apiKey: 1, timestamp: -1, _id: -1 }, name: 'events_apiKey_timestamp_desc' },
  { key: { apiKey: 1, hist_ts: -1, _id: -1 }, name: 'events_apiKey_hist_ts' },
  { key: { apiKey: 1, hist_page: 1, hist_ts: -1, _id: -1 }, name: 'events_apiKey_hist_page_hist_ts' },
  { key: { apiKey: 1, hist_country: 1, hist_ts: -1, _id: -1 }, name: 'events_apiKey_hist_country_hist_ts' },
  { key: { apiKey: 1, hist_device_lc: 1, hist_ts: -1, _id: -1 }, name: 'events_apiKey_hist_device_hist_ts' },
  { key: { apiKey: 1, createdAt: 1 }, name: 'events_apiKey_createdAt' },
  { key: { apiKey: 1, receivedAt: 1 }, name: 'events_apiKey_receivedAt' },
  { key: { apiKey: 1, session_id: 1, timestamp: 1 }, name: 'events_apiKey_session_timestamp' },
  // Last known email per user_id (Event Details "from earlier visits"). Partial: only
  // identified rows are indexed, so it stays small.
  {
    key: { apiKey: 1, user_id: 1, timestamp: -1 },
    name: 'events_apiKey_user_email_ts',
    partialFilterExpression: { user_email: { $type: 'string' } },
  },
];

async function ensureEventIndexes(db) {
  if (!db || typeof db.collection !== 'function') return [];
  const name = process.env.EVENTS_COLLECTION || 'events';
  const col = db.collection(name);
  if (!col || typeof col.createIndex !== 'function') return [];
  const created = [];
  for (const spec of EVENT_INDEXES) {
    try {
      await col.createIndex(spec.key, spec.partialFilterExpression
        ? { name: spec.name, partialFilterExpression: spec.partialFilterExpression }
        : { name: spec.name });
      created.push(spec.name);
    } catch (err) {
      console.error('[analytics-api] index create failed', spec.name, err && err.message ? err.message : err);
    }
  }
  return created;
}

module.exports = { EVENT_INDEXES, EVENT_ID_INDEX, ensureEventIndexes };
