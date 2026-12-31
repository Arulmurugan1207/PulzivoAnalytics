import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import {
  INR_PRICING,
  currencyForTimeZone,
  formatInr,
  inrAmount,
  inrListPrice,
} from './inr-pricing.config.ts';

const off = { active: false, percent: 50 };
const on = { active: true, percent: 50 };

test('India time zones select INR and other or unknown zones stay USD', () => {
  assert.equal(currencyForTimeZone('Asia/Kolkata'), 'INR');
  assert.equal(currencyForTimeZone('Asia/Calcutta'), 'INR');
  for (const zone of [
    'America/Toronto',
    'America/New_York',
    'Asia/Colombo',
    'Asia/Kathmandu',
    'UTC',
    '',
    undefined,
  ]) {
    assert.equal(currencyForTimeZone(zone), 'USD');
  }
  const initial = INR_PRICING.enabled;
  try {
    INR_PRICING.enabled = false;
    assert.equal(currencyForTimeZone('Asia/Kolkata'), 'USD');
  } finally {
    INR_PRICING.enabled = initial;
  }
});

test('INR monthly and yearly amounts come from the India config', () => {
  for (const plan of ['starter', 'pro', 'enterprise']) {
    const monthly = INR_PRICING.monthly[plan];
    assert.ok(monthly > 0);
    assert.equal(inrAmount(plan, 'month', on), monthly);
    assert.equal(
      inrAmount(plan, 'year', on),
      Math.round(monthly * 12 * (1 - INR_PRICING.yearlyDiscountPercent / 100)),
    );
  }
  assert.equal(inrListPrice('free', 'month'), 0);
  assert.equal(inrListPrice('unknown', 'year'), 0);
  assert.equal(formatInr(299), '₹299');
  assert.equal(formatInr(28790), '₹28,790');
  assert.equal(formatInr(100000), '₹1,00,000');
});

test('INR launch discount is applied only when enabled in the config', () => {
  const initial = INR_PRICING.applyLaunchOffer;
  try {
    INR_PRICING.applyLaunchOffer = true;
    assert.equal(inrAmount('starter', 'month', on), INR_PRICING.monthly['starter'] / 2);
    assert.equal(inrAmount('starter', 'month', off), INR_PRICING.monthly['starter']);
  } finally {
    INR_PRICING.applyLaunchOffer = initial;
  }
});

test('pricing page switches displayed currency without changing USD plans', () => {
  const require = createRequire(import.meta.url);
  const { pageScope, renderMarketingPage } = require('../../../../scripts/angular-static.js');
  const scope = pageScope('pricing');
  const before = JSON.stringify(scope.plans);
  assert.equal(scope.showInr, false);
  assert.match(renderMarketingPage('pricing'), /\$4\.50\/mo/);

  scope.indiaCheckout = true;
  scope.setDisplayCurrency('INR');
  assert.equal(scope.showInr, true);
  assert.equal(scope.showLaunchOffer, INR_PRICING.applyLaunchOffer);
  assert.equal(
    scope.inrLabel('starter', 'month'),
    formatInr(inrAmount('starter', 'month', scope.launchOffer)) + '/mo',
  );
  assert.equal(
    scope.inrLabel('enterprise', 'year'),
    formatInr(inrAmount('enterprise', 'year', scope.launchOffer)) + '/year',
  );
  assert.match(scope.faqAnswer(scope.faqs[2]), /USD/);

  scope.setDisplayCurrency('USD');
  assert.equal(scope.showInr, false);
  assert.equal(scope.planPriceLabel(9, 'month', null), '$9/mo');
  assert.equal(scope.planPriceLabel(29, 'month', 50), '$14.50/mo');
  assert.equal(scope.planPriceLabel(99, 'month', 50), '$49.50/mo');
  assert.equal(scope.faqAnswer(scope.faqs[2]), scope.faqs[2].answer);
  assert.equal(JSON.stringify(scope.plans), before);
});
