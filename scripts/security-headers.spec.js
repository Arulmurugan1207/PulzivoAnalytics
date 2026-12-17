'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const HTACCESS = path.join(ROOT, 'public', '.htaccess');
const INDEX = path.join(ROOT, 'src', 'index.html');
const DIST_INDEX = path.join(ROOT, 'dist', 'simpletrack-prime-ng', 'browser', 'index.html');
const DIST_HTACCESS = path.join(ROOT, 'dist', 'simpletrack-prime-ng', 'browser', '.htaccess');

function inlineScripts(html) {
  const found = [];
  const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html))) {
    const attrs = match[1] || '';
    if (/type\s*=\s*["'][^"']*["']/i.test(attrs)) continue;
    found.push(match[2]);
  }
  return found;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

// Inline event handlers are attributes on a start tag. CSP hashes that
// attribute value (after HTML decoding). Searching the file as text also
// matches the same characters inside a blog code sample, where the element
// is escaped and the browser never creates the attribute.
function eventHandlerValues(html) {
  const values = [];
  const len = html.length;
  let i = 0;
  while (i < len) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (html[i] !== '<') {
      i++;
      continue;
    }
    if (html.startsWith('</', i) || html.startsWith('<!', i) || html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    const tag = readStartTag(html, i);
    if (!tag) {
      i++;
      continue;
    }
    for (const [name, value] of tag.attrs) {
      if (/^on[a-z]+$/i.test(name)) values.push(value);
    }
    i = tag.end;
    if (tag.name === 'script' || tag.name === 'style') {
      const close = new RegExp(`</${tag.name}\\b`, 'i').exec(html.slice(i));
      i = close ? i + close.index : len;
    }
  }
  return values;
}

function readStartTag(html, start) {
  let i = start + 1;
  const nameMatch = /^([A-Za-z][\w:-]*)/.exec(html.slice(i));
  if (!nameMatch) return null;
  const name = nameMatch[1].toLowerCase();
  i += nameMatch[1].length;
  const attrs = [];
  while (i < html.length) {
    i = skipWs(html, i);
    if (i >= html.length) return null;
    if (html[i] === '>') return { name, attrs, end: i + 1 };
    if (html[i] === '/' && html[i + 1] === '>') return { name, attrs, end: i + 2 };
    const attrNameMatch = /^([^\s"'>=/]+)/.exec(html.slice(i));
    if (!attrNameMatch) return null;
    const attrName = attrNameMatch[1];
    i += attrName.length;
    i = skipWs(html, i);
    let value = '';
    if (html[i] === '=') {
      i = skipWs(html, i + 1);
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, i + 1);
        if (end === -1) return null;
        value = html.slice(i + 1, end);
        i = end + 1;
      } else {
        const unquoted = /^([^\s"'=<>`]+)/.exec(html.slice(i));
        value = unquoted ? unquoted[1] : '';
        i += value.length;
      }
      value = decodeHtmlAttr(value);
    }
    attrs.push([attrName, value]);
  }
  return null;
}

function skipWs(html, i) {
  while (i < html.length && ' \n\r\t\f'.includes(html[i])) i++;
  return i;
}

function decodeHtmlAttr(value) {
  return value.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-z]+));/gi, (all, hex, dec, named) => {
    if (hex) return fromCodePoint(parseInt(hex, 16), all);
    if (dec) return fromCodePoint(parseInt(dec, 10), all);
    const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    return map[named.toLowerCase()] || all;
  });
}

function fromCodePoint(cp, fallback) {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(cp);
  } catch {
    return fallback;
  }
}

