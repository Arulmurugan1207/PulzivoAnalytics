'use strict';
/**
 * Build-time prerender of SEO <head> tags for every public marketing route.
 *
 * Runs after `ng build`. For each route in src/app/seo/seo-routes.json and each
 * post in src/app/pages/blog/posts.json whose publishDate is on or before today
 * in America/Toronto, it writes dist/.../browser/<route>/index.html. A later
 * post is not prerendered and is not added to the sitemap. Set PULZIVO_AS_OF
 * to YYYY-MM-DD to simulate that day (tests only; the deploy workflow must not).
 * (a copy of the built index.html with that route's own <title>, description,
 * canonical, robots, og:* and twitter:* tags). Every public route also gets
 * visible body HTML inlined in <app-root> (the page template expanded against
 * the same data the Angular page uses, or the article body for a post) so it
 * is readable without JavaScript. Angular clears <app-root> on bootstrap, so
 * the static markup is not left beside the live view. sitemap.xml in the build
 * output comes from buildSitemap() — post date for articles, build date for pages.
 *
 * Apache serves these via public/.htaccess (DirectorySlash Off + route/index.html
 * rewrite). signup, register, reset-password, dashboard, demo, and share stay
 * on the SPA shell. Every other missing path is 404.html with status 404.
 * /login and /signin are prerendered with noindex and are not in the sitemap.
 *
 * Usage: node scripts/prerender-seo.js            (prerender into dist)
 *        node scripts/prerender-seo.js --sitemap  (print sitemap.xml to stdout)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'simpletrack-prime-ng', 'browser');
const ORIGIN = 'https://pulzivo.com';
const SITE = 'Pulzivo Analytics';
const ROBOTS = 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';

const routes = require('../src/app/seo/seo-routes.json');
const allPosts = require('../src/app/pages/blog/posts.json');
const postContent = require('../src/app/pages/blog/posts-content.json');
const { renderMarketingPage, pageScope, loadExportedValues, setPrerenderPosts } = require('./angular-static');
const schedule = loadExportedValues(path.join(ROOT, 'src/app/pages/blog/schedule.ts'));

function visiblePosts(asOf) {
  return schedule.publishedPosts(allPosts, asOf);
}

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const canonicalFor = (p) => (p ? `${ORIGIN}/${p}` : `${ORIGIN}/`);

function pages(asOf) {
  const list = routes.map((r) => ({
    path: r.path,
    title: r.title,
    description: r.description,
    priority: r.priority,
    changefreq: r.changefreq,
  }));
  for (const p of visiblePosts(asOf)) {
    list.push({
      path: `blog/${p.slug}`,
      title: `${p.title} | ${SITE}`,
      description: p.description,
      priority: '0.6',
      changefreq: 'monthly',
      post: p,
    });
  }
  return list;
}

function buildSitemap(lastmod, asOf) {
  const urls = pages(asOf)
    .map(
      (p) => `  <url>
    <loc>${canonicalFor(p.path)}</loc>
    <lastmod>${p.post ? p.post.date : lastmod}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

function setMeta(html, attr, key, value) {
  const re = new RegExp(`<meta\\s+${attr}="${key}"\\s+content="[^"]*"\\s*/?>`);
  const tag = `<meta ${attr}="${key}" content="${esc(value)}">`;
  if (!re.test(html)) throw new Error(`index.html is missing <meta ${attr}="${key}">`);
  return html.replace(re, tag);
}

// Header links are the live navItems, so the prerendered main nav cannot drift
// from the Angular header. Footer links are the real <a routerLink> / href
// values in footer.html, including Docs and the Compare group.
function headerNavItems() {
  const src = fs.readFileSync(path.join(ROOT, 'src/app/layout/header/header.ts'), 'utf8');
  const block = src.match(/navItems:\s*NavItem\[\]\s*=\s*\[([\s\S]*?)\];/);
  if (!block) throw new Error('header.ts is missing navItems');
  const items = [...block[1].matchAll(/\{\s*label:\s*'([^']+)',\s*path:\s*'([^']+)'\s*\}/g)];
  if (!items.length) throw new Error('header.ts navItems did not parse');
  return items.map((match) => [match[2], match[1]]);
}

function footerNavs() {
  const src = fs.readFileSync(path.join(ROOT, 'src/app/layout/footer/footer.html'), 'utf8');
  const navs = [...src.matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav>/g)];
  if (!navs.length) throw new Error('footer.html is missing a nav');
  return navs.map((nav) => {
    const label = (nav[1].match(/aria-label="([^"]*)"/) || [])[1] || 'Footer';
    const group = (nav[2].match(/footer-group-label">([^<]+)/) || [])[1];
    const links = [...nav[2].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((anchor) => {
      const href = (anchor[1].match(/\brouterLink="([^"]+)"/) || anchor[1].match(/\bhref="([^"]+)"/) || [])[1];
      if (!href) return '';
      const text = anchor[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const external = /^https?:/i.test(href) ? ' target="_blank" rel="noopener"' : '';
      return `<a href="${esc(href)}"${external}>${esc(text)}</a>`;
    }).filter(Boolean);
    const prefix = group ? `<span class="footer-group-label">${esc(group.trim())}</span> ` : '';
    return `<nav aria-label="${esc(label)}">${prefix}${links.join(' ')}</nav>`;
  });
}

function staticHeader() {
  const links = headerNavItems().map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(' ');
  return `<header class="site-header"><a href="/">Pulzivo Analytics</a><nav aria-label="Primary navigation">${links}</nav></header>`;
}

// Same facts as offerBarSentence() in offer-bar.logic.ts. The head script hides
// this when the dismiss flag is set. Auth pages do not include it.
// The details link is omitted until that post is actually published.
function staticOfferBar(asOf) {
  const details = visiblePosts(asOf).some((post) => post.slug === 'pulzivo-launch-offer')
    ? ' <a class="offer-bar__details" href="/blog/pulzivo-launch-offer" data-click="offer-bar-details">Offer details</a>'
    : '';
  return `<aside class="offer-bar" role="region" aria-label="Launch offer"><p class="offer-bar__line">Launch offer: 50% off any paid plan for 12 months, for the first 100 users. <a href="/pricing" data-click="offer-bar-pricing">See pricing</a>${details}</p><button type="button" class="offer-bar__close" aria-label="Dismiss launch offer"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></aside>`;
}

function staticFooter() {
  return `<footer class="site-footer">${footerNavs().join('')}</footer>`;
}

// Plain <a href> links present in the raw HTML of every prerendered page so
// crawlers discover the blog without running JS. This nav stays visually
// hidden. The visible header and footer above it are what carry /docs.
// Angular replaces <app-root> contents on bootstrap.
function siteNav(asOf) {
  const links = [
    ...headerNavItems(),
    ['/features', 'Features'],
    ['/use-cases', 'Use cases'],
    ...visiblePosts(asOf).map((p) => [`/blog/${p.slug}`, p.title]),
    ['/privacy', 'Privacy'],
    ['/terms', 'Terms'],
    ['/switch-from-google-analytics', 'Switch from Google Analytics 4'],
    ['/ga4-alternative', 'GA4 alternative'],
    ['/cookieless-analytics', 'Cookieless analytics'],
    ['/compare/plausible', 'Pulzivo vs Plausible'],
    ['/compare/fathom', 'Pulzivo vs Fathom'],
    ['/compare/google-analytics', 'Pulzivo vs Google Analytics'],
    ['/compare/simple-analytics', 'Pulzivo vs Simple Analytics'],
    ['/tools/utm-builder', 'UTM campaign URL builder'],
    ['/privacy-friendly-analytics', 'Privacy-friendly analytics'],
    ['/simple-website-analytics-small-business', 'Simple website analytics'],
    ['/compare', 'Compare analytics tools'],
    ['/compare/plausible-vs-pulzivo', 'Plausible vs Pulzivo'],
    ['/compare/fathom-vs-pulzivo', 'Fathom vs Pulzivo'],
    ['/compare/posthog-alternative', 'PostHog alternative'],
  ];
  const seen = new Set();
  const unique = links.filter(([href]) => (seen.has(href) ? false : seen.add(href)));
  return `<nav class="prerendered-nav sr-only" aria-label="Site" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0">${unique.map(([h, t]) => `<a href="${esc(h)}">${esc(t)}</a>`).join(' ')}</nav>`;
}

