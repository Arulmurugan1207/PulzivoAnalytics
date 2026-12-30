import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authErrorReason,
  loginValidationReason,
  showFieldError,
  signupValidationReason,
} from './field-error.ts';

const invalidUntouched = { invalid: true, touched: false, dirty: false };

test('field errors stay hidden until touch, edit, or submit', () => {
  assert.equal(showFieldError(invalidUntouched, false), false);
  assert.equal(showFieldError({ ...invalidUntouched, touched: true }, false), true);
  assert.equal(showFieldError({ ...invalidUntouched, dirty: true }, false), true);
  assert.equal(showFieldError(invalidUntouched, true), true);
  assert.equal(showFieldError({ invalid: false, touched: true, dirty: true }, true), false);
});

test('signup and login validation reasons are field names, not values', () => {
  assert.equal(signupValidationReason({ nameInvalid: true, emailInvalid: true, passwordInvalid: true }), 'name');
  assert.equal(signupValidationReason({ nameInvalid: false, emailInvalid: true, passwordInvalid: true }), 'email');
  assert.equal(signupValidationReason({ nameInvalid: false, emailInvalid: false, passwordInvalid: true }), 'password');
  assert.equal(loginValidationReason({ emailInvalid: true, passwordInvalid: true }), 'email');
  assert.equal(loginValidationReason({ emailInvalid: false, passwordInvalid: true }), 'password');
});

test('auth error reasons are status codes or network', () => {
  assert.equal(authErrorReason(400), '400');
  assert.equal(authErrorReason(401), '401');
  assert.equal(authErrorReason(409), '409');
  assert.equal(authErrorReason(429), '429');
  assert.equal(authErrorReason(500), '500');
  assert.equal(authErrorReason(503), '500');
  assert.equal(authErrorReason(0), 'network');
  assert.equal(authErrorReason(undefined), 'network');
});
