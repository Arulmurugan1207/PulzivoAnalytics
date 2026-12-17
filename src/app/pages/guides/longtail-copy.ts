type Cell = 'Yes' | 'No' | 'Partial';

const PULZIVO: Record<string, Cell> = {
  'Sets cookies': 'No',
  'Lasting free plan': 'Yes',
  'Custom events': 'Yes',
  'Goals': 'Yes',
  'Rage click detection': 'Yes',
  'Form abandonment': 'Yes',
  'JavaScript error capture': 'Yes',
  'Weekly email report': 'Yes',
  'Read-only share link': 'Yes',
  'Google Ads linking': 'No',
  'BigQuery export': 'No',
};

function rows(other: Record<string, Cell>) {
  return Object.keys(PULZIVO).map((feature) => ({
    feature,
    pulzivo: PULZIVO[feature],
    other: other[feature],
  }));
}

const NOTE =
  'Yes, No, or Partial are used only where the difference is clear. Pulzivo details come from this product: rage clicks and form abandonment are Enterprise features, and JavaScript error capture starts on Pro. Competitor cells are general public facts, not a price quote. Plans change, so check each vendor before you buy. The core tracker is about 9KB gzip. Pulzivo does not claim a smaller script than Plausible, Fathom, or anyone else.';

const OFFER =
  '50% off your first 12 months, launch offer until we reach 100 users. Paid plans are $4.50, $14.50, and $49.50 a month for those 12 months.';

const PRICES =
  'List prices are Free $0, Starter $9, Pro $29, and Enterprise $99 a month. Yearly billing is 20% off. The free plan is 10,000 events a month on one website, and you do not need a credit card. An event is a page view, a click, or a custom event.';

function links(skip: string) {
  return [
    { href: '/ga4-alternative', label: 'Google Analytics alternative' },
    { href: '/privacy-friendly-analytics', label: 'Privacy-friendly analytics' },
    { href: '/simple-website-analytics-small-business', label: 'Analytics for a small business' },
    { href: '/compare', label: 'Compare analytics tools' },
    { href: '/compare/plausible-vs-pulzivo', label: 'Plausible vs Pulzivo' },
    { href: '/compare/fathom-vs-pulzivo', label: 'Fathom vs Pulzivo' },
    { href: '/compare/posthog-alternative', label: 'PostHog alternative' },
    { href: '/compare/plausible', label: 'Pulzivo vs Plausible feature table' },
    { href: '/compare/fathom', label: 'Pulzivo vs Fathom feature table' },
    { href: '/cookieless-analytics', label: 'Cookieless analytics' },
    { href: '/pricing', label: 'Pricing' },
    { href: '/docs', label: 'Installation docs' },
  ].filter((link) => link.href !== skip);
}

