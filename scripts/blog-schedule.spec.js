'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadExportedValues } = require('./angular-static');
const { pages, buildSitemap, render, renderNotFound } = require('./prerender-seo');
const { publishedBundle } = require('./write-published-posts');

const ROOT = path.join(__dirname, '..');
const schedule = loadExportedValues(path.join(ROOT, 'src/app/pages/blog/schedule.ts'));
const allPosts = require('../src/app/pages/blog/posts.json');
const bodies = require('../src/app/pages/blog/posts-content.json');
const template = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');

const BATCH = [
  ['2026-11-21', 'plausible-vs-pulzivo-vs-ga4', 'plausible vs ga4 for small sites'],
  ['2026-11-22', 'track-utm-campaigns', 'how to track utm campaigns'],
  ['2026-11-22', 'pulzivo-launch-offer', 'launch offer 50 percent off'],
  ['2026-11-23', 'core-web-vitals-for-site-owners', 'core web vitals lcp inp cls'],
  ['2026-11-24', 'what-cookieless-analytics-means', 'what cookieless analytics means'],
  ['2026-11-25', 'rage-clicks-and-dead-clicks', 'rage clicks and dead clicks'],
  ['2026-11-26', 'measure-form-abandonment', 'how to measure form abandonment'],
  ['2026-11-27', 'bounce-rate-without-ga4', 'bounce rate without google analytics'],
];

const NEXT_BATCH = [
  ['2026-11-28', 'add-analytics-to-wordpress-without-google', 'wordpress analytics without google analytics'],
  ['2026-11-29', 'add-analytics-to-shopify-without-ga4', 'shopify analytics without ga4'],
  ['2026-11-30', 'analytics-script-on-wix-squarespace-webflow', 'analytics script wix squarespace webflow'],
  ['2026-12-01', 'which-social-or-google-visit-reached-your-site', 'facebook instagram google business visit'],
  ['2026-12-02', 'track-phone-and-email-clicks', 'track phone and email clicks'],
  ['2026-12-03', 'exclude-your-own-visits', 'exclude your own visits'],
  ['2026-12-04', 'page-view-visitor-and-session', 'page view visitor session'],
];

const WEEKLY_BATCH = [
  ['2026-12-05', 'how-many-visitors-for-a-small-business', 'how many website visitors typical small business'],
  ['2026-12-06', 'analytics-for-a-freelancer-portfolio', 'analytics for a freelancer portfolio site'],
  ['2026-12-07', 'analytics-and-google-search-console', 'google search console vs website analytics'],
  ['2026-12-08', 'which-pages-people-actually-read', 'which pages do visitors read'],
  ['2026-12-09', 'traffic-but-no-enquiries', 'website traffic but no enquiries'],
  ['2026-12-10', 'check-if-a-website-change-worked', 'before and after a website change'],
  ['2026-12-11', 'what-direct-traffic-means', 'what direct traffic means'],
];

const SEO_BATCH = [
  ['2026-11-21', 'plausible-vs-fathom-vs-pulzivo', 'plausible vs fathom analytics'],
  ['2026-11-23', 'track-visitors-without-cookies', 'track website visitors without cookies'],
  ['2026-11-25', 'ga4-too-complicated-simple-alternatives', 'ga4 too complicated simple alternative'],
];

const DEC_BATCH = [
  ['2026-12-12', 'track-clicks-to-other-sites-and-downloads', 'track outbound link clicks and file downloads'],
  ['2026-12-13', 'find-missing-pages-people-opened', 'find 404 pages in website analytics'],
  ['2026-12-14', 'see-what-people-search-on-your-site', 'what people search on a small website'],
  ['2026-12-15', 'see-if-visitors-use-a-phone', 'mobile vs desktop website visitors'],
  ['2026-12-16', 'which-country-website-visitors-are-in', 'website visitors by country'],
  ['2026-12-17', 'set-a-simple-goal-on-a-small-site', 'track a thank you page goal'],
  ['2026-12-18', 'why-analytics-shows-no-visits', 'analytics installed but no visits'],
];

const PLAN_BATCH = [
  ['2026-12-19', 'add-analytics-to-a-plain-html-page', 'add analytics to an html website'],
  ['2026-12-20', 'track-a-qr-code-on-a-flyer', 'track qr code scans on a flyer or menu'],
  ['2026-12-21', 'what-10000-events-means', 'what counts as an analytics event'],
  ['2026-12-22', 'how-far-back-website-stats-go', 'how long website analytics keeps data'],
  ['2026-12-23', 'will-analytics-slow-your-site', 'does an analytics script slow a website'],
  ['2026-12-24', 'tell-if-your-website-hit-an-error', 'javascript errors on a small website'],
  ['2026-12-25', 'track-two-small-business-websites', 'track two websites in one analytics account'],
];

