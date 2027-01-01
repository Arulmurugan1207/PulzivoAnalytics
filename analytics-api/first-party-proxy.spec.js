'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deriveProxyKey, proxiedClientIp, firstPartyProxyIp, cleanIp } = require('./first-party-proxy');

const SECRET = 'test-master-secret';
const KEY = 'PULZ-PRD-TESTKEY';

function req(headers = {}, query = { apiKey: KEY }, path = '/analytics/log') {
  return { headers, query, path, ip: '198.51.100.1' };
}

test('derived proxy key is stable per site and differs between sites', () => {
  const a = deriveProxyKey(SECRET, KEY);
  assert.equal(a, deriveProxyKey(SECRET, KEY));
  assert.equal(a.length, 32);
  assert.notEqual(a, deriveProxyKey(SECRET, 'PULZ-PRD-OTHER'));
  assert.notEqual(a, deriveProxyKey('other-secret', KEY));
});

test('trusted proxy key + client IP is accepted', () => {
  const r = req({ 'x-pz-proxy-key': deriveProxyKey(SECRET, KEY), 'x-pz-client-ip': '203.0.113.7' });
  assert.equal(proxiedClientIp(r, SECRET), '203.0.113.7');
});

test('wrong key, another site key, or no secret configured is ignored', () => {
  const good = deriveProxyKey(SECRET, KEY);
  assert.equal(proxiedClientIp(req({ 'x-pz-proxy-key': 'nope', 'x-pz-client-ip': '203.0.113.7' }), SECRET), '');
  assert.equal(proxiedClientIp(req({ 'x-pz-proxy-key': deriveProxyKey(SECRET, 'OTHER'), 'x-pz-client-ip': '203.0.113.7' }), SECRET), '');
  assert.equal(proxiedClientIp(req({ 'x-pz-proxy-key': good, 'x-pz-client-ip': '203.0.113.7' }), ''), '');
  // public API key itself is not a valid proxy key
  assert.equal(proxiedClientIp(req({ 'x-pz-proxy-key': KEY, 'x-pz-client-ip': '203.0.113.7' }), SECRET), '');
});

test('plain X-Forwarded-For / CF-Connecting-IP are never trusted', () => {
  assert.equal(proxiedClientIp(req({ 'x-forwarded-for': '203.0.113.7', 'cf-connecting-ip': '203.0.113.8' }), SECRET), '');
  const r = req({ 'x-pz-proxy-key': deriveProxyKey(SECRET, KEY), 'cf-connecting-ip': '203.0.113.8' });
  assert.equal(proxiedClientIp(r, SECRET), '');
});

test('invalid client IP is ignored; IPv6 and mapped IPv4 are normalized', () => {
  const good = deriveProxyKey(SECRET, KEY);
  assert.equal(proxiedClientIp(req({ 'x-pz-proxy-key': good, 'x-pz-client-ip': 'not-an-ip' }), SECRET), '');
  assert.equal(cleanIp('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(cleanIp('2001:db8::1'), '2001:db8::1');
  assert.equal(cleanIp('203.0.113.7:4444'), '203.0.113.7');
});

test('middleware overrides req.ip only for trusted requests', () => {
  const prev = process.env.FIRST_PARTY_PROXY_SECRET;
  process.env.FIRST_PARTY_PROXY_SECRET = SECRET;
  try {
    const trusted = req({ 'x-pz-proxy-key': deriveProxyKey(SECRET, KEY), 'x-pz-client-ip': '203.0.113.7' });
    let called = false;
    firstPartyProxyIp(trusted, {}, () => { called = true; });
    assert.ok(called);
    assert.equal(trusted.ip, '203.0.113.7');
    assert.equal(trusted.firstPartyProxied, true);

    const spoof = req({ 'x-pz-client-ip': '203.0.113.7', 'x-forwarded-for': '203.0.113.9' });
    firstPartyProxyIp(spoof, {}, () => {});
    assert.equal(spoof.ip, '198.51.100.1');
  } finally {
    if (prev === undefined) delete process.env.FIRST_PARTY_PROXY_SECRET;
    else process.env.FIRST_PARTY_PROXY_SECRET = prev;
  }
});