export const PRIVACY_FRIENDLY = {
  trackId: 'privacy-friendly-analytics',
  kicker: 'Cookieless web analytics for a small site',
  lede:
    'Privacy-friendly analytics, cookieless analytics, and cookieless web analytics are the searches people use when they want a visit count without dropping a tracking cookie on every browser. Pulzivo is one way to do that: no cookies, no personal data collected by default, one script of about 9KB gzip, and a free plan of 10,000 events a month.',
  otherName: 'A typical cookie analytics tag',
  tableTitle: 'Pulzivo and a cookie-based tag',
  tableIntro:
    'The right-hand column is a typical first-party analytics cookie, the kind GA4 uses to tell browsers apart. It is not a claim about every privacy tool.',
  tableNote: NOTE,
  sections: [
    {
      heading: 'What privacy-friendly analytics is asking for',
      paragraphs: [
        'The phrase is loose. Some people mean "do not sell what visitors do." Some mean "do not set a cookie." Some mean "do not build a profile that follows a person from a blog to a checkout across weeks." Those are different bars. A tool can skip cookies and still store an identifier. A tool can avoid personal data by default and still let you send an email if your own code opts in. Read the sentence the vendor actually publishes, then match it to the question you have.',
        'Pulzivo\'s sentence is narrow on purpose. The script sets no cookies. It does not collect personal data by default. It stores an anonymous visitor id that changes every calendar day, plus a session id, in localStorage. A name, an email, or a stable id is sent only if you call identify() with a value you already have, and that call is a Pro feature. Do Not Track and Global Privacy Control stop collection unless you set data-ignore-dnt. A visitor can call optOut() in their own browser.',
      ],
      bullets: [],
    },
    {
      heading: 'What cookieless web analytics does not promise',
      paragraphs: [
        'Cookieless means the analytics script does not set a cookie. It does not mean the browser stores nothing. localStorage is still storage. In some regions a consent decision can apply to that storage even when the file is not a cookie. Pulzivo does not tell you to skip every banner, and it does not make a legal claim about your site. This page is a product description. Your counsel is the one who knows the rule that applies to you.',
        'It also does not mean the numbers match a cookie tool one for one. A cookie can tie Monday to Friday for the same browser. Pulzivo\'s default id rotates at the calendar day, so a person who returns tomorrow can count as a new visitor. That is a privacy choice, and it changes unique-visitor totals. If you need a stable id, you pass one yourself on Pro. Pulzivo does not invent one from a fingerprint.',
      ],
      bullets: [
        'No cookies, no personal data collected by default.',
        'Daily visitor id and a session id live in localStorage, not a cookie.',
        'Owner mode, including ?pulz_owner=1, keeps your own visits out.',
        'The core script is about 9KB gzip. Optional modules load only when the plan turns them on.',
      ],
    },
    {
      heading: 'What you still get on a small site',
      paragraphs: [
        'Privacy-friendly does not have to mean a blank dashboard. On the free plan Pulzivo records page views, clicks, custom events, scroll depth, and Core Web Vitals (LCP, INP, CLS). Starter adds sessions, unique visitors, and UTM attribution. Pro adds JavaScript error capture and the opt-in identify() call. Enterprise adds form abandonment, rage clicks, and dead clicks. Improve your site turns those events into a short list of fixes. A Monday email summarizes visitors, pages, sources, and what changed. You can turn the email off.',
        'A share link is read-only and revocable. It shows visitors, page views, top pages, sources, and countries. A GA4 history import is a CSV you download yourself. Pulzivo does not sign in to Google for you. Outbound links, downloads, and site search are picked up without a second snippet, including route changes in React, Next.js, Vue, and Angular.',
      ],
      bullets: [],
    },
    {
      heading: 'How to choose without a compliance slogan',
      paragraphs: [
        'Write down the three numbers you will actually open. For most small sites that is visits, the pages people read, and the one action that matters: a contact form, a signup, a phone tap. If a vendor\'s pitch is a legal badge and the dashboard still takes a course to read, it is the wrong tool even if the badge is real. Pulzivo is the short list. It is not Google Ads linking and it is not a BigQuery export. Keep GA4 if those two are the job.',
        PRICES + ' ' + OFFER + ' Measure a few weeks on the free plan before you compare a pageview bill on another cookieless product. The same traffic can use more events here, because clicks and custom events count.',
      ],
      bullets: [],
    },
  ],
  rows: rows({
    'Sets cookies': 'Yes',
    'Lasting free plan': 'Yes',
    'Custom events': 'Yes',
    'Goals': 'Partial',
    'Rage click detection': 'No',
    'Form abandonment': 'Partial',
    'JavaScript error capture': 'Partial',
    'Weekly email report': 'Partial',
    'Read-only share link': 'Partial',
    'Google Ads linking': 'Yes',
    'BigQuery export': 'Yes',
  }),
  faqs: [
    {
      question: 'Is cookieless analytics the same as privacy-friendly analytics?',
      answer:
        'Not always. Cookieless means no cookie. Privacy-friendly is a broader phrase. Pulzivo sets no cookies and collects no personal data by default. It still stores a daily anonymous id in localStorage. That is not a promise about consent banners.',
    },
    {
      question: 'Does Pulzivo collect personal data?',
      answer:
        'Not by default. A stable id or email is sent only if your code calls identify() with a value you supply. Avoid putting email addresses in custom event properties.',
    },
    {
      question: 'How big is the script?',
      answer:
        'The core script is about 9KB gzip. Forms, JavaScript errors, and rage clicks ship in a second file that loads only when your plan enables them.',
    },
    {
      question: 'What does the free plan include?',
      answer:
        '10,000 events a month, one website, no credit card. Page views, clicks, custom events, scroll depth, and Core Web Vitals are on Free. ' + OFFER,
    },
  ],
  related: links('/privacy-friendly-analytics'),
};

