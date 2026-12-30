'use strict';

/**
 * Normalized Events-page fields stored on each event.
 * Values match the report-time history expressions so filters stay the same
 * after the fields are backfilled.
 */

const { TIMEZONE_COUNTRY, timezoneOf, deviceLabel, eventTime, toMs } = require('./query');

function searchScanLimit() {
  const raw = Number.parseInt(process.env.HISTORY_SEARCH_SCAN, 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 5000;
}

function historyPage(doc) {
  const page = doc && typeof doc.page === 'string' && doc.page.trim() ? doc.page : null;
  const dataPage = doc && doc.data && typeof doc.data.page === 'string' && doc.data.page.trim() ? doc.data.page : null;
  return page || dataPage || '/';
}

function historyCountry(doc) {
  const data = (doc && doc.data) || {};
  const raw = data.country || data.country_name || data.countryName || (data.geo && data.geo.country) || (doc && doc.country);
  if (typeof raw === 'string' && raw.trim() && raw.trim().toLowerCase() !== 'unknown') return raw.trim();
  const tz = timezoneOf(doc);
  return (tz && TIMEZONE_COUNTRY[tz]) || 'Unknown';
}

function historyDevice(doc) {
  return deviceLabel((doc && doc.data) || {});
}

function withHistoryFields(event) {
  if (!event || typeof event !== 'object') return event;
  const device = historyDevice(event);
  return {
    ...event,
    hist_page: historyPage(event),
    hist_country: historyCountry(event),
    hist_device: device,
    hist_device_lc: String(device).toLowerCase(),
    hist_ts: toMs(eventTime(event)) || 0,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitList(value) {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

function historyStoredMatch(query, categories) {
  const countries = splitList(query.countries);
  const devices = splitList(query.devices).map((value) => value.toLowerCase());
  const pages = splitList(query.pages);
  const cats = splitList(query.categories);
  const categoryNames = cats.flatMap((cat) => (categories && categories[cat]) || []);
  const eventType = String(query.eventType || '').trim();
  const clauses = [];
  if (eventType) clauses.push({ event_name: eventType });
  if (categoryNames.length) clauses.push({ event_name: { $in: categoryNames } });
  if (countries.length) clauses.push({ hist_country: { $in: countries } });
  if (devices.length) clauses.push({ hist_device_lc: { $in: devices } });
  if (pages.length) {
    const pageClauses = pages.map((page) => {
      if (!page.includes('[redacted]')) return { hist_page: page };
      const prefix = page.split('[redacted]')[0];
      return { hist_page: { $regex: `^${escapeRegex(prefix)}(?:\\[redacted\\]|[^/?#]+)/?$`, $options: 'i' } };
    });
    clauses.push(pageClauses.length === 1 ? pageClauses[0] : { $or: pageClauses });
  }
  if (!clauses.length) return {};
  if (clauses.length === 1) return clauses[0];
  return { $and: clauses };
}

function historyHaystack(doc) {
  const page = doc.hist_page || historyPage(doc);
  const country = doc.hist_country || historyCountry(doc);
  const uid = doc.user_id || (doc.data && doc.data.user_id) || '';
  const sid = doc.session_id || (doc.data && doc.data.session_id) || '';
  return `${doc.event_name || ''} ${page} ${uid} ${country} ${sid}`.toLowerCase();
}

function docMatchesSearch(doc, search) {
  if (!search) return true;
  return historyHaystack(doc).includes(String(search).toLowerCase());
}

async function newestHistoryDocs(col, match, limit) {
  const missing = await col.findOne(
    match && Object.keys(match).length ? { $and: [match, { hist_ts: { $exists: false } }] } : { hist_ts: { $exists: false } },
    { projection: { _id: 1 } },
  );
  if (!missing) {
    return col.find(match).sort({ hist_ts: -1, _id: -1 }).limit(limit).toArray();
  }
  const typeFilters = [
    { timestamp: { $type: 'date' } },
    { timestamp: { $type: ['int', 'long', 'double', 'decimal'] } },
    { timestamp: { $type: 'string' } },
    { $or: [{ timestamp: { $exists: false } }, { timestamp: null }] },
  ];
  const parts = await Promise.all(typeFilters.map((typeMatch) => {
    const filter = match && Object.keys(match).length ? { $and: [match, typeMatch] } : typeMatch;
    const sort = typeMatch.timestamp && typeMatch.timestamp.$type === 'date'
      ? { timestamp: -1, _id: -1 }
      : typeMatch.timestamp && Array.isArray(typeMatch.timestamp.$type)
        ? { timestamp: -1, _id: -1 }
        : typeMatch.timestamp && typeMatch.timestamp.$type === 'string'
          ? { timestamp: -1, _id: -1 }
          : { createdAt: -1, receivedAt: -1, _id: -1 };
    return col.find(filter).sort(sort).limit(limit).toArray();
  }));
  return sortHistoryDocs(parts.flat()).slice(0, limit);
}

function sortHistoryDocs(docs) {
  return docs.slice().sort((a, b) => {
    const tb = (eventTime(b) || new Date(0)).getTime();
    const ta = (eventTime(a) || new Date(0)).getTime();
    if (tb !== ta) return tb - ta;
    return String(b._id).localeCompare(String(a._id));
  });
}

module.exports = {
  searchScanLimit,
  historyPage,
  historyCountry,
  historyDevice,
  withHistoryFields,
  historyStoredMatch,
  historyHaystack,
  docMatchesSearch,
  sortHistoryDocs,
  newestHistoryDocs,
};
