// The standalone VMs have no Node or Jest. Support only the synchronous assertions
// used by the shared replica tests. Any new matcher or async case must fail loudly.
import { equalityDeep } from 'lib0/function';

export const passed = [];
export function it(name, run) {
  try {
    if (run() !== undefined) throw new Error('Expected a synchronous test');
    passed.push(name);
  } catch (error) {
    throw new Error(name + ' — ' + error.message);
  }
}

export function expect(actual) {
  function check(ok, expected) {
    if (!ok)
      throw new Error('Expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
  return {
    toBe: (expected) => check(Object.is(actual, expected), expected),
    toEqual: (expected) => check(equalityDeep(actual, expected), expected),
    toContain: (expected) => check(actual.includes(expected), expected),
    toMatchObject: (expected) =>
      check(
        Object.keys(expected).every((key) => equalityDeep(actual[key], expected[key])),
        expected,
      ),
    toThrow(message) {
      try {
        actual();
      } catch (error) {
        check(error.message.includes(message), message);
        return;
      }
      throw new Error('Expected an exception containing ' + message);
    },
  };
}
