import test from 'node:test';
import assert from 'node:assert/strict';
import { idleTimer } from '../src/idle.js';

test('expiry is measured from the last completion, stale callbacks are harmless', () => {
  let stopped = 0;
  const timers = [];
  const begin = idleTimer(() => stopped++, {
    schedule: (cb, ms) => { assert.equal(ms, 7200000); timers.push(cb); },
    clear: () => {},
  });
  const a = begin(), b = begin();
  a(true);
  a();
  timers[0]();
  assert.equal(timers.length, 1);
  b();
  const c = begin();
  timers[1]();
  assert.equal(stopped, 0);
  c();
  timers[2]();
  assert.equal(stopped, 1);
});

test('confirmed last panel stops an idle helper immediately', () => {
  let stopped = false;
  const begin = idleTimer(() => { stopped = true; });
  begin()(true);
  assert(stopped);
});

test('long commands and new work at 119 minutes each restart the full interval', () => {
  const hour = 3600000;
  let clock = 0, due, expired = false;
  const begin = idleTimer(() => { expired = true; }, {
    schedule: (cb, ms) => { due = { cb, when: clock + ms }; },
    clear: () => { due = null; },
  });
  const a = begin();
  clock = 3 * hour;
  assert.equal(due, null);
  a();
  assert.equal(due.when, 5 * hour);
  clock += 119 * 60000;
  const b = begin();
  clock += hour;
  assert.equal(due, null);
  b();
  assert.equal(due.when, clock + 2 * hour);
  assert(!expired);
  due.cb();
  assert(expired);
});
