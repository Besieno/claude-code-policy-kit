import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  EFFORT_ORDER,
  CLASS_EFFORT,
  EFFORT_TIMEOUT_MIN,
  resolveEffort,
  resolveTimeoutSec,
  compareEffort,
  escalate,
  parseEffortReport,
} from '../src/effort.mjs';

describe('resolveEffort', () => {
  test('explicit effort wins over class', () => {
    assert.equal(resolveEffort({ effort: 'max', jobClass: 'mechanical' }), 'max');
  });

  test('falls back to the class default', () => {
    assert.equal(resolveEffort({ jobClass: 'design' }), 'high');
    assert.equal(resolveEffort({ jobClass: 'mechanical' }), 'low');
    assert.equal(resolveEffort({ jobClass: 'deep' }), 'max');
  });

  test('unknown class and empty job both land on medium', () => {
    assert.equal(resolveEffort({ jobClass: 'nonsense' }), 'medium');
    assert.equal(resolveEffort({}), 'medium');
    assert.equal(resolveEffort(null), 'medium');
  });

  test('an invalid explicit effort does not leak through', () => {
    assert.equal(resolveEffort({ effort: 'turbo', jobClass: 'design' }), 'high');
  });

  test('every class maps to a level on the scale', () => {
    for (const [cls, level] of Object.entries(CLASS_EFFORT)) {
      assert.ok(EFFORT_ORDER.includes(level), `${cls} -> ${level} is off the scale`);
    }
  });
});

describe('resolveTimeoutSec', () => {
  test('raises a too-small request to the floor', () => {
    assert.equal(resolveTimeoutSec(60, 'max'), EFFORT_TIMEOUT_MIN.max);
    assert.equal(resolveTimeoutSec(60, 'high'), EFFORT_TIMEOUT_MIN.high);
  });

  test('keeps a request that is already above the floor', () => {
    assert.equal(resolveTimeoutSec(5000, 'low'), 5000);
  });

  test('garbage input falls back to the floor', () => {
    for (const bad of [null, undefined, 0, -5, NaN, 'abc']) {
      assert.equal(resolveTimeoutSec(bad, 'medium'), EFFORT_TIMEOUT_MIN.medium);
    }
  });

  test('unknown effort still gets a usable floor', () => {
    assert.equal(resolveTimeoutSec(null, 'turbo'), 300);
  });

  test('floors never decrease as effort deepens', () => {
    for (let i = 1; i < EFFORT_ORDER.length; i++) {
      const prev = EFFORT_TIMEOUT_MIN[EFFORT_ORDER[i - 1]];
      const curr = EFFORT_TIMEOUT_MIN[EFFORT_ORDER[i]];
      assert.ok(curr >= prev, `${EFFORT_ORDER[i]} floor is below ${EFFORT_ORDER[i - 1]}`);
    }
  });
});

describe('compareEffort and escalate', () => {
  test('orders levels by depth', () => {
    assert.ok(compareEffort('low', 'high') < 0);
    assert.ok(compareEffort('max', 'medium') > 0);
    assert.equal(compareEffort('high', 'high'), 0);
  });

  test('escalate moves exactly one step', () => {
    assert.equal(escalate('low'), 'medium');
    assert.equal(escalate('high'), 'xhigh');
  });

  test('escalate saturates at the top instead of going off-scale', () => {
    assert.equal(escalate('max'), 'max');
  });

  test('escalate from an unknown level lands on medium', () => {
    assert.equal(escalate('turbo'), 'medium');
  });
});

describe('parseEffortReport', () => {
  test('reads a well-formed report', () => {
    const r = parseEffortReport('done.\n[EFFORT] level=high; enough=no; rerun=max');
    assert.deepEqual(r, { level: 'high', enough: false, rerun: 'max' });
  });

  test('rerun is optional', () => {
    const r = parseEffortReport('[EFFORT] level=low; enough=yes');
    assert.equal(r.enough, true);
    assert.equal(r.rerun, null);
  });

  test('is case insensitive and tolerates loose spacing', () => {
    const r = parseEffortReport('[effort]  level=MAX ;  enough=YES');
    assert.equal(r.level, 'max');
    assert.equal(r.enough, true);
  });

  test('returns null when there is no report', () => {
    assert.equal(parseEffortReport('just some output'), null);
    assert.equal(parseEffortReport(''), null);
    assert.equal(parseEffortReport(null), null);
  });

  test('an off-scale level is reported as null rather than trusted', () => {
    const r = parseEffortReport('[EFFORT] level=turbo; enough=no');
    assert.equal(r.level, null);
    assert.equal(r.enough, false);
  });
});