const YEAR_END_BATCH = [
  ['2026-12-26', 'track-email-newsletter-clicks', 'track email newsletter clicks to a website'],
  ['2026-12-27', 'entry-and-exit-pages-explained', 'entry pages vs exit pages'],
  ['2026-12-28', 'track-google-business-profile-website-clicks', 'track google business profile website clicks'],
  ['2026-12-29', 'export-website-analytics-csv-report', 'export website analytics csv report'],
  ['2026-12-30', 'why-website-traffic-dropped-suddenly', 'why website traffic dropped suddenly'],
  ['2026-12-31', 'check-your-website-stats-in-5-minutes-a-week', 'weekly analytics routine for small business'],
  ['2027-01-01', 'switch-from-google-analytics-to-simple-analytics', 'switch from google analytics to simple analytics'],
];

const INDIA_BATCH = [
  ['2026-12-31', 'simple-ga4-alternative-india', 'ga4 alternative in india'],
  ['2026-12-31', 'website-analytics-indian-small-business-d2c', 'website analytics for indian small business'],
  ['2026-12-31', 'pulzivo-vs-google-analytics-india', 'pulzivo vs google analytics india'],
];

const JAN_BATCH = [
  ['2027-01-02', 'add-analytics-to-blogger-without-google', 'add analytics to blogger without google'],
  ['2027-01-03', 'track-book-now-and-quote-button-clicks', 'track book now and quote button clicks'],
  ['2027-01-04', 'add-analytics-to-react-nextjs-or-angular', 'add analytics to react nextjs or angular'],
  ['2027-01-05', 'why-some-website-visits-are-not-counted', 'why some website visits are not counted'],
  ['2027-01-06', 'share-website-stats-with-a-client', 'share website stats with a client'],
  ['2027-01-07', 'keep-test-and-staging-visits-out-of-stats', 'keep test and staging visits out of stats'],
  ['2027-01-08', 'first-week-after-installing-website-analytics', 'first week after installing website analytics'],
];

function locCount(xml) {
  return [...xml.matchAll(/<loc>/g)].length;
}

function editorialLinks(html) {
  return [...String(html).matchAll(/href="(\/[^"]*)"/g)]
    .map((match) => match[1])
    .filter((href) => href !== '/signup' && !href.startsWith('/signup?'));
}

test('reading time is computed from the HTML at 225 wpm, rounded up, minimum 1', () => {
  assert.equal(schedule.WORDS_PER_MINUTE, 225);
  assert.ok(schedule.WORDS_PER_MINUTE >= 200 && schedule.WORDS_PER_MINUTE <= 230);
  assert.equal(schedule.readingMinutes('<p>one</p>'), 1);
  assert.equal(schedule.readingMinutes(`<p>${'word '.repeat(225)}</p>`), 1);
  assert.equal(schedule.readingMinutes(`<p>${'word '.repeat(226)}</p>`), 2);
  assert.equal(schedule.readingLabel('<p>one two</p>'), '1 min read');
  for (const post of allPosts) {
    assert.equal(post.minutes, undefined, `${post.slug} must not hard-code minutes`);
    const label = schedule.readingLabel(bodies[post.slug]);
    assert.match(label, /^\d+ min read$/);
  }
});

test('America/Toronto date and the 11:05 UTC deploy cutoff', () => {
  const prev = process.env.PULZIVO_AS_OF;
  delete process.env.PULZIVO_AS_OF;
  try {
    assert.equal(schedule.torontoDate(new Date('2026-11-21T04:30:00Z')), '2026-11-20');
    assert.equal(schedule.torontoDate(new Date('2026-11-21T05:30:00Z')), '2026-11-21');
    assert.equal(schedule.liveAsOf(new Date('2026-11-21T06:17:00Z')), '2026-11-20');
    assert.equal(schedule.liveAsOf(new Date('2026-11-21T11:04:00Z')), '2026-11-20');
    assert.equal(schedule.liveAsOf(new Date('2026-11-21T11:05:00Z')), '2026-11-21');
    assert.equal(schedule.liveAsOf(new Date('2026-11-20T21:10:00Z')), '2026-11-20');
    assert.equal(schedule.asOfDate(new Date('2026-11-21T04:30:00Z')), '2026-11-20');
  } finally {
    if (prev === undefined) delete process.env.PULZIVO_AS_OF;
    else process.env.PULZIVO_AS_OF = prev;
  }
});

