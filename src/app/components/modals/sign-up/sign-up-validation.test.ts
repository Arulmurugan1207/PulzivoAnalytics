import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const signupHtml = readFileSync(join(dir, 'sign-up.html'), 'utf8');
const signupTs = readFileSync(join(dir, 'sign-up.ts'), 'utf8');
const loginHtml = readFileSync(join(dir, '../../../pages/auth/sign-in-page.html'), 'utf8');
const loginTs = readFileSync(join(dir, '../../../pages/auth/sign-in-page.ts'), 'utf8');
const signInHtml = readFileSync(join(dir, '../sign-in/sign-in.html'), 'utf8');

test('signup errors render only through showError, not raw touched state', () => {
  assert.match(signupHtml, /showError\('password'\)/);
  assert.match(signupHtml, /showError\('name'\)/);
  assert.match(signupHtml, /showError\('email'\)/);
  assert.doesNotMatch(signupHtml, /f\['password'\]\.touched/);
  assert.doesNotMatch(signupHtml, /f\['name'\]\.touched/);
  assert.doesNotMatch(signupHtml, /f\['email'\]\.touched/);
  assert.match(signupTs, /showFieldError/);
  assert.match(signupTs, /this\.submitted = false/);
  assert.match(signupHtml, /\[disabled\]="loading"/);
  assert.match(signupTs, /if \(this\.loading\) return;/);
  assert.match(signupTs, /if \(!this\.userActed\) return;/);
});

test('login page and sign-in dialog hide errors until the field is used or submitted', () => {
  assert.match(loginTs, /showFieldError/);
  assert.match(loginHtml, /onFieldBlur\('password'\)/);
  assert.match(loginHtml, /onFieldEdit\('email'\)/);
  assert.match(signInHtml, /showError\('password'\)/);
  assert.match(signInHtml, /showError\('email'\)/);
  assert.doesNotMatch(signInHtml, /loginForm\.get\('password'\)\?\.touched/);
});
