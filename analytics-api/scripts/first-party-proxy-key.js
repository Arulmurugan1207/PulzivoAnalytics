#!/usr/bin/env node
'use strict';
// Print the first-party proxy key for one site's API key.
// Usage: FIRST_PARTY_PROXY_SECRET=... node scripts/first-party-proxy-key.js PULZ-PRD-XXXX
// Give the result to the customer to store as a server-side secret in their proxy
// (e.g. Cloudflare Worker secret PZ_PROXY_KEY). Never put it in page code.
const { deriveProxyKey } = require('../first-party-proxy');
const apiKey = process.argv[2];
const secret = process.env.FIRST_PARTY_PROXY_SECRET;
if (!apiKey || !secret) {
  console.error('Usage: FIRST_PARTY_PROXY_SECRET=... node scripts/first-party-proxy-key.js <apiKey>');
  process.exit(1);
}
console.log(deriveProxyKey(secret, apiKey));
