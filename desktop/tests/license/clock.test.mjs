import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClockGuard } = require('../../electron/lib/license-clock.cjs');
const { createLicenseGate } = require('../../electron/lib/license-gate.cjs');
const P = require('../../electron/lib/license-period.cjs');

const DAY = P.DAY_MS;
const start = '2026-01-01T00:00:00.000Z';
const T0 = Date.parse(start);
const record = { status: 'ACTIVE', activatedAt: start, ...P.computePeriod(start) };

function setup() {
  let time = T0;
  let text = null;
  const slots = [{ available: () => true, read: () => text, write: (v) => { text = v; } }];
  const make = () => createLicenseGate({
    clock: createClockGuard({ slots, getKeyMaterial: () => 'test-key-material', now: () => time }),
    now: () => time,
    restore: { restore: () => ({ state: 'RESTORED', record }) },
    activation: { activate() {} },
  });
  return { make, at: (day) => { time = T0 + day * DAY; }, damage: () => { text = '{}'; } };
}

test('expired license stays locked after clock rollback and restart', () => {
  const s = setup();
  s.at(31);
  assert.equal(s.make().refresh().reason, 'EXPIRED');
  s.at(10);
  assert.equal(s.make().refresh().reason, 'CLOCK_ROLLBACK');
});

test('rollback during a session locks, correcting the clock unlocks', () => {
  const s = setup();
  s.at(5);
  const g = s.make();
  assert.equal(g.isAllowed(), true);
  s.at(2);
  assert.equal(g.isAllowed(), false);
  s.at(5.1);
  assert.equal(g.status().allowed, true);
});

test('clock before activation and damaged mark are rejected', () => {
  const s = setup();
  s.at(-100);
  assert.equal(s.make().refresh().reason, 'CLOCK_ROLLBACK');
  s.at(1);
  s.damage();
  assert.equal(s.make().refresh().reason, 'CLOCK_ROLLBACK');
});
