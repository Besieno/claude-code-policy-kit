// Single source of truth for effort routing.
//
// Why this file exists: this table started life duplicated across four call sites
// (a fleet runner, a queue worker, a one-shot dispatcher and a sweep tool). Four
// copies drift. When they drift you get job descriptors that are individually
// "valid" but behave differently depending on which path constructed them, and
// the bug reproduces on Tuesday and not on Wednesday. One table, imported.

/** Reasoning depth, ordered shallow -> deep. */
export const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
export const ALLOWED_EFFORT = new Set(EFFORT_ORDER);

/**
 * Job class -> effort. Classes describe the SHAPE of the work, not how much you
 * care about it. Deep reasoning on a mechanical scan is pure waste; shallow
 * reasoning on an adversarial audit produces a confident wrong answer.
 */
export const CLASS_EFFORT = {
  mechanical: 'low',   // grep, extraction, format conversion
  batch: 'low',        // many micro-tasks packed into one call
  balanced: 'medium',  // ordinary day-to-day work
  design: 'high',      // architecture, review, multi-file analysis
  deep: 'max',         // exhaustive audit, "this cannot be wrong"
};

/**
 * Minimum timeout per effort, in seconds.
 *
 * Without a floor, raising effort silently makes things WORSE: a 300s default
 * kills the run before deeper reasoning finishes, so you pay for the thinking
 * and throw away the answer. Rule: timeout = max(requested, floor).
 */
export const EFFORT_TIMEOUT_MIN = {
  low: 300,
  medium: 300,
  high: 600,
  xhigh: 900,
  max: 1200,
};

/**
 * Resolve the effort for a job descriptor.
 * An explicit `effort` always wins over the class default.
 * @param {{effort?: string, jobClass?: string}} job
 * @returns {string} one of EFFORT_ORDER
 */
export function resolveEffort(job) {
  const explicit = job?.effort;
  if (explicit != null && ALLOWED_EFFORT.has(String(explicit))) {
    return String(explicit);
  }
  return CLASS_EFFORT[String(job?.jobClass ?? '')] ?? 'medium';
}

/**
 * Resolve the timeout, never returning less than the floor for that effort.
 * @param {number|string|null|undefined} requested seconds
 * @param {string} effort
 * @returns {number} seconds
 */
export function resolveTimeoutSec(requested, effort) {
  const floor = EFFORT_TIMEOUT_MIN[effort] ?? 300;
  const asked = Number(requested);
  if (!Number.isFinite(asked) || asked <= 0) return floor;
  return Math.max(floor, Math.floor(asked));
}

/**
 * Compare two effort levels.
 * @returns {number} negative if a is shallower than b, 0 if equal, positive if deeper
 */
export function compareEffort(a, b) {
  return EFFORT_ORDER.indexOf(String(a)) - EFFORT_ORDER.indexOf(String(b));
}

/**
 * One step deeper, saturating at the top of the scale.
 * Used when a run reports back that its level was not enough.
 */
export function escalate(effort) {
  const i = EFFORT_ORDER.indexOf(String(effort));
  if (i < 0) return 'medium';
  return EFFORT_ORDER[Math.min(i + 1, EFFORT_ORDER.length - 1)];
}

/**
 * Parse a self-report emitted by a run that was told its own effort level.
 *
 * The point: a model cannot see the configuration it was launched with, so
 * asking "was this level enough?" without telling it the level produces a
 * guess. Inject the level into the prompt, ask for a verdict in a fixed
 * format, and parse it here.
 *
 * Expected line: [EFFORT] level=high; enough=no; rerun=max
 * @returns {{level: string|null, enough: boolean|null, rerun: string|null}|null}
 */
export function parseEffortReport(text) {
  const m = /\[EFFORT\]\s*level=([a-z]+)\s*;\s*enough=(yes|no)\s*(?:;\s*rerun=([a-z]+))?/i.exec(
    String(text ?? '')
  );
  if (!m) return null;
  const level = ALLOWED_EFFORT.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
  const rerun = m[3] && ALLOWED_EFFORT.has(m[3].toLowerCase()) ? m[3].toLowerCase() : null;
  return { level, enough: m[2].toLowerCase() === 'yes', rerun };
}