export const SMALL_BUSINESS = {
  trackId: 'simple-website-analytics-small-business',
  kicker: 'For a site that has one job',
  lede:
    'Simple website analytics for a small business is a short list: did anyone come, which page they opened, where the visit started, and whether they reached the thing that pays the bills. A contact form, a booking link, a phone number, a menu PDF. Pulzivo is built for that list. No cookies, no personal data collected by default. The core script is about 9KB gzip. The free plan is 10,000 events a month.',
  otherName: 'A full analytics suite',
  tableTitle: 'Pulzivo and a full analytics suite',
  tableIntro:
    'The right-hand column is the shape of a suite such as GA4: powerful, cookie-based, and more than a five-page business site usually opens. It is not a scoreboard.',
  tableNote: NOTE,
  sections: [
    {
      heading: 'The questions a small business site actually has',
      paragraphs: [
        'A bakery, a clinic, a freelancer, and a local shop do not need an attribution model. They need to know whether the new photo on the homepage was opened, whether the "call us" link was tapped, and whether last week\'s email produced any visits that were not the owner refreshing the page. If the dashboard cannot answer those three without a report builder, it will sit unused. That is the failure mode of a complicated analytics tool on a small site, not a lack of features.',
        'Write the questions down before you install anything. Page views tell you an address loaded. They do not tell you a customer called. A phone tap is a click on a tel: link, and in Pulzivo that is a separate event from an outbound link to another website. A thank-you page after a form can be a goal: the rate is page-view visitors who also reached that path. Goals match an event name or a path, and the goal list is kept in the browser you configure it in.',
      ],
      bullets: [],
    },
    {
      heading: 'What to ignore until the simple numbers are boring',
      paragraphs: [
        'Funnels, cohorts, and ad-platform imports are real tools for a team that spends on ads every week. They are noise if you publish four pages and a contact form. Pulzivo does not link to Google Ads and does not export to BigQuery. If that is how you run the business, keep the suite and use Pulzivo only as a reading screen. If it is not, do not pay for a suite in time instead of money.',
        'Also ignore your own visits. Open the site once with ?pulz_owner=1 and that browser stops sending your page views. A small site can look busy when it is only you and a spouse checking the change you just shipped. Exclude yourself, then read a week. A handful of visits can swing a percentage. Compare the same weekdays, not a Monday with a Sunday.',
      ],
      bullets: [
        'No cookies, no personal data collected by default.',
        'Free plan: 10,000 events a month, one website, no credit card.',
        'Starter adds sessions, unique visitors, and UTM attribution.',
        'About 9KB gzip for the core script.',
      ],
    },
    {
      heading: 'A week of setup, not a project',
      paragraphs: [
        'Paste one script tag. Page views and clicks start on the free plan, including route changes in a small JavaScript site. Campaign links need utm_source, utm_medium, and utm_campaign if the referrer will be stripped, which email and many social apps do. The UTM builder on this site assembles that URL in the browser and does not upload it. UTM reports in the dashboard start on Starter.',
        'Then pick one goal. A thank-you page, a signup event, or a phone click. Look at it next to top pages. A busy homepage with no taps on contact is a different problem from a quiet site. Pulzivo will not invent a benchmark for "enough visitors." There is no typical count to copy. The useful comparison is your own previous week.',
      ],
      bullets: [],
    },
    {
      heading: 'What the plans cost when the site grows',
      paragraphs: [
        PRICES + ' Sessions and campaign attribution are the usual reason a small business moves to Starter. JavaScript errors start on Pro. Form abandonment, rage clicks, and dead clicks start on Enterprise. You do not need those to know whether the contact page was opened.',
        OFFER + ' Run the free plan through a normal week, including a day you are closed, before you pick a paid tier. Clicks count as events, so a page with many buttons uses the allowance faster than a page people only scroll.',
      ],
      bullets: [],
    },
  ],
  rows: rows({
    'Sets cookies': 'Yes',
    'Lasting free plan': 'Yes',
    'Custom events': 'Yes',
    'Goals': 'Yes',
    'Rage click detection': 'No',
    'Form abandonment': 'Partial',
    'JavaScript error capture': 'Partial',
    'Weekly email report': 'Partial',
    'Read-only share link': 'Partial',
    'Google Ads linking': 'Yes',
    'BigQuery export': 'Yes',
  }),
  faqs: [
    {
      question: 'Is this enough for a small business website?',
      answer:
        'For visits, pages, referrers, and one or two goals, yes. It is not a replacement for an ad account or a data warehouse. Keep that tool if you use it every week.',
    },
    {
      question: 'Can I see phone and email taps?',
      answer:
        'Clicks are on the free plan. A tel: or mailto: tap is not the same event as a link to another website. Name the event if you want a goal to match it.',
    },
    {
      question: 'What does it cost?',
      answer:
        'Free is 10,000 events a month. Starter is $9, Pro is $29, and Enterprise is $99 a month. Yearly billing is 20% off. ' + OFFER,
    },
    {
      question: 'Does the script set a cookie?',
      answer:
        'No. No cookies, no personal data collected by default. The anonymous id in localStorage changes each calendar day.',
    },
  ],
  related: links('/simple-website-analytics-small-business'),
};