function staticBody(page, asOf) {
  let inner;
  if (page.post) {
    const p = page.post;
    const html = postContent[p.slug] || '';
    const day = p.publishDate || p.date;
    const label = schedule.readingLabel(html);
    const related = schedule.relatedPosts(visiblePosts(asOf), p.slug, 3);
    const relatedHtml = related.length
      ? `<nav class="post-related" aria-label="Related articles"><h2>Related articles</h2><ul>${related
          .map((item) => `<li><a href="/blog/${esc(item.slug)}">${esc(item.title)}</a></li>`)
          .join('')}</ul></nav>`
      : '';
    const cta =
      '<aside class="post-cta"><h2>Start free</h2><p>One script tag. No cookies, no personal data collected by default. The free plan includes 10,000 events a month, and you don’t need a credit card. Starter is $9, Pro is $29, and Enterprise is $99 a month. The launch offer takes 50% off the first 12 months and is applied at checkout.</p><a href="/signup">Start free</a><p class="post-cta-links"><a href="/features">Features</a><a href="/pricing">Pricing</a><a href="/switch-from-google-analytics">Switch from GA4</a></p></aside>';
    const crumb = `<nav class="post-crumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog">Blog</a></li><li><span aria-current="page">${esc(p.title)}</span></li></ol></nav>`;
    inner = `<article class="prerendered">${crumb}<h1>${esc(p.title)}</h1><p class="post-meta"><time datetime="${esc(day)}">${esc(p.date)}</time> <span class="reading-time">${esc(label)}</span></p>${html}${relatedHtml}${cta}</article>`;
  } else {
    const rendered = renderMarketingPage(page.path) || '<div class="prerendered"></div>';
    inner = rendered.replace(/^<div class="prerendered">/, '').replace(/<\/div>\s*$/, '');
  }
  return `<div class="prerendered">${staticOfferBar(asOf)}${staticHeader()}${inner}${staticFooter()}</div>`;
}

