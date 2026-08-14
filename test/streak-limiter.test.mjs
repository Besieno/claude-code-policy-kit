// The hook is a process, so it gets tested as a process: real stdin, real exit
// code. Testing the exported internals instead would prove nothing about the
// contract that actually matters, which is "what does Claude Code observe".

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'hooks',
  'streak-limiter.mjs'
);

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-kit-test-'));

const ALLOW = 0;
const DENY = 2;

/**
 * Run the hook once with a payload on stdin.
 * @returns {Promise<{code: number, stderr: string}>}
 */
function runHook(payload, env = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [HOOK],
      { env: { ...process.env, POLICY_KIT_STATE: STATE, ...env } },
      (err, _stdout, stderr) => {
        resolve({ code: err ? Number(err.code) : ALLOW, stderr: String(stderr ?? '') });
      }
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

const read = (file = 'src/thing.mjs') => ({
  tool_name: 'Read',
  tool_input: { file_path: file },
});

function resetState() {
  for (const f of ['streak.json', 'bypass.json', 'audit.jsonl']) {
    try { fs.rmSync(path.join(STATE, f)); } catch { /* nao existia */ }
  }
}

beforeEach(resetState);
after(() => { try { fs.rmSync(STATE, { recursive: true, force: true }); } catch {} });

describe('streak limiter', () => {
  test('allows ordinary exploration below the threshold', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await runHook(read(`src/f${i}.mjs`), { POLICY_KIT_STREAK: '3' });
      assert.equal(r.code, ALLOW, `call ${i + 1} should pass`);
    }
  });

  test('denies exactly on the Nth consecutive call', async () => {
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '3' });
    await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '3' });
    const third = await runHook(read('c.mjs'), { POLICY_KIT_STREAK: '3' });
    assert.equal(third.code, DENY);
  });

  test('the denial names the paths from the streak, not a generic scold', async () => {
    await runHook(read('alpha.mjs'), { POLICY_KIT_STREAK: '2' });
    const denied = await runHook(read('beta.mjs'), { POLICY_KIT_STREAK: '2' });
    assert.equal(denied.code, DENY);
    assert.match(denied.stderr, /alpha\.mjs/);
    assert.match(denied.stderr, /beta\.mjs/);
    assert.match(denied.stderr, /Grep/);
  });

  test('resets after denying, so it nudges once instead of walling off', async () => {
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '2' });
    assert.equal((await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '2' })).code, DENY);
    assert.equal((await runHook(read('c.mjs'), { POLICY_KIT_STREAK: '2' })).code, ALLOW);
  });

  test('a non-read tool breaks the streak', async () => {
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '3' });
    await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '3' });
    await runHook({ tool_name: 'Edit', tool_input: { file_path: 'a.mjs' } }, { POLICY_KIT_STREAK: '3' });
    const after = await runHook(read('c.mjs'), { POLICY_KIT_STREAK: '3' });
    assert.equal(after.code, ALLOW, 'the streak should have restarted');
  });

  test('scratch and node_modules paths do not count toward the streak', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await runHook(read(`/tmp/scratchpad/f${i}.txt`), { POLICY_KIT_STREAK: '2' });
      assert.equal(r.code, ALLOW);
    }
    const r = await runHook(read('node_modules/pkg/index.js'), { POLICY_KIT_STREAK: '2' });
    assert.equal(r.code, ALLOW);
  });

  test('a threshold of 0 disables the hook entirely', async () => {
    for (let i = 0; i < 6; i++) {
      const r = await runHook(read(`f${i}.mjs`), { POLICY_KIT_STREAK: '0' });
      assert.equal(r.code, ALLOW);
    }
  });

  test('an active bypass lets the streak through and is recorded', async () => {
    fs.writeFileSync(
      path.join(STATE, 'bypass.json'),
      JSON.stringify({ until: new Date(Date.now() + 600_000).toISOString(), reason: 'reading before edit' })
    );
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '2' });
    const r = await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '2' });
    assert.equal(r.code, ALLOW);

    const audit = fs.readFileSync(path.join(STATE, 'audit.jsonl'), 'utf8');
    assert.match(audit, /"event":"bypassed"/, 'using the hatch must leave a trace');
  });

  test('an expired bypass does not protect the streak', async () => {
    fs.writeFileSync(
      path.join(STATE, 'bypass.json'),
      JSON.stringify({ until: new Date(Date.now() - 1000).toISOString() })
    );
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '2' });
    assert.equal((await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '2' })).code, DENY);
  });

  test('fails soft on malformed and empty input', async () => {
    const bad = await new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [HOOK],
        { env: { ...process.env, POLICY_KIT_STATE: STATE } },
        (err) => resolve(err ? Number(err.code) : ALLOW)
      );
      child.stdin.end('{not json at all');
    });
    assert.equal(bad, ALLOW, 'a broken hook must never block work');
  });

  test('a denial is written to the audit log with the streak length', async () => {
    await runHook(read('a.mjs'), { POLICY_KIT_STREAK: '2' });
    await runHook(read('b.mjs'), { POLICY_KIT_STREAK: '2' });
    const audit = fs.readFileSync(path.join(STATE, 'audit.jsonl'), 'utf8');
    assert.match(audit, /"event":"denied"/);
    assert.match(audit, /"streak":2/);
  });
});
