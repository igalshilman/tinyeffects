// tests-dsl.ts — exercise the DSL surface as users would.
//
// These tests use `effect`, `handlers`, and `run` from the main API. They
// check identity, type narrowing behavior (via runtime behavior), resume/
// abort/throwInto semantics, async clauses, and dispatch correctness.

import { tagOf } from "../src/advanced.js";
import { effect, FiberInvariantError, handlers, run } from "../src/index.js";
import { assert, assertEq, assertSame, assertThrows, runAll, test } from "./test-runner.js";

// =============================================================================
// effect()
// =============================================================================

test("effect: produces a distinct symbol per call", () => {
  const A = effect<{}, void>();
  const B = effect<{}, void>();
  // Calling them and reading [tagSym] via tagOf
  const evalA = A({});
  const evalB = B({});
  const eA = evalA.next().value;
  const eB = evalB.next().value;
  assert(tagOf(eA as any) !== undefined);
  assert(tagOf(eB as any) !== undefined);
  assert(tagOf(eA as any) !== tagOf(eB as any), "different effects have different symbols");
});

test("effect: two effects with same payload type have different identities", () => {
  type P = { x: number };
  const A = effect<P, number>();
  const B = effect<P, number>();
  const eA = A({ x: 1 }).next().value;
  const eB = B({ x: 1 }).next().value;
  assert(tagOf(eA as any) !== tagOf(eB as any));
});

test("effect: payload is preserved on the yielded value", () => {
  const Get = effect<{ key: string; meta: number }, string>();
  const g = Get({ key: "hello", meta: 42 });
  const eff = g.next().value as any;
  assertEq(eff.key, "hello");
  assertEq(eff.meta, 42);
});

// =============================================================================
// Single-effect round trips through run()
// =============================================================================

test("DSL: simple round trip — yield* Get returns resume value", async () => {
  const Get = effect<{ key: string }, string>();
  function* prog() {
    return yield* Get({ key: "foo" });
  }
  const r = await run(
    prog,
    handlers(
      { Get },
      {
        Get: ({ key }, resume) => resume(`value-of-${key}`),
      },
    ),
  );
  assertEq(r, "value-of-foo");
});

test("DSL: clause receives narrowed payload (different effects, different shapes)", async () => {
  const A = effect<{ a: number }, number>();
  const B = effect<{ b: string }, number>();
  function* prog() {
    const x = yield* A({ a: 5 });
    const y = yield* B({ b: "hi" });
    return x + y;
  }
  const r = await run(
    prog,
    handlers(
      { A, B },
      {
        A: ({ a }, resume) => resume(a * 2),
        B: ({ b }, resume) => resume(b.length),
      },
    ),
  );
  assertEq(r, 12); // a*2 = 10, b.length = 2
});

test("DSL: multiple yields of the same effect", async () => {
  const Tick = effect<{}, number>();
  function* prog() {
    let total = 0;
    for (let i = 0; i < 5; i++) total += yield* Tick({});
    return total;
  }
  let n = 0;
  const r = await run(
    prog,
    handlers(
      { Tick },
      {
        Tick: (_, resume) => resume(++n),
      },
    ),
  );
  assertEq(r, 1 + 2 + 3 + 4 + 5);
});

// =============================================================================
// Resume types
// =============================================================================

test("DSL: void-returning effect (resume()) — yield* result is undefined", async () => {
  const Log = effect<{ message: string }, void>();
  let logged = "";
  function* prog() {
    const result = yield* Log({ message: "hello" });
    return [result, logged] as const;
  }
  const r = await run(
    prog,
    handlers(
      { Log },
      {
        Log: ({ message }, resume) => {
          logged = message;
          resume();
        },
      },
    ),
  );
  assertSame(r[0], undefined);
  assertEq(r[1], "hello");
});

test("DSL: effect returning a complex object", async () => {
  const Fetch = effect<{ url: string }, { status: number; body: string }>();
  function* prog() {
    const r = yield* Fetch({ url: "/api" });
    return r.body.toUpperCase();
  }
  const r = await run(
    prog,
    handlers(
      { Fetch },
      {
        Fetch: ({ url }, resume) => resume({ status: 200, body: `body of ${url}` }),
      },
    ),
  );
  assertEq(r, "BODY OF /API");
});

// =============================================================================
// Async clauses
// =============================================================================

test("DSL: async clause with setTimeout", async () => {
  const Sleep = effect<{ ms: number }, void>();
  const start = Date.now();
  function* prog() {
    yield* Sleep({ ms: 20 });
    return Date.now() - start;
  }
  const r = await run(
    prog,
    handlers(
      { Sleep },
      {
        Sleep: ({ ms }, resume) => {
          setTimeout(() => resume(), ms);
        },
      },
    ),
  );
  assert(r >= 15, `expected at least 15ms, got ${r}`);
});