function faqEntries(page) {
  if (!page || page.post) return null;
  const scope = pageScope(page.path);
  if (!scope || !Array.isArray(scope.faqs)) return null;
  const faqs = scope.faqs.map((item) => {
    if (!item || typeof item !== 'object') return null;
    const question = item.question || item.q;
    const answer = item.answer || item.a;
    if (!question || !answer) return null;
    return { question: String(question), answer: String(answer) };
  }).filter(Boolean);
  return faqs.length ? faqs : null;
}

function ldScript(data) {
  const json = JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

function stripLd(html, types) {
  return html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>\s*/g, (full, json) => {
    try {
      const data = JSON.parse(json);
      if (types.has(data['@type'])) return '';
    } catch {
      /* keep blocks that are not JSON */
    }
    return full;
  });
}

function breadcrumbLd(items) {
  return ldScript({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.item,
    })),
  });
}

function offerFromPlan(plan) {
  return {
    '@type': 'Offer',
    name: plan.name,
    price: String(plan.price),
    priceCurrency: 'USD',
    description: `${plan.name} — $${plan.price} USD/month`,
    priceSpecification: {
      '@type': 'UnitPriceSpecification',
      price: String(plan.price),
      priceCurrency: 'USD',
      unitText: 'month',
      billingDuration: 1,
    },
  };
}

