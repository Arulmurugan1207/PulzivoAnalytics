'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { canonicalSourceName } = require('./sources');
const { referrerIdentity, classifySource } = require('./query');

const cases = require('./test-fixtures/source-name-cases.json');

test('canonicalSourceName maps aliases and hosts case-insensitively (shared table)', () => {
  for (const [name, inputs] of Object.entries(cases)) {
    for (const input of inputs) assert.strictEqual(canonicalSourceName(input), name, input);
  }
});

test('referrerIdentity merges utm tokens with their referrer host', () => {
  const viaUtm = referrerIdentity({ attribution: { utm_source: 'ig' } });
  const viaHost = referrerIdentity({ attribution: { referrer: 'https://l.instagram.com/' } });
  assert.strictEqual(viaUtm.name, 'Instagram');
  assert.strictEqual(viaHost.name, 'Instagram');
  assert.strictEqual(viaHost.host, 'l.instagram.com');
  assert.strictEqual(referrerIdentity({ attribution: { utm_source: 'copy' } }).name, 'Copied link');
  assert.strictEqual(referrerIdentity({}).name, 'Direct');
  assert.strictEqual(classifySource({ attribution: { utm_source: 'yt' } }), 'Social Media');
  assert.strictEqual(classifySource({ attribution: { utm_source: 'brave' } }), 'Organic Search');
});

test('social hosts match on host or subdomain boundaries, not substrings', () => {
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 't.co' } }), 'Social Media');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'www.t.co' } }), 'Social Media');
  assert.strictEqual(classifySource({ attribution: { referrer: 'https://t.co/abc' } }), 'Social Media');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'l.instagram.com' } }), 'Social Media');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'chatgpt.com' } }), 'AI Assistant');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'chat.openai.com' } }), 'AI Assistant');
  assert.strictEqual(classifySource({ attribution: { utm_source: 'chatgpt' } }), 'AI Assistant');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'perplexity.ai' } }), 'AI Assistant');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'fox.com' } }), 'Referral');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'nott.co.example' } }), 'Referral');
  assert.strictEqual(classifySource({ attribution: { referrer_domain: 'myfacebook.com' } }), 'Referral');
  assert.strictEqual(referrerIdentity({ attribution: { referrer_domain: 'chatgpt.com' } }).name, 'ChatGPT');
  assert.strictEqual(referrerIdentity({ attribution: { referrer_domain: 'chatgpt.com' } }).channel, 'AI Assistant');
});