export const PLAUSIBLE_VS = {
  trackId: 'plausible-vs-pulzivo',
  kicker: 'A buyer\'s version of the feature table',
  lede:
    'Plausible vs Pulzivo is a choice between two cookieless products that answer small-site questions, with different meters. Plausible is a known hosted product you can also self-host. Pulzivo is hosted, starts on a free plan of 10,000 events a month, and adds a few product signals on higher plans. Neither one is a smaller-script contest. This page is how to choose. The feature grid lives on the Pulzivo vs Plausible page.',
  otherName: 'Plausible',
  tableTitle: 'Plausible vs Pulzivo',
  tableIntro:
    'At time of writing, Plausible\'s subscription docs describe paid cloud plans, a 30-day trial with no credit card, and usage as pageviews plus custom events. Dollar amounts move. They are not in this table. Confirm the current price on Plausible\'s site.',
  tableNote:
    NOTE +
    ' Plausible can be self-hosted. Pulzivo lets you serve the script from your own domain, and events are sent to the Pulzivo API. Plausible is known for a very small script. Pulzivo\'s core file is about 9KB gzip. We are not claiming to be smaller.',
  sections: [
    {
      heading: 'Start from the meter, not the logo',
      paragraphs: [
        'Both products can tell you how many people came, which pages they opened, and which referrer or campaign sent them. Neither sets a cookie to do that. The bill is where people get surprised. At time of writing, Plausible\'s public docs meter the cloud product by pageviews plus custom events, across the sites on a team. A pageview goal does not count. Outbound clicks, file downloads, form submissions, and 404s do, along with events you send yourself. There is a 30-day trial and no credit card required to start that trial. The docs do not describe a lasting free cloud plan.',
        'Pulzivo meters events. A page view, a click, and a custom event each use the monthly allowance. The free plan is 10,000 events a month on one website, with no credit card, and it does not expire into a paywall after a month. The same quiet blog can look cheap on both. A click-heavy app can use more Pulzivo events than Plausible pageviews. Run the free plan for a real week and read the total before you compare an invoice.',
      ],
      bullets: [],
    },
    {
      heading: 'What you are buying besides the chart',
      paragraphs: [
        'Plausible\'s cloud plans, at time of writing, split by features and team size rather than by a different definition of a pageview. Starter is described as one site and solo use. Growth is the tier for several sites, inviting people, and sharing. Business is where funnels, journeys, revenue, custom properties, and the stats API sit. You can self-host the open-source software if you want to run the server yourself. That is a real option Pulzivo does not match: Pulzivo is a hosted product.',
        'Pulzivo\'s split is the plan ladder. Custom events, page views, clicks, scroll depth, and Core Web Vitals are on Free. Sessions, unique visitors, and UTM attribution start on Starter. JavaScript error capture and opt-in identify() start on Pro. Form abandonment, rage clicks, and dead clicks start on Enterprise. Improve your site and the Monday email sit on top of whatever your plan collects. A share link is read-only. A GA4 import is a CSV you upload, not a login to Google.',
      ],
      bullets: [],
    },
    {
      heading: 'A practical pick',
      paragraphs: [
        'Pick Plausible if you want to self-host, or you already like a pageview-shaped bill and you do not need error capture or rage clicks in the same product. Pick Pulzivo if you want a lasting free tier, you think in events, or you want those product signals once the traffic is large enough for the rules to say something useful. Pick GA4 instead of either if you need Google Ads linking or a BigQuery export.',
        'You can run Pulzivo beside Plausible. The script does not remove another tag. ' + PRICES + ' ' + OFFER,
      ],
      bullets: [],
    },
  ],
  rows: rows({
    'Sets cookies': 'No',
    'Lasting free plan': 'No',
    'Custom events': 'Yes',
    'Goals': 'Yes',
    'Rage click detection': 'No',
    'Form abandonment': 'No',
    'JavaScript error capture': 'No',
    'Weekly email report': 'Yes',
    'Read-only share link': 'Yes',
    'Google Ads linking': 'No',
    'BigQuery export': 'No',
  }),
  faqs: [
    {
      question: 'Does either product set a cookie?',
      answer:
        'Plausible is a cookieless product. Pulzivo sets no cookies and collects no personal data by default. Pulzivo still stores a daily anonymous id in localStorage.',
    },
    {
      question: 'Why are exact Plausible prices missing?',
      answer:
        'At time of writing, their subscription docs describe the plans and the trial, and the public pricing page did not give a stable number we were willing to copy into a table. Check Plausible before you buy. Pulzivo\'s list prices are $9, $29, and $99 a month.',
    },
    {
      question: 'Is Pulzivo\'s script smaller?',
      answer:
        'No. We do not claim that. Plausible is known for a very small script. Pulzivo\'s core file is about 9KB gzip.',
    },
    {
      question: 'Can I self-host Pulzivo the way I can self-host Plausible?',
      answer:
        'No. Pulzivo is hosted. You can serve the script from your own domain. Events go to the Pulzivo API.',
    },
  ],
  related: links('/compare/plausible-vs-pulzivo'),
};

