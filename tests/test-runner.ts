// test-runner.ts — tiny standalone test runner. No deps.

declare const process: { exit(code: number): never };

type TestCase = { name: string; fn: () => void | Promise<void> };

const cases: TestCase[] = [];
let failed = 0;
let passed = 0;

export function test(name: string, fn: () => void | Promise<void>) {
  cases.push({ name, fn });
}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new Error(msg);
}

export function assertEq<T>(actual: T, expected: T, msg?: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg ? `${msg}: ` : ""}expected ${e}, got ${a}`);
  }
}

export function assertSame<T>(actual: T, expected: T, msg?: string) {
  if (!Object.is(actual, expected)) {
    throw new Error(`${msg ? `${msg}: ` : ""}expected (===) ${expected}, got ${actual}`);
  }
}

export async function assertThrows(
  fn: () => unknown | Promise<unknown>,
  predicate: (e: unknown) => boolean = () => true,
  msg = "expected throw",
): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    if (!predicate(e)) {
      throw new Error(`${msg}: predicate failed for error ${e}`);
    }
    return e;
  }
  throw new Error(`${msg}: did not throw`);
}

export async function runAll(title: string) {
  console.log(`\n=== ${title} ===`);
  for (const c of cases) {
    try {
      await c.fn();
      console.log(`  ok  ${c.name}`);
      passed++;
    } catch (e) {
      console.log(`  FAIL ${c.name}`);
      console.log(`       ${e instanceof Error ? e.message : String(e)}`);
      failed++;
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
