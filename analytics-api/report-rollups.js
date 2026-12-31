'use strict';

/**
 * Daily per-site summaries for all-time dashboard reads.
 *
 * Closed UTC days are stored in report_days. Today stays on a raw query.
 * Event time follows the raw path: timestamp, then createdAt, then receivedAt,
 * accepting a Date, epoch milliseconds, epoch seconds, a numeric string, or an
 * ISO string. A date-range request is not served from these rollups: the live
 * date filter matches timestamp, createdAt, or receivedAt, and a day bucket
 * cannot reproduce that union without changing the numbers.
 *
 * Unique visitors, conversions, engagement views, and sessions are merged by
 * id. They are not summed across days.
 */

const {
  aggregate,
  normalizedFields,
  derivedFields,
  clickElementExpr,
  firstPresentString,
  countryExpr,
  deviceExpr,
  pageExpr,
  eventTimeExpr,
  titleStampExpr,
  viewKeyExpr,
  sourceInputsDoc,
  instantExpr,
} = require('./aggregate');
const { PAGE_VIEW_EVENTS, buildDateFilter } = require('./query');
const { SYSTEM_EVENTS, CLICK_EVENTS } = require('./query');

const ROLLUP_VERSION = 4;
const ROLLUP_COLLECTION = process.env.REPORT_DAYS_COLLECTION || 'report_days';

function realMongo(db) {
  const col = db && typeof db.collection === 'function' ? db.collection('events') : null;
  return Boolean(col && col.dbName);
}

function rollupsEnabled(db) {
  if (String(process.env.REPORT_ROLLUPS || '1') === '0') return false;
  return realMongo(db);
}

function utcDay(value = new Date()) {
  return new Date(value).toISOString().slice(0, 10);
}

function startOfUtcDay(day) {
  return new Date(`${day}T00:00:00.000Z`);
}

function legacyScopeKey(exclusion) {
  if (!exclusion || !Object.keys(exclusion).length) return 'none';
  return JSON.stringify(exclusion);
}

function scopeKey(exclusion) {
  // Prefix the version so the previous revision, which keys only by apiKey+scope+day,
  // keeps writing its own documents and cannot overwrite this version.
  return `v${ROLLUP_VERSION}:${legacyScopeKey(exclusion)}`;
}

function allTimeRequest(req) {
  const query = (req && req.query) || {};
  return !query.startDate && !query.endDate;
}

function rollupCol(db) {
  return db.collection(ROLLUP_COLLECTION);
}

async function ensureRollupIndexes(db) {
  if (!rollupsEnabled(db)) return;
  await rollupCol(db).createIndex(
    { apiKey: 1, scope: 1, day: 1 },
    { unique: true, name: 'report_days_site_scope_day' },
  );
  await rollupCol(db).createIndex(
    { apiKey: 1, scope: 1, day: 1, version: 1 },
    { unique: true, name: 'report_days_site_scope_day_version' },
  );
  await db.collection(`${ROLLUP_COLLECTION}_sessions`).createIndex(
    { apiKey: 1, scope: 1, id: 1 },
    { unique: true, name: 'report_sessions_site_scope_id' },
  );
  await db.collection(`${ROLLUP_COLLECTION}_sessions`).createIndex(
    { apiKey: 1, scope: 1, version: 1, id: 1 },
    { unique: true, name: 'report_sessions_site_scope_version_id' },
  );
}

function dayExpr() {
  return {
    $cond: [
      { $eq: [{ $type: '$_t' }, 'date'] },
      { $dateToString: { format: '%Y-%m-%d', date: '$_t', timezone: 'UTC' } },
      'undated',
    ],
  };
}