test('PULZIVO_AS_OF overrides the clock and is how tests simulate a later day', () => {
  const prev = process.env.PULZIVO_AS_OF;
  process.env.PULZIVO_AS_OF = '2026-11-27';
  try {
    assert.equal(schedule.asOfDate(new Date('2026-11-20T15:00:00Z')), '2026-11-27');
    assert.equal(pages().filter((page) => page.post).length, 14);
    assert.equal(locCount(buildSitemap('2026-11-27')), 38);
  } finally {
    if (prev === undefined) delete process.env.PULZIVO_AS_OF;
    else process.env.PULZIVO_AS_OF = prev;
  }
});

test('2026-11-20 excludes the batch and 2026-11-27 includes it', () => {
  const early = pages('2026-11-20');
  const late = pages('2026-11-27');
  const earlySlugs = early.filter((page) => page.post).map((page) => page.post.slug);
  const lateSlugs = late.filter((page) => page.post).map((page) => page.post.slug);
  assert.deepEqual(earlySlugs, [
    'simple-google-analytics-alternative',
    'privacy-friendly-analytics-small-sites',
    'pulzivo-vs-ga4-vs-plausible-pricing',
  ]);
  assert.equal(early.length, 27);
  assert.equal(locCount(buildSitemap('2026-11-20', '2026-11-20')), 27);
  assert.equal(lateSlugs.length, 14);
  assert.equal(late.length, 38);
  assert.equal(locCount(buildSitemap('2026-11-27', '2026-11-27')), 38);
  for (const [, slug] of BATCH) {
    assert.equal(early.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(late.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-11-20', '2026-11-20'), new RegExp(slug));
    assert.match(buildSitemap('2026-11-27', '2026-11-27'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, early.find((page) => page.path === ''), '2026-11-20');
  for (const [, slug] of BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('each batch post appears on its publishDate and not the day before', () => {
  for (const [date, slug] of [...BATCH, ...NEXT_BATCH, ...WEEKLY_BATCH, ...DEC_BATCH, ...SEO_BATCH, ...PLAN_BATCH, ...YEAR_END_BATCH, ...JAN_BATCH]) {
    const previous = schedule.shiftIsoDate(date, -1);
    assert.equal(pages(previous).some((page) => page.path === `blog/${slug}`), false, previous);
    assert.equal(pages(date).some((page) => page.path === `blog/${slug}`), true, date);
    const page = pages(date).find((item) => item.path === `blog/${slug}`);
    const html = render(template, page, date);
    assert.match(html, new RegExp(`"datePublished": "${date}"|"datePublished":"${date}"`));
    assert.match(html, new RegExp(`<link rel="canonical" href="https://pulzivo.com/blog/${slug}">`));
    assert.match(html, /<span class="reading-time">\d+ min read<\/span>/);
    const hrefs = [...html.matchAll(/href="\/blog\/([^"]+)"/g)].map((match) => match[1]);
    const live = new Set(pages(date).filter((item) => item.post).map((item) => item.post.slug));
    for (const linked of hrefs) {
      assert.equal(live.has(linked), true, `${slug} on ${date} links to unpublished ${linked}`);
    }
  }
});

test('new articles are 900-1500 words, titled, described, and linked', () => {
  const titles = new Set(allPosts.map((post) => post.title));
  assert.equal(titles.size, allPosts.length);
  for (const [date, slug, keyword] of [...BATCH, ...NEXT_BATCH, ...WEEKLY_BATCH, ...DEC_BATCH, ...SEO_BATCH, ...PLAN_BATCH, ...YEAR_END_BATCH, ...INDIA_BATCH, ...JAN_BATCH]) {
    const post = allPosts.find((item) => item.slug === slug);
    assert.ok(post, slug);
    assert.equal(post.publishDate, date);
    assert.equal(post.date, date);
    assert.equal(post.keyword, undefined, 'keyword stays out of the public post object');
    assert.ok(keyword.length > 0);
    assert.ok(post.title.length > 0 && post.title.length <= 60, `${slug} title ${post.title.length}`);
    assert.ok(post.description.length > 0 && post.description.length <= 155, `${slug} description ${post.description.length}`);
    const html = bodies[slug];
    const words = schedule.wordCount(html);
    assert.ok(words >= 900 && words <= 1500, `${slug} is ${words} words`);
    assert.match(html, /<h2>/);
    assert.match(html, /<h3>/);
    const links = editorialLinks(html);
    assert.ok(links.length >= 2 && links.length <= 4, `${slug} has ${links.length} editorial links: ${links.join(', ')}`);
    assert.match(html, /href="\/signup"/);
    assert.doesNotMatch(html, /GDPR|CCPA|cookie banner/i);
    assert.doesNotMatch(html, /(?<![0-9])5\s*[Kk][Bb]\b/);
    assert.doesNotMatch(html, /today only|hurry|last chance|only \d+ left|countdown/i);
    if (/events a month|events\/month/i.test(html)) assert.match(html, /10,000 events/);
  }
});

test('existing posts show a computed reading time in the prerendered header', () => {
  const page = pages('2026-11-20').find((item) => item.path === 'blog/simple-google-analytics-alternative');
  const html = render(template, page, '2026-11-20');
  const label = schedule.readingLabel(bodies[page.post.slug]);
  assert.match(html, new RegExp(`<span class="reading-time">${label}</span>`));
  assert.match(html, /<time datetime="2026-10-29">2026-10-29<\/time>/);
  const index = render(template, pages('2026-11-20').find((item) => item.path === 'blog'), '2026-11-20');
  const indexBody = visibleHtml(index);
  assert.match(indexBody, /<time datetime="2026-10-29">Oct 29, 2026<\/time>/);
  assert.doesNotMatch(indexBody, /min read/);
});

test('the Angular snapshot committed for 2026-11-20 omits future posts', () => {
  const bundle = publishedBundle('2026-11-20');
  const later = publishedBundle('2026-11-27');
  const posts = require('../src/app/pages/blog/published-posts.json');
  const content = require('../src/app/pages/blog/published-content.json');
  assert.deepEqual(posts, bundle.posts);
  assert.deepEqual(content, bundle.content);
  assert.equal(bundle.posts.length, 3);
  assert.equal(later.posts.length, 14);
  assert.equal(later.content['bounce-rate-without-ga4']?.includes('<h2>'), true);
  assert.equal(bundle.content['bounce-rate-without-ga4'], undefined);
  const routes = fs.readFileSync(path.join(ROOT, 'src/app/app.routes.ts'), 'utf8');
  const blog = fs.readFileSync(path.join(ROOT, 'src/app/pages/blog/blog.ts'), 'utf8');
  const post = fs.readFileSync(path.join(ROOT, 'src/app/pages/blog/blog-post.ts'), 'utf8');
  assert.match(routes, /published-posts\.json/);
  assert.doesNotMatch(routes, /blog\/posts\.json/);
  assert.match(blog, /published-posts\.json/);
  assert.match(blog, /formatPublishDate/);
  assert.match(blog, /latestPosts/);
  assert.match(post, /published-content\.json/);
  assert.doesNotMatch(post, /posts-content\.json/);
});

function visibleHtml(html) {
  const start = html.indexOf('<div class="prerendered">');
  const hidden = html.indexOf('<nav class="prerendered-nav');
  assert.ok(start !== -1 && hidden > start, 'prerendered body missing');
  return html.slice(start, hidden);
}

function linkedPaths(html) {
  return [...String(html).matchAll(/href="([^"]+)"/g)].map((match) => {
    const pathName = match[1].split('?')[0].split('#')[0];
    if (!pathName.startsWith('/')) return null;
    const trimmed = pathName.replace(/\/$/, '');
    return trimmed || '/';
  }).filter(Boolean);
}

test('the week of 2026-11-28 is one new post per day and stays unpublished on 2026-11-27', () => {
  const days = NEXT_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [NEXT_BATCH.find(([day]) => day === date)[1]]);
  const before = pages('2026-11-27');
  const after = pages('2026-12-04');
  assert.equal(before.filter((page) => page.post).length, 14);
  assert.equal(before.length, 38);
  assert.equal(locCount(buildSitemap('2026-11-27', '2026-11-27')), 38);
  assert.equal(after.filter((page) => page.post).length, 21);
  assert.equal(after.length, 45);
  assert.equal(locCount(buildSitemap('2026-12-04', '2026-12-04')), 45);
  for (const [, slug] of NEXT_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-11-27', '2026-11-27'), new RegExp(slug));
    assert.match(buildSitemap('2026-12-04', '2026-12-04'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2026-11-27');
  for (const [, slug] of NEXT_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('the week of 2026-12-05 is one new post per day and stays unpublished on 2026-12-04', () => {
  const days = WEEKLY_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [WEEKLY_BATCH.find(([day]) => day === date)[1]]);
  const before = pages('2026-12-04');
  const after = pages('2026-12-11');
  assert.equal(before.filter((page) => page.post).length, 21);
  assert.equal(before.length, 45);
  assert.equal(locCount(buildSitemap('2026-12-04', '2026-12-04')), 45);
  assert.equal(after.filter((page) => page.post).length, 28);
  assert.equal(after.length, 52);
  assert.equal(locCount(buildSitemap('2026-12-11', '2026-12-11')), 52);
  for (const [, slug] of WEEKLY_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-12-04', '2026-12-04'), new RegExp(slug));
    assert.match(buildSitemap('2026-12-11', '2026-12-11'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2026-12-04');
  for (const [, slug] of WEEKLY_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('the week of 2026-12-12 is one new post per day and stays unpublished on 2026-12-11', () => {
  const days = DEC_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [DEC_BATCH.find(([day]) => day === date)[1]]);
  const before = pages('2026-12-11');
  const after = pages('2026-12-18');
  assert.equal(before.filter((page) => page.post).length, 28);
  assert.equal(before.length, 52);
  assert.equal(locCount(buildSitemap('2026-12-11', '2026-12-11')), 52);
  assert.equal(after.filter((page) => page.post).length, 35);
  assert.equal(after.length, 59);
  assert.equal(locCount(buildSitemap('2026-12-18', '2026-12-18')), 59);
  for (const [, slug] of DEC_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-12-11', '2026-12-11'), new RegExp(slug));
    assert.match(buildSitemap('2026-12-18', '2026-12-18'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2026-12-11');
  for (const [, slug] of DEC_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('the week of 2026-12-19 is one new post per day and stays unpublished on 2026-12-18', () => {
  const days = PLAN_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [PLAN_BATCH.find(([day]) => day === date)[1]]);
  const before = pages('2026-12-18');
  const after = pages('2026-12-25');
  assert.equal(before.filter((page) => page.post).length, 35);
  assert.equal(before.length, 59);
  assert.equal(locCount(buildSitemap('2026-12-18', '2026-12-18')), 59);
  assert.equal(after.filter((page) => page.post).length, 42);
  assert.equal(after.length, 66);
  assert.equal(locCount(buildSitemap('2026-12-25', '2026-12-25')), 66);
  for (const [, slug] of PLAN_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-12-18', '2026-12-18'), new RegExp(slug));
    assert.match(buildSitemap('2026-12-25', '2026-12-25'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2026-12-18');
  for (const [, slug] of PLAN_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('the week of 2026-12-26 is one new post per day and stays unpublished on 2026-12-25', () => {
  const days = YEAR_END_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [YEAR_END_BATCH.find(([day]) => day === date)[1], ...INDIA_BATCH.filter(([day]) => day === date).map(([, slug]) => slug)]);
  const before = pages('2026-12-25');
  const after = pages('2027-01-01');
  assert.equal(before.filter((page) => page.post).length, 42);
  assert.equal(before.length, 66);
  assert.equal(locCount(buildSitemap('2026-12-25', '2026-12-25')), 66);
  assert.equal(after.filter((page) => page.post).length, 52);
  assert.equal(after.length, 76);
  assert.equal(locCount(buildSitemap('2027-01-01', '2027-01-01')), 76);
  for (const [, slug] of YEAR_END_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2026-12-25', '2026-12-25'), new RegExp(slug));
    assert.match(buildSitemap('2027-01-01', '2027-01-01'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2026-12-25');
  for (const [, slug] of YEAR_END_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('the week of 2027-01-02 is one new post per day and stays unpublished on 2027-01-01', () => {
  const days = JAN_BATCH.map(([date]) => date);
  assert.deepEqual(days, [
    '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08',
  ]);
  const byDay = new Map();
  for (const post of allPosts) {
    const list = byDay.get(post.publishDate) || [];
    list.push(post.slug);
    byDay.set(post.publishDate, list);
  }
  for (const date of days) assert.deepEqual(byDay.get(date), [JAN_BATCH.find(([day]) => day === date)[1]]);
  const before = pages('2027-01-01');
  const after = pages('2027-01-08');
  assert.equal(before.filter((page) => page.post).length, 52);
  assert.equal(before.length, 76);
  assert.equal(locCount(buildSitemap('2027-01-01', '2027-01-01')), 76);
  assert.equal(after.filter((page) => page.post).length, 59);
  assert.equal(after.length, 83);
  assert.equal(locCount(buildSitemap('2027-01-08', '2027-01-08')), 83);
  for (const [, slug] of JAN_BATCH) {
    assert.equal(before.some((page) => page.path === `blog/${slug}`), false, slug);
    assert.equal(after.some((page) => page.path === `blog/${slug}`), true, slug);
    assert.doesNotMatch(buildSitemap('2027-01-01', '2027-01-01'), new RegExp(slug));
    assert.match(buildSitemap('2027-01-08', '2027-01-08'), new RegExp(`<loc>https://pulzivo.com/blog/${slug}</loc>`));
  }
  const home = render(template, before.find((page) => page.path === ''), '2027-01-01');
  for (const [, slug] of JAN_BATCH) {
    assert.equal(home.includes(`/blog/${slug}`), false, `homepage nav leaked ${slug}`);
  }
});

test('no future-dated article appears in homepage links or the sitemap', () => {
  for (const asOf of ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-27', '2026-11-28', '2026-12-04', '2026-12-05', '2026-12-11', '2026-12-12', '2026-12-18']) {
    const published = schedule.publishedPosts(allPosts, asOf);
    const future = allPosts.filter((post) => !published.some((item) => item.slug === post.slug));
    const homePage = pages(asOf).find((page) => page.path === '');
    const home = render(template, homePage, asOf);
    const sitemap = buildSitemap(asOf, asOf);
    const visible = visibleHtml(home);
    const section = visible.match(/<section\b[^>]*id="latest-articles"[^>]*>[\s\S]*?<\/section>/);
    assert.ok(section, `homepage is missing Latest articles on ${asOf}`);
    assert.match(section[0], /<h2>Latest articles<\/h2>/);
    const linked = [...section[0].matchAll(/href="\/blog\/([^"?#]+)"/g)].map((match) => match[1]);
    const expected = schedule.latestPosts(published, 3).map((post) => post.slug);
    assert.deepEqual(linked, expected, asOf);
    assert.ok(linked.length > 0 && linked.length <= 3, asOf);
    for (const slug of linked) {
      assert.equal(published.some((post) => post.slug === slug), true, slug);
    }
    for (const post of future) {
      assert.equal(home.includes(`/blog/${post.slug}`), false, `${post.slug} leaked onto the homepage as of ${asOf}`);
      assert.equal(sitemap.includes(`/blog/${post.slug}`), false, `${post.slug} leaked into the sitemap as of ${asOf}`);
      assert.equal(sitemap.includes(post.slug), false, `${post.slug} leaked into the sitemap as of ${asOf}`);
    }
    for (const post of published) {
      assert.match(sitemap, new RegExp(`<loc>https://pulzivo.com/blog/${post.slug}</loc>`));
    }
  }
});

test('publish dates format without changing the calendar day', () => {
  for (const post of allPosts) {
    assert.equal(schedule.formatPublishDate(post.publishDate), schedule.formatPublishDate(post.date));
  }
  assert.equal(schedule.formatPublishDate('2026-10-29'), 'Oct 29, 2026');
  assert.equal(schedule.formatPublishDate('2026-12-01'), 'Dec 1, 2026');
});

test('the blog index links every published post with a plain href', () => {
  for (const asOf of ['2026-11-20', '2026-11-22', '2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18']) {
    const published = schedule.publishedPosts(allPosts, asOf);
    const index = render(template, pages(asOf).find((page) => page.path === 'blog'), asOf);
    const visible = visibleHtml(index);
    for (const post of published) {
      assert.match(visible, new RegExp(`<a href="/blog/${post.slug}">[\\s\\S]*${post.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
    for (const post of allPosts) {
      if (published.some((item) => item.slug === post.slug)) continue;
      assert.equal(index.includes(`/blog/${post.slug}`), false, `${post.slug} leaked into the blog index as of ${asOf}`);
    }
  }
});

test('the blog index is a title list and keeps future posts out', () => {
  const asOf = '2026-12-12';
  const published = schedule.publishedPosts(allPosts, asOf);
  const index = render(template, pages(asOf).find((page) => page.path === 'blog'), asOf);
  const visible = visibleHtml(index);
  assert.match(visible, /<h1>Blog<\/h1>/);
  assert.match(visible, /Practical guides on simple, privacy-friendly web analytics\./);
  assert.match(visible, /class="post-list"/);
  assert.doesNotMatch(visible, /post-cover|post-card|radial-gradient|min read/);
  assert.doesNotMatch(visible, /<img[\s>]/);
  assert.doesNotMatch(visible, /<h2>December 2026<\/h2>/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/app/pages/blog/blog.ts'), 'utf8'), /queryParamMap|layout/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/app/pages/blog/blog.html'), 'utf8'), /layout/);
  const newest = schedule.latestPosts(published, published.length)[0];
  const title = newest.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(visible, new RegExp(`<a href="/blog/${newest.slug}">[\\s\\S]*${title}`));
  assert.match(
    visible,
    new RegExp(`<time datetime="${newest.publishDate}">${schedule.formatPublishDate(newest.publishDate)}</time>`),
  );
  assert.equal(visible.includes(newest.description), false);
  assert.equal(visible.includes('/blog/why-analytics-shows-no-visits'), false);
  assert.equal(published.some((post) => post.slug === 'why-analytics-shows-no-visits'), false);
});

test('topic groups name real posts once, and install guides link to each other', () => {
  const slugs = new Set(allPosts.map((post) => post.slug));
  const seen = new Set();
  assert.ok(schedule.TOPIC_GROUPS.length >= 2);
  for (const group of schedule.TOPIC_GROUPS) {
    assert.ok(group.length >= 2, group.join(','));
    for (const slug of group) {
      assert.equal(slugs.has(slug), true, slug);
      assert.equal(seen.has(slug), false, `duplicate topic slug ${slug}`);
      seen.add(slug);
    }
  }
  const published = schedule.publishedPosts(allPosts, '2026-12-18');
  const related = schedule.relatedPosts(published, 'add-analytics-to-wordpress-without-google', 3)
    .map((post) => post.slug);
  assert.deepEqual(related.slice(0, 2), [
    'analytics-script-on-wix-squarespace-webflow',
    'add-analytics-to-shopify-without-ga4',
  ]);
});

test('posts carry breadcrumbs and product markup stays on home and pricing', () => {
  const home = render(template, pages('2026-11-20').find((page) => page.path === ''), '2026-11-20');
  const pricing = render(template, pages('2026-11-20').find((page) => page.path === 'pricing'), '2026-11-20');
  const features = render(template, pages('2026-11-20').find((page) => page.path === 'features'), '2026-11-20');
  const post = pages('2026-11-20').find((page) => page.post);
  const article = render(template, post, '2026-11-20');
  assert.match(home, /"@type": "SoftwareApplication"/);
  assert.match(pricing, /"@type": "SoftwareApplication"/);
  assert.doesNotMatch(features, /"@type": "SoftwareApplication"/);
  assert.doesNotMatch(article, /"@type": "SoftwareApplication"/);
  assert.doesNotMatch(home, /SearchAction/);
  assert.match(article, /"@type":\s*"BlogPosting"/);
  assert.match(article, /"image":\["https:\/\/pulzivo\.com\/og-image\.png"\]/);
  assert.match(article, /"@type": "BreadcrumbList"/);
  assert.match(article, /"name": "Home"/);
  assert.match(article, /"name": "Blog"/);
  const visible = visibleHtml(article);
  assert.match(visible, /<nav class="post-crumb" aria-label="Breadcrumb">/);
  assert.match(visible, new RegExp(`<span aria-current="page">${post.post.title}</span>`));
  assert.match(visible, /<a href="\/features">Features<\/a>/);
  assert.match(visible, /<a href="\/pricing">Pricing<\/a>/);
  const missing = renderNotFound(template);
  assert.match(missing, /<title>Page not found \| Pulzivo Analytics<\/title>/);
  assert.match(missing, /<meta name="robots" content="noindex, follow">/);
  assert.match(missing, /<meta name="pulzivo:404" content="true">/);
  assert.match(missing, /<h1>Page not found<\/h1>/);
  assert.doesNotMatch(missing, /<link rel="canonical"/);
  assert.doesNotMatch(missing, /application\/ld\+json/);
  assert.doesNotMatch(missing, /SearchAction/);
  assert.doesNotMatch(buildSitemap('2026-11-20'), /404\.html/);
  const terms = pages('2026-11-20').find((page) => page.path === 'terms');
  assert.ok(terms.description.length >= 120 && terms.description.length <= 160, terms.description.length);
});

test('each article ends with related published posts and a soft start-free link', () => {
  for (const asOf of ['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18']) {
    const published = schedule.publishedPosts(allPosts, asOf);
    for (const page of pages(asOf).filter((item) => item.post)) {
      const html = render(template, page, asOf);
      const visible = visibleHtml(html);
      const article = visible.match(/<article[\s\S]*?<\/article>/);
      assert.ok(article, page.path);
      assert.match(article[0], /<nav class="post-related" aria-label="Related articles"><h2>Related articles<\/h2>/);
      assert.match(article[0], /<aside class="post-cta">[\s\S]*<h2>Start free<\/h2>[\s\S]*<a href="\/signup">Start free<\/a>/);
      assert.doesNotMatch(article[0], /today only|hurry|last chance|only \d+ left|countdown/i);
      const related = article[0].match(/<nav class="post-related"[\s\S]*?<\/nav>/);
      const slugs = [...related[0].matchAll(/href="\/blog\/([^"]+)"/g)].map((match) => match[1]);
      const expected = schedule.relatedPosts(published, page.post.slug, 3).map((post) => post.slug);
      assert.deepEqual(slugs, expected, `${page.path} on ${asOf}`);
      assert.equal(slugs.includes(page.post.slug), false);
      assert.ok(slugs.length >= 2 && slugs.length <= 3, `${page.path} has ${slugs.length} related`);
      for (const slug of slugs) {
        assert.equal(published.some((post) => post.slug === slug), true, slug);
      }
    }
  }
});

test('docs and the UTM article link the builder in the prerendered body', () => {
  const asOf = '2026-11-22';
  const docs = render(template, pages(asOf).find((page) => page.path === 'docs'), asOf);
  const docsBody = visibleHtml(docs).replace(/<header[\s\S]*?<\/header>/, '').replace(/<footer[\s\S]*?<\/footer>/, '');
  assert.match(docsBody, /<a href="\/tools\/utm-builder">free UTM builder<\/a>/);
  const article = render(template, pages(asOf).find((page) => page.path === 'blog/track-utm-campaigns'), asOf);
  const body = visibleHtml(article).match(/<article[\s\S]*?<\/article>/)[0];
  assert.match(body, /<a href="\/tools\/utm-builder">UTM campaign URL builder<\/a>/);
});

test('every sitemap URL has a visible inbound link from another prerendered page', () => {
  const asOf = '2026-11-27';
  const list = pages(asOf);
  const rendered = list.map((page) => ({ page, html: visibleHtml(render(template, page, asOf)) }));
  for (const target of list) {
    const want = target.path ? `/${target.path}` : '/';
    const from = rendered.filter(({ page, html }) => page.path !== target.path && linkedPaths(html).includes(want));
    assert.ok(from.length > 0, `${want} has no visible inbound <a href>`);
  }
  const footer = fs.readFileSync(path.join(ROOT, 'src/app/layout/footer/footer.html'), 'utf8');
  for (const pathName of ['/blog', '/tools/utm-builder', '/use-cases', '/ga4-alternative', '/cookieless-analytics', '/compare/plausible', '/compare/fathom', '/compare/google-analytics', '/compare/simple-analytics']) {
    assert.match(footer, new RegExp(`routerLink="${pathName}"`));
  }
});

test('the daily deploy keeps the cPanel hardening and does not pin the sitemap', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-cpanel.yml'), 'utf8');
  assert.match(yml, /cron:\s*'5 11 \* \* \*'/);
  assert.match(yml, /permissions:\s*\n\s*contents:\s*read/);
  assert.match(yml, /actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
  assert.match(yml, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.match(yml, /SamKirkland\/FTP-Deploy-Action@a51268f67f6605236975928ae28b0f7e9971d50a/);
  assert.match(yml, /scripts\/clear-ftp-sync-state\.py/);
  assert.match(yml, /scripts\/deploy-verify\.js/);
  assert.match(yml, /protocol: ftp/);
  assert.doesNotMatch(yml, /PULZIVO_AS_OF\s*[:=]/);
  const verify = fs.readFileSync(path.join(ROOT, 'scripts/deploy-verify.js'), 'utf8');
  assert.match(verify, /pulzivo-should-not-exist\.html/);
  assert.match(verify, /urlsFromSitemap/);
});

test('India articles publish with metadata, blog index links and sitemap entries', () => {
  const day = '2026-12-31';
  const previous = '2026-12-30';
  const index = visibleHtml(render(template, pages(day).find((page) => page.path === 'blog'), day));
  const sitemap = buildSitemap(day, day);
  for (const [, slug] of INDIA_BATCH) {
    const post = allPosts.find((item) => item.slug === slug);
    const page = pages(day).find((item) => item.path === 'blog/' + slug);
    assert.ok(page, slug);
    assert.equal(pages(previous).some((item) => item.path === 'blog/' + slug), false);
    const html = render(template, page, day);
    assert.ok(html.includes('<link rel="canonical" href="https://pulzivo.com/blog/' + slug + '">'));
    assert.ok(html.includes('<meta name="description" content="' + post.description.replace(/&/g, '&amp;') + '">'));
    assert.match(html, /<meta property="og:title"/);
    assert.ok(index.includes('<a href="/blog/' + slug + '">'));
    assert.ok(sitemap.includes('<loc>https://pulzivo.com/blog/' + slug + '</loc>'));
    assert.doesNotMatch(buildSitemap(previous, previous), new RegExp(slug));
    assert.doesNotMatch(bodies[slug], /DPDP|GDPR|CCPA|cookie banner/i);
    const live = new Set(pages(day).filter((item) => item.post).map((item) => item.post.slug));
    for (const match of html.matchAll(/href="\/blog\/([^"]+)"/g)) {
      assert.equal(live.has(match[1]), true, slug + ' links to unpublished ' + match[1]);
    }
  }
});
