# claude-code-policy-kit

![tests](https://github.com/Besieno/claude-code-policy-kit/actions/workflows/test.yml/badge.svg)

Production hooks, effort routing and cost accounting for [Claude Code](https://claude.com/claude-code).
Zero dependencies. Node 20+.

This is not a starter template. Each piece here exists because a specific
failure kept happening in a long-running agent setup, and the comments say
which one.

---

## The streak limiter

**The problem.** An agent exploring an unfamiliar codebase reads one file, then
another, then greps, then reads three more. Every call is individually
reasonable. Together they are the single largest consumer of context in a long
session — and the agent has no incentive to notice, because it feels productive
the whole way down. Telling it "prefer batched search" in a system prompt does
not work: the advice is far away from the moment it applies.

**The fix.** A `PreToolUse` hook counts consecutive read-like calls. Ordinary
exploration passes. When the streak crosses a threshold, the hook **denies once**
and hands back a ready-to-run batched search covering exactly the paths the
streak already touched.

The denial *is* the message. It arrives at the moment the cheaper tool is
obviously correct, which is the only moment advice about batching is actionable.

```
You have made 10 consecutive read-like calls. Reading file by file is
the most expensive way to answer a question about many files.

Do one of these instead:
  1. A single Grep with output_mode "content" across: src/a.mjs src/b.mjs ...
  2. A batched search subagent that returns a digest with file:line pointers

If this streak is legitimate (for example, reading a file immediately before
editing it), grant a 10-minute bypass and it will be recorded:
  node bin/bypass.mjs "<reason>"
```

### Design rules

| Rule | Why |
|---|---|
| **Fail-soft, always** | Any internal error allows the call. A hook that blocks work when it breaks is worse than no hook. |
| **Deny once, then reset** | Repeated denial is a wall, not a nudge. The counter resets after firing. |
| **An auditable escape hatch, not a silent one** | Legitimate streaks exist. The hatch requires a reason and writes it to the audit log, so a policy being routinely worked around *looks different* from one being respected. |
| **Tunable by env** | `POLICY_KIT_STREAK=0` disables it without unwiring it. Behaviour changes without editing code. |
| **Scratch space is exempt** | Counting the agent's own temp files would punish it for using scratch space, which is the behaviour you want. |

### Install

```jsonc
// .claude/settings.json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Read|Grep|Glob",
        "hooks": [
          { "type": "command", "command": "node /abs/path/to/hooks/streak-limiter.mjs" }
        ]
      }
    ]
  }
}
```

| Variable | Default | Meaning |
|---|---|---|
| `POLICY_KIT_STREAK` | `10` | Consecutive calls before denying. `0` disables. |
| `POLICY_KIT_BYPASS_TTL` | `10` | Bypass lifetime, in minutes. |
| `POLICY_KIT_STATE` | `~/.claude/policy-kit` | Where state and the audit log live. |

---

## Effort routing

`src/effort.mjs` maps a job's *shape* to a reasoning depth, and — the part that
is usually missing — enforces a **minimum timeout per depth**.

```js
resolveEffort({ jobClass: 'design' })        // 'high'
resolveTimeoutSec(60, 'max')                 // 1200, not 60
```

Without the floor, raising effort silently makes things **worse**: a 300-second
default kills the run before deeper reasoning finishes, so you pay for the
thinking and throw away the answer. The rule is `timeout = max(requested, floor)`.

| Class | Effort | For |
|---|---|---|
| `mechanical` | low | grep, extraction, format conversion |
| `batch` | low | many micro-tasks packed into one call |
| `balanced` | medium | ordinary work |
| `design` | high | architecture, review, multi-file analysis |
| `deep` | max | exhaustive audit, "this cannot be wrong" |

This table lives in exactly one file on purpose. It previously existed in four
call sites; four copies drift, and drifted copies produce job descriptors that
are individually valid but behave differently depending on which path built
them — a bug that reproduces on Tuesday and not on Wednesday.

### Asking a run whether its own level was enough

A model cannot see the configuration it was launched with, so asking "was this
level enough?" without telling it the level produces a guess. Inject the level
into the prompt, ask for a fixed-format verdict, and parse it:

```js
parseEffortReport('[EFFORT] level=high; enough=no; rerun=max')
// { level: 'high', enough: false, rerun: 'max' }
```

Then `escalate('high') // 'xhigh'` and re-run, instead of shipping a shallow answer.

---

## Tests

```
npm test
```

30 tests, no network. The hook is tested as a **process** — real stdin, real
exit code — because the contract that matters is what Claude Code observes, not
what the internals return.

---

## What this does not do

It does not automate anything against a third-party platform, and it does not
send anything anywhere. It reads its own state directory and exits with a code.

## License

MIT
