'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CRAWLER_UA_PATTERN, isCrawlerUserAgent } = require('./bots');

const CRAWLERS = [
  'Mediapartners-Google',
  'Mozilla/5.0 (compatible; Mediapartners-Google/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'AdsBot-Google (+http://www.google.com/adsbot.html)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/128.0.0.0 Safari/537.36',
  'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
  'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
];

const HUMANS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/530.0.0.40.73;FBBV/812345678;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.7;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]',
  'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/530.0.0.48.74;]',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0.21.88 (iPhone15,3; iOS 18_6; en_US; en; scale=3.00; 1290x2796; 812345678)',
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 Instagram 400.0.0.45.110 Android',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/11.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.30.1',
  'Mozilla/5.0 (Linux; Android 12; 2201117TG) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 trill_340302 BytedanceWebview/d8a21c6',
  'Mozilla/5.0 (Linux; Android 9; CUBOT X19) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/13.50.0.43 (like Safari/8617.1.17.10.12, panda)',
];

test('known crawlers match', () => {
  for (const ua of CRAWLERS) assert.equal(isCrawlerUserAgent(ua), true, ua);
});

test('real browsers and in-app browsers (FBAN/FBAV, Instagram, ...) do not match', () => {
  for (const ua of HUMANS) assert.equal(isCrawlerUserAgent(ua), false, ua);
  assert.equal(isCrawlerUserAgent(''), false);
  assert.equal(isCrawlerUserAgent(undefined), false);
});

test('tracker and dashboard crawler patterns stay in sync with the API list', () => {
  const copies = [
    path.join(__dirname, '..', 'public', 'pulzivo-analytics.js'),
    path.join(__dirname, '..', 'src', 'app', 'pages', 'dashboard', 'events', 'visit-source.ts'),
  ];
  for (const file of copies) {
    const text = fs.readFileSync(file, 'utf8');
    const m = text.match(/const CRAWLER_UA_PATTERN =\s*((?:'[^']*'\s*\+?\s*)+);/);
    assert.ok(m, `CRAWLER_UA_PATTERN not found in ${file}`);
    // eslint-disable-next-line no-new-func
    const copy = Function(`return ${m[1]};`)();
    assert.equal(copy, CRAWLER_UA_PATTERN, file);
  }
});

test('rate guard drops a visitor flooding events, not normal visitors', () => {
  const { createRateGuard } = require('./bots');
  let t = 0;
  const guard = createRateGuard({ limit: 5, windowMs: 1000, now: () => t });
  const ev = (uid) => ({ apiKey: 'K', user_id: uid, event_name: 'click' });
  assert.equal(guard([ev('a'), ev('a'), ev('a')]).kept.length, 3);
  const out = guard([ev('a'), ev('a'), ev('a'), ev('b')]);
  assert.equal(out.kept.length, 3);
  assert.equal(out.dropped, 1);
  assert.equal(guard([{ apiKey: 'K', event_name: 'x' }]).kept.length, 1);
  t = 1000;
  assert.equal(guard([ev('a')]).kept.length, 1);
});

test('withCrawlerFlag uses userAgent then ua and leaves Cubot unflagged', () => {
  const { withCrawlerFlag } = require('./bots');
  assert.equal(withCrawlerFlag({ data: { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } }).is_crawler, true);
  assert.equal(withCrawlerFlag({ data: { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' } }).is_crawler, true);
  assert.equal(withCrawlerFlag({ data: { userAgent: 'Mozilla/5.0 (Linux; Android 12; CUBOT P50) Chrome/120.0.0.0' } }).is_crawler, undefined);
  assert.equal(withCrawlerFlag({ data: {} }).is_crawler, undefined);
});

test('backfill refuses to run without --confirm and does not print a URI', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, 'scripts', 'backfill-is-crawler.js');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, MONGODB_URI: 'mongodb://user:secret@example.invalid:27017' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--confirm/);
  assert.equal(`${result.stdout}${result.stderr}`.includes('secret'), false);
  assert.equal(`${result.stdout}${result.stderr}`.includes('mongodb://'), false);
});

test('jsdom and Cypress user agents are treated as automation', () => {
  assert.equal(isCrawlerUserAgent('Mozilla/5.0 (linux) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/22.1.0'), true);
  assert.equal(isCrawlerUserAgent('Mozilla/5.0 Chrome/120 Cypress/13.6.0 Electron/27'), true);
});