// Organization and SoftwareApplication stay in the document head. Offers are
// taken from the pricing page data. The noindexed demo URL is not a sitelink.
function ensureStructuredData(html) {
  const plans = pageScope('pricing').plans;
  const offers = plans.map(offerFromPlan);
  let hasOrg = false;
  let hasApp = false;
  html = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g, (full, json) => {
    let data;
    try {
      data = JSON.parse(json);
    } catch {
      return full;
    }
    if (data['@type'] === 'Organization') {
      hasOrg = true;
      if (!data.name) data.name = SITE;
      if (!data.url) data.url = `${ORIGIN}/`;
      if (!data.logo) data.logo = `${ORIGIN}/favicon.svg`;
      return data.name && data.url && data.logo ? full : ldScript(data);
    }
    if (data['@type'] === 'SoftwareApplication') {
      hasApp = true;
      data.name = SITE;
      data.url = data.url || `${ORIGIN}/`;
      data.offers = offers;
      return ldScript(data);
    }
    if (data['@type'] === 'ItemList' && Array.isArray(data.itemListElement)) {
      const items = data.itemListElement.filter((item) => !/\/demo(?:\/|$)/.test(String(item.url || '')));
      data.itemListElement = items.map((item, index) => ({ ...item, position: index + 1 }));
      return ldScript(data);
    }
    return full;
  });
  if (!hasOrg) {
    html = html.replace('</head>', () => `${ldScript({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      '@id': `${ORIGIN}/#organization`,
      name: SITE,
      url: `${ORIGIN}/`,
      logo: `${ORIGIN}/favicon.svg`,
    })}\n</head>`);
  }
  if (!hasApp) {
    html = html.replace('</head>', () => `${ldScript({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: SITE,
      url: `${ORIGIN}/`,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Web Browser',
      offers,
    })}\n</head>`);
  }
  return html;
}

function render(template, page, asOf) {
  setPrerenderPosts(visiblePosts(asOf));
  const url = canonicalFor(page.path);
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(page.title)}</title>`);
  html = setMeta(html, 'name', 'description', page.description);
  html = setMeta(html, 'name', 'robots', ROBOTS);
  html = setMeta(html, 'property', 'og:url', url);
  html = setMeta(html, 'property', 'og:title', page.title);
  html = setMeta(html, 'property', 'og:description', page.description);
  html = setMeta(html, 'name', 'twitter:url', url);
  html = setMeta(html, 'name', 'twitter:title', page.title);
  html = setMeta(html, 'name', 'twitter:description', page.description);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`);
  html = ensureStructuredData(html);
  if (page.path !== '') {
    // The homepage FAQ block in index.html should not repeat on every URL.
    html = html.replace(/\s*<script type="application\/ld\+json">\s*\{\s*"@context": "https:\/\/schema\.org",\s*"@type": "FAQPage"[\s\S]*?<\/script>/, '');
  }
  if (!/"@type":\s*"FAQPage"/.test(html)) {
    const faqs = faqEntries(page);
    if (faqs) {
      html = html.replace('</head>', () => `${ldScript({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faqs.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: { '@type': 'Answer', text: item.answer },
        })),
      })}\n</head>`);
    }
  }
  if (page.post) {
    html = setMeta(html, 'property', 'og:type', 'article');
    const published = page.post.publishDate || page.post.date;
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: page.post.title,
      description: page.post.description,
      image: [`${ORIGIN}/og-image.png`],
      datePublished: published,
      dateModified: published,
      mainEntityOfPage: url,
      url,
      author: { '@type': 'Organization', '@id': `${ORIGIN}/#organization`, name: SITE },
      publisher: { '@id': `${ORIGIN}/#organization` },
    };
    const crumbs = breadcrumbLd([
      { name: 'Home', item: `${ORIGIN}/` },
      { name: 'Blog', item: `${ORIGIN}/blog` },
      { name: page.post.title, item: url },
    ]);
    html = html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(ld)}</script>\n${crumbs}\n</head>`);
  }
  // Product markup belongs on the pages that describe the product.
  if (page.path !== '' && page.path !== 'pricing') {
    html = stripLd(html, new Set(['SoftwareApplication']));
  }
  const body = staticBody(page, asOf) + siteNav(asOf);
  html = html.replace(/<app-root><\/app-root>/, () => `<app-root>${body}</app-root>`);
  if (!page.path) {
    const preload = '  <link rel="preload" as="image" href="/images/hero-dashboard.webp" type="image/webp" imagesrcset="/images/hero-dashboard.webp 620w, /images/hero-dashboard-2x.webp 1240w" imagesizes="(max-width: 720px) 100vw, 620px" fetchpriority="high">\n';
    html = html.replace('</head>', `${preload}</head>`);
  }
  return html;
}

const AUTH_ROBOTS = 'noindex, follow';
const AUTH_PAGES = [
  {
    path: 'login',
    title: 'Sign In | Pulzivo Analytics',
    description: 'Sign in to your Pulzivo Analytics dashboard.',
  },
  {
    path: 'signin',
    title: 'Sign In | Pulzivo Analytics',
    description: 'Sign in to your Pulzivo Analytics dashboard.',
  },
];

function authBody() {
  return `<div class="prerendered"><main class="signin-page">
  <a href="/">Pulzivo Analytics</a>
  <section aria-labelledby="signin-title">
    <h1 id="signin-title">Sign in</h1>
    <p>Welcome back. Sign in to open your dashboard.</p>
    <form method="get" action="/login" id="sign-in-form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" placeholder="you@example.com">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" placeholder="Your password">
      <button type="submit" data-click="login-submit">Sign in</button>
    </form>
    <p><a href="/login?forgot=1" data-click="login-forgot">Forgot password?</a></p>
    <p>Don't have an account? <a href="/signup" data-click="login-signup">Create a free account</a></p>
  </section>
  <nav aria-label="Other places to go">
    <a href="/" data-click="login-home">Back to home</a>
    <a href="/pricing" data-click="login-pricing">Pricing</a>
    <a href="/blog/pulzivo-launch-offer" data-click="login-offer">Launch offer: 50% off for 12 months</a>
    <a href="/contact" data-click="login-contact">Contact</a>
  </nav>
  <p>50% off your first 12 months, launch offer until we reach 100 users. Starter, Pro, and Enterprise are $4.50, $14.50, and $49.50 a month. The free plan is still 10,000 events a month, and you don't need a card.</p>