function buildPipeline(match) {
  return [
    { $match: match },
    { $addFields: normalizedFields() },
    { $addFields: derivedFields() },
    {
      $addFields: {
        _day: dayExpr(),
        _country: countryExpr(),
        _device: deviceExpr(),
        _page: pageExpr(),
        _element: clickElementExpr(),
        _label: firstPresentString(['$data.event_label', '$data.label']),
        _text: firstPresentString(['$data.text']),
        _view: viewKeyExpr(),
        _name: { $ifNull: ['$event_name', 'unknown'] },
        _title: firstPresentString(['$data.page_title', '$data.title', '$page_title']),
      },
    },
    {
      $facet: {
        days: [
          {
            $group: {
              _id: '$_day',
              eventCount: { $sum: 1 },
              pageViews: { $sum: '$_pv' },
              pageViewUsers: { $addToSet: { $cond: [{ $and: [{ $eq: ['$_pv', 1] }, { $not: [{ $in: ['$_uid', [null, '']] }] }] }, '$_uid', '$$REMOVE'] } },
              conversionUsers: { $addToSet: { $cond: [{ $and: [{ $eq: ['$_conv', 1] }, { $not: [{ $in: ['$_uid', [null, '']] }] }] }, '$_uid', '$$REMOVE'] } },
              countries: { $addToSet: '$_country' },
              devices: { $addToSet: '$_device' },
              pages: { $addToSet: '$_page' },
              eventTypes: { $addToSet: '$event_name' },
              rageClicks: { $sum: { $cond: [{ $eq: ['$event_name', 'rage_click'] }, 1, 0] } },
              deadClicks: { $sum: { $cond: [{ $eq: ['$event_name', 'dead_click'] }, 1, 0] } },
              formSubmits: { $sum: { $cond: [{ $eq: ['$event_name', 'form_submit'] }, 1, 0] } },
              formAbandons: { $sum: { $cond: [{ $eq: ['$event_name', 'form_abandon'] }, 1, 0] } },
              formFocuses: { $sum: { $cond: [{ $eq: ['$event_name', 'form_focus'] }, 1, 0] } },
              jsErrors: { $sum: { $cond: [{ $in: ['$event_name', ['error', 'javascript_error', 'promise_rejection']] }, 1, 0] } },
            },
          },
        ],
        views: [
          { $match: { _eng: 1 } },
          { $group: { _id: { day: '$_day', view: '$_view' }, scroll: { $max: '$_scroll' }, top: { $max: '$_top' } } },
        ],
        topViews: [
          { $match: { event_name: { $in: [...PAGE_VIEW_EVENTS, 'page_exit'] } } },
          { $addFields: { _tt: titleStampExpr() } },
          {
            $group: {
              _id: { day: '$_day', page: '$_page', view: { $cond: [{ $eq: ['$_eng', 1] }, '$_view', null] } },
              views: { $sum: '$_pv' },
              scroll: { $max: '$_scroll' },
              top: { $max: '$_top' },
              tt: { $max: '$_tt' },
            },
          },
        ],
        sessions: [
          { $match: { _sid: { $nin: [null, ''] } } },
          {
            $group: {
              _id: { day: '$_day', sid: '$_sid' },
              start: { $min: '$_t' },
              end: { $max: '$_t' },
              pageViews: { $sum: '$_pv' },
              visitCount: { $max: '$_visit' },
              entryKey: { $min: { $cond: [{ $eq: ['$_pv', 1] }, { t: '$_t', p: '$_page' }, null] } },
              exitKey: { $max: { $cond: [{ $eq: ['$_pv', 1] }, { t: '$_t', p: '$_page' }, null] } },
              fallbackKey0: { $min: { t: '$_t', p: '$_page' } },
              fallbackKey1: { $max: { t: '$_t', p: '$_page' } },
            },
          },
        ],
        names: [
          { $group: { _id: { day: '$_day', name: '$_name' }, count: { $sum: 1 } } },
        ],
        custom: [
          { $match: { event_name: { $nin: [...SYSTEM_EVENTS] } } },
          { $group: { _id: { day: '$_day', name: '$_name' }, count: { $sum: 1 }, lastSeen: { $max: '$_t' } } },
        ],
        clicks: [
          { $match: { event_name: { $in: [...CLICK_EVENTS] } } },
          {
            $group: {
              _id: {
                day: '$_day',
                element: '$_element',
                label: { $ifNull: ['$_label', ''] },
                text: { $ifNull: ['$_text', ''] },
                page: '$_page',
              },
              count: { $sum: 1 },
            },
          },
        ],
        ragePages: [
          { $match: { event_name: 'rage_click' } },
          { $group: { _id: { day: '$_day', page: '$_page' }, count: { $sum: 1 } } },
        ],
        sourceGroups: [
          { $match: { event_name: { $in: PAGE_VIEW_EVENTS } } },
          { $project: { _day: 1, k: sourceInputsDoc() } },
          { $group: { _id: { day: '$_day', k: '$k' }, n: { $sum: 1 } } },
        ],
        pvUtmGroups: [
          { $match: { event_name: { $in: PAGE_VIEW_EVENTS } } },
          { $project: { _day: 1, k: sourceInputsDoc({ withSession: true }) } },
          { $group: { _id: { day: '$_day', k: '$k' }, n: { $sum: 1 } } },
        ],
        navGroups: [
          { $match: { event_name: { $in: ['navigation', 'route_change'] } } },
          { $project: { _day: 1, k: sourceInputsDoc({ withSession: true }) } },
          { $group: { _id: { day: '$_day', k: '$k' }, n: { $sum: 1 } } },
        ],
      },
    },
  ];
}

function emptyDay(day) {
  return {
    day,
    eventCount: 0,
    pageViews: 0,
    pageViewUsers: [],
    conversionUsers: [],
    countries: [],
    devices: [],
    pages: [],
    eventTypes: [],
    topViews: [],
    views: [],
    sessions: [],
    names: {},
    custom: {},
    clicks: [],
    ragePages: {},
    sourceGroups: [],
    pvUtmGroups: [],
    navGroups: [],
    summary: {
      rageClicks: 0,
      deadClicks: 0,
      formSubmits: 0,
      formAbandons: 0,
      formFocuses: 0,
      jsErrors: 0,
    },
  };
}