export const FATHOM_VS = {
  trackId: 'fathom-vs-pulzivo',
  kicker: 'Two simple dashboards, different first bills',
  lede:
    'Fathom vs Pulzivo is a comparison of two hosted, cookieless analytics products with simple dashboards. At time of writing, Fathom\'s public pricing starts at $15 a month for up to 100,000 monthly pageviews, with a 7-day trial rather than a lasting free plan. Pulzivo starts at $0 for 10,000 events a month. The core Pulzivo script is about 9KB gzip. We are not ranking that file against Fathom.',
  otherName: 'Fathom',
  tableTitle: 'Fathom vs Pulzivo',
  tableIntro:
    'The $15 figure is from Fathom\'s pricing page as read for this article. It can change. Custom events on Fathom count toward the pageview allowance. Confirm the current tier before you buy.',
  tableNote: NOTE + ' Fathom\'s pricing page describes the product as cookie-free and says there is no lasting free plan.',
  sections: [
    {
      heading: 'What the public pricing page says',
      paragraphs: [
        'At time of writing, Fathom\'s pricing page lists plans from $15 a month for up to 100,000 monthly pageviews, then higher tiers as the pageview cap grows. Every listed plan includes the same feature set, with sites and team seats included rather than sold as a cheaper starter that hides reports. Yearly billing is described as ten times the monthly price. A 7-day trial asks for a card and does not charge until the trial ends. The same page answers "do you offer a free plan?" with no. Custom events count toward the monthly pageview allowance.',
        'That is a clear product: pay for a pageview cap, get the dashboard, do not get a forever free tier. Pulzivo is a different shape. The free plan stays at 10,000 events a month on one website, with no credit card. Starter is $9 a month for 100,000 events, Pro is $29, Enterprise is $99. Yearly billing is 20% off. Those event caps are not the same unit as Fathom\'s pageviews. A page view, a click, and a custom event each count here. A site that only loads pages will sit closer to a pageview meter. A site full of tracked clicks will not.',
      ],
      bullets: [],
    },
    {
      heading: 'Where the products overlap, and where they do not',
      paragraphs: [
        'Both are for people who want traffic questions without a GA4-sized interface and without an analytics cookie. Fathom\'s pricing page calls the product cookie-free. Pulzivo sets no cookies and collects no personal data by default. The anonymous Pulzivo id rotates each calendar day in localStorage. Neither product is the place you link Google Ads or export to BigQuery. Keep GA4 if that is the requirement.',
        'Pulzivo keeps going after the page view on higher plans. JavaScript errors start on Pro. Form abandonment, rage clicks, and dead clicks start on Enterprise. Those rows are No for Fathom in the table because they are outside a typical web-analytics dashboard, not because we audited Fathom\'s entire feature list this week. If you want that narrower product, Fathom is a coherent choice. If you want the free tier or the friction events, Pulzivo is the one to try first.',
      ],
      bullets: [],
    },
    {
      heading: 'How to try both without a speech',
      paragraphs: [
        'Install Pulzivo with one script tag and leave Fathom, or GA4, in place. Compare a week you would have looked at anyway. Exclude your own visits with ?pulz_owner=1 so the test is not you. Read page views, the top pages, and one goal. If you never open the second dashboard, you have the answer.',
        PRICES + ' ' + OFFER + ' The feature-by-feature grid, with the same Yes, No, and Partial cells, is on the Pulzivo vs Fathom page. This page is the buying difference: a lasting free event plan versus a paid pageview plan that starts, at time of writing, at $15 a month.',
      ],
      bullets: [],
    },
  ],
  rows: rows({
    'Sets cookies': 'No',
    'Lasting free plan': 'No',
    'Custom events': 'Yes',
    'Goals': 'Yes',
    'Rage click detection': 'No',
    'Form abandonment': 'No',
    'JavaScript error capture': 'No',
    'Weekly email report': 'Yes',
    'Read-only share link': 'Yes',
    'Google Ads linking': 'No',
    'BigQuery export': 'No',
  }),
  faqs: [
    {
      question: 'Is the $15 Fathom price still current?',
      answer:
        'It was the starting monthly price on Fathom\'s public pricing page when this page was written, for up to 100,000 monthly pageviews. Treat it as a dated check, not a quote. Their site is the source of truth.',
    },
    {
      question: 'Does Fathom have a free plan?',
      answer:
        'Not a lasting one, according to Fathom\'s own pricing FAQ at time of writing. There is a 7-day trial. Pulzivo\'s free plan is 10,000 events a month and does not require a card.',
    },
    {
      question: 'Does Pulzivo use cookies?',
      answer:
        'No. No cookies, no personal data collected by default. The daily anonymous id is in localStorage.',
    },
    {
      question: 'Is Pulzivo lighter than Fathom?',
      answer:
        'We do not claim that. The Pulzivo core script is about 9KB gzip. Fathom is in the same simple-analytics family and is widely described as a small script. Compare the dashboards, not a file-size trophy.',
    },
  ],
  related: links('/compare/fathom-vs-pulzivo'),
};