test("DSL: async clause via promise", async () => {
  const Fetch = effect<{ url: string }, string>();
  function* prog() {
    const body = yield* Fetch({ url: "/" });
    return body.length;
  }
  const fakeFetch = (url: string) => Promise.resolve(`response from ${url}`);
  const r = await run(
    prog,
    handlers(
      { Fetch },
      {
        Fetch: ({ url }, resume, _abort, throwInto) => fakeFetch(url).then(resume, throwInto),
      },
    ),
  );
  assertEq(r, "response from /".length);
});

// =============================================================================
// Abort semantics
// =============================================================================

test("DSL: abort short-circuits with the abort value", async () => {
  const Divide = effect<{ a: number; b: number }, number>();
  type R = { ok: true; v: number } | { ok: false };
  function* prog(): Generator<any, R, any> {
    const x = yield* Divide({ a: 100, b: 0 });
    return { ok: true, v: x };
  }
  const r = await run<R>(
    prog,
    handlers(
      { Divide },
      {
        Divide: ({ a, b }, resume, abort) => {
          if (b === 0) abort({ ok: false });
          else resume(a / b);
        },
      },
    ),
  );
  assertEq(r, { ok: false });
});

test("DSL: abort skips remaining generator code", async () => {
  const Bad = effect<{}, void>();
  let afterReached = false;
  function* prog() {
    yield* Bad({});
    afterReached = true;
    return "wrong";
  }
  const r = await run<string>(
    prog,
    handlers(
      { Bad },
      {
        Bad: (_, _resume, abort) => abort("from-abort"),
      },
    ),
  );
  assertEq(r, "from-abort");
  assert(!afterReached);
});

// =============================================================================
// throwInto semantics
// =============================================================================

test("DSL: throwInto throws at yield site and can be caught in generator", async () => {
  const Risk = effect<{}, void>();
  function* prog() {
    try {
      yield* Risk({});
      return "did not throw";
    } catch (e) {
      return `caught: ${(e as Error).message}`;
    }
  }
  const r = await run(
    prog,
    handlers(
      { Risk },
      {
        Risk: (_, _resume, _abort, throwInto) => throwInto(new Error("oops")),
      },
    ),
  );
  assertEq(r, "caught: oops");
});

test("DSL: uncaught throwInto rejects the run promise", async () => {
  const Risk = effect<{}, void>();
  function* prog() {
    yield* Risk({});
    return "ok";
  }
  await assertThrows(
    () =>
      run(
        prog,
        handlers(
          { Risk },
          {
            Risk: (_, _resume, _abort, throwInto) => throwInto(new Error("uncaught")),
          },
        ),
      ),
    (e) => e instanceof Error && e.message === "uncaught",
  );
});

// =============================================================================
// Dispatch & error paths
// =============================================================================

test("DSL: yielding an effect with no clause throws unhandled", async () => {
  const A = effect<{}, void>();
  const B = effect<{}, void>();
  function* prog() {
    yield* B({}); // not handled
    return 0;
  }
  // handlers({A}, {A:...}) — covers A only
  await assertThrows(
    () =>
      run(
        prog,
        handlers(
          { A },
          {
            A: (_, resume) => resume(),
          },
        ),
      ),
    (e) => e instanceof Error && /unhandled/.test(e.message),
  );
});

test("DSL: dispatch by symbol identity — two effects with same shape don't collide", async () => {
  // Two effects with identical shape get different symbols, so a handler for
  // A doesn't accidentally handle B even though their payload types match.
  const A = effect<{ v: number }, number>();
  const B = effect<{ v: number }, number>();
  function* prog() {
    const x = yield* A({ v: 1 });
    const y = yield* B({ v: 2 });
    return x * 10 + y;
  }
  const r = await run(
    prog,
    handlers(
      { A, B },
      {
        A: ({ v }, resume) => resume(v + 100), // returns 101
        B: ({ v }, resume) => resume(v + 200), // returns 202
      },
    ),
  );
  assertEq(r, 101 * 10 + 202); // 1212
});

// =============================================================================
// Multiple handlers, same program
// =============================================================================

