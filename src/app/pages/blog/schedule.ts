/**
 * Blog schedule and reading time.
 *
 * publishDate is a calendar day in America/Toronto. A post is included in the
 * build (routes, prerendered HTML, blog index, sitemap, related links) only
 * when publishDate <= that Toronto day.
 *
 * PULZIVO_AS_OF=YYYY-MM-DD overrides the clock. Tests set it. The deploy
 * workflow must not, or a future article would ship early.
 *
 * Reading time follows the dev.to pattern: words in the article HTML divided
 * by 225 words per minute (inside the 200–230 band), rounded up, minimum 1.
 * It is computed from the HTML, never stored as a hand-written number.
 */

const WORDS_PER_MINUTE = 225;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type Dated = { publishDate?: string; date?: string };

function readAsOfOverride(): string | null {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const value = env?.['PULZIVO_AS_OF'];
  if (value && ISO_DAY.test(value)) return value;
  return null;
}

/** Calendar day in America/Toronto, or PULZIVO_AS_OF when a test sets it. */
function asOfDate(now: Date = new Date()): string {
  return readAsOfOverride() ?? torontoDate(now);
}

function torontoDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function shiftIsoDate(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

/**
 * The latest publishDate the live site should already be serving.
 *
 * The deploy cron is 11:05 UTC (about 6:05 AM America/Toronto in winter).
 * At that hour Toronto is still on the same calendar day as UTC, and that
 * run is what adds today's article. Before 11:05 UTC the last scheduled
 * deploy published the previous UTC date.
 */
function liveAsOf(now: Date = new Date()): string {
  const override = readAsOfOverride();
  if (override) return override;
  const utc = now.toISOString().slice(0, 10);
  const deployed = now.getUTCHours() > 11 || (now.getUTCHours() === 11 && now.getUTCMinutes() >= 5);
  return deployed ? utc : shiftIsoDate(utc, -1);
}

function publishDay(post: Dated): string {
  const day = post.publishDate || post.date || '';
  return ISO_DAY.test(day) ? day : '';
}

function isPublished(post: Dated, asOf?: string): boolean {
  const day = publishDay(post);
  if (!day) return false;
  return day <= (asOf ?? asOfDate());
}

function publishedPosts<T extends Dated>(posts: readonly T[], asOf?: string): T[] {
  const day = asOf ?? asOfDate();
  return posts.filter((post) => isPublished(post, day));
}

/** Newest published posts first. Same-day posts keep their existing order. */
function latestPosts<T extends Dated>(posts: readonly T[], limit = 3): T[] {
  const cap = limit > 0 ? limit : 0;
  return posts
    .map((post, index) => ({ post, index }))
    .sort((a, b) => {
      const byDay = publishDay(b.post).localeCompare(publishDay(a.post));
      return byDay || a.index - b.index;
    })
    .slice(0, cap)
    .map((item) => item.post);
}

/**
 * Posts that should link to each other. A new article can ship without a group;
 * it then links to the newest other published posts.
 */
const TOPIC_GROUPS: readonly (readonly string[])[] = [
  ['simple-google-analytics-alternative', 'pulzivo-vs-ga4-vs-plausible-pricing', 'plausible-vs-pulzivo-vs-ga4', 'pulzivo-launch-offer'],
  ['privacy-friendly-analytics-small-sites', 'what-cookieless-analytics-means'],
  ['add-analytics-to-wordpress-without-google', 'add-analytics-to-shopify-without-ga4', 'analytics-script-on-wix-squarespace-webflow', 'add-analytics-to-a-plain-html-page', 'add-analytics-to-blogger-without-google', 'add-analytics-to-react-nextjs-or-angular'],
  ['track-utm-campaigns', 'which-social-or-google-visit-reached-your-site', 'what-direct-traffic-means', 'track-a-qr-code-on-a-flyer', 'track-email-newsletter-clicks', 'track-google-business-profile-website-clicks'],
  ['track-phone-and-email-clicks', 'track-clicks-to-other-sites-and-downloads', 'measure-form-abandonment', 'track-book-now-and-quote-button-clicks'],
  ['page-view-visitor-and-session', 'bounce-rate-without-ga4', 'which-pages-people-actually-read', 'how-many-visitors-for-a-small-business', 'entry-and-exit-pages-explained'],
  ['exclude-your-own-visits', 'why-analytics-shows-no-visits', 'check-if-a-website-change-worked', 'why-website-traffic-dropped-suddenly', 'why-some-website-visits-are-not-counted', 'keep-test-and-staging-visits-out-of-stats'],
  ['analytics-for-a-freelancer-portfolio', 'traffic-but-no-enquiries', 'set-a-simple-goal-on-a-small-site', 'check-your-website-stats-in-5-minutes-a-week', 'first-week-after-installing-website-analytics'],
  ['analytics-and-google-search-console', 'core-web-vitals-for-site-owners', 'will-analytics-slow-your-site'],
  ['plausible-vs-fathom-vs-pulzivo', 'track-visitors-without-cookies', 'ga4-too-complicated-simple-alternatives', 'switch-from-google-analytics-to-simple-analytics'],
  ['rage-clicks-and-dead-clicks', 'find-missing-pages-people-opened', 'see-what-people-search-on-your-site', 'tell-if-your-website-hit-an-error'],
  ['what-10000-events-means', 'how-far-back-website-stats-go', 'track-two-small-business-websites', 'export-website-analytics-csv-report', 'share-website-stats-with-a-client'],
  ['see-if-visitors-use-a-phone', 'which-country-website-visitors-are-in'],
  ['simple-ga4-alternative-india', 'website-analytics-indian-small-business-d2c', 'pulzivo-vs-google-analytics-india'],
];

function relatedPosts<T extends Dated & { slug: string }>(posts: readonly T[], slug: string, limit = 3): T[] {
  const cap = limit > 0 ? limit : 0;
  const others = posts.filter((post) => post.slug !== slug);
  const group = TOPIC_GROUPS.find((slugs) => slugs.includes(slug)) || [];
  const inGroup = new Set(group);
  const topical = latestPosts(others.filter((post) => inGroup.has(post.slug)), cap);
  if (topical.length >= cap) return topical;
  const chosen = new Set(topical.map((post) => post.slug));
  const fill = latestPosts(others.filter((post) => !chosen.has(post.slug)), cap - topical.length);
  return topical.concat(fill);
}

function articleText(html: string): string {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&[a-z#0-9]+;/gi, ' ');
}

function wordCount(html: string): number {
  return articleText(html).split(/\s+/).filter(Boolean).length;
}

function readingMinutes(html: string, wpm: number = WORDS_PER_MINUTE): number {
  const rate = wpm > 0 ? wpm : WORDS_PER_MINUTE;
  return Math.max(1, Math.ceil(wordCount(html) / rate));
}

function readingLabel(html: string): string {
  return `${readingMinutes(html)} min read`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Calendar day as "Oct 29, 2026". Unknown values are returned unchanged. */
function formatPublishDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return String(iso || '');
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return String(iso);
  return `${month} ${Number(match[3])}, ${match[1]}`;
}

export {
  WORDS_PER_MINUTE,
  asOfDate,
  torontoDate,
  shiftIsoDate,
  liveAsOf,
  publishDay,
  isPublished,
  publishedPosts,
  latestPosts,
  TOPIC_GROUPS,
  relatedPosts,
  articleText,
  wordCount,
  readingMinutes,
  readingLabel,
  formatPublishDate,
};
