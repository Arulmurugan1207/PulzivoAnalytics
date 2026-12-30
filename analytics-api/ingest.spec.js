'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, normalizeEvents } = require('./server');
const { createMemoryDb } = require('./memory-db');
const { CONVERSION_EVENTS, sanitizeIngestUrls } = require('./query');
const { EVENT_ID_INDEX, EVENT_INDEXES } = require('./indexes');
const { storedEventIdFilter, lookupStoredEventIds, STORED_EVENT_ID_PROJECTION } = require('./ingest');
const { clearExclusionCache } = require('./owner-exclusion');
const { seedOwner } = require('./test-auth');
const { stripQueryFromUrl } = require('./query');

const KEY = 'PULZ-INGEST';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36';

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function post(url, body) {
  return fetch(`${url}/analytics/log?apiKey=${KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER_UA },
    body: JSON.stringify(body),
  });
}

test('failed saves and a missing database return a retryable error', async () => {
  await withServer(createApp(), async (url) => {
    const res = await post(url, [{ event_name: 'page_view', service: KEY, data: { page: '/' } }]);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.retry, true);
  });

  const db = {
    collection(name) {
      if (name === 'api_keys') return { async findOne() { return null; } };
      return {
        find() { return { project() { return this; }, async toArray() { return []; } }; },
        async insertMany() { throw new Error('disk full'); },
      };
    },
  };
  await withServer(createApp({ db }), async (url) => {
    const res = await post(url, [{ event_name: 'page_view', service: KEY, data: { page: '/' } }]);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).retry, true);
  });
});

test('crawler batches still answer 200 and are not stored', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)',
      },
      body: JSON.stringify([{ event_name: 'page_view', service: KEY, data: { page: '/' } }]),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
    assert.equal((await db.collection('events').find({}).toArray()).length, 0);
  });
});

test('retries with the same event id do not count twice', async () => {
  const db = createMemoryDb({ events: [] });
  const payload = [{
    event_name: 'page_view',
    event_id: 'evt_retry_1',
    service: KEY,
    user_id: 'u1',
    data: { page: '/pricing' },
  }];
  await withServer(createApp({ db }), async (url) => {
    assert.equal((await post(url, payload)).status, 200);
    assert.equal((await post(url, payload)).status, 200);
    const stored = await db.collection('events').find({}).toArray();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].event_id, 'evt_retry_1');
  });
});

test('old trackers without an event id keep working and genuine repeats stay separate', async () => {
  const db = createMemoryDb({ events: [] });
  const payload = [{ event_name: 'click', service: KEY, user_id: 'u1', data: { page: '/', text: 'Buy' } }];
  await withServer(createApp({ db }), async (url) => {
    assert.equal((await post(url, payload)).status, 200);
    assert.equal((await post(url, payload)).status, 200);
    const stored = await db.collection('events').find({}).toArray();
    assert.equal(stored.length, 2);
    assert.equal(stored[0].event_id, undefined);
  });
});

test('two events with different ids are both stored', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await post(url, [
      { event_name: 'click', event_id: 'a1', service: KEY, data: { page: '/' } },
      { event_name: 'click', event_id: 'a2', service: KEY, data: { page: '/' } },
    ]);
    assert.equal(res.status, 200);
    assert.equal((await db.collection('events').find({}).toArray()).length, 2);
  });
});

test('partial batch failure is retryable and a retry fills only the missing rows', async () => {
  const stored = [];
  let failOnce = true;
  const db = {
    collection(name) {
      if (name === 'api_keys') return { async findOne() { return null; } };
      return {
        find(filter = {}) {
          const cursor = {
            project() { return cursor; },
            async toArray() {
              return stored.filter((doc) => {
                if (filter.event_id && filter.event_id.$in && !filter.event_id.$in.includes(doc.event_id)) return false;
                if (filter.event_id && filter.event_id.$type === 'string' && typeof doc.event_id !== 'string') return false;
                if (filter.apiKey && doc.apiKey !== filter.apiKey) return false;
                return true;
              });
            },
          };
          return cursor;
        },
        async insertMany(docs) {
          if (failOnce) {
            failOnce = false;
            stored.push({ ...docs[0] });
            const err = new Error('partial write');
            err.writeErrors = [{ index: 1, code: 50 }];
            err.result = { nInserted: 1 };
            throw err;
          }
          stored.push(...docs.map((doc) => ({ ...doc })));
          return { insertedCount: docs.length };
        },
      };
    },
  };
  const payload = [
    { event_name: 'page_view', event_id: 'p1', service: KEY, data: { page: '/a' } },
    { event_name: 'page_view', event_id: 'p2', service: KEY, data: { page: '/b' } },
  ];
  await withServer(createApp({ db }), async (url) => {
    const first = await post(url, payload);
    assert.equal(first.status, 503);
    assert.equal(stored.length, 1);
    const retry = await post(url, payload);
    assert.equal(retry.status, 200);
    assert.deepEqual(stored.map((doc) => doc.event_id).sort(), ['p1', 'p2']);
  });
});

test('query strings are stripped after campaign data is extracted', () => {
  const events = normalizeEvents({
    query: {},
    body: [{
      event_name: 'page_view',
      service: KEY,
      page: '/sale?utm_source=news&utm_medium=email&token=secret',
      data: {
        page: '/sale?utm_source=news&utm_medium=email&token=secret',
        route: '/sale?utm_campaign=spring&sid=abc',
        location: 'https://shop.test/sale?utm_content=hero&session=xyz',
        previousUrl: 'https://shop.test/prev?utm_term=boots&ref=1',
        previous_url: '/prev?keep=no',
        document_url: 'https://shop.test/doc?token=zzz',
        documentUrl: 'https://shop.test/doc2?token=zzz',
        referrer: 'https://mail.test/inbox?session=secret',
        url: 'https://shop.test/sale?utm_source=news&token=secret',
      },
    }],
  });
  const data = events[0].data;
  assert.equal(events[0].page, '/sale');
  assert.equal(data.page, '/sale');
  assert.equal(data.route, '/sale');
  assert.equal(data.location, 'https://shop.test/sale');
  assert.equal(data.previousUrl, 'https://shop.test/prev');
  assert.equal(data.previous_url, '/prev');
  assert.equal(data.document_url, 'https://shop.test/doc');
  assert.equal(data.documentUrl, 'https://shop.test/doc2');
  assert.equal(data.referrer, 'https://mail.test/inbox');
  assert.equal(data.url, 'https://shop.test/sale');
  assert.equal(data.attribution.utm_source, 'news');
  assert.equal(data.attribution.utm_medium, 'email');
  assert.equal(data.attribution.utm_campaign, 'spring');
  assert.equal(data.attribution.utm_content, 'hero');
  assert.equal(data.attribution.utm_term, 'boots');
  assert.equal(JSON.stringify(events[0]).includes('secret'), false);
  assert.equal(JSON.stringify(events[0]).includes('token='), false);
});

test('site-search handling keeps the term after the page query is stripped', () => {
  const events = normalizeEvents({
    query: {},
    body: [{
      event_name: 'site_search',
      service: KEY,
      data: { page: '/find?q=red+shoes&utm_source=news' },
    }],
  });
  assert.equal(events[0].data.page, '/find');
  assert.equal(events[0].data.term, 'red shoes');
  assert.equal(events[0].data.search_param, 'q');
  assert.equal(events[0].data.attribution.utm_source, 'news');
});

test('sanitizeIngestUrls leaves hash routes and utm fields in place', () => {
  const event = sanitizeIngestUrls({
    event_name: 'page_view',
    page: '/#/home?utm_source=x',
    data: { page: '/#/home?utm_source=x', utm_source: 'x', attribution: { utm_source: 'x', landing_page: '/?utm_source=x' } },
  });
  assert.equal(event.page, '/#/home');
  assert.equal(event.data.utm_source, 'x');
  assert.equal(event.data.attribution.utm_source, 'x');
  assert.equal(event.data.attribution.landing_page, '/');
});

test('signup_complete and signup_completed both count, and one visitor is not doubled', async () => {
  assert.ok(CONVERSION_EVENTS.includes('signup_complete'));
  assert.ok(CONVERSION_EVENTS.includes('signup_completed'));
  const now = Date.now();
  const docs = [
    { apiKey: KEY, event_name: 'page_view', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/', userAgent: BROWSER_UA } },
    { apiKey: KEY, event_name: 'signup_complete', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/thanks' } },
    { apiKey: KEY, event_name: 'signup_completed', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/thanks' } },
    { apiKey: KEY, event_name: 'page_view', user_id: 'u2', session_id: 's2', timestamp: now, data: { page: '/', userAgent: BROWSER_UA } },
    { apiKey: KEY, event_name: 'signup_complete', user_id: 'u2', session_id: 's2', timestamp: now, data: { page: '/thanks' } },
  ];
  const db = createMemoryDb({ events: docs });
  await withServer(createApp({ db }), async (url) => {
    const body = await (await fetch(`${url}/analytics/metrics?apiKey=${KEY}`)).json();
    assert.equal(body.uniqueVisitors, 2);
    assert.equal(body.conversionRate, 100);
    const stored = await db.collection('events').find({}).toArray();
    assert.ok(stored.some((row) => row.event_name === 'signup_complete'));
    assert.ok(stored.some((row) => row.event_name === 'signup_completed'));
  });
});

test('public counters skip crawlers and owner-excluded visitors', async () => {
  clearExclusionCache();
  const key = 'PULZ-PUBLIC';
  const now = Date.now();
  const db = createMemoryDb({
    api_keys: [{ apiKey: key, ownerEmail: 'owner@site.test' }],
    events: [
      { apiKey: key, event_name: 'page_view', user_id: 'human', user_email: 'fan@example.com', timestamp: now, data: { page: '/', userAgent: BROWSER_UA } },
      { apiKey: key, event_name: 'page_view', user_id: 'bot', timestamp: now, is_crawler: true, data: { page: '/', userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } },
      { apiKey: key, event_name: 'page_view', user_id: 'owner', user_email: 'owner@site.test', timestamp: now, data: { page: '/', userAgent: BROWSER_UA } },
      { apiKey: key, event_name: 'script_copied', user_id: 'human', timestamp: now, data: { page: '/', userAgent: BROWSER_UA } },
      { apiKey: key, event_name: 'script_copied', user_id: 'bot', timestamp: now, is_crawler: true, data: { page: '/', userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } },
    ],
  });
  await withServer(createApp({ db }), async (url) => {
    const stats = await (await fetch(`${url}/analytics/public-stats?apiKey=${key}`)).json();
    assert.equal(stats.totalPageViews, 1);
    assert.equal(stats.scriptCopied, 1);
    const page = await (await fetch(`${url}/analytics/page-stats?apiKey=${key}&path=/`)).json();
    assert.equal(page.totalPageViews, 1);
  });
});

test('geography counts distinct visitors and keeps page views on views', async () => {
  const now = Date.now();
  const db = createMemoryDb({
    events: [
      { apiKey: KEY, event_name: 'page_view', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/', country: 'United States', userAgent: BROWSER_UA } },
      { apiKey: KEY, event_name: 'page_view', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/b', country: 'United States', userAgent: BROWSER_UA } },
      { apiKey: KEY, event_name: 'page_view', user_id: 'u2', session_id: 's2', timestamp: now, data: { page: '/', country: 'United States', userAgent: BROWSER_UA } },
    ],
  });
  await withServer(createApp({ db }), async (url) => {
    const geo = await (await fetch(`${url}/analytics/geographic?apiKey=${KEY}`)).json();
    const us = geo.geographic.find((row) => row.country === 'United States');
    assert.equal(us.visitors, 2);
    assert.equal(us.views, 3);
  });
});

test('default funnel step counts signup_start and signup_started as one visitor', async () => {
  const now = Date.now();
  const db = createMemoryDb({
    events: [
      { apiKey: KEY, event_name: 'signup_start', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/signup' } },
      { apiKey: KEY, event_name: 'signup_started', user_id: 'u1', session_id: 's1', timestamp: now + 1, data: { page: '/signup' } },
      { apiKey: KEY, event_name: 'signup_start', user_id: 'u2', session_id: 's2', timestamp: now, data: { page: '/signup' } },
      { apiKey: KEY, event_name: 'signup_started', user_id: 'u3', session_id: 's3', timestamp: now, data: { page: '/signup' } },
    ],
  });
  const auth = await seedOwner(db, { apiKey: KEY });
  await withServer(createApp({ db }), async (url) => {
    const started = await (await fetch(`${url}/analytics/funnel-events/signup_started?apiKey=${KEY}&limit=100`, { headers: auth })).json();
    const start = await (await fetch(`${url}/analytics/funnel-events/signup_start?apiKey=${KEY}&limit=100`, { headers: auth })).json();
    assert.equal(started.uniqueVisitors, 3);
    assert.equal(start.uniqueVisitors, 3);
    const stored = await db.collection('events').find({}).toArray();
    assert.ok(stored.some((row) => row.event_name === 'signup_start'));
    assert.ok(stored.some((row) => row.event_name === 'signup_started'));
  });
});

test('default funnel step counts signup_complete and signup_completed as one visitor', async () => {
  const now = Date.now();
  const db = createMemoryDb({
    events: [
      { apiKey: KEY, event_name: 'signup_complete', user_id: 'u1', session_id: 's1', timestamp: now, data: { page: '/thanks' } },
      { apiKey: KEY, event_name: 'signup_completed', user_id: 'u1', session_id: 's1', timestamp: now + 1, data: { page: '/thanks' } },
      { apiKey: KEY, event_name: 'signup_complete', user_id: 'u2', session_id: 's2', timestamp: now, data: { page: '/thanks' } },
      { apiKey: KEY, event_name: 'signup_completed', user_id: 'u3', session_id: 's3', timestamp: now, data: { page: '/thanks' } },
    ],
  });
  const auth = await seedOwner(db, { apiKey: KEY });
  await withServer(createApp({ db }), async (url) => {
    const completed = await (await fetch(`${url}/analytics/funnel-events/signup_completed?apiKey=${KEY}&limit=100`, { headers: auth })).json();
    const complete = await (await fetch(`${url}/analytics/funnel-events/signup_complete?apiKey=${KEY}&limit=100`, { headers: auth })).json();
    assert.equal(completed.uniqueVisitors, 3);
    assert.equal(complete.uniqueVisitors, 3);
    const stored = await db.collection('events').find({}).toArray();
    assert.ok(stored.some((row) => row.event_name === 'signup_complete'));
    assert.ok(stored.some((row) => row.event_name === 'signup_completed'));
  });
});

test('YouTube watch links keep only v= and look-alike hosts do not', () => {
  assert.equal(
    stripQueryFromUrl('https://www.youtube.com/watch?v=dQw4w9wgGcQ&list=PLxx&t=12'),
    'https://www.youtube.com/watch?v=dQw4w9wgGcQ',
  );
  assert.equal(
    stripQueryFromUrl('https://youtube.com/watch?v=dQw4w9wgGcQ&feature=share'),
    'https://youtube.com/watch?v=dQw4w9wgGcQ',
  );
  assert.equal(
    stripQueryFromUrl('https://m.youtube.com/watch?v=dQw4w9wgGcQ&t=9'),
    'https://m.youtube.com/watch?v=dQw4w9wgGcQ',
  );
  assert.equal(
    stripQueryFromUrl('https://music.youtube.com/watch?v=dQw4w9wgGcQ&list=OLAK'),
    'https://music.youtube.com/watch?v=dQw4w9wgGcQ',
  );
  assert.equal(
    stripQueryFromUrl('https://www.youtube.com/shorts/dQw4w9wgGcQ?feature=share'),
    'https://www.youtube.com/shorts/dQw4w9wgGcQ',
  );
  assert.equal(
    stripQueryFromUrl('https://youtube.com.evil.test/watch?v=dQw4w9wgGcQ&list=PLxx'),
    'https://youtube.com.evil.test/watch',
  );
  assert.equal(
    stripQueryFromUrl('https://notyoutube.com/watch?v=dQw4w9wgGcQ'),
    'https://notyoutube.com/watch',
  );
});

test('YouTube v= survives ingest and secret paths are still masked', () => {
  const token = 'a1B2c3D4e5F6g7H8i9J0k1L2';
  const events = normalizeEvents({
    query: {},
    body: [{
      event_name: 'outbound_click',
      service: KEY,
      data: {
        page: `/reset-password/${token}`,
        url: 'https://www.youtube.com/watch?v=dQw4w9wgGcQ&list=PLsecret',
      },
    }],
  });
  assert.equal(events[0].data.url, 'https://www.youtube.com/watch?v=dQw4w9wgGcQ');
  assert.equal(events[0].data.page, '/reset-password/[redacted]');
  assert.equal(JSON.stringify(events[0]).includes(token), false);
  assert.equal(JSON.stringify(events[0]).includes('PLsecret'), false);
});

test('a retry of a stored event id does not consume the rate limit again', async () => {
  const previous = process.env.VISITOR_EVENT_LIMIT_PER_MIN;
  process.env.VISITOR_EVENT_LIMIT_PER_MIN = '2';
  const db = createMemoryDb({ events: [] });
  try {
    await withServer(createApp({ db }), async (url) => {
      const first = [
        { event_name: 'click', event_id: 'r1', service: KEY, user_id: 'visitor-rate', data: { page: '/' } },
        { event_name: 'click', event_id: 'r2', service: KEY, user_id: 'visitor-rate', data: { page: '/' } },
      ];
      assert.equal((await post(url, first)).status, 200);
      const retry = await post(url, first);
      assert.equal(retry.status, 200);
      assert.equal((await db.collection('events').find({}).toArray()).length, 2);

      const over = await post(url, [
        { event_name: 'click', event_id: 'r3', service: KEY, user_id: 'visitor-rate', data: { page: '/' } },
      ]);
      assert.equal(over.status, 429);
      assert.equal((await over.json()).retry, true);
      assert.equal((await db.collection('events').find({}).toArray()).length, 2);

      const invented = await post(url, [
        { event_name: 'click', event_id: 'r1', service: KEY, user_id: 'visitor-rate', data: { page: '/' } },
        { event_name: 'click', event_id: 'fresh-invented', service: KEY, user_id: 'visitor-rate', data: { page: '/' } },
      ]);
      assert.equal(invented.status, 429);
      const stored = await db.collection('events').find({}).toArray();
      assert.equal(stored.length, 2);
      assert.equal(stored.some((row) => row.event_id === 'fresh-invented'), false);
    });
  } finally {
    if (previous == null) delete process.env.VISITOR_EVENT_LIMIT_PER_MIN;
    else process.env.VISITOR_EVENT_LIMIT_PER_MIN = previous;
  }
});

test('event id index stays off the startup list and is partial and unique', () => {
  assert.equal(EVENT_INDEXES.some((spec) => spec.name === EVENT_ID_INDEX.name), false);
  assert.equal(EVENT_ID_INDEX.unique, true);
  assert.deepEqual(EVENT_ID_INDEX.partialFilterExpression, { event_id: { $type: 'string' } });
});

test('stored event id lookup names the site, the string type, and only apiKey plus event_id', async () => {
  assert.deepEqual(storedEventIdFilter(KEY, ['a1']), {
    apiKey: KEY,
    event_id: { $in: ['a1'], $type: 'string' },
  });
  assert.deepEqual(STORED_EVENT_ID_PROJECTION, { apiKey: 1, event_id: 1 });

  const calls = [];
  const col = {
    find(filter) {
      calls.push(filter);
      return {
        project(spec) {
          calls.push(spec);
          return this;
        },
        async toArray() {
          return [{ apiKey: KEY, event_id: 'a1' }];
        },
      };
    },
  };
  const seen = await lookupStoredEventIds(col, [
    { apiKey: KEY, event_id: 'a1' },
    { apiKey: KEY, event_id: 'a2' },
  ]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], storedEventIdFilter(KEY, ['a1', 'a2']));
  assert.deepEqual(calls[1], STORED_EVENT_ID_PROJECTION);
  assert.equal(seen.has(`${KEY}\0a1`), true);
});

test('a payload with no site key skips the event id lookup', async () => {
  let finds = 0;
  const db = {
    collection(name) {
      if (name === 'api_keys') return { async findOne() { return null; } };
      return {
        find() {
          finds += 1;
          return { project() { return this; }, async toArray() { return []; } };
        },
        async insertMany(docs) { return { insertedCount: docs.length }; },
      };
    },
  };
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER_UA },
      body: JSON.stringify([{ event_name: 'page_view', event_id: 'no-site', data: { page: '/' } }]),
    });
    assert.equal(res.status, 200);
    assert.equal(finds, 0);
  });
});

test('ingest flags crawlers after masking and a retry with the same event id stays one row', async () => {
  const db = createMemoryDb({ events: [] });
  const payload = [{
    event_name: 'page_view',
    event_id: 'crawl-1',
    service: KEY,
    data: { page: '/bot', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' },
  }];
  await withServer(createApp({ db }), async (url) => {
    assert.equal((await post(url, payload)).status, 200);
    assert.equal((await post(url, payload)).status, 200);
    const stored = await db.collection('events').find({}).toArray();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].event_id, 'crawl-1');
    assert.equal(stored[0].is_crawler, true);
    assert.ok(stored[0].receivedAt);
  });
});

test('one ingest request looks up stored event ids once', async () => {
  const db = createMemoryDb({ events: [] });
  const events = db.collection('events');
  const originalFind = events.find.bind(events);
  let finds = 0;
  events.find = (filter) => {
    finds += 1;
    return originalFind(filter);
  };
  await withServer(createApp({ db }), async (url) => {
    const res = await post(url, [
      { event_name: 'page_view', event_id: 'once-1', service: KEY, data: { page: '/' } },
    ]);
    assert.equal(res.status, 200);
    assert.equal(finds, 1);
  });
});