function foldBuild(facet) {
  const byDay = new Map();
  const dayOf = (day) => {
    if (!byDay.has(day)) byDay.set(day, emptyDay(day));
    return byDay.get(day);
  };
  for (const row of facet.days || []) {
    const doc = dayOf(row._id);
    doc.eventCount = row.eventCount || 0;
    doc.pageViews = row.pageViews || 0;
    doc.pageViewUsers = (row.pageViewUsers || []).filter(Boolean);
    doc.conversionUsers = (row.conversionUsers || []).filter(Boolean);
    doc.countries = (row.countries || []).filter((value) => value != null && value !== '');
    doc.devices = (row.devices || []).filter((value) => value != null && value !== '');
    doc.pages = (row.pages || []).filter((value) => value != null && value !== '');
    doc.eventTypes = (row.eventTypes || []).filter((value) => value != null && value !== '');
    doc.summary = {
      rageClicks: row.rageClicks || 0,
      deadClicks: row.deadClicks || 0,
      formSubmits: row.formSubmits || 0,
      formAbandons: row.formAbandons || 0,
      formFocuses: row.formFocuses || 0,
      jsErrors: row.jsErrors || 0,
    };
  }
  for (const row of facet.views || []) {
    dayOf(row._id.day).views.push({ id: String(row._id.view), scroll: row.scroll, top: row.top });
  }
  for (const row of facet.topViews || []) {
    dayOf(row._id.day).topViews.push({
      page: row._id.page,
      view: row._id.view == null ? null : String(row._id.view),
      views: row.views || 0,
      scroll: row.scroll,
      top: row.top,
      tt: row.tt,
    });
  }
  for (const row of facet.sessions || []) {
    dayOf(row._id.day).sessions.push({
      id: row._id.sid,
      start: row.start,
      end: row.end,
      pageViews: row.pageViews || 0,
      visitCount: row.visitCount,
      entryKey: row.entryKey,
      exitKey: row.exitKey,
      fallbackKey0: row.fallbackKey0,
      fallbackKey1: row.fallbackKey1,
    });
  }
  for (const row of facet.names || []) {
    dayOf(row._id.day).names[row._id.name] = row.count;
  }
  for (const row of facet.custom || []) {
    dayOf(row._id.day).custom[row._id.name] = { count: row.count, lastSeen: row.lastSeen };
  }
  for (const row of facet.clicks || []) {
    dayOf(row._id.day).clicks.push({
      element: row._id.element,
      label: row._id.label || '',
      text: row._id.text || '',
      page: row._id.page,
      count: row.count,
    });
  }
  for (const row of facet.ragePages || []) {
    dayOf(row._id.day).ragePages[row._id.page] = row.count;
  }
  const pushGroups = (rows, field) => {
    for (const row of rows || []) {
      dayOf(row._id.day)[field].push({ k: row._id.k, n: row.n || 0 });
    }
  };
  pushGroups(facet.sourceGroups, 'sourceGroups');
  pushGroups(facet.pvUtmGroups, 'pvUtmGroups');
  pushGroups(facet.navGroups, 'navGroups');
  return byDay;
}

function rangeField(field, start, end) {
  const startMs = start.getTime();
  const endMs = end.getTime();
  return [
    { [field]: { $type: 'date', $gte: start, $lt: end } },
    { [field]: { $type: 'number', $gte: startMs, $lt: endMs } },
    { [field]: { $type: 'number', $gte: startMs / 1000, $lt: Math.min(endMs / 1000, 100000000000) } },
    { [field]: { $type: 'string', $gte: start.toISOString(), $lt: end.toISOString() } },
    { [field]: { $type: 'string', $regex: '^[0-9]+(\\.[0-9]+)?$' } },
  ];
}

function closedDayMatch(apiKey, day) {
  const start = startOfUtcDay(day);
  const end = new Date(start.getTime() + 86400000);
  const t = eventTimeExpr();
  return {
    apiKey,
    $and: [
      {
        $or: [
          ...rangeField('timestamp', start, end),
          { $and: [missingField('timestamp'), { $or: rangeField('createdAt', start, end) }] },
          { $and: [missingField('timestamp'), missingField('createdAt'), { $or: rangeField('receivedAt', start, end) }] },
        ],
      },
      { $expr: { $and: [{ $gte: [t, start] }, { $lt: [t, end] }] } },
    ],
  };
}

async function writeDay(db, apiKey, scope, day, doc) {
  const builtAt = new Date();
  await rollupCol(db).updateOne(
    { apiKey, scope, day, version: ROLLUP_VERSION },
    {
      $set: {
        ...doc,
        apiKey,
        scope,
        day,
        version: ROLLUP_VERSION,
        builtAt,
      },
    },
    { upsert: true },
  );
  return doc;
}

async function rebuildDay(col, db, apiKey, scope, day) {
  const rows = await aggregate(col, buildPipeline(closedDayMatch(apiKey, day)));
  const folded = foldBuild(rows[0] || {});
  return writeDay(db, apiKey, scope, day, folded.get(day) || emptyDay(day));
}

async function rebuildClosedDays(col, db, apiKey, scope, days) {
  for (const day of days || []) {
    if (!day || day === 'undated' || day >= utcDay()) continue;
    await rebuildDay(col, db, apiKey, scope, day);
  }
}