test('index.html has one classic inline script and the CSP hash matches it', () => {
  const html = fs.readFileSync(INDEX, 'utf8');
  const scripts = inlineScripts(html);
  assert.equal(scripts.length, 1, 'expected the tracker loader and no other classic inline scripts');
  const hash = sha256(scripts[0]);
  const htaccess = fs.readFileSync(HTACCESS, 'utf8');
  assert.match(htaccess, new RegExp(`'sha256-${hash.replace(/\+/g, '\\+')}'`));
  assert.match(htaccess, /Content-Security-Policy "/);
  assert.doesNotMatch(htaccess, /Content-Security-Policy-Report-Only/);
  assert.doesNotMatch(htaccess, /script-src[^;"]*'unsafe-inline'/);
  assert.match(htaccess, /'unsafe-hashes'/);
  assert.doesNotMatch(htaccess, /unsafe-eval/);
  assert.match(htaccess, /style-src 'self' 'unsafe-inline'/);
  assert.match(htaccess, /font-src 'self' https:\/\/fonts\.gstatic\.com data:/);
  assert.match(htaccess, /img-src 'self' data: blob: https:\/\/www\.google\.com https:\/\/\*\.gstatic\.com/);
});

test('security headers are enforcing and HSTS is not preloaded', () => {
  const htaccess = fs.readFileSync(HTACCESS, 'utf8');
  const required = [
    'Header always set Strict-Transport-Security "max-age=31536000"',
    'Header always set X-Content-Type-Options "nosniff"',
    'Header always set X-Frame-Options "DENY"',
    'Header always set Referrer-Policy "strict-origin-when-cross-origin"',
    'Header always set Permissions-Policy "accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()"',
    "connect-src 'self' https://analytics-dot-node-server-apis.ue.r.appspot.com https://pulzivo-analytics-api-167308220305.us-east1.run.app",
    'https://cdn.pulzivo.com',
    "frame-ancestors 'none'",
    "default-src 'self'",
  ];
  for (const line of required) {
    assert.ok(htaccess.includes(line), `missing: ${line}`);
  }
  const hsts = htaccess.match(/Strict-Transport-Security "([^"]*)"/);
  assert.ok(hsts, 'HSTS header missing');
  assert.equal(hsts[1], 'max-age=31536000');
});

test('server-side scripts and unknown html do not fall through to the SPA', () => {
  const htaccess = fs.readFileSync(HTACCESS, 'utf8');
  const php = htaccess.indexOf('php\\d*|phtml|phar|phps');
  const google = htaccess.indexOf('google[^/]*\\.html$');
  const missingHtml = htaccess.indexOf('RewriteRule \\.html?$ - [R=404,L,NC]');
  const spa = htaccess.indexOf('RewriteRule ^(signup|register|reset-password|dashboard|demo|share)(/.*)?$ index.html [L]');
  const unknown = htaccess.indexOf('RewriteRule . - [R=404,L]');
  assert.ok(php > 0 && php < spa, 'php denial must run before the SPA fallback');
  assert.ok(google > 0 && google < spa, 'google*.html denial must run before the SPA fallback');
  assert.ok(missingHtml > 0 && missingHtml < spa, 'missing html 404 must run before the SPA fallback');
  assert.ok(spa > 0 && unknown > spa, 'unknown paths 404 after known app routes are rewritten');
  assert.match(htaccess, /RemoveHandler \.php/);
  assert.match(htaccess, /Header set X-Robots-Tag "noindex, nofollow" env=REDIRECT_PZ_NOINDEX/);
  assert.match(htaccess, /ErrorDocument 404 \/404\.html/);
  assert.match(htaccess, /RewriteRule \^404\\\.html\$ - \[L\]/);
  // Existing behaviour the rest of the site depends on.
  assert.match(htaccess, /DirectorySlash Off/);
  assert.match(htaccess, /RewriteRule \^sitemap\\\.xml\$ - \[L\]/);
  assert.match(htaccess, /RewriteRule \^robots\\\.txt\$ - \[L\]/);
  assert.match(htaccess, /RewriteRule \^tools\/\?\$ https:\/\/pulzivo\.com\/tools\/utm-builder \[R=301,L\]/);
  assert.match(htaccess, /RewriteRule \^google-analytics-alternative\/\?\$ https:\/\/pulzivo\.com\/ga4-alternative \[R=301,L\]/);
  assert.match(htaccess, /Header set X-Robots-Tag "noindex, nofollow" env=PZ_NOINDEX/);
  assert.match(htaccess, /Header set Cache-Control "no-cache, must-revalidate"/);
});

test('event-handler scan reads start-tag attributes only', () => {
  const html = [
    `<link rel="stylesheet" href="app.css" media="print" onload="this.media='all'">`,
    '<pre><code>&lt;a href="tel:+14165550199"',
    `   onclick="if (window.PulzivoAnalytics) PulzivoAnalytics('event', 'phone_click')"&gt;Call&lt;/a&gt;</code></pre>`,
    `<script>var example = '<button onclick="alert(1)"></button>';</script>`,
    '<!-- <div onclick="alert(2)"></div> -->',
    '<a href="tel:+14165550199"',
    `   onclick="if (window.PulzivoAnalytics) PulzivoAnalytics('event', 'phone_click')">Call</a>`,
    '<button onclick="if (a > b) go()">Go</button>',
    '<img src=x onerror=broken>',
    `<link onload="this.media=&#39;all&#39;">`,
  ].join('\n');
  assert.deepEqual(eventHandlerValues(html), [
    "this.media='all'",
    "if (window.PulzivoAnalytics) PulzivoAnalytics('event', 'phone_click')",
    'if (a > b) go()',
    'broken',
    "this.media='all'",
  ]);
  assert.deepEqual(eventHandlerValues(`<style>a { content: "<div onclick='x'>"; }</style>`), []);
});

test('phone and email article shows the click sample as text, not a handler', () => {
  const content = require('../src/app/pages/blog/posts-content.json');
  const html = content['track-phone-and-email-clicks'];
  assert.match(html, /phone_click/);
  assert.match(html, /onclick=/);
  assert.deepEqual(eventHandlerValues(`<article>${html}</article>`), []);
});

test('built index.html keeps the same inline script when a build is present', () => {
  if (!fs.existsSync(DIST_INDEX)) {
    return;
  }
  const source = inlineScripts(fs.readFileSync(INDEX, 'utf8'));
  const built = inlineScripts(fs.readFileSync(DIST_INDEX, 'utf8'));
  assert.deepEqual(built, source);
  const htaccess = fs.readFileSync(DIST_HTACCESS, 'utf8');
  assert.equal(htaccess, fs.readFileSync(HTACCESS, 'utf8'));
  const handlers = new Set();
  for (const file of fs.readdirSync(path.dirname(DIST_INDEX), { recursive: true })) {
    if (!String(file).endsWith('.html')) continue;
    const html = fs.readFileSync(path.join(path.dirname(DIST_INDEX), file), 'utf8');
    for (const handler of eventHandlerValues(html)) handlers.add(handler);
  }
  assert.ok(handlers.has("this.media='all'"), 'expected the Angular stylesheet onload handler');
  for (const handler of handlers) {
    const hash = sha256(handler);
    assert.ok(htaccess.includes(`'sha256-${hash}'`), `CSP is missing the hash for on*="${handler}"`);
  }
});
