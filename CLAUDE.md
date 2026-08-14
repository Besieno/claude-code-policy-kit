# Working in this repo

This file is real. It is the one this repo actually uses, not an illustration.

## What this is

Hooks and helpers for Claude Code. Every piece exists because a specific failure
kept recurring in a long-running agent setup. If you add something, the comment
must say which failure it prevents — a file that cannot name its failure does
not belong here.

## Hard constraints

- **Zero runtime dependencies.** Node's standard library only. This code runs
  inside someone else's agent session; a transitive dependency there is a
  supply-chain surface they did not ask for.
- **ESM only** (`.mjs`, `"type": "module"`).
- **Hooks fail soft.** Any unhandled path in a hook must end in "allow the
  call". Test the failure path, not just the success path.
- **No network.** Nothing here makes an HTTP request, and no test may need one.
- **Paths resolve from the module**, never from `cwd`. A hook runs with whatever
  working directory the session happens to have, which is never the one you
  assumed. Use `fileURLToPath(import.meta.url)`.

## Testing

`node --test` (auto-discovery — do not pass `test/` as an argument, it resolves
as a module path on Windows and fails with `MODULE_NOT_FOUND`).

Hooks are tested as **processes**: spawn them, write real JSON to stdin, assert
on the exit code. Exit `0` allows, exit `2` with stderr denies. Testing the
internals directly would prove nothing about the contract Claude Code observes.

Every hook needs at least these cases, because they are the ones that bite:
malformed stdin, empty stdin, threshold disabled, state file absent, and the
escape hatch both active and expired.

## Style

- Comments explain **why**, never what. If a comment restates the line below it,
  delete the comment.
- Prefer a named constant with a comment over a clever expression.
- Error messages tell the reader what to do next, not just what went wrong.
- No emoji in code or output.

## Adding a hook

1. Read `hooks/streak-limiter.mjs` first — it is the reference implementation
   for stdin parsing, fail-soft structure, state, and auditing.
2. Put tunables in env vars with sane defaults. Someone should be able to change
   behaviour without editing your file, and to disable it without unwiring it.
3. If it can block work, it needs an escape hatch, and the hatch must be
   auditable. A silent bypass makes the policy unmeasurable: you lose the
   ability to tell "respected" from "routinely worked around".
