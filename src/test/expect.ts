// A small expect() for node:test, with the few matchers the tests use: toBe, toEqual, toBeUndefined, toHaveLength, toMatch (and .not).
import assert from 'node:assert/strict'

// Every key of `sub` is in `obj` with a matching value (objects and arrays compared the same way, recursively).
function subsetOf(sub: any, obj: any): boolean {
  if (sub && typeof sub === 'object') {
    if (!obj || typeof obj !== 'object') return false
    return Object.keys(sub).every(k => subsetOf(sub[k], obj[k]))
  }
  return Object.is(sub, obj)
}

function matchers(actual: any, negate: boolean) {
  const check = (ok: boolean, message: string): void => {
    if (negate ? ok : !ok) assert.fail((negate ? 'expected NOT: ' : 'expected: ') + message)
  }
  const show = (v: unknown): string => {
    try {
      return JSON.stringify(v)
    } catch {
      return String(v)
    }
  }
  return {
    toBe: (expected: unknown) => check(Object.is(actual, expected), `${show(actual)} to be ${show(expected)}`),
    toEqual: (expected: unknown) => {
      let ok = true
      try {
        assert.deepStrictEqual(JSON.parse(JSON.stringify(actual ?? null)), JSON.parse(JSON.stringify(expected ?? null)))
      } catch {
        ok = false
      }
      check(ok, `${show(actual)} to equal ${show(expected)}`)
    },
    toContain: (item: unknown) => check(typeof actual === 'string' ? actual.includes(String(item)) : Array.isArray(actual) && actual.includes(item), `${show(actual)} to contain ${show(item)}`),
    toMatchObject: (subset: unknown) => check(subsetOf(subset, actual), `${show(actual)} to match object ${show(subset)}`),
    toBeLessThanOrEqual: (n: number) => check(actual <= n, `${show(actual)} to be <= ${n}`),
    toBeGreaterThan: (n: number) => check(actual > n, `${show(actual)} to be > ${n}`),
    toBeLessThan: (n: number) => check(actual < n, `${show(actual)} to be < ${n}`),
    toBeTruthy: () => check(!!actual, `${show(actual)} to be truthy`),
    toBeFalsy: () => check(!actual, `${show(actual)} to be falsy`),
    toBeUndefined: () => check(actual === undefined, `${show(actual)} to be undefined`),
    toHaveLength: (n: number) => check(actual?.length === n, `length ${actual?.length} to be ${n}`),
    toMatch: (rx: RegExp | string) => check(typeof actual === 'string' && (rx instanceof RegExp ? rx.test(actual) : actual.includes(String(rx))), `${show(actual)} to match ${String(rx)}`),
  }
}
export const expect = (actual: any) => ({ ...matchers(actual, false), not: matchers(actual, true) })
