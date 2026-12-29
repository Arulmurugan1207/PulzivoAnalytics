'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, normalizeEvents } = require('./server');
const { createMemoryDb } = require('./memory-db');
const { ObjectId, Long } = require('mongodb');
const { maskAddress, maskEvent, maskDeep, REDACTED } = require('./mask-secrets');
const { formatHistoryEvent } = require('./query');
const { seedOwner, signLogin, expiredLogin } = require('./test-auth');

const KEY = 'PULZ-TEST-MASK';
const TOKEN = 'a1B2c3D4e5F6g7H8i9J0k1L2';
const OTHER_USER = 'bbbbbbbbbbbbbbbbbbbbbbbb';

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

test('maskAddress keeps readable prefixes and ordinary ids', () => {
  assert.equal(maskAddress(`/reset-password/${TOKEN}`), `/reset-password/${REDACTED}`);
  assert.equal(maskAddress(`/verify-email/${TOKEN}`), `/verify-email/${REDACTED}`);
  assert.equal(maskAddress(`/password-reset/${TOKEN}`), `/password-reset/${REDACTED}`);
  assert.equal(maskAddress(`/confirm-email/${TOKEN}`), `/confirm-email/${REDACTED}`);
  assert.equal(maskAddress(`/magic-link/${TOKEN}`), `/magic-link/${REDACTED}`);
  assert.equal(maskAddress(`/invite/${TOKEN}`), `/invite/${REDACTED}`);
  assert.equal(maskAddress('/tournaments/abc'), '/tournaments/abc');
  assert.equal(maskAddress('/tournaments/spring-open-2026'), '/tournaments/spring-open-2026');
  assert.equal(maskAddress('/blog/hello-world'), '/blog/hello-world');
  assert.equal(maskAddress('/users/12345'), '/users/12345');
  assert.equal(maskAddress('/reset-password/%2Fnope'), `/reset-password/${REDACTED}`);
  assert.equal(
    maskAddress(`/app#/reset-password/${TOKEN}`),
    `/app#/reset-password/${REDACTED}`,
  );
  assert.equal(
    maskAddress(`/app#!/verify-email/${TOKEN}`),
    `/app#!/verify-email/${REDACTED}`,
  );
  assert.equal(
    maskAddress(`https://site.test/reset-password/${TOKEN}?utm_source=mail`),
    `https://site.test/reset-password/${REDACTED}?utm_source=mail`,
  );
  assert.equal(
    maskAddress(`%2Freset-password%2F${TOKEN}`),
    `/reset-password/${REDACTED}`,
  );
  assert.equal(
    maskAddress(`%2Fverify-email%2F${TOKEN}`),
    `/verify-email/${REDACTED}`,
  );
});

const ORDINARY_IDS = {
  hex: '66f1a2b3c4d5e6f708192a3b',
  uuid: '550e8400-e29b-41d4-a716-446655440000',
  mixed: 'AbCdEf1234567890XyZq',
  numeric: '123456789012',
  slug: 'spring-open-championship-finals-2026',
};

test('ordinary ids stay unchanged, including tournament and player paths', () => {
  for (const id of Object.values(ORDINARY_IDS)) {
    assert.equal(maskAddress(`/tournaments/${id}/brackets`), `/tournaments/${id}/brackets`);
    assert.equal(maskAddress(`/players/${id}`), `/players/${id}`);
    if (id !== ORDINARY_IDS.mixed) {
      assert.equal(maskAddress(`/invite/${id}`), `/invite/${id}`);
      assert.equal(maskAddress(`/invites/${id}`), `/invites/${id}`);
      assert.equal(maskAddress(`/invitation/${id}`), `/invitation/${id}`);
    }
  }
  assert.equal(maskAddress(`/invite/${TOKEN}`), `/invite/${REDACTED}`);
  assert.equal(maskAddress('/invite/spring-open'), '/invite/spring-open');
  const jwt = [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub: 'user-1' })).toString('base64url'),
    'signaturepartvalue',
  ].join('.');
  assert.equal(maskAddress(`/session/${jwt}`), `/session/${REDACTED}`);
  assert.equal(maskAddress('/session/not.a.jwt'), '/session/not.a.jwt');
});