async function listClosedDays(col, apiKey) {
  const rows = await aggregate(col, [
    { $match: { apiKey } },
    { $addFields: { _t: eventTimeExpr() } },
    { $match: { _t: { $type: 'date', $lt: startOfUtcDay(utcDay()) } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$_t', timezone: 'UTC' } } } },
  ]);
  return rows.map((row) => row._id).filter(Boolean).sort();
}

async function staleDays(col, apiKey, stored, fallbackBuiltAt) {
  const built = stored.filter((row) => row.builtAt).map((row) => new Date(row.builtAt).getTime());
  if (!built.length && !fallbackBuiltAt) return [];
  const oldest = new Date(built.length ? Math.min(...built) : fallbackBuiltAt);
  // Only events received after the oldest closed-day build can make a day stale.
  // Matching every string/number receivedAt used to reload the whole site on
  // each rollup read and rebuild closed days from raw events.
  const late = await aggregate(col, [
    {
      $match: {
        apiKey,
        $or: [
          { receivedAt: { $type: 'date', $gt: oldest } },
          { receivedAt: { $exists: true, $not: { $type: 'date' } } },
        ],
      },
    },
    { $addFields: { _received: instantExpr('$receivedAt') } },
    { $match: { _received: { $gt: oldest } } },
    { $project: { timestamp: 1, createdAt: 1, receivedAt: 1 } },
  ]);
  const byDay = new Map(stored.map((row) => [row.day, new Date(row.builtAt).getTime()]));
  const stale = new Set();
  const { eventTime, toDate } = require('./query');
  for (const doc of late) {
    const when = eventTime(doc);
    if (!when) continue;
    const day = utcDay(when);
    if (day >= utcDay()) continue;
    const receivedAt = toDate(doc.receivedAt);
    const received = receivedAt ? receivedAt.getTime() : 0;
    if (!byDay.has(day) || received > byDay.get(day)) stale.add(day);
  }
  return [...stale];
}

async function adoptLegacyScope(db, apiKey, exclusion) {
  const scope = scopeKey(exclusion);
  const legacy = legacyScopeKey(exclusion);
  if (scope === legacy) return;
  const current = await rollupCol(db).countDocuments({ apiKey, scope, version: ROLLUP_VERSION });
  if (current) return;
  const legacyDays = await rollupCol(db).countDocuments({ apiKey, scope: legacy, version: ROLLUP_VERSION });
  if (!legacyDays) return;
  const rename = { $set: { scope } };
  await rollupCol(db).updateMany({ apiKey, scope: legacy, version: ROLLUP_VERSION }, rename);
  await stateCol(db).updateMany({ apiKey, scope: legacy, version: ROLLUP_VERSION }, rename);
  await totalsCol(db).updateMany({ apiKey, scope: legacy, version: ROLLUP_VERSION }, rename);
  await db.collection(`${ROLLUP_COLLECTION}_sessions`).updateMany({ apiKey, scope: legacy, version: ROLLUP_VERSION }, rename);
}

function stateCol(db) {
  return db.collection(`${ROLLUP_COLLECTION}_state`);
}

async function ensureClosedDays(col, db, apiKey, exclusion) {
  await adoptLegacyScope(db, apiKey, exclusion);
  const scope = scopeKey(exclusion);
  const state = await stateCol(db).findOne({ apiKey, scope, version: ROLLUP_VERSION, complete: true });
  let stored = await rollupCol(db).find({ apiKey, scope, version: ROLLUP_VERSION }).toArray();
  if (!state) {
    const days = await listClosedDays(col, apiKey);
    const have = new Set(stored.map((row) => row.day));
    const missing = days.filter((item) => !have.has(item));
    if (missing.length) await rebuildClosedDays(col, db, apiKey, scope, missing);
    await stateCol(db).updateOne(
      { apiKey, scope, version: ROLLUP_VERSION },
      { $set: { apiKey, scope, version: ROLLUP_VERSION, complete: true, builtAt: new Date() } },
      { upsert: true },
    );
    stored = await rollupCol(db).find({ apiKey, scope, version: ROLLUP_VERSION }).toArray();
  }
  const stale = await staleDays(col, apiKey, stored, state && state.builtAt);
  const missingSources = stored
    .filter((row) => row.day < utcDay() && !Array.isArray(row.sourceGroups))
    .map((row) => row.day);
  const rebuild = [...new Set([...stale, ...missingSources])];
  if (rebuild.length) await rebuildClosedDays(col, db, apiKey, scope, rebuild);
  if (rebuild.length) {
    stored = await rollupCol(db).find({ apiKey, scope, version: ROLLUP_VERSION }).toArray();
  }
  const today = utcDay();
  const closed = stored.filter((row) => row.day < today);
  closed.rebuilt = !state || rebuild.length > 0;
  return closed;
}

function recentField(field, start) {
  const ms = start.getTime();
  const sec = ms / 1000;
  return [
    { [field]: { $type: 'date', $gte: start } },
    { [field]: { $type: 'number', $gte: ms } },
    { [field]: { $type: 'number', $gte: sec, $lt: 100000000000 } },
    { [field]: { $type: 'string', $gte: start.toISOString() } },
    { [field]: { $type: 'string', $regex: '^[0-9]+(\\.[0-9]+)?$' } },
  ];
}

function missingField(field) {
  return { $or: [{ [field]: { $exists: false } }, { [field]: null }] };
}

function todayMatch(apiKey) {
  const start = startOfUtcDay(utcDay());
  return {
    apiKey,
    $or: [
      ...recentField('timestamp', start),
      { $and: [missingField('timestamp'), { $or: recentField('createdAt', start) }] },
      { $and: [missingField('timestamp'), missingField('createdAt'), { $or: recentField('receivedAt', start) }] },
      { $and: [missingField('timestamp'), missingField('createdAt'), missingField('receivedAt')] },
    ],
  };
}

async function loadHistoryRollup(col, db, apiKey, exclusion) {
  if (!rollupsEnabled(db)) return null;
  await ensureRollupIndexes(db);
  const scope = scopeKey(exclusion);
  await ensureClosedDays(col, db, apiKey, exclusion);
  const closed = await rollupCol(db).find(
    { apiKey, scope: scopeKey(exclusion), version: ROLLUP_VERSION, day: { $lt: utcDay() } },
    { projection: { eventCount: 1, countries: 1, devices: 1, pages: 1, eventTypes: 1 } },
  ).toArray();
  const todayRows = await aggregate(col, [
    { $match: todayMatch(apiKey) },
    { $addFields: { _t: eventTimeExpr(), _page: pageExpr(), _country: countryExpr(), _device: deviceExpr() } },
    { $match: { $or: [{ _t: null }, { _t: { $gte: startOfUtcDay(utcDay()) } }] } },
    {
      $group: {
        _id: null,
        eventCount: { $sum: 1 },
        countries: { $addToSet: '$_country' },
        devices: { $addToSet: '$_device' },
        pages: { $addToSet: '$_page' },
        eventTypes: { $addToSet: '$event_name' },
      },
    },
  ]);
  const today = todayRows[0] || { eventCount: 0, countries: [], devices: [], pages: [], eventTypes: [] };
  const countries = new Set(today.countries || []);
  const devices = new Set(today.devices || []);
  const pages = new Set(today.pages || []);
  const eventTypes = new Set(today.eventTypes || []);
  let eventCount = today.eventCount || 0;
  for (const day of closed) {
    eventCount += day.eventCount || 0;
    for (const value of day.countries || []) countries.add(value);
    for (const value of day.devices || []) devices.add(value);
    for (const value of day.pages || []) pages.add(value);
    for (const value of day.eventTypes || []) eventTypes.add(value);
  }
  return {
    eventCount,
    countries: [...countries].filter((value) => value != null && value !== ''),
    devices: [...devices].filter((value) => value != null && value !== ''),
    pages: [...pages].filter((value) => value != null && value !== ''),
    eventTypes: [...eventTypes].filter((value) => value != null && value !== ''),
  };
}

async function loadToday(col, apiKey) {
  const rows = await aggregate(col, buildPipeline(todayMatch(apiKey)));
  const folded = foldBuild(rows[0] || {});
  const today = utcDay();
  return [...folded.values()].filter((part) => part.day === today || part.day === 'undated');
}

function minKey(left, right) {
  if (!left) return right || null;
  if (!right) return left;
  const lt = left.t instanceof Date ? left.t.getTime() : new Date(left.t).getTime();
  const rt = right.t instanceof Date ? right.t.getTime() : new Date(right.t).getTime();
  if (lt < rt) return left;
  if (rt < lt) return right;
  return String(left.p || '') <= String(right.p || '') ? left : right;
}

function maxKey(left, right) {
  if (!left) return right || null;
  if (!right) return left;
  const lt = left.t instanceof Date ? left.t.getTime() : new Date(left.t).getTime();
  const rt = right.t instanceof Date ? right.t.getTime() : new Date(right.t).getTime();
  if (lt > rt) return left;
  if (rt > lt) return right;
  return String(left.p || '') >= String(right.p || '') ? left : right;
}

function mergeSessions(parts) {
  const sessions = new Map();
  for (const part of parts) {
    for (const session of part.sessions || []) {
      const prev = sessions.get(session.id);
      if (!prev) {
        sessions.set(session.id, { ...session });
        continue;
      }
      const start = !prev.start || (session.start && new Date(session.start) < new Date(prev.start)) ? session.start : prev.start;
      const end = !prev.end || (session.end && new Date(session.end) > new Date(prev.end)) ? session.end : prev.end;
      const visitLeft = Number(prev.visitCount);
      const visitRight = Number(session.visitCount);
      sessions.set(session.id, {
        id: session.id,
        start,
        end,
        pageViews: (prev.pageViews || 0) + (session.pageViews || 0),
        visitCount: Math.max(Number.isFinite(visitLeft) ? visitLeft : -Infinity, Number.isFinite(visitRight) ? visitRight : -Infinity),
        entryKey: minKey(prev.entryKey, session.entryKey),
        exitKey: maxKey(prev.exitKey, session.exitKey),
        fallbackKey0: minKey(prev.fallbackKey0, session.fallbackKey0),
        fallbackKey1: maxKey(prev.fallbackKey1, session.fallbackKey1),
      });
    }
  }
  return [...sessions.values()].map((session) => {
    const start = session.start ? new Date(session.start) : null;
    const end = session.end ? new Date(session.end) : null;
    const dur = start && end && end > start ? (end - start) / 1000 : 0;
    const visitCount = session.visitCount === -Infinity ? null : session.visitCount;
    return {
      ...session,
      visitCount,
      dur,
      entryPage: (session.entryKey && session.entryKey.p) || (session.fallbackKey0 && session.fallbackKey0.p) || '/',
      exitPage: (session.exitKey && session.exitKey.p)
        || (session.fallbackKey1 && session.fallbackKey1.p)
        || (session.entryKey && session.entryKey.p)
        || '/',
    };
  });
}

function summarizeSessions(sessions) {
  const summary = { total: 0, bounced: 0, pagesSum: 0, durSum: 0, durN: 0, returning: 0, fresh: 0 };
  for (const session of sessions) {
    summary.total += 1;
    if ((session.pageViews || 0) <= 1) summary.bounced += 1;
    summary.pagesSum += session.pageViews || 0;
    if (session.dur > 0) {
      summary.durSum += session.dur;
      summary.durN += 1;
    }
    if (session.visitCount > 1) summary.returning += 1;
    else summary.fresh += 1;
  }
  return summary;
}

function addGroups(target, rows) {
  for (const row of rows || []) {
    const payload = row.k !== undefined ? row.k : row._id;
    const key = JSON.stringify(payload == null ? null : payload);
    const prev = target.get(key) || { k: payload, n: 0 };
    prev.n += row.n || 0;
    target.set(key, prev);
  }
}

function groupRows(map) {
  return [...map.values()].map((row) => ({ _id: row.k, n: row.n }));
}

function mergeParts(parts) {
  const pageViewUsers = new Set();
  const conversionUsers = new Set();
  const views = new Map();
  const names = new Map();
  const custom = new Map();
  const clicks = new Map();
  const ragePages = new Map();
  const sourceGroups = new Map();
  const pvUtmGroups = new Map();
  const navGroups = new Map();
  const countries = new Set();
  const devices = new Set();
  const pages = new Set();
  const eventTypes = new Set();
  const summary = {
    total: 0,
    rageClicks: 0,
    deadClicks: 0,
    formSubmits: 0,
    formAbandons: 0,
    formFocuses: 0,
    jsErrors: 0,
  };
  let pageViews = 0;
  for (const part of parts) {
    pageViews += part.pageViews || 0;
    summary.total += part.eventCount || 0;
    for (const key of ['rageClicks', 'deadClicks', 'formSubmits', 'formAbandons', 'formFocuses', 'jsErrors']) {
      summary[key] += (part.summary && part.summary[key]) || 0;
    }
    for (const id of part.pageViewUsers || []) pageViewUsers.add(id);
    for (const id of part.conversionUsers || []) conversionUsers.add(id);
    for (const view of part.views || []) {
      const prev = views.get(view.id) || { scroll: null, top: null };
      views.set(view.id, {
        scroll: prev.scroll == null ? view.scroll : (view.scroll == null ? prev.scroll : Math.max(prev.scroll, view.scroll)),
        top: prev.top == null ? view.top : (view.top == null ? prev.top : Math.max(prev.top, view.top)),
      });
    }
    for (const [name, count] of Object.entries(part.names || {})) names.set(name, (names.get(name) || 0) + count);
    for (const [name, row] of Object.entries(part.custom || {})) {
      const prev = custom.get(name) || { count: 0, lastSeen: null };
      const lastSeen = !prev.lastSeen || (row.lastSeen && new Date(row.lastSeen) > new Date(prev.lastSeen)) ? row.lastSeen : prev.lastSeen;
      custom.set(name, { count: prev.count + (row.count || 0), lastSeen });
    }
    for (const click of part.clicks || []) {
      const key = `${click.element}\n${click.label}\n${click.text}\n${click.page}`;
      const prev = clicks.get(key) || { ...click, count: 0 };
      prev.count += click.count || 0;
      clicks.set(key, prev);
    }
    for (const [page, count] of Object.entries(part.ragePages || {})) ragePages.set(page, (ragePages.get(page) || 0) + count);
    for (const value of part.countries || []) countries.add(value);
    for (const value of part.devices || []) devices.add(value);
    for (const value of part.pages || []) pages.add(value);
    for (const value of part.eventTypes || []) eventTypes.add(value);
    addGroups(sourceGroups, part.sourceGroups);
    addGroups(pvUtmGroups, part.pvUtmGroups);
    addGroups(navGroups, part.navGroups);
  }
  let scrollSum = 0;
  let scrollN = 0;
  let timeSum = 0;
  let timeN = 0;
  for (const view of views.values()) {
    if (view.scroll != null) {
      scrollSum += view.scroll;
      scrollN += 1;
    }
    if (view.top != null) {
      timeSum += view.top;
      timeN += 1;
    }
  }
  let conversions = 0;
  for (const id of conversionUsers) if (pageViewUsers.has(id)) conversions += 1;
  const sessions = mergeSessions(parts);
  const topViews = new Map();
  for (const part of parts) {
    for (const row of part.topViews || []) {
      const key = `${row.page}\n${row.view == null ? '' : row.view}`;
      const prev = topViews.get(key);
      if (!prev) {
        topViews.set(key, { ...row });
        continue;
      }
      topViews.set(key, {
        page: row.page,
        view: row.view,
        views: (prev.views || 0) + (row.views || 0),
        scroll: prev.scroll == null ? row.scroll : (row.scroll == null ? prev.scroll : Math.max(prev.scroll, row.scroll)),
        top: prev.top == null ? row.top : (row.top == null ? prev.top : Math.max(prev.top, row.top)),
        tt: !prev.tt || (row.tt && String(row.tt) > String(prev.tt)) ? row.tt : prev.tt,
      });
    }
  }
  const topPages = new Map();
  for (const row of topViews.values()) {
    const prev = topPages.get(row.page) || { _id: row.page, views: 0, scrollSum: 0, scrollN: 0, timeSum: 0, timeN: 0, tt: null };
    prev.views += row.views || 0;
    if (row.scroll != null) {
      prev.scrollSum += row.scroll;
      prev.scrollN += 1;
    }
    if (row.top != null) {
      prev.timeSum += row.top;
      prev.timeN += 1;
    }
    if (row.tt && (!prev.tt || String(row.tt) > String(prev.tt))) prev.tt = row.tt;
    topPages.set(row.page, prev);
  }
  return {
    pageViews,
    scrollSum,
    scrollN,
    timeSum,
    timeN,
    uniqueVisitors: pageViewUsers.size,
    conversions,
    pageViewUsers: [...pageViewUsers],
    conversionUsers: [...conversionUsers],
    views: [...views.entries()].map(([id, view]) => ({ id, scroll: view.scroll, top: view.top })),
    sessions: summarizeSessions(sessions),
    sessionRows: sessions,
    names,
    custom,
    clicks: [...clicks.values()],
    ragePages,
    summary,
    countries: [...countries],
    devices: [...devices],
    pages: [...pages],
    eventTypes: [...eventTypes],
    eventCount: summary.total,
    topViews: [...topViews.values()],
    topPageRows: [...topPages.values()].filter((row) => row.views > 0).sort((a, b) => b.views - a.views || String(a._id).localeCompare(String(b._id))),
    sourceGroups: groupRows(sourceGroups),
    pvUtmGroups: groupRows(pvUtmGroups),
    navGroups: groupRows(navGroups),
  };
}

function metricsFacet(merged) {
  return {
    pageStats: [{ count: merged.pageViews }],
    engagement: [{
      scrollSum: merged.scrollSum,
      scrollN: merged.scrollN,
      timeSum: merged.timeSum,
      timeN: merged.timeN,
    }],
    uniqueUsers: [{ n: merged.uniqueVisitors }],
    conversions: [{ n: merged.conversions }],
    sessions: [merged.sessions],
  };
}

function breakdownFacet(merged) {
  const names = [...merged.names.entries()]
    .map(([name, count]) => ({ _id: name, count }))
    .sort((a, b) => b.count - a.count || String(a._id).localeCompare(String(b._id)));
  const custom = [...merged.custom.entries()]
    .map(([name, row]) => ({ _id: name, count: row.count, lastSeen: row.lastSeen }))
    .sort((a, b) => b.count - a.count || String(a._id).localeCompare(String(b._id)));
  const clicks = merged.clicks
    .map((row) => ({ _id: { element: row.element, label: row.label, text: row.text, page: row.page }, count: row.count }))
    .sort((a, b) => b.count - a.count || String(a._id.element).localeCompare(String(b._id.element)));
  const rageTop = [...merged.ragePages.entries()]
    .map(([page, count]) => ({ _id: page, count }))
    .sort((a, b) => b.count - a.count || String(a._id).localeCompare(String(b._id)))
    .slice(0, 1);
  return { names, custom, clicks, rageTop, summary: [merged.summary] };
}

function rankPages(sessions, field) {
  const counts = new Map();
  for (const session of sessions) counts.set(session[field], (counts.get(session[field]) || 0) + 1);
  return [...counts.entries()]
    .map(([page, count]) => ({ _id: page, count }))
    .sort((a, b) => b.count - a.count || String(a._id).localeCompare(String(b._id)));
}

function totalsCol(db) {
  return db.collection(`${ROLLUP_COLLECTION}_totals`);
}

const mergedInflight = new Map();

async function loadAllTime(col, db, apiKey, exclusion) {
  if (!rollupsEnabled(db)) return null;
  const scope = scopeKey(exclusion);
  const memoKey = `${apiKey}|${scope}`;
  if (mergedInflight.has(memoKey)) return mergedInflight.get(memoKey);
  const pending = loadAllTimeFresh(col, db, apiKey, exclusion).finally(() => {
    mergedInflight.delete(memoKey);
  });
  mergedInflight.set(memoKey, pending);
  return pending;
}

async function loadAllTimeFresh(col, db, apiKey, exclusion) {
  await ensureRollupIndexes(db);
  const scope = scopeKey(exclusion);
  const closed = await ensureClosedDays(col, db, apiKey, exclusion);
  let totals = await totalsCol(db).findOne({ apiKey, scope, version: ROLLUP_VERSION });
  if (!totals || closed.rebuilt) {
    const mergedClosed = mergeParts(closed);
    const slim = partsFromMerged(mergedClosed);
    const sessionRows = slim.sessions;
    slim.sessions = [];
    slim.sessionSummary = mergedClosed.sessions;
    await totalsCol(db).updateOne(
      { apiKey, scope, version: ROLLUP_VERSION },
      { $set: { apiKey, scope, version: ROLLUP_VERSION, builtAt: new Date(), merged: slim } },
      { upsert: true },
    );
    const sessions = db.collection(`${ROLLUP_COLLECTION}_sessions`);
    await sessions.deleteMany({ apiKey, scope, version: ROLLUP_VERSION });
    if (sessionRows.length) {
      await sessions.insertMany(sessionRows.map((row) => ({
        apiKey,
        scope,
        version: ROLLUP_VERSION,
        id: row.id,
        start: row.start,
        end: row.end,
        pageViews: row.pageViews,
        visitCount: row.visitCount,
        entryKey: row.entryKey,
        exitKey: row.exitKey,
        fallbackKey0: row.fallbackKey0,
        fallbackKey1: row.fallbackKey1,
      })), { ordered: false });
    }
    totals = { merged: slim };
  }
  const today = await loadToday(col, apiKey);
  const closedSessions = await db.collection(`${ROLLUP_COLLECTION}_sessions`).find(
    { apiKey, scope, version: ROLLUP_VERSION },
    { projection: { _id: 0, apiKey: 0, scope: 0, version: 0 } },
  ).toArray();
  return mergeStored({ ...totals.merged, sessions: closedSessions }, today);
}

function mergeStored(closed, todayParts) {
  const today = mergeParts(todayParts);
  if (!closed) return today;
  return mergeParts([partsFromMerged(closed), partsFromMerged(today)]);
}

function partsFromMerged(merged) {
  return {
    eventCount: merged.eventCount,
    pageViews: merged.pageViews,
    pageViewUsers: merged.pageViewUsers || [],
    conversionUsers: merged.conversionUsers || [],
    views: merged.views || [],
    sessions: merged.sessionRows || merged.sessions || [],
    names: Object.fromEntries(merged.names instanceof Map ? merged.names : Object.entries(merged.names || {})),
    custom: Object.fromEntries(merged.custom instanceof Map ? merged.custom : Object.entries(merged.custom || {})),
    clicks: merged.clicks || [],
    ragePages: Object.fromEntries(merged.ragePages instanceof Map ? merged.ragePages : Object.entries(merged.ragePages || {})),
    summary: merged.summary,
    countries: merged.countries || [],
    devices: merged.devices || [],
    pages: merged.pages || [],
    eventTypes: merged.eventTypes || [],
    topViews: merged.topViews || [],
    sourceGroups: merged.sourceGroups || [],
    pvUtmGroups: merged.pvUtmGroups || [],
    navGroups: merged.navGroups || [],
  };
}

function endOfUtcDay(day) {
  return new Date(startOfUtcDay(day).getTime() + 86400000 - 1);
}

function fullyCoveredClosedDays(start, end) {
  if (!start || !end) return [];
  const days = [];
  let cursor = startOfUtcDay(utcDay(start));
  const last = startOfUtcDay(utcDay(end)).getTime();
  const today = utcDay();
  while (cursor.getTime() <= last) {
    const day = utcDay(cursor);
    if (day < today && start.getTime() <= cursor.getTime() && end.getTime() >= endOfUtcDay(day).getTime()) {
      days.push(day);
    }
    cursor = new Date(cursor.getTime() + 86400000);
  }
  return days;
}

async function loadRange(col, db, apiKey, exclusion, start, end) {
  if (!rollupsEnabled(db)) return null;
  await ensureRollupIndexes(db);
  const scope = scopeKey(exclusion);
  await ensureClosedDays(col, db, apiKey, exclusion);
  const covered = fullyCoveredClosedDays(start, end);
  const closed = covered.length
    ? await rollupCol(db).find({ apiKey, scope, version: ROLLUP_VERSION, day: { $in: covered } }).toArray()
    : [];
  const date = buildDateFilter({ query: { startDate: start.toISOString(), endDate: end.toISOString() } });
  const parts = [{ apiKey }];
  if (date && Object.keys(date).length) parts.push(date);
  if (covered.length) {
    const coveredStart = startOfUtcDay(covered[0]);
    const coveredEnd = new Date(startOfUtcDay(covered[covered.length - 1]).getTime() + 86400000);
    parts.push({
      $expr: {
        $or: [
          { $lt: [eventTimeExpr(), coveredStart] },
          { $gte: [eventTimeExpr(), coveredEnd] },
          { $eq: [eventTimeExpr(), null] },
        ],
      },
    });
  }
  const match = parts.length === 1 ? parts[0] : { $and: parts };
  const rows = await aggregate(col, buildPipeline(match));
  const rawParts = [...foldBuild(rows[0] || {}).values()];
  return mergeParts([...closed, ...rawParts]);
}

async function loadMergedReport(col, db, apiKey, exclusion, req) {
  if (!rollupsEnabled(db)) return null;
  if (allTimeRequest(req)) return loadAllTime(col, db, apiKey, exclusion);
  const query = (req && req.query) || {};
  const start = query.startDate ? new Date(query.startDate) : null;
  const end = query.endDate ? new Date(query.endDate) : null;
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return null;
  return loadRange(col, db, apiKey, exclusion, start, end);
}

async function backfillReportDays(db, { apiKey } = {}) {
  const { loadExclusionRules, exclusionMatch } = require('./owner-exclusion');
  const events = db.collection(process.env.EVENTS_COLLECTION || 'events');
  const keys = apiKey
    ? [apiKey]
    : await events.distinct('apiKey');
  let built = 0;
  let days = 0;
  for (const key of keys.filter(Boolean)) {
    const rules = await loadExclusionRules(db, key, { keysCollection: process.env.API_KEYS_COLLECTION || 'api_keys' });
    const exclusion = exclusionMatch(rules);
    const crawler = { is_crawler: { $ne: true } };
    const scope = exclusion && Object.keys(exclusion).length ? { $and: [crawler, exclusion] } : crawler;
    const wrap = (filter) => (filter && Object.keys(filter).length ? { $and: [filter, scope] } : scope);
    const col = {
      find: (filter, ...rest) => events.find(wrap(filter), ...rest),
      findOne: (filter, ...rest) => events.findOne(wrap(filter), ...rest),
      aggregate: (pipeline = [], ...rest) => events.aggregate([{ $match: scope }, ...pipeline], ...rest),
    };
    const merged = await loadAllTime(col, db, key, exclusion);
    if (merged) {
      built += 1;
      days += await rollupCol(db).countDocuments({ apiKey: key, scope: scopeKey(exclusion), version: ROLLUP_VERSION });
    }
  }
  return { sites: keys.filter(Boolean).length, built, days };
}

module.exports = {
  ROLLUP_COLLECTION,
  ROLLUP_VERSION,
  rollupsEnabled,
  allTimeRequest,
  scopeKey,
  ensureRollupIndexes,
  loadAllTime,
  loadRange,
  loadMergedReport,
  loadHistoryRollup,
  metricsFacet,
  breakdownFacet,
  rankPages,
  backfillReportDays,
  utcDay,
};
