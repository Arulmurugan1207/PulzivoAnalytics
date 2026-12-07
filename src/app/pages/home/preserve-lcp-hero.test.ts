import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  LCP_HERO_ID,
  LCP_HOLDER_ID,
  adoptLcpHero,
  preserveLcpHero,
  shouldPreserveLcpHero,
} from './preserve-lcp-hero.ts';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

const HERO_HTML = `<!doctype html>
<html><body>
  <app-root>
    <div class="prerendered">
      <picture id="${LCP_HERO_ID}">
        <img src="/images/hero-dashboard.webp" width="620" height="854"
             alt="Sample Pulzivo dashboard with demo data: page views, visitors, sessions and top sources">
      </picture>
    </div>
  </app-root>
</body></html>`;

function mount(pathname: string): JSDOM {
  const dom = new JSDOM(HERO_HTML, {
    url: `https://pulzivo.com${pathname}`,
    pretendToBeVisual: true,
  });
  const g = globalThis as typeof globalThis & {
    window: Window;
    document: Document;
    location: Location;
  };
  g.window = dom.window as unknown as Window;
  g.document = dom.window.document;
  g.location = dom.window.location;
  return dom;
}

function shot(dom: JSDOM): Element | null {
  return dom.window.document.getElementById(LCP_HERO_ID);
}

test('the hero is parked only on the homepage', () => {
  assert.equal(shouldPreserveLcpHero('/'), true);
  assert.equal(shouldPreserveLcpHero(''), true);
  assert.equal(shouldPreserveLcpHero('/?utm_source=home'), true);
  for (const path of [
    '/dashboard',
    '/dashboard/events',
    '/dashboard/reports',
    '/dashboard/goals',
    '/dashboard/api-keys',
    '/dashboard/settings',
    '/dashboard/overview',
    '/dashboard/funnels',
    '/dashboard/billing',
    '/dashboard/plans',
    '/dashboard/users',
    '/demo',
    '/demo/events',
    '/share/abc',
    '/signup',
    '/register',
    '/login',
    '/pricing',
    '/reset-password/token',
  ]) {
    assert.equal(shouldPreserveLcpHero(path), false, path);
  }
});

test('a direct /dashboard/events load leaves the demo card inside app-root', () => {
  const dom = mount('/dashboard/events');
  preserveLcpHero('/dashboard/events');
  const card = shot(dom);
  assert.ok(card);
  assert.equal(dom.window.document.getElementById(LCP_HOLDER_ID), null);
  assert.equal(card?.parentElement?.closest('app-root')?.tagName, 'APP-ROOT');
  assert.equal(card?.parentElement?.tagName, 'DIV');
  assert.equal(dom.window.document.body.querySelector('[style*="position:absolute"]'), null);

  // Bootstrap replaces <app-root> contents. A card that was not parked is gone
  // with the rest of the prerendered homepage.
  dom.window.document.querySelector('app-root')?.replaceChildren();
  assert.equal(shot(dom), null);
  assert.equal(dom.window.document.querySelector('img[src*="hero-dashboard"]'), null);
});

test('other dashboard deep links do not park the hero on document.body', () => {
  for (const path of [
    '/dashboard',
    '/dashboard/reports',
    '/dashboard/goals',
    '/dashboard/api-keys',
    '/dashboard/settings',
  ]) {
    const dom = mount(path);
    preserveLcpHero(path);
    assert.equal(dom.window.document.getElementById(LCP_HOLDER_ID), null, path);
    assert.ok(shot(dom)?.parentElement?.closest('app-root'), path);
  }
});

test('preserveLcpHero() with no argument follows location.pathname', () => {
  const dash = mount('/dashboard/settings');
  preserveLcpHero();
  assert.equal(dash.window.document.getElementById(LCP_HOLDER_ID), null);
  assert.ok(shot(dash)?.closest('app-root'));

  const home = mount('/');
  preserveLcpHero();
  assert.equal(shot(home)?.parentElement?.id, LCP_HOLDER_ID);
});

test('the homepage still parks the prerendered hero and Home can adopt it', () => {
  const dom = mount('/');
  preserveLcpHero('/');
  const card = shot(dom);
  const holder = dom.window.document.getElementById(LCP_HOLDER_ID);
  assert.ok(holder);
  assert.equal(card?.parentElement, holder);
  assert.equal(holder?.parentElement, dom.window.document.body);
  assert.match(holder?.getAttribute('style') || '', /position:\s*absolute/);
  assert.equal(card?.closest('app-root'), null);

  const host = dom.window.document.createElement('div');
  host.className = 'h-demo-shot';
  dom.window.document.body.appendChild(host);
  assert.equal(adoptLcpHero(host), true);
  assert.equal(shot(dom)?.parentElement, host);
  assert.equal(dom.window.document.getElementById(LCP_HOLDER_ID), null);
});

test('preserve is a no-op when the document has no hero', () => {
  const dom = new JSDOM('<!doctype html><html><body><app-root></app-root></body></html>', {
    url: 'https://pulzivo.com/',
  });
  const g = globalThis as typeof globalThis & { window: Window; document: Document };
  g.window = dom.window as unknown as Window;
  g.document = dom.window.document;
  assert.doesNotThrow(() => preserveLcpHero('/'));
  assert.equal(dom.window.document.getElementById(LCP_HOLDER_ID), null);
});

test('prerendered homepage still includes the hero image Home adopts', () => {
  const { pages, render } = require('../../../../scripts/prerender-seo.js');
  const template = readFileSync(join(root, 'src/index.html'), 'utf8');
  const home = render(template, pages().find((page: { path: string }) => page.path === ''));
  const pricing = render(template, pages().find((page: { path: string }) => page.path === 'pricing'));
  assert.match(home, new RegExp(`<picture id="${LCP_HERO_ID}">`));
  assert.match(home, /src="\/images\/hero-dashboard\.webp"/);
  assert.equal(home.includes(`id="${LCP_HERO_ID}"`), true);
  assert.equal(pricing.includes(`id="${LCP_HERO_ID}"`), false);
  const rootStart = home.indexOf('<app-root>');
  const rootEnd = home.indexOf('</app-root>');
  const inside = home.slice(rootStart, rootEnd);
  assert.match(inside, new RegExp(`id="${LCP_HERO_ID}"`));
});