test("DSL: same program runs under two different handlers (real vs mock)", async () => {
  const Get = effect<{ key: string }, string>();
  const Put = effect<{ key: string; value: string }, void>();

  function* prog() {
    const v = yield* Get({ key: "counter" });
    yield* Put({ key: "counter", value: `${v}!` });
    return v;
  }

  // Real handler with an actual store
  const realStore: Record<string, string> = { counter: "10" };
  const realHandler = handlers(
    { Get, Put },
    {
      Get: ({ key }, resume) => resume(realStore[key] ?? ""),
      Put: ({ key, value }, resume) => {
        realStore[key] = value;
        resume();
      },
    },
  );
  const realResult = await run(prog, realHandler);
  assertEq(realResult, "10");
  assertEq(realStore.counter, "10!");

  // Mock handler that records calls
  const calls: any[] = [];
  const mockHandler = handlers(
    { Get, Put },
    {
      Get: ({ key }, resume) => {
        calls.push(["Get", key]);
        resume("MOCK");
      },
      Put: ({ key, value }, resume) => {
        calls.push(["Put", key, value]);
        resume();
      },
    },
  );
  const mockResult = await run(prog, mockHandler);
  assertEq(mockResult, "MOCK");
  assertEq(calls, [
    ["Get", "counter"],
    ["Put", "counter", "MOCK!"],
  ]);
});

// =============================================================================
// Subgenerator composition with effects
// =============================================================================

test("DSL: subgenerator composition — yield* across nested generators", async () => {
  const Get = effect<{ k: string }, number>();
  function* sumOf(keys: string[]) {
    let total = 0;
    for (const k of keys) total += yield* Get({ k });
    return total;
  }
  function* prog() {
    const a = yield* sumOf(["a", "b"]);
    const b = yield* sumOf(["c"]);
    return a + b;
  }
  const r = await run(
    prog,
    handlers(
      { Get },
      {
        Get: ({ k }, resume) => resume(k.charCodeAt(0)),
      },
    ),
  );
  // 'a' = 97, 'b' = 98, 'c' = 99 — total 294
  assertEq(r, 97 + 98 + 99);
});

// =============================================================================
// Tag inspection
// =============================================================================

test("DSL: tagOf returns the effect's symbol from a yielded effect value", () => {
  const E = effect<{}, void>();
  const gen = E({});
  const eff = gen.next().value as any;
  const sym = tagOf(eff);
  assert(typeof sym === "symbol", "tagOf returned a symbol");
});

test("DSL: tagOf returns undefined for non-effect values", () => {
  assertSame(tagOf({} as any), undefined);
  assertSame(tagOf({ tag: "foo" } as any), undefined);
});

// =============================================================================
// Continuation safety in the DSL world
// =============================================================================

test("DSL: clause that resumes twice throws on second", async () => {
  const E = effect<{}, number>();
  let secondErr: unknown = null;
  function* prog() {
    return yield* E({});
  }
  const r = await run(
    prog,
    handlers(
      { E },
      {
        E: (_, resume) => {
          resume(1);
          try {
            resume(2);
          } catch (e) {
            secondErr = e;
          }
        },
      },
    ),
  );
  assertEq(r, 1);
  assert(secondErr instanceof FiberInvariantError);
});

test("DSL: late async resume after handler aborted throws", async () => {
  const Slow = effect<{}, number>();
  let lateErr: unknown = null;
  function* prog() {
    return yield* Slow({});
  }
  const r = await run<number>(
    prog,
    handlers(
      { Slow },
      {
        Slow: (_, resume, abort) => {
          setTimeout(() => {
            try {
              resume(99);
            } catch (e) {
              lateErr = e;
            }
          }, 20);
          abort(0);
        },
      },
    ),
  );
  assertEq(r, 0);
  await new Promise((r) => setTimeout(r, 40));
  assert(lateErr instanceof FiberInvariantError);
});

test("DSL: handler dispatch is robust to null/undefined yielded values", async () => {
  // Yielding null or undefined to a DSL handler should produce a clean
  // "unhandled effect" error, not a crash from reading symbol on null.
  function* gen() {
    yield null as any;
    return "unreachable";
  }
  const A = effect<{}, void>();
  await assertThrows(
    () => run(gen as any, handlers({ A }, { A: (_, resume) => resume() })),
    (e) => e instanceof Error && /unhandled/.test(e.message),
  );
});

test("DSL: tagOf is safe on null, undefined, and primitives", () => {
  assertSame(tagOf(null), undefined);
  assertSame(tagOf(undefined), undefined);
  assertSame(tagOf(42 as any), undefined);
  assertSame(tagOf("string" as any), undefined);
  assertSame(tagOf(true as any), undefined);
  assertSame(tagOf(Symbol("x") as any), undefined);
});

runAll("DSL (effect, handlers, run)");
