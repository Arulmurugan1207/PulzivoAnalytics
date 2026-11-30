import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LAUNCH_OFFER_MONTHS,
  LAUNCH_OFFER_PERCENT,
  LAUNCH_OFFER_USER_CAP,
} from '../../growth/launch-offer.ts';
import {
  OFFER_BAR_DISMISS_KEY,
  OFFER_BAR_HIDDEN_PREFIXES,
  offerBarHiddenPath,
  offerBarSentence,
  readOfferBarDismissed,
  writeOfferBarDismissed,
} from './offer-bar.logic.ts';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

test('offer bar sentence is the launch offer and stays free of urgency', () => {
  assert.equal(
    offerBarSentence(),
    'Launch offer: 50% off any paid plan for 12 months, for the first 100 users.',
  );
  assert.equal(offerBarSentence(LAUNCH_OFFER_PERCENT, LAUNCH_OFFER_MONTHS, LAUNCH_OFFER_USER_CAP), offerBarSentence());
  assert.equal(LAUNCH_OFFER_PERCENT, 50);
  assert.equal(LAUNCH_OFFER_MONTHS, 12);
  assert.equal(LAUNCH_OFFER_USER_CAP, 100);
  assert.doesNotMatch(offerBarSentence(), /GDPR|CCPA|spots remaining|countdown|hurry|only \d+ left/i);
  assert.equal(OFFER_BAR_DISMISS_KEY, 'pulz_offer_bar_dismissed_v1');
});

test('offer bar is hidden on auth and app routes and shown on marketing routes', () => {
  for (const path of ['/', '/pricing', '/features', '/docs', '/blog', '/blog/pulzivo-launch-offer', '/why-pulzivo', '/contact', '/privacy', '/terms', '/tools/utm-builder', '/compare/plausible']) {
    assert.equal(offerBarHiddenPath(path), false, path);
  }
  for (const path of OFFER_BAR_HIDDEN_PREFIXES) {
    assert.equal(offerBarHiddenPath(path), true, path);
    assert.equal(offerBarHiddenPath(`${path}/next`), true, path);
  }
  assert.equal(offerBarHiddenPath('/login?returnUrl=/pricing'), true);
  assert.equal(offerBarHiddenPath('/dashboard/overview'), true);
  assert.equal(offerBarHiddenPath('/share/abc'), true);
  assert.equal(offerBarHiddenPath('/reset-password/token'), true);
  assert.equal(offerBarHiddenPath('/pricing/'), false);
  assert.equal(offerBarHiddenPath('/shared'), false);
});

test('dismiss flag is ignored when storage is missing and sticks when set', () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => { mem.set(key, value); },
  };
  assert.equal(readOfferBarDismissed(null), false);
  assert.equal(readOfferBarDismissed(storage), false);
  writeOfferBarDismissed(storage);
  assert.equal(readOfferBarDismissed(storage), true);
  assert.equal(mem.get(OFFER_BAR_DISMISS_KEY), '1');
  storage.getItem = () => { throw new Error('blocked'); };
  assert.equal(readOfferBarDismissed(storage), false);
});

test('prerendered marketing pages include the bar and auth pages do not', () => {
  const { pages, render, renderAuth, AUTH_PAGES } = require('../../../../scripts/prerender-seo.js');
  const template = readFileSync(join(root, 'src/index.html'), 'utf8');
  const home = render(template, pages().find((page: { path: string }) => page.path === ''));
  const pricing = render(template, pages().find((page: { path: string }) => page.path === 'pricing'));
  const sentence = offerBarSentence().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const html of [home, pricing]) {
    assert.match(html, new RegExp(`<aside class="offer-bar"[^>]*>[\\s\\S]*${sentence}`));
    assert.match(html, /href="\/pricing"[^>]*>See pricing/);
    assert.match(html, /href="\/blog\/pulzivo-launch-offer"/);
    assert.doesNotMatch(html, /spots remaining|countdown|hurry/i);
  }
  const login = renderAuth(template, AUTH_PAGES.find((page: { path: string }) => page.path === 'login'));
  assert.doesNotMatch(login, /class="offer-bar"/);
  assert.match(template, new RegExp(OFFER_BAR_DISMISS_KEY));
  assert.match(template, /--offer-bar-h:\s*36px/);
  assert.match(template, /offer-bar-off/);
  assert.match(template, /login\|signin\|signup\|register\|reset-password\|dashboard\|demo\|share/);
});
