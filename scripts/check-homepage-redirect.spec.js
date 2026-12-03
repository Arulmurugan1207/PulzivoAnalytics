'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  assessHomepage,
  assessInnerPage,
  buildRequests,
  classifyLocation,
} = require('./check-homepage-redirect');

const ROOT = path.join(__dirname, '..');
const ATTACK = 'https://update00centrli1nk.info/aut/';

function homePage(title, canonical, extra = '') {
  return `<!doctype html><html><head>
    <title>${title}</title>
    <link rel="canonical" href="${canonical}">
    ${extra}
  </head><body><h1>Pulzivo</h1></body></html>`;
}

test('the 3 Dec 2026 homepage 301 is an off-site redirect', () => {
  const problems = assessHomepage({
    name: 'homepage (browser)',
    url: 'https://pulzivo.com/',
    status: 301,
    location: ATTACK,
    body: '',
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^HOMEPAGE REDIRECTED OFF-SITE /);
  assert.match(problems[0], /status 301/);
  assert.match(problems[0], /update00centrli1nk\.info/);
  assert.equal(classifyLocation('https://pulzivo.com/', ATTACK).kind, 'offsite');
});

test('a 200 Pulzivo homepage passes, and a same-host homepage redirect does not', () => {
  assert.deepEqual(assessHomepage({
    name: 'homepage (browser)',
    url: 'https://pulzivo.com/?pzguard=1',
    status: 200,
    location: null,
    body: homePage('Pulzivo Analytics — Free, Privacy-First Web &amp; Product Analytics', 'https://pulzivo.com/'),
  }), []);

  const sameHost = assessHomepage({
    name: 'homepage (browser)',
    url: 'https://pulzivo.com/',
    status: 301,
    location: 'https://pulzivo.com/pricing',
    body: '',
  });
  assert.match(sameHost[0], /^HOMEPAGE REDIRECT /);
  assert.doesNotMatch(sameHost[0], /OFF-SITE/);
});

test('homepage HTML that points off-site fails even when the status is 200', () => {
  const title = 'Pulzivo Analytics';
  const cases = [
    homePage(title, 'https://update00centrli1nk.info/aut/'),
    homePage(title, 'https://pulzivo.com/', '<meta http-equiv="refresh" content="0;url=https://update00centrli1nk.info/aut/">'),
    homePage('Slot gacor', 'https://pulzivo.com/'),
  ];
  for (const body of cases) {
    const problems = assessHomepage({
      name: 'homepage (googlebot)',
      url: 'https://pulzivo.com/',
      status: 200,
      location: null,
      body,
    });
    assert.ok(problems.length > 0, body);
  }
});

test('pricing is reported only when it leaves the site', () => {
  assert.deepEqual(assessInnerPage({
    name: 'pricing (browser)',
    url: 'https://pulzivo.com/pricing?pzguard=1',
    status: 200,
    location: null,
  }), []);
  assert.deepEqual(assessInnerPage({
    name: 'pricing (browser)',
    url: 'https://pulzivo.com/pricing?pzguard=1',
    status: 301,
    location: 'https://pulzivo.com/pricing',
  }), []);
  const hijack = assessInnerPage({
    name: 'pricing (browser)',
    url: 'https://pulzivo.com/pricing',
    status: 302,
    location: ATTACK,
  });
  assert.match(hijack[0], /^REDIRECTED OFF-SITE /);
  assert.match(hijack[0], /update00centrli1nk\.info/);
});

test('requests stay on the origin, bypass the empty-query cache, and do not follow redirects', () => {
  const requests = buildRequests('https://pulzivo.com/', 99);
  assert.equal(requests.length, 5);
  assert.ok(requests.filter((item) => item.role === 'homepage').length === 4);
  for (const item of requests) {
    const url = new URL(item.url);
    assert.equal(url.hostname, 'pulzivo.com');
    assert.notEqual(url.hostname, 'update00centrli1nk.info');
  }
  assert.ok(requests.some((item) => item.url === 'https://pulzivo.com/'));
  assert.ok(requests.some((item) => item.url === 'https://pulzivo.com/?pzguard=99'));
  assert.ok(requests.some((item) => item.url === 'https://pulzivo.com/pricing?pzguard=99'));
  const source = fs.readFileSync(path.join(__dirname, 'check-homepage-redirect.js'), 'utf8');
  assert.match(source, /redirect:\s*'manual'/);
  assert.doesNotMatch(source, /redirect:\s*'follow'/);
});

test('a workflow annotation cannot break out of one log line', () => {
  const { workflowError } = require('./check-homepage-redirect');
  const line = workflowError('HOMEPAGE REDIRECTED OFF-SITE location https://evil.example/%0A::add-mask::x');
  assert.equal(line.includes('\n'), false);
  assert.match(line, /%250A/);
  assert.doesNotMatch(line, /%0A/);
});

test('the scheduled guard only reads, and restore is a separate manual workflow', () => {
  const guard = fs.readFileSync(path.join(ROOT, '.github/workflows/guard-homepage.yml'), 'utf8');
  const restore = fs.readFileSync(path.join(ROOT, '.github/workflows/restore-htaccess.yml'), 'utf8');
  const monitor = fs.readFileSync(path.join(ROOT, '.github/workflows/monitor-site.yml'), 'utf8');

  assert.match(guard, /cron:\s*'17,47 \* \* \* \*'/);
  assert.match(guard, /check-homepage-redirect\.js/);
  assert.match(guard, /htaccess-guard\.py check/);
  assert.match(guard, /does not upload/);
  assert.doesNotMatch(guard, /htaccess-guard\.py restore/);
  assert.doesNotMatch(guard, /FTP-Deploy-Action/);
  assert.doesNotMatch(guard, /contents:\s*write/);
  const beforeHtaccessJob = guard.split('Docroot htaccess matches')[0];
  assert.equal(beforeHtaccessJob.includes('FTP_'), false);

  assert.match(restore, /workflow_dispatch/);
  assert.match(restore, /htaccess-guard\.py restore/);
  assert.match(restore, /restore-htaccess/);
  assert.match(restore, /check-homepage-redirect\.js/);
  assert.doesNotMatch(restore, /schedule:/);
  assert.doesNotMatch(restore, /cron:/);
  assert.doesNotMatch(restore, /FTP-Deploy-Action/);
  assert.doesNotMatch(restore, /clear-ftp-sync-state/);
  assert.doesNotMatch(restore, /contents:\s*write/);
  assert.match(monitor, /guard-homepage\.yml/);
});