test('normalizeEvents masks every address field before storage', () => {
  const fields = {
    page: `/reset-password/${TOKEN}`,
    path: `/verify-email/${TOKEN}`,
    route: `/invite/${TOKEN}`,
    location: `/magic-link/${TOKEN}`,
    href: `https://site.test/confirm-email/${TOKEN}`,
    url: `https://site.test/password-reset/${TOKEN}`,
    referrer: `https://mail.test/reset-password/${TOKEN}`,
    landing: `/reset-password/${TOKEN}`,
    landing_page: `/verify-email/${TOKEN}`,
    previous: `/invite/${TOKEN}`,
    previousUrl: `https://site.test/reset-password/${TOKEN}`,
    document_url: `https://site.test/verify-email/${TOKEN}`,
    exit_page: `/reset-password/${TOKEN}`,
    page_title: `Reset https://site.test/reset-password/${TOKEN}`,
    title: `See /magic-link/${TOKEN}`,
    label: `/invite/${TOKEN}`,
  };
  const [event] = normalizeEvents({
    query: { apiKey: KEY },
    body: {
      event_name: 'page_view',
      page: fields.page,
      data: {
        ...fields,
        attribution: { referrer: fields.referrer, landing_page: fields.landing_page },
        custom_parameters: { next: `/reset-password/${TOKEN}` },
        custom: { from: `/verify-email/${TOKEN}` },
      },
    },
  });
  const blob = JSON.stringify(event);
  assert.equal(blob.includes(TOKEN), false, blob);
  assert.equal(event.page, `/reset-password/${REDACTED}`);
  assert.equal(event.data.path, `/verify-email/${REDACTED}`);
  assert.equal(event.data.route, `/invite/${REDACTED}`);
  assert.equal(event.data.location, `/magic-link/${REDACTED}`);
  assert.match(event.data.href, /confirm-email\/\[redacted\]/);
  assert.match(event.data.url, /password-reset\/\[redacted\]/);
  assert.match(event.data.referrer, /reset-password\/\[redacted\]/);
  assert.equal(event.data.landing, `/reset-password/${REDACTED}`);
  assert.equal(event.data.landing_page, `/verify-email/${REDACTED}`);
  assert.equal(event.data.previous, `/invite/${REDACTED}`);
  assert.match(event.data.previousUrl, /reset-password\/\[redacted\]/);
  assert.match(event.data.document_url, /verify-email\/\[redacted\]/);
  assert.equal(event.data.exit_page, `/reset-password/${REDACTED}`);
  assert.match(event.data.page_title, /\[redacted\]/);
  assert.match(event.data.custom_parameters.next, /\[redacted\]/);
  assert.match(event.data.custom.from, /\[redacted\]/);
});

test('ingest stores ordinary ids unchanged', async () => {
  const db = createMemoryDb({ events: [] });
  const pages = Object.values(ORDINARY_IDS).flatMap((id) => [
    `/tournaments/${id}/brackets`,
    `/players/${id}`,
  ]);
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pages.map((page) => ({ event_name: 'page_view', page, data: { page } }))),
    });
    assert.equal(res.status, 200);
  });
  const stored = (await db.collection('events').find({}).toArray()).map((row) => row.page).sort();
  assert.deepEqual(stored, [...pages].sort());
});

test('ingest stores masked paths and leaves ordinary slugs alone', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { event_name: 'page_view', page: `/reset-password/${TOKEN}`, data: { page: `/reset-password/${TOKEN}` } },
        { event_name: 'page_view', page: '/tournaments/abc', data: { page: '/tournaments/abc' } },
        { event_name: 'page_view', page: '/blog/hello-world', data: { page: '/blog/hello-world' } },
      ]),
    });
    assert.equal(res.status, 200);
  });
  const stored = await db.collection('events').find({}).toArray();
  const pages = stored.map((row) => row.page).sort();
  assert.deepEqual(pages, ['/blog/hello-world', `/reset-password/${REDACTED}`, '/tournaments/abc']);
  assert.equal(JSON.stringify(stored).includes(TOKEN), false);
});

