// Tiny dependency-free test runner for the e2e suite: describe / it / hooks / expect.
// Results: pass | fail | blocked (precondition missing, e.g. app not integrated yet) | skip | todo.

export class BlockedError extends Error { constructor(msg) { super(msg); this.name = 'BlockedError'; } }
/** Mark the current test as BLOCKED (not a failure of the feature under test, but not a pass either). */
export function blocked(reason) { throw new BlockedError(reason); }

let suites = [];
let current = null;

export function describe(name, fn, opts = {}) {
  const s = { name, opts, tests: [], beforeAll: [], afterAll: [], beforeEach: [], afterEach: [], parent: current };
  if (current?.opts.simulation) s.opts = { simulation: true, ...opts };
  suites.push(s);
  const prev = current; current = s;
  try { fn(); } finally { current = prev; }
}
function addTest(name, fn, opts = {}, mode = 'run') {
  if (!current) describe('(root)', () => {});
  const suite = current ?? suites[suites.length - 1];
  suite.tests.push({ name, fn, opts: { ...(suite.opts.simulation ? { simulation: true } : {}), ...opts }, mode });
}
export function it(name, fn, opts) { addTest(name, fn, opts); }
it.skip = (name, fn, opts) => addTest(name, fn, opts, 'skip');
it.todo = (name) => addTest(name, null, {}, 'todo');
export const test = it;
export const beforeAll = (fn) => current.beforeAll.push(fn);
export const afterAll = (fn) => current.afterAll.push(fn);
export const beforeEach = (fn) => current.beforeEach.push(fn);
export const afterEach = (fn) => current.afterEach.push(fn);

/** Called by the harness: returns and clears the suites registered by the last imported spec. */
export function takeSuites() { const s = suites; suites = []; current = null; return s; }

// ───────────── expect ─────────────
const fmt = (v) => { try { return typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x))?.slice(0, 400) ?? String(v); } catch { return String(v); } };
function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}
export class AssertionError extends Error { constructor(m) { super(m); this.name = 'AssertionError'; } }

export function expect(actual, label = '') {
  const L = label ? `${label}: ` : '';
  const make = (neg) => {
    const check = (ok, msg) => { if (neg ? ok : !ok) throw new AssertionError(L + (neg ? 'NOT ' : '') + msg); };
    return {
      toBe: (e) => check(Object.is(actual, e), `expected ${fmt(actual)} to be ${fmt(e)}`),
      toEqual: (e) => check(deepEqual(actual, e), `expected ${fmt(actual)} to equal ${fmt(e)}`),
      toBeTruthy: () => check(!!actual, `expected ${fmt(actual)} to be truthy`),
      toBeFalsy: () => check(!actual, `expected ${fmt(actual)} to be falsy`),
      toBeDefined: () => check(actual !== undefined && actual !== null, `expected value to be defined, got ${fmt(actual)}`),
      toBeGreaterThan: (e) => check(actual > e, `expected ${fmt(actual)} > ${fmt(e)}`),
      toBeGreaterThanOrEqual: (e) => check(actual >= e, `expected ${fmt(actual)} >= ${fmt(e)}`),
      toBeLessThan: (e) => check(actual < e, `expected ${fmt(actual)} < ${fmt(e)}`),
      toBeLessThanOrEqual: (e) => check(actual <= e, `expected ${fmt(actual)} <= ${fmt(e)}`),
      /** absolute tolerance */
      toBeCloseTo: (e, tol = 1e-6) => check(typeof actual === 'number' && Math.abs(actual - e) <= tol, `expected ${fmt(actual)} ≈ ${fmt(e)} (±${tol}, diff ${typeof actual === 'number' ? (actual - e).toPrecision(4) : 'n/a'})`),
      toBeWithin: (lo, hi) => check(actual >= lo && actual <= hi, `expected ${fmt(actual)} within [${lo}, ${hi}]`),
      toContain: (e) => check(actual?.includes?.(e), `expected ${fmt(actual)} to contain ${fmt(e)}`),
      toMatch: (re) => check(re.test(String(actual)), `expected ${fmt(actual)} to match ${re}`),
      toHaveLength: (n) => check(actual?.length === n, `expected length ${n}, got ${actual?.length}`),
      toBeOneOf: (arr) => check(arr.some((x) => deepEqual(x, actual)), `expected ${fmt(actual)} to be one of ${fmt(arr)}`),
    };
  };
  const m = make(false); m.not = make(true);
  return m;
}

// ───────────── execution ─────────────
async function withTimeout(p, ms, what) {
  let t; const to = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${what}`)), ms); });
  try { return await Promise.race([p, to]); } finally { clearTimeout(t); }
}

/**
 * Run the suites of one spec file.
 * hooks: { beforeTest(test), afterTest(test, result) → may turn a pass into a fail (console errors) , log(line) }
 */
export async function runSuites(list, { session, hooks = {}, filter = null, defaultTimeout = 60000 }) {
  const results = [];
  for (const s of list) {
    if (!s.tests.length) continue;
    const prefix = [s.parent?.name, s.name].filter(Boolean).join(' › ');
    hooks.log?.(`\n  ${prefix}${s.opts.simulation ? '  [tested in simulation]' : ''}`);
    let suiteBlocked = null;
    try { for (const h of s.beforeAll) await withTimeout(Promise.resolve(h(session)), s.opts.hookTimeout ?? 180000, 'beforeAll'); }
    catch (e) { suiteBlocked = e; }
    for (const t of s.tests) {
      const full = `${prefix} › ${t.name}`;
      if (filter && !filter.test(full)) continue;
      const r = { name: full, status: 'pass', ms: 0, error: null, simulation: !!t.opts.simulation, notes: [] };
      const t0 = Date.now();
      if (t.mode === 'skip') r.status = 'skip';
      else if (t.mode === 'todo') r.status = 'todo';
      else if (suiteBlocked) { r.status = suiteBlocked instanceof BlockedError ? 'blocked' : 'fail'; r.error = `beforeAll: ${suiteBlocked.message}`; }
      else {
        session.currentNotes = r.notes;
        try {
          await hooks.beforeTest?.(t);
          for (const h of s.beforeEach) await h(session);
          await withTimeout(Promise.resolve(t.fn(session)), t.opts.timeout ?? defaultTimeout, full);
        } catch (e) {
          r.status = e instanceof BlockedError ? 'blocked' : 'fail';
          r.error = e instanceof BlockedError || e instanceof AssertionError ? e.message : (e?.stack ?? String(e)).split('\n').slice(0, 6).join('\n');
        }
        try { for (const h of s.afterEach) await h(session); } catch (e) { if (r.status === 'pass') { r.status = 'fail'; r.error = `afterEach: ${e.message}`; } }
        await hooks.afterTest?.(t, r);
      }
      r.ms = Date.now() - t0;
      results.push(r);
      const icon = { pass: '✓', fail: '✗', blocked: '⊘', skip: '-', todo: '…' }[r.status];
      hooks.log?.(`    ${icon} ${t.name}${r.simulation ? ' [SIM]' : ''} (${r.ms} ms)${r.status === 'blocked' ? '  BLOCKED' : ''}`);
      if (r.error) hooks.log?.(`        ${r.error.replace(/\n/g, '\n        ')}`);
      for (const n of r.notes) hooks.log?.(`        · ${n}`);
    }
    try { for (const h of s.afterAll) await h(session); } catch (e) { hooks.log?.(`    afterAll error: ${e.message}`); }
  }
  return results;
}
