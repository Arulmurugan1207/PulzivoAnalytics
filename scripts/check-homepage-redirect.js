'use strict';

/**
 * Fail when the homepage sends the browser off pulzivo.com.
 *
 * Does not follow redirects. On 3 December 2026, https://pulzivo.com/
 * returned 301 to https://update00centrli1nk.info/aut/ while inner pages
 * stayed on the site. The 6-hour site integrity job follows redirects and
 * was already failing on an undeployed blog post, so that 301 did not
 * stand out. This script checks the homepage strictly and /pricing only
 * for an off-site redirect.
 *
 * A dropped connection is retried twice, 25 seconds apart. A response that is
 * already an off-site redirect, a wrong canonical, or any other homepage
 * problem is not retried: those are the hijack signals.
 *
 * Usage: node scripts/check-homepage-redirect.js [--origin https://pulzivo.com]
 */

const { USER_AGENTS, extractTitle, linkHrefs } = require('./site-integrity');

const ALLOWED_HOST = 'pulzivo.com';
const FETCH_RETRIES = 2;
const FETCH_RETRY_DELAY_MS = 25000;

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

function classifyLocation(requestUrl, location) {
  if (location == null || String(location).trim() === '') return { kind: 'missing' };
  let parsed;
  try {
    parsed = new URL(location, requestUrl);
  } catch {
    return { kind: 'unparseable', href: String(location) };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { kind: 'unsafe', href: parsed.href };
  }
  if (parsed.hostname !== ALLOWED_HOST) return { kind: 'offsite', href: parsed.href };
  return { kind: 'onsite', href: parsed.href };
}