export const POSTHOG_ALT = {
  trackId: 'posthog-alternative',
  kicker: 'When you wanted a website counter',
  lede:
    'A PostHog alternative search usually means the suite is more product than the site needs. PostHog is a broad platform: product analytics, session replay, feature flags, experiments, error tracking, surveys, and more, with a large free tier. Pulzivo is a small-site analytics script. No cookies, no personal data collected by default. About 9KB gzip. Free plan: 10,000 events a month. It is not a replacement for feature flags or session replay.',
  otherName: 'PostHog',
  tableTitle: 'Pulzivo and PostHog, by job',
  tableIntro:
    'At time of writing, PostHog\'s pricing page lists a free allowance of 1 million analytics events a month, 5,000 session recordings, and further free units for flags, exceptions, and surveys. That allowance is larger than Pulzivo\'s free plan. The table is about the job, not a claim that Pulzivo is the cheaper suite.',
  tableNote:
    NOTE +
    ' PostHog is open source under the MIT license if you want to self-host, which their pricing page states. Pulzivo is hosted. Check PostHog\'s current docs for how the browser library stores an id. We are not asserting a cookie behavior we did not re-read this week.',
  sections: [
    {
      heading: 'PostHog is a suite. Pulzivo is a script.',
      paragraphs: [
        'PostHog\'s pricing page, at time of writing, is honest about the shape of the product. The free tier renews every month and does not require a card. It includes on the order of 1 million analytics events, 5,000 session recordings, 1 million feature-flag requests, and 100,000 exceptions, plus smaller allowances for surveys and other products. One project and a year of event retention are on the free plan. Past the allowance, usage is paid, and you can set billing limits. That is a lot of product for a team that will use replay, flags, and experiments.',
        'A five-page marketing site does not use that list. It needs page views, a few clicks, and maybe a goal. Installing a suite to answer those questions means a larger setup, more concepts, and a library that does more than count a visit. Pulzivo\'s install is one script tag. Page views and clicks start without a project taxonomy. The free plan is 10,000 events a month, which is much smaller than PostHog\'s free analytics allowance. If you will actually use replay and flags, PostHog\'s free tier is the more generous toolkit. If you will not, the extra surface is the cost.',
      ],
      bullets: [],
    },
    {
      heading: 'What Pulzivo will not pretend to replace',
      paragraphs: [
        'Session replay, feature flags, experiments, surveys, and a warehouse of product events are PostHog jobs. Pulzivo does not ship them. Saying otherwise would be a false alternative. Pulzivo records page views, clicks, custom events, scroll, and Core Web Vitals on the free plan. Starter adds sessions, unique visitors, and UTM attribution. Pro adds JavaScript error capture, which is a narrower thing than PostHog\'s error-tracking product. Enterprise adds form abandonment, rage clicks, and dead clicks. Improve your site is a short list of fixes from those events, not a replay you can scrub.',
        'Pulzivo also does not link to Google Ads or export to BigQuery. PostHog is closer to a warehouse than Pulzivo is, and GA4 is still the tool that links to Google Ads. Pick the product that matches the afternoon you actually have. A founder who will watch replays should not rip PostHog out because a landing page said "alternative." A founder who has not opened the suite in a month should not keep it out of guilt.',
      ],
      bullets: [],
    },
    {
      heading: 'Privacy, in one paragraph you can check',
      paragraphs: [
        'Pulzivo sets no cookies and collects no personal data by default. The visitor id rotates each calendar day and lives in localStorage. identify() on Pro sends only an id you supply. PostHog is built to recognize users across a product, which is the point of a product suite. How the current browser library stores that id is a docs question, and it can change. Read their page before you write a policy. Do not take this article as a description of PostHog\'s storage.',
        'The script size follows the same rule. Pulzivo\'s core file is about 9KB gzip. PostHog\'s library does more, so it is a different install. We are not publishing a comparison number we have not measured in this repo, and we are not claiming to be the lightest file in the category.',
      ],
      bullets: [],
    },
    {
      heading: 'When the alternative is the right word',
      paragraphs: [
        'Use PostHog if you want replay, flags, experiments, or a million free product events and you will look at them. Use Pulzivo if the site is a brochure, a docs set, or an early landing page and you want the visit count without the suite. Use both if the marketing site and the app are different jobs. The Pulzivo script does not remove another tag.',
        PRICES + ' ' + OFFER + ' If 10,000 events is obviously too small and you already live in PostHog, stay there. The alternative is for the site that never needed the suite.',
      ],
      bullets: [],
    },
  ],
  rows: rows({
    'Sets cookies': 'Partial',
    'Lasting free plan': 'Yes',
    'Custom events': 'Yes',
    'Goals': 'Yes',
    'Rage click detection': 'Partial',
    'Form abandonment': 'Partial',
    'JavaScript error capture': 'Yes',
    'Weekly email report': 'Partial',
    'Read-only share link': 'Yes',
    'Google Ads linking': 'No',
    'BigQuery export': 'Partial',
  }),
  faqs: [
    {
      question: 'Is Pulzivo cheaper than PostHog?',
      answer:
        'Not as a blanket claim. At time of writing, PostHog\'s free analytics allowance is 1 million events a month, far above Pulzivo\'s 10,000. Pulzivo is cheaper to understand for a small site that will not use replay or flags. Compare the job, then the bill.',
    },
    {
      question: 'Does Pulzivo include session replay or feature flags?',
      answer:
        'No. Those stay PostHog jobs, or another product built for them. Pulzivo is page views, clicks, custom events, and the plan features listed on the pricing page.',
    },
    {
      question: 'Does Pulzivo set a cookie?',
      answer:
        'No. No cookies, no personal data collected by default. The daily anonymous id is stored in localStorage.',
    },
    {
      question: 'Can I run Pulzivo next to PostHog?',
      answer:
        'Yes. One script tag. It does not remove the PostHog snippet. Use Pulzivo for the marketing site if that is the part nobody reads inside the suite.',
    },
  ],
  related: links('/compare/posthog-alternative'),
};