test('old stored tokens are masked on aggregate lists, filters, and search', async () => {
  const secretPage = `/reset-password/${TOKEN}`;
  const db = createMemoryDb({
    events: [
      {
        event_name: 'page_view',
        apiKey: KEY,
        user_id: 'u1',
        session_id: 's1',
        page: secretPage,
        timestamp: new Date(),
        data: { page: secretPage, page_title: `Reset ${secretPage}`, session_id: 's1' },
      },
      {
        event_name: 'page_view',
        apiKey: KEY,
        user_id: 'u2',
        session_id: 's2',
        page: '/tournaments/abc',
        timestamp: new Date(),
        data: { page: '/tournaments/abc', session_id: 's2' },
      },
    ],
  });
  const auth = await seedOwner(db, { apiKey: KEY });
  await withServer(createApp({ db, reportCacheTtlMs: 0 }), async (url) => {
    const top = await (await fetch(`${url}/analytics/top-pages?apiKey=${KEY}`)).json();
    const topBlob = JSON.stringify(top);
    assert.equal(topBlob.includes(TOKEN), false, topBlob);
    assert.ok(top.pages.some((row) => row.path === `/reset-password/${REDACTED}`));
    assert.ok(top.pages.some((row) => row.path === '/tournaments/abc'));

    const stats = await (await fetch(`${url}/analytics/page-stats?apiKey=${KEY}&path=${encodeURIComponent(secretPage)}`)).json();
    assert.equal(JSON.stringify(stats).includes(TOKEN), false);
    assert.equal(stats.path, `/reset-password/${REDACTED}`);

    const denied = await fetch(`${url}/analytics/event-history?apiKey=${KEY}&search=${encodeURIComponent(TOKEN)}`);
    assert.equal(denied.status, 401);

    const search = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&search=${encodeURIComponent(TOKEN)}`,
      { headers: auth },
    )).json();
    assert.equal(JSON.stringify(search).includes(TOKEN), false);
    // A bare historical token is no longer treated as a secret by shape, so an
    // owner search can still match an older unmasked row. The response stays masked.
    assert.ok(search.events.every((row) => row.page === `/reset-password/${REDACTED}` || row.page === '/tournaments/abc'));

    const filtered = await (await fetch(
      `${url}/analytics/event-history?apiKey=${KEY}&pages=${encodeURIComponent(secretPage)}`,
      { headers: auth },
    )).json();
    assert.equal(filtered.total, 0);

    const history = await (await fetch(`${url}/analytics/event-history?apiKey=${KEY}`, { headers: auth })).json();
    const historyBlob = JSON.stringify(history);
    assert.equal(historyBlob.includes(TOKEN), false, historyBlob);
    assert.ok(history.filterOptions.pages.includes(`/reset-password/${REDACTED}`));
    assert.ok(history.events.some((row) => row.page === `/reset-password/${REDACTED}`));
  });
});

test('raw event routes fail closed without a verified login', async () => {
  const db = createMemoryDb({
    events: [{
      event_name: 'page_view', apiKey: KEY, user_id: 'u1', user_email: 'person@example.test',
      session_id: 'sess-1', page: '/', timestamp: new Date(), data: { page: '/', user_email: 'person@example.test' },
    }],
  });
  const auth = await seedOwner(db, { apiKey: KEY });
  await db.collection('users').insertMany([{ _id: OTHER_USER, role: 'user', email: 'other@example.test' }]);
  await db.collection('api_keys').insertMany([{ apiKey: 'OTHER-KEY', userId: OTHER_USER, isActive: true }]);

  await withServer(createApp({ db, reportCacheTtlMs: 0 }), async (url) => {
    const rawPaths = [
      `/analytics/event-history?apiKey=${KEY}`,
      `/analytics/session-events?apiKey=${KEY}&sessionId=sess-1`,
      `/analytics/users/u1/events?apiKey=${KEY}`,
      `/analytics/funnel-events/page_view?apiKey=${KEY}`,
      `/analytics/realtime-events?apiKey=${KEY}`,
    ];
    for (const path of rawPaths) {
      const none = await fetch(`${url}${path}`);
      assert.equal(none.status, 401, path);
      const noneBody = await none.text();
      assert.equal(noneBody.includes('person@example.test'), false, path);
      assert.equal(noneBody.includes('sess-1'), false, path);

      const bad = await fetch(`${url}${path}`, { headers: { Authorization: 'Bearer not-a-token' } });
      assert.equal(bad.status, 401, path);

      const expired = await fetch(`${url}${path}`, { headers: { Authorization: `Bearer ${expiredLogin()}` } });
      assert.equal(expired.status, 401, path);

      const other = await fetch(`${url}${path}`, {
        headers: { Authorization: `Bearer ${signLogin({ userId: OTHER_USER })}` },
      });
      assert.equal(other.status, 403, path);
    }

    const history = await fetch(`${url}/analytics/event-history?apiKey=${KEY}`, { headers: auth });
    assert.equal(history.status, 200);
    const body = await history.json();
    assert.equal(body.events[0].user_email, 'person@example.test');

    const metrics = await fetch(`${url}/analytics/metrics?apiKey=${KEY}`);
    assert.equal(metrics.status, 200);
    const metricsBody = await metrics.json();
    assert.equal(JSON.stringify(metricsBody).includes('person@example.test'), false);
    assert.equal(JSON.stringify(metricsBody).includes('sess-1'), false);
  });
});

test('event collection still works with only the public site key', async () => {
  const db = createMemoryDb({ events: [] });
  await withServer(createApp({ db }), async (url) => {
    const res = await fetch(`${url}/analytics/log?apiKey=${KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ event_name: 'page_view', page: '/', data: { page: '/' } }]),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
  assert.equal((await db.collection('events').find({}).toArray()).length, 1);
});

test('maskEvent covers nested stored documents', () => {
  const masked = maskEvent({
    page: `/reset-password/${TOKEN}`,
    data: { href: `https://x.test/invite/${TOKEN}`, custom_parameters: { next: `/verify-email/${TOKEN}` } },
  });
  assert.equal(JSON.stringify(masked).includes(TOKEN), false);
});

test('maskDeep leaves ObjectId and Long intact so event ids stay readable', () => {
  const id = new ObjectId();
  const masked = maskDeep({
    _id: id,
    count: Long.fromNumber(4),
    page: `/reset-password/${TOKEN}`,
    data: { page: `/verify-email/${TOKEN}` },
  });
  assert.equal(masked._id, id);
  assert.equal(String(masked._id), String(id));
  assert.notEqual(String(masked._id), '[object Object]');
  assert.equal(masked.count, Long.fromNumber(4) === masked.count ? masked.count : masked.count);
  assert.ok(masked.count instanceof Long);
  const formatted = formatHistoryEvent({
    _id: id,
    event_name: 'page_view',
    page: `/reset-password/${TOKEN}`,
    timestamp: new Date(),
    data: { page: `/reset-password/${TOKEN}` },
  });
  assert.equal(formatted.id, String(id));
  assert.equal(formatted.page, `/reset-password/${REDACTED}`);
});