</main></div>`;
}

function renderAuth(template, page) {
  const url = canonicalFor(page.path);
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(page.title)}</title>`);
  html = setMeta(html, 'name', 'description', page.description);
  html = setMeta(html, 'name', 'robots', AUTH_ROBOTS);
  html = setMeta(html, 'property', 'og:url', url);
  html = setMeta(html, 'property', 'og:title', page.title);
  html = setMeta(html, 'property', 'og:description', page.description);
  html = setMeta(html, 'name', 'twitter:url', url);
  html = setMeta(html, 'name', 'twitter:title', page.title);
  html = setMeta(html, 'name', 'twitter:description', page.description);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`);
  // The sign-in shell is not the homepage: drop FAQ and product markup that
  // the visible form does not contain.
  html = stripLd(html, new Set(['FAQPage', 'SoftwareApplication']));
  const body = authBody();
  html = html.replace(/<app-root><\/app-root>/, () => `<app-root>${body}</app-root>`);
  return html;
}

function renderNotFound(template) {
  const title = 'Page not found | Pulzivo Analytics';
  const description = 'That page is not on pulzivo.com. Visit the home page, features, pricing, docs, or the blog.';
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
  html = setMeta(html, 'name', 'description', description);
  html = setMeta(html, 'name', 'robots', 'noindex, follow');
  html = setMeta(html, 'property', 'og:title', title);
  html = setMeta(html, 'property', 'og:description', description);
  html = setMeta(html, 'property', 'og:url', `${ORIGIN}/404.html`);
  html = setMeta(html, 'name', 'twitter:title', title);
  html = setMeta(html, 'name', 'twitter:description', description);
  html = setMeta(html, 'name', 'twitter:url', `${ORIGIN}/404.html`);
  html = html.replace(/\s*<link rel="canonical" href="[^"]*">/, '');
  html = stripLd(html, new Set(['WebSite', 'Organization', 'ItemList', 'SoftwareApplication', 'FAQPage']));
  html = html.replace('</head>', '  <meta name="pulzivo:404" content="true">\n</head>');
  const body = `<div class="prerendered">${staticHeader()}<main class="not-found"><h1>Page not found</h1><p>That address is not on pulzivo.com.</p><nav aria-label="Popular pages"><a href="/">Home</a> <a href="/features">Features</a> <a href="/pricing">Pricing</a> <a href="/docs">Docs</a> <a href="/blog">Blog</a> <a href="/contact">Contact</a></nav></main>${staticFooter()}</div>`;
  html = html.replace(/<app-root><\/app-root>/, () => `<app-root>${body}</app-root>`);
  return html;
}

function main() {
  if (process.argv.includes('--sitemap')) {
    process.stdout.write(buildSitemap(process.argv[3] || new Date().toISOString().slice(0, 10)));
    return;
  }
  const indexPath = path.join(OUT, 'index.html');
  const template = fs.readFileSync(indexPath, 'utf8');
  const day = schedule.asOfDate();
  console.log(`blog publish window ${day}: ${visiblePosts(day).length} posts`);
  for (const page of pages(day)) {
    const html = render(template, page);
    const file = page.path ? path.join(OUT, page.path, 'index.html') : indexPath;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    console.log(`prerendered /${page.path} -> ${path.relative(ROOT, file)}`);
  }
  for (const page of AUTH_PAGES) {
    const html = renderAuth(template, page);
    const file = path.join(OUT, page.path, 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    console.log(`prerendered /${page.path} -> ${path.relative(ROOT, file)}`);
  }
  fs.writeFileSync(path.join(OUT, 'sitemap.xml'), buildSitemap(new Date().toISOString().slice(0, 10)));
  fs.writeFileSync(path.join(OUT, '404.html'), renderNotFound(template));
  console.log(`prerendered /404.html -> ${path.relative(ROOT, path.join(OUT, '404.html'))}`);
  // Angular's asset copy skips dotfiles, so the docroot .htaccess has to be
  // placed in the build output explicitly. The deploy workflow copies it again.
  const htaccess = path.join(ROOT, 'public', '.htaccess');
  fs.copyFileSync(htaccess, path.join(OUT, '.htaccess'));
  console.log(`copied .htaccess -> ${path.relative(ROOT, path.join(OUT, '.htaccess'))}`);
}

module.exports = { pages, buildSitemap, render, renderAuth, renderNotFound, AUTH_PAGES, canonicalFor, visiblePosts };
if (require.main === module) main();
