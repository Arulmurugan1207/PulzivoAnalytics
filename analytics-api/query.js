'use strict';

/**
 * Shared query helpers for ingest + dashboard metrics.
 * Date filters must match Cloud Run ingest timestamps, which historically
 * were stored as epoch numbers, Date objects, or ISO strings.
 */

const PAGE_VIEW_EVENTS = ['page_view', 'page_views'];
const CLICK_EVENTS = ['click', 'auto_click'];
const CONVERSION_EVENTS = ['form_submit', 'signup_completed', 'signup_complete', 'goal', 'revenue'];
const SYSTEM_EVENTS = new Set([
  'page_view',
  'page_views',
  'click',
  'auto_click',
  'scroll',
  'page_exit',
  'visibility',
  'performance',
  'error',
  'javascript_error',
  'interaction',
  'navigation',
  'route_change',
  'promo_impression',
  'promo_click',
  'form_focus',
  'form_submit',
  'form_abandon',
  'form_blur',
  'form_error',
  'rage_click',
  'dead_click',
  'web_vital_lcp',
  'web_vital_fid',
  'web_vital_cls',
  'web_vital_inp',
  'web_vital_fcp',
  'web_vital_ttfb',
  'page_hidden',
  'page_load_complete',
  'unique_visitor_session',
  'unique_visitor_daily',
  'form_start',
  'form_field_interaction',
  'promise_rejection',
  'impression',
  'impression_click',
  'outbound_click',
  'file_download',
  'not_found',
  'site_search',
  'resource_timing',
  'session_start',
  'hover',
  'input',
  'tooltip_view',
  'article_share',
  'script_copied',
]);

const EVENT_CATEGORIES = {
  user_actions: ['click', 'auto_click', 'scroll', 'hover', 'input'],
  navigation: ['page_view', 'page_views', 'route_change', 'navigation'],
  forms: ['form_submit', 'form_abandon', 'form_focus', 'form_blur', 'form_error', 'form_start', 'form_field_interaction'],
  errors: ['error', 'rage_click', 'dead_click', 'javascript_error', 'promise_rejection', 'not_found'],
  performance: ['web_vital_lcp', 'web_vital_fid', 'web_vital_cls', 'web_vital_inp', 'web_vital_fcp', 'web_vital_ttfb', 'resource_timing', 'performance'],
};

const { TZ_ISO, countryForTimezone, countryNameForIso, isoForCountry, flagForIso } = require('./geo');

/** IANA timezone -> country display name for every tzdb zone (used by Mongo aggregation). */
const TIMEZONE_COUNTRY = Object.fromEntries(
  Object.keys(TZ_ISO).map((tz) => [tz, countryForTimezone(tz)]).filter(([, name]) => name),
);

function toDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && value.trim() !== '') {
      return toDate(asNum);
    }
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function toMs(value) {
  const d = toDate(value);
  return d ? d.getTime() : null;
}

function parseDateRange(req) {
  const { startDate, endDate } = (req && req.query) || {};
  const start = startDate ? toDate(startDate) : null;
  const end = endDate ? toDate(endDate) : null;
  if (!start && !end) return null;
  return { start, end };
}

/**
 * Match timestamp whether it was stored as Date, epoch ms/seconds, or ISO string.
 * Also accepts createdAt / receivedAt for docs missing timestamp.
 */
