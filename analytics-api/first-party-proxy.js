'use strict';

/**
 * First-party (same-domain) proxy support.
 *
 * A customer can serve the tracker and forward events from their own domain
 * (e.g. https://theirsite.com/pz/e -> /analytics/log). The request then reaches
 * Cloud Run from the customer's proxy, so req.ip is the proxy's address, and every
 * visitor of that site would share one rate-limit bucket.
 *
 * The proxy may pass the visitor address in X-PZ-Client-IP. That header is trusted
 * only when the request also carries X-PZ-Proxy-Key equal to a key derived for the
 * site's API key:
 *
 *   proxyKey = base64url(HMAC-SHA256(FIRST_PARTY_PROXY_SECRET, "pz-proxy:" + apiKey))[0..32)
 *
 * The master secret lives only on the API. Each site gets its own derived key, kept
 * server-side in the customer's proxy config, so one leak cannot spoof other sites,
 * and the public API key alone cannot be used to forge the header. Without
 * FIRST_PARTY_PROXY_SECRET, or with a missing/wrong key, the headers are ignored and
 * req.ip stays what the Google front end reported (unchanged behaviour).
 *
 * X-Forwarded-For and CF-Connecting-IP sent by callers are never trusted directly.
 */

const crypto = require('crypto');
const net = require('net');

const PROXY_KEY_HEADER = 'x-pz-proxy-key';
const CLIENT_IP_HEADER = 'x-pz-client-ip';

function deriveProxyKey(secret, apiKey) {
  if (!secret || !apiKey) return '';
  return crypto.createHmac('sha256', String(secret)).update('pz-proxy:' + String(apiKey)).digest('base64url').slice(0, 32);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function cleanIp(value) {
  let ip = String(value || '').split(',')[0].trim();
  if (ip.startsWith('[')) ip = ip.slice(1, ip.indexOf(']') > 0 ? ip.indexOf(']') : undefined);
  // IPv4 with port
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.split(':')[0];
  if (ip.toLowerCase().startsWith('::ffff:') && net.isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return net.isIP(ip) ? ip : '';
}

function requestApiKey(req) {
  const q = (req.query && (req.query.apiKey || req.query.apikey)) || req.headers['x-api-key'] || '';
  if (q) return String(q).trim();
  const m = /^\/api-keys\/([^/]+)\/validate$/.exec(req.path || '');
  return m ? decodeURIComponent(m[1]) : '';
}

/**
 * Returns the visitor IP when the request comes through a trusted first-party proxy,
 * otherwise ''.
 */
function proxiedClientIp(req, secret = process.env.FIRST_PARTY_PROXY_SECRET) {
  if (!secret) return '';
  const presented = req.headers[PROXY_KEY_HEADER];
  if (!presented) return '';
  const expected = deriveProxyKey(secret, requestApiKey(req));
  if (!expected || !safeEqual(presented, expected)) return '';
  return cleanIp(req.headers[CLIENT_IP_HEADER]);
}

/** Express middleware: make req.ip the visitor IP for trusted proxied requests. */
function firstPartyProxyIp(req, _res, next) {
  try {
    const ip = proxiedClientIp(req);
    if (ip) {
      Object.defineProperty(req, 'ip', { configurable: true, get: () => ip });
      req.firstPartyProxied = true;
    }
  } catch (_e) { /* never block ingest */ }
  next();
}

module.exports = { deriveProxyKey, proxiedClientIp, firstPartyProxyIp, cleanIp, PROXY_KEY_HEADER, CLIENT_IP_HEADER };
