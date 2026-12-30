'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('backfill refuses to run without --confirm and does not print a URI', () => {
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