function buildDateFilter(req) {
  const range = parseDateRange(req);
  if (!range) return {};
  const clauses = [];
  const addRange = (field, gte, lte) => {
    const bound = {};
    if (gte != null) bound.$gte = gte;
    if (lte != null) bound.$lte = lte;
    if (Object.keys(bound).length) clauses.push({ [field]: bound });
  };

  if (range.start || range.end) {
    addRange('timestamp', range.start || undefined, range.end || undefined);
    addRange('createdAt', range.start || undefined, range.end || undefined);
    addRange('receivedAt', range.start || undefined, range.end || undefined);
    if (range.start || range.end) {
      const startMs = range.start ? range.start.getTime() : undefined;
      const endMs = range.end ? range.end.getTime() : undefined;
      addRange('timestamp', startMs, endMs);
      if (startMs != null || endMs != null) {
        const startSec = startMs != null ? startMs / 1000 : undefined;
        const endSec = endMs != null ? endMs / 1000 : undefined;
        addRange('timestamp', startSec, endSec);
      }
      addRange(
        'timestamp',
        range.start ? range.start.toISOString() : undefined,
        range.end ? range.end.toISOString() : undefined,
      );
    }
  }
  return clauses.length ? { $or: clauses } : {};
}

function composeMatch(apiKey, req, extra = {}) {
  const parts = [];
  if (apiKey) parts.push({ apiKey });
  const date = buildDateFilter(req);
  if (Object.keys(date).length) parts.push(date);
  if (extra && Object.keys(extra).length) parts.push(extra);
  if (parts.length === 0) return {};
  if (parts.length === 1) return parts[0];
  return { $and: parts };
}

function requireApiKey(req, res) {
  const apiKey = String(
    (req.query && (req.query.apiKey || req.query.apikey)) ||
    req.headers['x-api-key'] ||
    '',
  ).trim();
  if (!apiKey || apiKey === 'unknown') {
    res.status(400).json({ error: 'apiKey query param required' });
    return null;
  }
  return apiKey;
}

function eventTime(doc) {
  return toDate(doc?.timestamp) || toDate(doc?.createdAt) || toDate(doc?.receivedAt);
}

function eventPage(doc) {
  const { maskAddress } = require('./mask-secrets');
  const page = doc?.page || doc?.data?.page || '/';
  if (typeof page !== 'string' || !page.trim()) return '/';
  return maskAddress(page);
}

function timezoneOf(doc) {
  const data = doc?.data || {};
  return data.timezone || data.timeZone || doc?.timezone || doc?.timeZone || null;
}

/**
 * Country display name. Uses the explicit country when present (ISO codes are
 * normalised to names), else falls back to the IANA timezone via tzdb mapping.
 */
function countryOf(doc) {
  const data = doc?.data || {};
  const raw = data.country || data.country_name || data.countryName || data.geo?.country || doc?.country;
  if (raw && String(raw).trim() && String(raw).trim().toLowerCase() !== 'unknown') {
    const s = String(raw).trim();
    if (/^[A-Za-z]{2}$/.test(s)) return countryNameForIso(s) || s;
    return s;
  }
  return countryForTimezone(timezoneOf(doc)) || 'Unknown';
}

/**
 * Ingest-time enrichment: when an event has no country but a mappable timezone,
 * store the derived country (data.country + data.countryCode, countrySource='timezone').
 * Returns a new object; never overwrites an explicit country.
 */
function withDerivedCountry(event) {
  if (!event || typeof event !== 'object') return event;
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  const raw = data.country || data.country_name || data.countryName || data.geo?.country || event.country;
  if (raw && String(raw).trim() && String(raw).trim().toLowerCase() !== 'unknown') return event;
  const country = countryForTimezone(timezoneOf(event));
  if (!country) return event;
  return { ...event, data: { ...data, country, countryCode: isoForCountry(country), countrySource: 'timezone' } };
}

function countryFlag(country) {
  if (!country || country === 'Unknown') return '🌐';
  return flagForIso(isoForCountry(country));
}

function deviceLabel(data = {}) {
  const raw = data.device || data.device_type || data.deviceType;
  if (raw) {
    const s = String(raw).toLowerCase();
    if (s.includes('tablet')) return 'Tablet';
    if (s.includes('mobile') || s.includes('phone')) return 'Mobile';
    if (s.includes('desktop') || s.includes('laptop')) return 'Desktop';
  }
  if (data.mobile === true) return 'Mobile';
  const ua = String(data.userAgent || data.ua || '');
  if (/ipad|tablet|kindle/i.test(ua)) return 'Tablet';
  if (/mobile|android|iphone|ipod|webos|blackberry/i.test(ua)) return 'Mobile';
  if (ua || data.platform) return 'Desktop';
  return 'Unknown';
}

