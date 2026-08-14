#!/usr/bin/env node
// Grant a time-limited bypass for the streak limiter.
//
// The escape hatch is deliberately not silent. A reason is required and every
// grant is appended to the same audit log the denials go to, so a policy that
// is being routinely worked around looks different from one that is being
// respected — and you can tell which by reading one file.
//
//   node bin/bypass.mjs "reading before an edit"
//   node bin/bypass.mjs --status
//   node bin/bypass.mjs --clear

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = process.env.POLICY_KIT_STATE
  ? path.resolve(process.env.POLICY_KIT_STATE)
  : path.join(os.homedir(), '.claude', 'policy-kit');

const BYPASS_FILE = path.join(STATE_DIR, 'bypass.json');
const AUDIT_FILE = path.join(STATE_DIR, 'audit.jsonl');
const TTL_MIN = Number(process.env.POLICY_KIT_BYPASS_TTL) || 10;

function audit(record) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(AUDIT_FILE, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
  } catch { /* auditing must not be the reason a command fails */ }
}

function status() {
  let flag = null;
  try { flag = JSON.parse(fs.readFileSync(BYPASS_FILE, 'utf8')); } catch { /* sem flag */ }
  if (!flag?.until) return console.log('No bypass active.');

  const remainingMs = Date.parse(flag.until) - Date.now();
  if (remainingMs <= 0) return console.log('No bypass active (the last one expired).');
  console.log(`Bypass active for ${Math.ceil(remainingMs / 60000)} more minute(s).`);
  console.log(`Reason: ${flag.reason ?? '(none recorded)'}`);
}

function clear() {
  try { fs.rmSync(BYPASS_FILE); } catch { /* nada a limpar */ }
  audit({ event: 'bypass_cleared' });
  console.log('Bypass cleared.');
}

function grant(reason) {
  const until = new Date(Date.now() + TTL_MIN * 60_000).toISOString();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(BYPASS_FILE, JSON.stringify({ until, reason }), 'utf8');
  audit({ event: 'bypass_granted', reason, until });
  console.log(`Bypass granted for ${TTL_MIN} minute(s).`);
  console.log(`Reason recorded: ${reason}`);
}

const args = process.argv.slice(2);

if (args.includes('--status')) {
  status();
} else if (args.includes('--clear')) {
  clear();
} else {
  const reason = args.filter((a) => !a.startsWith('--')).join(' ').trim();
  if (!reason) {
    console.error('A reason is required: node bin/bypass.mjs "why this streak is legitimate"');
    process.exitCode = 1;
  } else {
    grant(reason);
  }
}
