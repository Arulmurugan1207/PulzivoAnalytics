'use strict';

/**
 * Normalized Events-page fields stored on each event.
 * Values match the report-time history expressions so filters stay the same
 * after the fields are backfilled.
 */

const { TIMEZONE_COUNTRY, timezoneOf, deviceLabel, eventTime } = require('./query');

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
};
