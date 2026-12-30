import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardReadError, readErrorStatus } from './dashboard-read-error.ts';

test('401 and 403 ask the person to sign in again', () => {
  assert.deepEqual(dashboardReadError('Couldn’t load this report.', 401), {
    message: 'Couldn’t load this report. Please sign in again.',
    signInAgain: true,
  });
  assert.equal(dashboardReadError('Couldn’t load this goal.', 403).signInAgain, true);
  assert.equal(readErrorStatus({ status: 401 }), 401);
  assert.equal(readErrorStatus(null), 0);
});
