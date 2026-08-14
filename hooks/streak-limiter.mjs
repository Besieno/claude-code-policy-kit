#!/usr/bin/env node
// PreToolUse hook: deny the Nth consecutive read-like tool call.
//
// THE PROBLEM
// An agent exploring an unfamiliar codebase reads one file, then another, then
// greps, then reads three more. Each call is individually reasonable. Together
// they are the single largest consumer of context in a long session, and the
// agent has no incentive to notice: it feels productive the whole way down.
//
// THE FIX
// Count consecutive read-like calls. Let ordinary exploration through. When the
// streak crosses a threshold, DENY once and hand back a ready-to-run batched
// search command covering exactly the paths the streak already touched. The
// deny is the message: it arrives at the moment the cheaper tool is obviously
// correct, which is the only moment advice about batching is actionable.
//
// DESIGN RULES
// 1. Fail-soft, always. Any internal error allows the call. A hook that blocks
//    work when it breaks is worse than no hook.
// 2. Deny once, then reset. Repeated denial is a wall, not a nudge.
// 3. Escape hatch that is auditable, not silent. Legitimate streaks exist
//    (reading before editing). The hatch writes a reason to the audit log.
// 4. Everything tunable by env, so behaviour changes without editing code.
//
// WIRING (.claude/settings.json)
//   { "hooks": { "PreToolUse": [ { "matcher": "Read|Grep|Glob",
//       "hooks": [ { "type": "command",
//                    "command": "node /abs/path/hooks/streak-limiter.mjs" } ] } ] } }

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const READ_LIKE = new Set(['Read', 'Grep', 'Glob']);

// Resolved from this file, not from cwd: a hook runs with whatever working
// directory the session happens to have, which is never the one you assumed.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BYPASS_CMD = path.join(REPO_ROOT, 'bin', 'bypass.mjs');

const STATE_DIR = process.env.POLICY_KIT_STATE
  ? path.resolve(process.env.POLICY_KIT_STATE)
  : path.join(os.homedir(), '.claude', 'policy-kit');

const STATE_FILE = path.join(STATE_DIR, 'streak.json');
const BYPASS_FILE = path.join(STATE_DIR, 'bypass.json');
const AUDIT_FILE = path.join(STATE_DIR, 'audit.jsonl');

// 0 or negative disables the hook entirely without unwiring it.
const THRESHOLD = (() => {
  const raw = Number(process.env.POLICY_KIT_STREAK);
  if (Number.isFinite(raw)) return raw > 0 ? Math.floor(raw) : Infinity;
  return 10;
})();

const BYPASS_TTL_MIN = Number(process.env.POLICY_KIT_BYPASS_TTL) || 10;

// Paths under a temp/scratch directory are the agent's own working files, not
// codebase exploration. Counting them would punish the agent for using scratch
// space, which is the behaviour we want to encourage.
const EXEMPT_PATH = /[\\/](tmp|temp|scratchpad|node_modules|\.git)[\\/]/i;

function audit(record) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(AUDIT_FILE, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
  } catch {
    // Auditing must never break the hook.
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value), 'utf8');
  } catch {
    // Losing streak state means the next call starts a fresh streak. Acceptable.
  }
}

function bypassActive() {
  const flag = readJson(BYPASS_FILE, null);
  if (!flag?.until) return false;
  return Date.parse(flag.until) > Date.now();
}

/** The path-ish argument of a read-like call, whatever the tool calls it. */
function targetOf(toolName, input) {
  if (!input || typeof input !== 'object') return null;
  const candidate = input.file_path ?? input.path ?? input.pattern ?? null;
  return candidate ? String(candidate) : null;
}

function suggestion(targets) {
  const unique = [...new Set(targets.filter(Boolean))].slice(0, 12);
  const list = unique.length ? unique.join(' ') : '<paths>';
  return [
    `You have made ${THRESHOLD} consecutive read-like calls. Reading file by file is`,
    'the most expensive way to answer a question about many files.',
    '',
    'Do one of these instead:',
    `  1. A single Grep with output_mode "content" across: ${list}`,
    '  2. A batched search subagent that returns a digest with file:line pointers',
    '',
    'If this streak is legitimate (for example, reading a file immediately before',
    `editing it), grant a ${BYPASS_TTL_MIN}-minute bypass and it will be recorded:`,
    `  node ${BYPASS_CMD} "<reason>"`,
  ].join('\n');
}

function allow() {
  process.exit(0);
}

/** Exit code 2 with stderr is how a PreToolUse hook blocks a call. */
function deny(message) {
  process.stderr.write(message);
  process.exit(2);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  if (THRESHOLD === Infinity) return allow();

  const raw = await readStdin();
  if (!raw.trim()) return allow();

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return allow();
  }

  const toolName = String(payload.tool_name ?? payload.toolName ?? '');
  if (!READ_LIKE.has(toolName)) {
    // A non-read tool means the agent changed activity: the streak is over.
    writeJson(STATE_FILE, { count: 0, targets: [] });
    return allow();
  }

  const target = targetOf(toolName, payload.tool_input ?? payload.toolInput);
  if (target && EXEMPT_PATH.test(target)) return allow();

  const state = readJson(STATE_FILE, { count: 0, targets: [] });
  const count = Number(state.count ?? 0) + 1;
  const targets = [...(state.targets ?? []), target].filter(Boolean).slice(-12);

  if (count < THRESHOLD) {
    writeJson(STATE_FILE, { count, targets });
    return allow();
  }

  if (bypassActive()) {
    audit({ event: 'bypassed', tool: toolName, target, streak: count });
    writeJson(STATE_FILE, { count, targets });
    return allow();
  }

  // Reset before denying: the next call starts a fresh streak, so the agent is
  // nudged once rather than walled off.
  writeJson(STATE_FILE, { count: 0, targets: [] });
  audit({ event: 'denied', tool: toolName, target, streak: count, targets });
  return deny(suggestion(targets));
}

main().catch((err) => {
  audit({ event: 'error', message: String(err?.message ?? err) });
  allow();
});