export const COMPARE_HUB = {
  trackId: 'compare-hub',
  kicker: 'Pick a page, then pick a tool',
  lede:
    'These comparisons are for a small site choosing analytics. Pulzivo\'s side of every page is the same product: no cookies, no personal data collected by default, a core script of about 9KB gzip, and a free plan of 10,000 events a month. Competitor facts are hedged with "at time of writing" because plans change. Nothing here claims Pulzivo has a smaller script than Plausible or Fathom.',
  sections: [
    {
      heading: 'Which page to open',
      paragraphs: [
        'Open the Google Analytics alternative if the question is GA4: cookies, setup, the things you give up, and what "cheap" can mean when GA4 is already free. Open the switch page when you are ready to paste a second script and leave the GA4 tag in place for a week. Open privacy-friendly analytics if the question is cookies and what cookieless does not promise. Open the small-business page if the site has one job and you want the shortest list of numbers.',
        'Open Plausible vs Pulzivo or Fathom vs Pulzivo if you are already looking at those products. The older feature tables are still there, linked from each buyer\'s page, and they use the same Yes, No, and Partial cells. Open the PostHog alternative if you installed a suite and only needed a page counter. PostHog\'s free tier is larger. The page says so.',
      ],
      bullets: [],
    },
    {
      heading: 'The Pulzivo facts that do not change between pages',
      paragraphs: [
        PRICES + ' Sessions, unique visitors, and UTM attribution start on Starter. JavaScript errors start on Pro. Form abandonment, rage clicks, and dead clicks start on Enterprise. ' + OFFER,
        'The script sets no cookies. Personal data is not collected unless you opt in with identify() on Pro and pass a value you already have. The default visitor id rotates every calendar day in localStorage. Do Not Track and Global Privacy Control stop tracking unless you override them. None of that is a legal opinion about your site.',
      ],
      bullets: [],
    },
    {
      heading: 'What we left out on purpose',
      paragraphs: [
        'Exact competitor prices are omitted unless this repo checked that vendor\'s public pricing page for the sentence you are reading. Fathom\'s starting tier is quoted on the Fathom page for that reason, and dated. Plausible\'s dollar amounts are not, because we are pointing at their subscription docs for the plan shape and the trial, not copying a slider. PostHog\'s free allowances are quoted from their pricing page and dated the same way.',
        'There are no invented adoption numbers, no logos we do not have the right to show, and no countdown. If a cell would have required a guess, it is Partial or it is absent. Check the vendor before you buy. Then install Pulzivo beside what you have if you want your own week of numbers.',
      ],
      bullets: [],
    },
  ],
  columns: ['Pulzivo', 'Plausible', 'Fathom', 'PostHog', 'GA4'],
  rows: [
    { feature: 'Cookies by default', cells: ['No', 'No', 'No, cookie-free', 'Check their docs', 'Yes'] },
    { feature: 'Lasting free plan', cells: ['10,000 events/mo', 'No cloud free plan', 'No', 'Large free tier', 'Yes'] },
    { feature: 'Best fit', cells: ['Small sites, events', 'Cookieless pages, self-host', 'Simple hosted traffic', 'Product suite', 'Ads and BigQuery'] },
    { feature: 'List price, Pulzivo only', cells: ['$0, $9, $29, $99', 'See their site', 'See their site', 'See their site', 'Standard property is free'] },
  ],
  faqs: [
    {
      question: 'Which comparison should I read first?',
      answer:
        'If you use GA4 today, start with the Google Analytics alternative and the switch page. If you are choosing among simple tools, open Plausible vs Pulzivo and Fathom vs Pulzivo. If you already have PostHog, read that page before you rip anything out.',
    },
    {
      question: 'Does Pulzivo claim to be lighter than Plausible or Fathom?',
      answer:
        'No. The core script is about 9KB gzip. Those products are known for small scripts. We do not rank file sizes against them.',
    },
    {
      question: 'What does Pulzivo cost?',
      answer:
        'Free is 10,000 events a month. Starter is $9, Pro is $29, and Enterprise is $99 a month. Yearly billing is 20% off. ' + OFFER,
    },
    {
      question: 'Do these pages set a cookie or collect personal data?',
      answer:
        'The product does not, by default. No cookies, no personal data collected by default. The daily anonymous id is in localStorage.',
    },
  ],
  related: links('/compare'),
};