function refreshUrls(html) {
  const urls = [];
  const tags = String(html).match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!/\bhttp-equiv\s*=\s*["']?\s*refresh\b/i.test(tag)) continue;
    const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (!content) continue;
    const urlMatch = content[1].match(/url\s*=\s*([^;]+)/i);
    if (!urlMatch) continue;
    urls.push(urlMatch[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  return urls;
}

function locationText(where, location) {
  return where.href || location || '(none)';
}

function assessHomepage({ name, url, status, location, body }) {
  const where = classifyLocation(url, location);
  const redirected = status === 0 || (status >= 300 && status < 400);
  if (redirected) {
    const offsite = where.kind === 'offsite' || where.kind === 'unsafe' || where.kind === 'unparseable';
    const label = offsite ? 'HOMEPAGE REDIRECTED OFF-SITE' : 'HOMEPAGE REDIRECT';
    return [`${label} ${name} status ${status} location ${locationText(where, location)}`];
  }
  if (status !== 200) return [`${name} status ${status}`];

  const problems = [];
  if (where.kind === 'offsite' || where.kind === 'unsafe' || where.kind === 'unparseable') {
    problems.push(`HOMEPAGE REDIRECTED OFF-SITE ${name} status ${status} location ${locationText(where, location)}`);
  }
  const title = extractTitle(body || '');
  if (!title.includes('Pulzivo')) {
    problems.push(`${name} title ${JSON.stringify(title)} does not mention Pulzivo`);
  }
  const canonicals = linkHrefs(body || '', 'canonical');
  if (!canonicals.length) problems.push(`${name} missing canonical`);
  for (const href of canonicals) {
    const target = classifyLocation(url, href);
    if (target.kind !== 'onsite') {
      problems.push(`HOMEPAGE REDIRECTED OFF-SITE ${name} canonical ${locationText(target, href)}`);
      continue;
    }
    const pathName = new URL(target.href).pathname.replace(/\/+$/, '') || '/';
    if (pathName !== '/') problems.push(`${name} canonical path ${pathName}`);
  }
  for (const refresh of refreshUrls(body || '')) {
    const target = classifyLocation(url, refresh);
    if (target.kind !== 'onsite') {
      problems.push(`HOMEPAGE REDIRECTED OFF-SITE ${name} meta refresh ${locationText(target, refresh)}`);
    }
  }
  return problems;
}

function assessInnerPage({ name, url, status, location }) {
  const where = classifyLocation(url, location);
  const redirected = status === 0 || (status >= 300 && status < 400);
  const offsite = where.kind === 'offsite' || where.kind === 'unsafe' || where.kind === 'unparseable';
  if (redirected && offsite) {
    return [`REDIRECTED OFF-SITE ${name} status ${status} location ${locationText(where, location)}`];
  }
  if (!redirected && offsite) {
    return [`REDIRECTED OFF-SITE ${name} status ${status} location ${locationText(where, location)}`];
  }
  return [];
}

function buildRequests(origin, stamp) {
  const root = String(origin).replace(/\/$/, '');
  const home = [
    { role: 'homepage', name: 'homepage', url: `${root}/` },
    { role: 'homepage', name: 'homepage cache-bust', url: `${root}/?pzguard=${stamp}` },
  ];
  const requests = [];
  for (const [label, userAgent] of Object.entries(USER_AGENTS)) {
    for (const item of home) {
      requests.push({ ...item, name: `${item.name} (${label})`, userAgent });
    }
  }
  requests.push({
    role: 'inner',
    name: 'pricing (browser)',
    url: `${root}/pricing?pzguard=${stamp}`,
    userAgent: USER_AGENTS.browser,
  });
  return requests;
}

function problemsFor(request, response) {
  const input = {
    name: request.name,
    url: request.url,
    status: response.status,
    location: response.location,
    body: response.body,
  };
  return request.role === 'homepage' ? assessHomepage(input) : assessInnerPage(input);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch each request. A thrown fetch error is retried FETCH_RETRIES times.
 * An HTTP response is judged once, including 301s and spam canonicals.
 */
async function runChecks({
  origin,
  stamp,
  fetchImpl = fetchManual,
  sleep = delay,
  retries = FETCH_RETRIES,
  retryDelayMs = FETCH_RETRY_DELAY_MS,
} = {}) {
  const requests = buildRequests(origin, stamp);
  const problems = [];
  const rows = [];
  for (const request of requests) {
    let response = null;
    let attempt = 0;
    for (;;) {
      try {
        response = await fetchImpl(request.url, request.userAgent);
        break;
      } catch (error) {
        if (attempt >= retries) {
          const problem = `${request.name} fetch failed: ${error.message}`;
          problems.push(problem);
          rows.push({ request, problems: [problem] });
          break;
        }
        attempt += 1;
        const seconds = Math.round(retryDelayMs / 1000);
        console.error(
          `${request.name} fetch failed (${error.message}); retry ${attempt} of ${retries} in ${seconds}s`,
        );
        await sleep(retryDelayMs);
      }
    }
    if (!response) continue;
    const found = problemsFor(request, response);
    rows.push({ request, problems: found });
    for (const problem of found) problems.push(problem);
  }
  return { problems, rows, requests };
}

async function fetchManual(url, userAgent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    const body = response.status === 200 ? await response.text() : '';
    return { status: response.status, location: response.headers.get('location'), body };
  } finally {
    clearTimeout(timer);
  }
}

function workflowError(problem) {
  // GitHub treats %0A inside a ::command as a newline.
  return String(problem).replace(/\s+/g, ' ').replace(/%/g, '%25').slice(0, 500);
}

function cacheNote(rows) {
  const bustClean = rows
    .filter((row) => row.request.role === 'homepage' && row.request.url.includes('pzguard='))
    .every((row) => row.problems.length === 0);
  const bareDirty = rows.some((row) => row.request.url.endsWith('/') && row.problems.length > 0);
  if (bustClean && bareDirty) {
    return 'The cache-bust homepage is clean and the bare URL is not. LiteSpeed may still be serving a cached redirect. public/.htaccess allows a 10 minute cache when the query string is empty.';
  }
  return '';
}

async function main() {
  const origin = arg('--origin', 'https://pulzivo.com');
  const { problems, rows, requests } = await runChecks({ origin, stamp: Date.now() });
  const note = cacheNote(rows);
  if (note) console.error(note);
  if (problems.length) {
    console.error(`Homepage redirect check failed (${problems.length}):`);
    for (const problem of problems) {
      console.error(`- ${problem}`);
      console.error(`::error::${workflowError(problem)}`);
    }
    process.exit(1);
  }
  console.log(`Homepage redirect check ok: ${requests.length} responses, no off-site redirect.`);
}

module.exports = {
  FETCH_RETRIES,
  FETCH_RETRY_DELAY_MS,
  assessHomepage,
  assessInnerPage,
  buildRequests,
  classifyLocation,
  problemsFor,
  refreshUrls,
  runChecks,
  workflowError,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
