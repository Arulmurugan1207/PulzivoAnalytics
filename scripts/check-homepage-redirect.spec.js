'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  FETCH_RETRIES,
  FETCH_RETRY_DELAY_MS,
  assessHomepage,
  assessInnerPage,
  buildRequests,
  classifyLocation,
  runChecks,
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

function cleanHome() {
  return {
    status: 200,
    location: null,
    body: homePage('Pulzivo Analytics — Free, Privacy-First Web &amp; Product Analytics', 'https://pulzivo.com/'),
  };
}

test('a homepage fetch error is retried twice, then a later success passes', async () => {
  assert.equal(FETCH_RETRIES, 2);
  assert.ok(FETCH_RETRY_DELAY_MS >= 20000 && FETCH_RETRY_DELAY_MS <= 30000);
  let calls = 0;
  const sleeps = [];
  const result = await runChecks({
    origin: 'https://pulzivo.com',
    stamp: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      if (calls <= FETCH_RETRIES) {
        const error = new Error('fetch failed');
        error.cause = 'connect ETIMEDOUT';
        throw error;
      }
      return cleanHome();
    },
  });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(sleeps, [FETCH_RETRY_DELAY_MS, FETCH_RETRY_DELAY_MS]);
  assert.equal(calls, FETCH_RETRIES + result.requests.length);
});

test('a homepage fetch error that persists after two retries still fails', async () => {
  const sleeps = [];
  const result = await runChecks({
    origin: 'https://pulzivo.com',
    stamp: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      throw new Error('fetch failed');
    },
  });
  assert.equal(result.problems.length, result.requests.length);
  for (const problem of result.problems) assert.match(problem, /fetch failed: fetch failed/);
  assert.equal(sleeps.length, result.requests.length * FETCH_RETRIES);
  assert.ok(sleeps.every((ms) => ms === FETCH_RETRY_DELAY_MS));
});

test('an off-site redirect or a spam canonical is not treated as a transient fetch error', async () => {
  const sleeps = [];
  let calls = 0;
  const hijack = await runChecks({
    origin: 'https://pulzivo.com',
    stamp: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      return { status: 301, location: ATTACK, body: '' };
    },
  });
  assert.equal(sleeps.length, 0);
  assert.equal(calls, hijack.requests.length);
  assert.ok(hijack.problems.some((problem) => /^HOMEPAGE REDIRECTED OFF-SITE /.test(problem)));
  assert.ok(hijack.problems.some((problem) => /update00centrli1nk\.info/.test(problem)));

  calls = 0;
  const spam = await runChecks({
    origin: 'https://pulzivo.com',
    stamp: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      return {
        status: 200,
        location: null,
        body: homePage('Pulzivo Analytics', ATTACK),
      };
    },
  });
  assert.equal(sleeps.length, 0);
  assert.equal(calls, spam.requests.length);
  assert.ok(spam.problems.some((problem) => /canonical/.test(problem) && /update00centrli1nk\.info/.test(problem)));
});

test('an HTTP error status is not retried', async () => {
  const sleeps = [];
  let calls = 0;
  const result = await runChecks({
    origin: 'https://pulzivo.com',
    stamp: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      return { status: 503, location: null, body: '' };
    },
  });
  assert.equal(sleeps.length, 0);
  assert.equal(calls, result.requests.length);
  assert.ok(result.problems.some((problem) => /status 503/.test(problem)));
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

test('the guard waits out a deploy and restore will not upload during one', () => {
  const guard = fs.readFileSync(path.join(ROOT, '.github/workflows/guard-homepage.yml'), 'utf8');
  const restore = fs.readFileSync(path.join(ROOT, '.github/workflows/restore-htaccess.yml'), 'utf8');
  const deploy = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-cpanel.yml'), 'utf8');

  assert.match(guard, /workflow_run:/);
  assert.match(guard, /workflows:\s*\["Deploy to cPanel"\]/);
  assert.match(guard, /types:\s*\[completed\]/);
  assert.match(guard, /workflow_run\.conclusion == 'success'/);
  assert.match(guard, /python3 scripts\/htaccess-guard\.py wait-for-deploy\n/);
  assert.match(guard, /needs:\s*deploy-quiet/);
  assert.match(guard, /actions:\s*read/);
  assert.match(guard, /group:\s*homepage-htaccess-guard/);
  assert.match(guard, /cancel-in-progress:\s*false/);
  assert.doesNotMatch(guard, /cancel-in-progress:\s*true/);
  assert.doesNotMatch(guard, /--require-quiet/);
  const waitAt = guard.indexOf('python3 scripts/htaccess-guard.py wait-for-deploy');
  const checkAt = guard.indexOf('check-homepage-redirect.js');
  const htaccessAt = guard.indexOf('htaccess-guard.py check');
  assert.ok(waitAt !== -1 && waitAt < checkAt && waitAt < htaccessAt);

  assert.doesNotMatch(deploy, /homepage-htaccess-guard/);
  assert.doesNotMatch(deploy, /cancel-in-progress:\s*true/);

  assert.match(restore, /python3 scripts\/htaccess-guard\.py wait-for-deploy --require-quiet/);
  assert.ok(
    restore.indexOf('wait-for-deploy --require-quiet') < restore.indexOf('htaccess-guard.py restore'),
  );
  assert.doesNotMatch(restore, /workflow_run:/);
  assert.doesNotMatch(restore, /schedule:/);
  assert.match(restore, /actions:\s*read/);
});