function browserName(data = {}) {
  const brands = String(data.brands || '');
  const ua = String(data.userAgent || data.ua || brands);
  if (/edg/i.test(ua)) return 'Edge';
  if (/opr|opera/i.test(ua)) return 'Opera';
  if (/chrome|crios|chromium/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua) && !/chrome|crios|chromium/i.test(ua)) return 'Safari';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (ua) return 'Other';
  return 'Unknown';
}

function osName(data = {}) {
  const platform = String(data.platform || '');
  const ua = String(data.userAgent || data.ua || platform);
  if (/android/i.test(ua)) return 'Android';
  if (/iphone|ipad|ipod|ios/i.test(ua)) return 'iOS';
  if (/mac os|macintosh|macintel/i.test(ua) || /mac/i.test(platform)) return 'macOS';
  if (/windows/i.test(ua) || /win/i.test(platform)) return 'Windows';
  if (/linux/i.test(ua)) return 'Linux';
  if (platform) return platform;
  return 'Unknown';
}

function percent(part, total, digits = 2) {
  if (!total) return 0;
  const value = (part / total) * 100;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function trendPct(current, previous) {
  if (current == null || previous == null || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function vitalRating(name, value) {
  if (value == null || Number.isNaN(value)) return 'no-data';
  if (name === 'LCP') {
    if (value <= 2500) return 'good';
    if (value <= 4000) return 'needs-improvement';
    return 'poor';
  }
  if (name === 'INP') {
    if (value <= 200) return 'good';
    if (value <= 500) return 'needs-improvement';
    return 'poor';
  }
  if (name === 'FCP') {
    if (value <= 1800) return 'good';
    if (value <= 3000) return 'needs-improvement';
    return 'poor';
  }
  if (name === 'TTFB') {
    if (value <= 800) return 'good';
    if (value <= 1800) return 'needs-improvement';
    return 'poor';
  }
  if (name === 'FID') {
    if (value <= 100) return 'good';
    if (value <= 300) return 'needs-improvement';
    return 'poor';
  }
  if (name === 'CLS') {
    if (value <= 0.1) return 'good';
    if (value <= 0.25) return 'needs-improvement';
    return 'poor';
  }
  return 'no-data';
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function avg(nums) {
  const list = nums.filter((n) => typeof n === 'number' && Number.isFinite(n));
  if (!list.length) return null;
  return list.reduce((a, b) => a + b, 0) / list.length;
}

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];

function cleanUtmValue(value) {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text || text === 'null' || text === 'undefined') return '';
  return text;
}

function pickUtmFields(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  for (const key of UTM_KEYS) {
    const value = cleanUtmValue(obj[key]);
    if (value) out[key] = value;
  }
  return out;
}

function utmFromUrlString(value) {
  if (typeof value !== 'string' || !value.includes('utm_')) return {};
  let query = '';
  const q = value.indexOf('?');
  if (q !== -1) {
    query = value.slice(q + 1);
    const hash = query.indexOf('#');
    if (hash !== -1) query = query.slice(0, hash);
  } else {
    try {
      query = new URL(value).search.replace(/^\?/, '');
    } catch {
      return {};
    }
  }
  if (!query) return {};
  let params;
  try {
    params = new URLSearchParams(query);
  } catch {
    return {};
  }
  const out = {};
  for (const key of UTM_KEYS) {
    const parsed = cleanUtmValue(params.get(key));
    if (parsed) out[key] = parsed;
  }
  return out;
}

function utmUrlCandidates(data, doc) {
  const attr = data.attribution && typeof data.attribution === 'object' && !Array.isArray(data.attribution)
    ? data.attribution
    : {};
  const utmAttr = data.utm_attribution && typeof data.utm_attribution === 'object' && !Array.isArray(data.utm_attribution)
    ? data.utm_attribution
    : {};
  return [
    data.page,
    data.url,
    data.href,
    data.location,
    data.route,
    data.previousUrl,
    data.previous_url,
    data.document_url,
    data.documentUrl,
    data.landing_page,
    attr.landing_page,
    utmAttr.landing_page,
    doc && doc.page,
    doc && doc.url,
    doc && doc.href,
  ];
}

/**
 * UTMs for one event.
 * Precedence: attribution / utm_attribution, then page/url query, then top-level utm_*.
 * A set field wins; missing fields are filled from the next source.
 */
function extractUtm(data = {}, doc = {}) {
  const payload = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const attr = payload.attribution && typeof payload.attribution === 'object' && !Array.isArray(payload.attribution)
    ? payload.attribution
    : {};
  const utmAttr = payload.utm_attribution && typeof payload.utm_attribution === 'object' && !Array.isArray(payload.utm_attribution)
    ? payload.utm_attribution
    : {};
  const custom = payload.custom_parameters && typeof payload.custom_parameters === 'object' && !Array.isArray(payload.custom_parameters)
    ? payload.custom_parameters
    : {};
  const customAlt = payload.custom && typeof payload.custom === 'object' && !Array.isArray(payload.custom)
    ? payload.custom
    : {};
  const fromUrl = {};
  for (const candidate of utmUrlCandidates(payload, doc)) {
    const parsed = utmFromUrlString(candidate);
    for (const key of UTM_KEYS) {
      if (!fromUrl[key] && parsed[key]) fromUrl[key] = parsed[key];
    }
  }
  const layers = [
    pickUtmFields(attr),
    pickUtmFields(utmAttr),
    fromUrl,
    pickUtmFields(payload),
    pickUtmFields(custom),
    pickUtmFields(customAlt),
    pickUtmFields(doc),
  ];
  const out = {};
  for (const layer of layers) {
    for (const key of UTM_KEYS) {
      if (!out[key] && layer[key]) out[key] = layer[key];
    }
  }
  return out;
}

function attributionHasSignal(attr) {
  if (!attr || typeof attr !== 'object' || Array.isArray(attr)) return false;
  if (UTM_KEYS.some((key) => cleanUtmValue(attr[key]))) return true;
  return Boolean(cleanUtmValue(attr.referrer) || cleanUtmValue(attr.referrer_domain));
}

/** Copy extracted UTMs onto data.attribution without overwriting fields already set. */
const INGEST_URL_FIELDS = [
  'page',
  'route',
  'location',
  'previousUrl',
  'previous_url',
  'document_url',
  'documentUrl',
  'url',
  'href',
  'referrer',
  'referrer_url',
  'landing_page',
];

const SITE_SEARCH_PARAMS = ['q', 's', 'query', 'search'];

/**
 * Drop query strings and fragments from a stored URL or path.
 * Hash-router paths (#/route or #!/route) stay, without their own query.
 */
function stripQueryFromUrl(value) {
  if (typeof value !== 'string' || !value) return value;
  const hashRoute = (hash) => {
    if (!hash || !/^#!?\//.test(hash)) return '';
    return hash.split('?')[0];
  };
  try {
    if (/^https?:\/\//i.test(value)) {
      const parsed = new URL(value);
      const youtube = youtubeWatchUrl(parsed);
      if (youtube) return youtube;
      return parsed.origin + parsed.pathname + hashRoute(parsed.hash);
    }
  } catch {
    // Fall through to path handling.
  }
  const hashIdx = value.indexOf('#');
  const before = hashIdx >= 0 ? value.slice(0, hashIdx) : value;
  const hash = hashIdx >= 0 ? value.slice(hashIdx) : '';
  return before.split('?')[0] + hashRoute(hash);
}

const YOUTUBE_WATCH_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/** YouTube watch links keep only v=. Other hosts, including look-alikes, lose the query. */
function youtubeWatchUrl(parsed) {
  if (!parsed || !YOUTUBE_WATCH_HOSTS.has(String(parsed.hostname || '').toLowerCase())) return null;
  if (parsed.pathname !== '/watch') return null;
  const id = parsed.searchParams.get('v');
  if (!id) return parsed.origin + '/watch';
  return `${parsed.origin}/watch?v=${encodeURIComponent(id)}`;
}

function queryFromUrl(value) {
  if (typeof value !== 'string' || !value.includes('?')) return '';
  const q = value.indexOf('?');
  let query = value.slice(q + 1);
  const hash = query.indexOf('#');
  if (hash !== -1) query = query.slice(0, hash);
  return query;
}

function siteSearchFromUrl(value) {
  const query = queryFromUrl(value);
  if (!query) return null;
  let params;
  try {
    params = new URLSearchParams(query);
  } catch {
    return null;
  }
  for (const key of SITE_SEARCH_PARAMS) {
    const term = params.get(key);
    if (term && String(term).trim()) {
      return { term: String(term).trim().slice(0, 100), search_param: key };
    }
  }
  return null;
}

function stripFields(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  for (const key of INGEST_URL_FIELDS) {
    if (typeof obj[key] === 'string') obj[key] = stripQueryFromUrl(obj[key]);
  }
  return obj;
}

/**
 * After campaign fields are copied onto data.attribution, drop query strings
 * from page, route, location, previous URL, document URL, referrer, and related
 * URL fields. utm_* values stay on the event. Site-search terms stay on
 * site_search events.
 */
function sanitizeIngestUrls(event) {
  if (!event || typeof event !== 'object') return event;
  const data = event.data && typeof event.data === 'object' && !Array.isArray(event.data)
    ? event.data
    : {};
  if (event.event_name === 'site_search' && !String(data.term || '').trim()) {
    const found = siteSearchFromUrl(data.page) || siteSearchFromUrl(event.page)
      || siteSearchFromUrl(data.url) || siteSearchFromUrl(data.href);
    if (found) {
      data.term = found.term;
      if (!data.search_param) data.search_param = found.search_param;
      if (!data.label) data.label = found.term;
    }
  }
  stripFields(data);
  if (data.attribution && typeof data.attribution === 'object' && !Array.isArray(data.attribution)) {
    stripFields(data.attribution);
  }
  if (typeof event.page === 'string') event.page = stripQueryFromUrl(event.page);
  event.data = data;
  return event;
}

function readEventId(event) {
  if (!event || typeof event !== 'object') return null;
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  const raw = event.event_id || event.eventId || data.event_id || data.eventId;
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  if (!id || id.length > 64) return null;
  return id;
}

function mergeUtmAttribution(data = {}, doc = {}) {
  const base = data && typeof data === 'object' && !Array.isArray(data) ? { ...data } : {};
  const utm = extractUtm(base, doc);
  if (!Object.keys(utm).length) return base;
  const current = base.attribution && typeof base.attribution === 'object' && !Array.isArray(base.attribution)
    ? base.attribution
    : null;
  const attr = current ? { ...current } : {};
  let changed = !current;
  for (const key of UTM_KEYS) {
    if (!cleanUtmValue(attr[key]) && utm[key]) {
      attr[key] = utm[key];
      changed = true;
    }
  }
  if (changed) base.attribution = attr;
  return base;
}

const { knownSourceName, canonicalSourceName, normalizeHost } = require('./sources');

const SEARCH_NAMES = new Set(['Google', 'Bing', 'DuckDuckGo', 'Yahoo', 'Baidu', 'Brave Search']);
const SOCIAL_NAMES = new Set(['YouTube', 'Instagram', 'Facebook', 'X', 'WhatsApp', 'LinkedIn', 'Reddit', 'TikTok', 'Pinterest', 'Snapchat', 'Telegram', 'Threads']);
const AI_NAMES = new Set(['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Copilot']);
const SOCIAL_DOMAINS = [
  'facebook.com', 'fb.com', 'fb.me',
  'twitter.com', 'x.com', 't.co',
  'instagram.com', 'linkedin.com', 'lnkd.in',
  'reddit.com', 'redd.it',
  'tiktok.com', 'youtube.com', 'youtu.be',
  'whatsapp.com', 'wa.me',
  'telegram.org', 't.me',
  'snapchat.com', 'pinterest.com', 'pin.it',
  'threads.net',
];
const AI_DOMAINS = [
  'chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai',
  'gemini.google.com', 'copilot.microsoft.com',
];
const SOCIAL_TOKENS = new Set([
  'facebook', 'fb', 'instagram', 'ig', 'twitter', 'x', 'linkedin', 'reddit',
  'tiktok', 'youtube', 'yt', 'whatsapp', 'wa', 'telegram', 'snapchat', 'pinterest', 'threads',
]);
const AI_TOKENS = new Set(['chatgpt', 'openai', 'perplexity', 'claude', 'gemini', 'copilot']);

function hostOrSubdomain(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

function matchesDomainList(value, domains, tokens) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return false;
  if (tokens.has(raw)) return true;
  const host = normalizeHost(raw);
  if (!host) return false;
  if (tokens.has(host)) return true;
  return domains.some((domain) => hostOrSubdomain(host, domain));
}

function isAiAssistantSource(value) {
  const known = knownSourceName(value);
  if (AI_NAMES.has(known)) return true;
  return matchesDomainList(value, AI_DOMAINS, AI_TOKENS);
}

function isSocialSource(value) {
  const known = knownSourceName(value);
  if (SOCIAL_NAMES.has(known)) return true;
  return matchesDomainList(value, SOCIAL_DOMAINS, SOCIAL_TOKENS);
}

function classifySource(data = {}, doc = {}) {
  const payload = data && typeof data === 'object' ? data : {};
  const attr = payload.attribution && typeof payload.attribution === 'object' ? payload.attribution : {};
  const utm = extractUtm(payload, doc);
  const utmSource = utm.utm_source;
  const utmMedium = String(utm.utm_medium || '').toLowerCase();
  if (utmMedium === 'cpc' || utmMedium === 'ppc' || utmMedium === 'paid') return 'Paid Search';
  if (utmMedium === 'email') return 'Email';
  if (utmMedium === 'social') return 'Social Media';
  if (utmSource) {
    const s = String(utmSource).toLowerCase();
    const known = knownSourceName(s);
    if (isAiAssistantSource(s)) return 'AI Assistant';
    if (SEARCH_NAMES.has(known) || /google|bing|duckduckgo|yahoo|baidu/.test(s)) {
      return utmMedium === 'cpc' ? 'Paid Search' : 'Organic Search';
    }
    if (isSocialSource(s)) return 'Social Media';
    return 'Referral';
  }
  const ref = attr.referrer_domain || hostnameOf(attr.referrer || payload.referrer);
  if (!ref) return 'Direct';
  if (isAiAssistantSource(ref)) return 'AI Assistant';
  if (/google|bing|duckduckgo|yahoo|baidu/.test(ref)) return 'Organic Search';
  if (isSocialSource(ref)) return 'Social Media';
  return 'Referral';
}

const FUNNEL_EVENT_ALIASES = {
  signup_completed: ['signup_completed', 'signup_complete'],
  signup_complete: ['signup_completed', 'signup_complete'],
  signup_started: ['signup_started', 'signup_start'],
  signup_start: ['signup_started', 'signup_start'],
};

function funnelEventNames(stepEvent) {
  const name = String(stepEvent || '').trim();
  if (isPageView(name)) return [...PAGE_VIEW_EVENTS];
  return FUNNEL_EVENT_ALIASES[name] ? [...FUNNEL_EVENT_ALIASES[name]] : [name];
}

function namedReferrer(value) {
  return knownSourceName(value);
}

/** The actual place a visit came from, plus the bucket that place belongs to. */
function referrerIdentity(data = {}, doc = {}) {
  const payload = data && typeof data === 'object' ? data : {};
  const attr = payload.attribution && typeof payload.attribution === 'object' ? payload.attribution : {};
  const channel = classifySource(payload, doc);
  const host = normalizeHost(attr.referrer_domain || hostnameOf(attr.referrer || payload.referrer) || '');
  const utm = String(extractUtm(payload, doc).utm_source || '').trim();
  if (channel === 'Direct' && !host && !utm) {
    return { name: 'Direct', channel: 'Direct', host: '' };
  }
  const name = namedReferrer(host) || namedReferrer(utm) || host || canonicalSourceName(utm) || channel;
  return { name, channel, host };
}

function hostnameOf(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return String(url).replace(/^www\./, '').toLowerCase();
  }
}

function formatHistoryEvent(doc) {
  const { maskEvent, maskAddress } = require('./mask-secrets');
  const masked = maskEvent(doc);
  const data = masked.data && typeof masked.data === 'object' ? masked.data : {};
  const ts = eventTime(masked);
  return {
    id: masked._id != null ? String(masked._id) : `${masked.apiKey || ''}-${ts ? ts.getTime() : ''}-${masked.event_name || ''}`,
    event_name: masked.event_name || 'unknown',
    user_id: masked.user_id || data.user_id || null,
    user_email: masked.user_email || data.user_email || null,
    session_id: masked.session_id || data.session_id || null,
    timestamp: ts ? ts.toISOString() : null,
    page: eventPage(masked),
    country: countryOf(masked),
    countryCode: isoForCountry(countryOf(masked)),
    flag: countryFlag(countryOf(masked)),
    timezone: timezoneOf(masked),
    device: deviceLabel(data),
    data,
  };
}

function sessionIdOf(doc) {
  return doc?.session_id || doc?.data?.session_id || null;
}

function userIdOf(doc) {
  return doc?.user_id || doc?.data?.user_id || null;
}

function isPageView(name) {
  return PAGE_VIEW_EVENTS.includes(name);
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function previousRange(req) {
  const range = parseDateRange(req);
  if (!range || !range.start || !range.end) return null;
  const duration = range.end.getTime() - range.start.getTime();
  return {
    start: new Date(range.start.getTime() - duration - 1),
    end: new Date(range.start.getTime() - 1),
  };
}

function reqWithRange(start, end) {
  return {
    query: {
      startDate: start.toISOString(),
      endDate: end.toISOString(),
    },
  };
}

module.exports = {
  PAGE_VIEW_EVENTS,
  CLICK_EVENTS,
  CONVERSION_EVENTS,
  SYSTEM_EVENTS,
  EVENT_CATEGORIES,
  TIMEZONE_COUNTRY,
  toDate,
  toMs,
  parseDateRange,
  buildDateFilter,
  composeMatch,
  requireApiKey,
  eventTime,
  eventPage,
  countryOf,
  countryFlag,
  isoForCountry,
  timezoneOf,
  withDerivedCountry,
  deviceLabel,
  browserName,
  osName,
  percent,
  trendPct,
  vitalRating,
  percentile,
  avg,
  UTM_KEYS,
  extractUtm,
  attributionHasSignal,
  mergeUtmAttribution,
  stripQueryFromUrl,
  sanitizeIngestUrls,
  readEventId,
  classifySource,
  funnelEventNames,
  referrerIdentity,
  hostnameOf,
  formatHistoryEvent,
  sessionIdOf,
  userIdOf,
  isPageView,
  clampInt,
  previousRange,
  reqWithRange,
};
