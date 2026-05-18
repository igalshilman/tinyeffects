// tests-internals.ts — scrutinize the scheduler and fiber state machine.
//
// These tests poke at the bare runtime (run + Dispatch). They focus on the
// state transitions, invariants, and edge cases of the loop — not the DSL.

import { type Dispatch, perform } from "../src/advanced.js";
import { FiberInvariantError, run } from "../src/effects-bare.js";
import { assert, assertEq, assertSame, assertThrows, runAll, test } from "./test-runner.js";

// =============================================================================
// Bare scheduler — happy paths
// =============================================================================

test("scheduler: generator that returns immediately, no yields", async () => {
  // biome-ignore lint/correctness/useYield: testing a generator that intentionally has no yields
  function* gen() {
    return 42;
  }
  const calls: any[] = [];
  const dispatch: Dispatch<number> = (eff, resume) => {
    calls.push(eff);
    resume(undefined);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 42);
  assertEq(calls.length, 0, "no clauses called");
});

test("scheduler: single yield, sync resume", async () => {
  function* gen() {
    const x = (yield "request") as number;
    return x * 2;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => resume(21);
  const r = await run(gen, dispatch);
  assertEq(r, 42);
});

test("scheduler: multiple yields, accumulate values", async () => {
  function* gen() {
    let total = 0;
    for (let i = 0; i < 5; i++) total += (yield i) as number;
    return total;
  }
  let counter = 0;
  const dispatch: Dispatch<number> = (eff, resume) => {
    counter++;
    resume(eff as number); // resume with the value we were asked for
  };
  const r = await run(gen, dispatch);
  assertEq(r, 0 + 1 + 2 + 3 + 4);
  assertEq(counter, 5, "5 clause invocations");
});

test("scheduler: resumes are typed faithfully (undefined, null, 0, false, NaN)", async () => {
  function* gen() {
    const vals: unknown[] = [];
    vals.push(yield "u");
    vals.push(yield "n");
    vals.push(yield "z");
    vals.push(yield "f");
    vals.push(yield "x");
    return vals;
  }
  const targets = [undefined, null, 0, false, NaN];
  let i = 0;
  const dispatch: Dispatch<unknown[]> = (_eff, resume) => resume(targets[i++]);
  const r = await run(gen, dispatch);
  assertSame(r[0], undefined);
  assertSame(r[1], null);
  assertSame(r[2], 0);
  assertSame(r[3], false);
  assert(Number.isNaN(r[4] as number), "NaN preserved");
});

// =============================================================================
// Suspension and async clauses
// =============================================================================

test("scheduler: async clause (setTimeout) — fiber suspends and resumes", async () => {
  function* gen() {
    const a = (yield "t1") as number;
    const b = (yield "t2") as number;
    return a + b;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    setTimeout(() => resume(10), 5);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 20);
});

test("scheduler: async clause via Promise.then", async () => {
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    Promise.resolve(7).then(resume);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 7);
});

test("scheduler: mixed sync + async clauses in same run", async () => {
  function* gen() {
    const a = (yield "sync") as number;
    const b = (yield "async") as number;
    const c = (yield "sync") as number;
    return [a, b, c];
  }
  let n = 0;
  const dispatch: Dispatch<number[]> = (eff, resume) => {
    n++;
    if (eff === "async") setTimeout(() => resume(n), 5);
    else resume(n);
  };
  const r = await run(gen, dispatch);
  assertEq(r, [1, 2, 3]);
});

// =============================================================================
// Abort semantics
// =============================================================================

test("scheduler: abort short-circuits and returns abort value", async () => {
  let reached = false;
  function* gen() {
    yield "first";
    reached = true; // should not be reached
    return "wrong";
  }
  const dispatch: Dispatch<string> = (_eff, _resume, abort) => abort("aborted!");
  const r = await run(gen, dispatch);
  assertEq(r, "aborted!");
  assert(!reached, "code after aborted yield should not run");
});

test("scheduler: abort does NOT run generator finally blocks", async () => {
  // Note: this documents current behavior. abort sets state directly and
  // exits the loop; the generator is left in a "suspended forever" state
  // and its finally blocks do not run.
  let finallyRan = false;
  function* gen() {
    try {
      yield "x";
    } finally {
      finallyRan = true;
    }
    return "ok";
  }
  const dispatch: Dispatch<string> = (_eff, _resume, abort) => abort("aborted");
  await run(gen, dispatch);
  assert(!finallyRan, "finally should NOT run after abort");
});

test("scheduler: abort value can be a complex object", async () => {
  type T = { ok: boolean; reason?: string; data?: string };
  function* gen(): Generator<string, T, any> {
    yield "x";
    return { ok: true, data: "should-not-see" };
  }
  const dispatch: Dispatch<T> = (_eff, _resume, abort) => abort({ ok: false, reason: "no" });
  const r = await run<T>(gen, dispatch);
  assertEq(r, { ok: false, reason: "no" });
});

// =============================================================================
// Throw-into semantics
// =============================================================================

test("scheduler: throwInto raises exception at yield site, catchable in generator", async () => {
  function* gen() {
    try {
      yield "x";
      return "no-throw";
    } catch (e) {
      return `caught: ${(e as Error).message}`;
    }
  }
  const dispatch: Dispatch<string> = (_eff, _resume, _abort, throwInto) =>
    throwInto(new Error("boom"));
  const r = await run(gen, dispatch);
  assertEq(r, "caught: boom");
});

test("scheduler: uncaught generator exception rejects the run promise", async () => {
  function* gen(): Generator<string, number, any> {
    yield "x";
    return 1;
  }
  const dispatch: Dispatch<number> = (_eff, _resume, _abort, throwInto) =>
    throwInto(new Error("uncaught"));
  await assertThrows(
    () => run(gen, dispatch),
    (e) => e instanceof Error && e.message === "uncaught",
  );
});

test("scheduler: generator that throws BEFORE yielding propagates out of run", async () => {
  function* gen(): Generator<string, never, any> {
    if (Math.random() >= 0) throw new Error("from-gen");
    yield "x";
    throw new Error("unreachable");
  }
  const dispatch: Dispatch<unknown> = (_eff, resume) => resume(undefined);
  await assertThrows(
    () => run(gen as any, dispatch),
    (e) => e instanceof Error && e.message === "from-gen",
  );
});

test("scheduler: generator that throws AFTER resume propagates out", async () => {
  function* gen(): Generator<string, void, any> {
    yield "x";
    throw new Error("after-resume");
  }
  const dispatch: Dispatch<void> = (_eff, resume) => resume(undefined);
  await assertThrows(
    () => run(gen, dispatch),
    (e) => e instanceof Error && e.message === "after-resume",
  );
});

// =============================================================================
// Continuation-safety invariants (the scheduler's core correctness checks)
// =============================================================================

test("invariant: calling resume twice from the same clause throws on the second", async () => {
  let caught: unknown = null;
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    resume(1);
    try {
      resume(2);
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, 1, "first resume wins");
  assert(caught instanceof FiberInvariantError, "second resume should throw FiberInvariantError");
});

test("invariant: resume after abort throws", async () => {
  let caught: unknown = null;
  function* gen() {
    yield "x";
    return "unreachable";
  }
  const dispatch: Dispatch<string> = (_eff, resume, abort) => {
    abort("done");
    try {
      resume("late");
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "done");
  assert(caught instanceof FiberInvariantError);
});

test("invariant: abort after resume throws", async () => {
  let caught: unknown = null;
  function* gen() {
    const v = (yield "x") as number;
    return v * 10;
  }
  const dispatch: Dispatch<number> = (_eff, resume, abort) => {
    resume(3);
    try {
      abort(99);
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, 30, "resume wins; abort throws");
  assert(caught instanceof FiberInvariantError);
});

test("invariant: throwInto after resume throws", async () => {
  let caught: unknown = null;
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume, _abort, throwInto) => {
    resume(7);
    try {
      throwInto(new Error("late"));
    } catch (e) {
      caught = e;
    }
  };
  await run(gen, dispatch);
  assert(caught instanceof FiberInvariantError);
});

test("invariant: late async resume (after run resolves) throws", async () => {
  // The clause stashes the resume in a timer that fires after the run is
  // done. The late resume must throw, not silently corrupt anything.
  let lateError: unknown = null;
  function* gen() {
    const x = (yield "first") as number;
    return x;
  }
  const dispatch: Dispatch<number> = (eff, resume, abort) => {
    if (eff === "first") {
      // Schedule a late resume...
      setTimeout(() => {
        try {
          resume(99);
        } catch (e) {
          lateError = e;
        }
      }, 20);
      // ...but immediately abort.
      abort(0);
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, 0);
  // Wait for the late timer.
  await new Promise((r) => setTimeout(r, 40));
  assert(lateError instanceof FiberInvariantError, "late resume should throw");
});

// =============================================================================
// Subgenerators (yield*)
// =============================================================================

test("scheduler: yield* delegates correctly across nested generators", async () => {
  function* inner(): Generator<string, number, any> {
    const a = (yield "a") as number;
    const b = (yield "b") as number;
    return a + b;
  }
  function* outer(): Generator<string, number, any> {
    const x = yield* inner();
    const y = (yield "c") as number;
    return x * y;
  }
  let i = 0;
  const dispatch: Dispatch<number> = (_eff, resume) => resume(++i);
  // inner yields a→1, b→2 (sum=3); outer yields c→3; total = 3 * 3 = 9
  const r = await run(outer, dispatch);
  assertEq(r, 9);
});

test("scheduler: deeply nested yield* (recursion to depth 50)", async () => {
  function* rec(n: number): Generator<string, number, any> {
    if (n === 0) return 0;
    const v = (yield `level-${n}`) as number;
    const rest = yield* rec(n - 1);
    return v + rest;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => resume(1);
  const r = await run(() => rec(50), dispatch);
  assertEq(r, 50); // 50 levels, each contributing 1
});

// =============================================================================
// Stress: many effects, mix of sync/async, ensures no state corruption
// =============================================================================

test("scheduler: 1000 effects, alternating sync/async, totals correct", async () => {
  function* gen() {
    let total = 0;
    for (let i = 0; i < 1000; i++) total += (yield i) as number;
    return total;
  }
  const dispatch: Dispatch<number> = (eff, resume) => {
    const n = eff as number;
    if (n % 7 === 0) setTimeout(() => resume(n), 0);
    else resume(n);
  };
  const r = await run(gen, dispatch);
  // Sum 0..999
  assertEq(r, (999 * 1000) / 2);
});

test("scheduler: same dispatch shared across two runs preserves correctness", async () => {
  // The dispatch is a stateless function. Run two computations sequentially.
  function* g(n: number) {
    let s = 0;
    for (let i = 0; i < n; i++) s += (yield i) as number;
    return s;
  }
  const dispatch: Dispatch<number> = (eff, resume) => resume((eff as number) + 1);
  const r1 = await run(() => g(5), dispatch); // (1+2+3+4+5) = 15
  const r2 = await run(() => g(3), dispatch); // (1+2+3) = 6
  assertEq(r1, 15);
  assertEq(r2, 6);
});

// =============================================================================
// Resume value types — anything goes; the runtime is value-agnostic
// =============================================================================

test("scheduler: resume with a function passes the function through unchanged", async () => {
  function* gen() {
    const fn = (yield "x") as (n: number) => number;
    return fn(7);
  }
  const passedFn = (n: number) => n * 2;
  const dispatch: Dispatch<number> = (_eff, resume) => resume(passedFn);
  const r = await run(gen, dispatch);
  assertEq(r, 14);
});

test("scheduler: resume with a Promise — passed through as-is, no auto-await", async () => {
  // The scheduler does not auto-await Promise resume values — they're passed
  // through unchanged. The user can choose to await them outside the generator
  // (after run resolves) or in a different way (not inside a sync generator).
  function* gen() {
    const p = (yield "x") as Promise<number>;
    return p; // returned as the run() value, not awaited inside
  }
  const dispatch: Dispatch<Promise<number>> = (_eff, resume) => resume(Promise.resolve(99));
  const r = await run<Promise<number>>(gen, dispatch);
  // r itself is a Promise; awaiting it externally gives us 99.
  const inner = await r;
  assertEq(inner, 99);
});

test("scheduler: resume with a Generator does not auto-delegate", async () => {
  function* inner() {
    yield "inner-y";
    return 5;
  }
  function* gen() {
    const g = (yield "x") as Generator<string, number>;
    return typeof g.next; // just check we got the generator object back
  }
  const dispatch: Dispatch<string> = (_eff, resume) => resume(inner());
  const r = await run(gen, dispatch);
  assertEq(r, "function");
});

test("scheduler: resume value preserves object identity", async () => {
  const ref = { id: "stable" };
  function* gen() {
    return (yield "x") as typeof ref;
  }
  const dispatch: Dispatch<typeof ref> = (_eff, resume) => resume(ref);
  const r = await run(gen, dispatch);
  assertSame(r, ref, "same object reference must come through unchanged");
});

// =============================================================================
// Abort with unusual values
// =============================================================================

test("scheduler: abort with undefined", async () => {
  function* gen() {
    yield "x";
    return 42;
  }
  const dispatch: Dispatch<number | undefined> = (_eff, _resume, abort) => abort(undefined);
  const r = await run<number | undefined>(gen, dispatch);
  assertSame(r, undefined);
});

test("scheduler: abort with null", async () => {
  function* gen() {
    yield "x";
    return "wrong";
  }
  const dispatch: Dispatch<string | null> = (_eff, _resume, abort) => abort(null);
  const r = await run<string | null>(gen, dispatch);
  assertSame(r, null);
});

test("scheduler: abort with 0 and false", async () => {
  function* gen0(): Generator<string, number, any> {
    yield "x";
    return 99;
  }
  function* genF(): Generator<string, boolean, any> {
    yield "x";
    return true;
  }
  const r0 = await run<number>(gen0, (_e, _r, abort) => abort(0));
  const rF = await run<boolean>(genF, (_e, _r, abort) => abort(false));
  assertSame(r0, 0);
  assertSame(rF, false);
});

// =============================================================================
// throwInto edge cases
// =============================================================================

test("scheduler: throwInto, caught, then yield again works", async () => {
  function* gen() {
    let caughtMsg = "";
    try {
      yield "first";
    } catch (e) {
      caughtMsg = (e as Error).message;
    }
    const v = (yield "second") as number;
    return `${caughtMsg}-${v}`;
  }
  let n = 0;
  const dispatch: Dispatch<string> = (eff, resume, _abort, throwInto) => {
    if (eff === "first") throwInto(new Error("bang"));
    else resume(++n);
  };
  const r = await run(gen, dispatch);
  assertEq(r, "bang-1");
});

test("scheduler: throwInto where the generator's catch re-throws a different error", async () => {
  function* gen() {
    try {
      yield "x";
    } catch (_e) {
      throw new Error("transformed");
    }
    return "no";
  }
  const dispatch: Dispatch<string> = (_eff, _r, _a, throwInto) => throwInto(new Error("orig"));
  const e = (await assertThrows(
    () => run(gen, dispatch),
    (e) => e instanceof Error,
  )) as Error;
  assertEq(e.message, "transformed");
});

test("scheduler: throwInto with non-Error value (e.g. a string) propagates that value", async () => {
  function* gen() {
    try {
      yield "x";
      return "no-catch";
    } catch (e) {
      return `caught: ${String(e)}`;
    }
  }
  const dispatch: Dispatch<string> = (_eff, _r, _a, throwInto) => throwInto("just-a-string");
  const r = await run(gen, dispatch);
  assertEq(r, "caught: just-a-string");
});

test("invariant: throwInto twice from the same clause throws on the second", async () => {
  let caught: unknown = null;
  function* gen() {
    try {
      yield "x";
    } catch (_e) {
      return "caught" as any;
    }
    return "unreachable";
  }
  const dispatch: Dispatch<string> = (_eff, _r, _a, throwInto) => {
    throwInto(new Error("first"));
    try {
      throwInto(new Error("second"));
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "caught", "first throwInto wins");
  assert(caught instanceof FiberInvariantError);
});

// =============================================================================
// finally semantics under resume/throwInto (NOT abort, which we already covered)
// =============================================================================

test("scheduler: finally runs when generator returns normally via resume", async () => {
  let ran = false;
  function* gen() {
    try {
      const v = (yield "x") as number;
      return v;
    } finally {
      ran = true;
    }
  }
  const dispatch: Dispatch<number> = (_eff, resume) => resume(7);
  const r = await run(gen, dispatch);
  assertEq(r, 7);
  assert(ran, "finally must run on normal completion");
});

test("scheduler: finally runs when throwInto causes generator to exit via throw", async () => {
  let ran = false;
  function* gen() {
    try {
      yield "x";
    } finally {
      ran = true;
    }
    return 0;
  }
  const dispatch: Dispatch<number> = (_eff, _r, _a, throwInto) => throwInto(new Error("e"));
  await assertThrows(() => run(gen, dispatch));
  assert(ran, "finally must run when error escapes");
});

test("scheduler: yield inside a finally still gets dispatched", async () => {
  // After catching a throwInto, the generator's finally yields another effect.
  // That effect must still be handled by the dispatch.
  let secondHandled = false;
  function* gen(): Generator<string, string, any> {
    try {
      yield "first";
      return "no-throw";
    } finally {
      yield "in-finally";
    }
  }
  const dispatch: Dispatch<string> = (eff, resume, _abort, throwInto) => {
    if (eff === "first") throwInto(new Error("oops"));
    else if (eff === "in-finally") {
      secondHandled = true;
      resume(undefined);
    }
  };
  await assertThrows(() => run(gen, dispatch));
  assert(secondHandled, "yield inside finally must be dispatched");
});

// =============================================================================
// Timing: microtask vs macrotask boundaries
// =============================================================================

test("scheduler: resume via microtask (Promise.resolve().then) works", async () => {
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    Promise.resolve().then(() => resume(42));
  };
  const r = await run(gen, dispatch);
  assertEq(r, 42);
});

test("scheduler: resume via queueMicrotask works", async () => {
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    queueMicrotask(() => resume(7));
  };
  const r = await run(gen, dispatch);
  assertEq(r, 7);
});

test("scheduler: sync resume followed by async resume — async loses (invariant catches)", async () => {
  let lateErr: unknown = null;
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    resume(1);
    setTimeout(() => {
      try {
        resume(2);
      } catch (e) {
        lateErr = e;
      }
    }, 5);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 1, "sync resume wins");
  await new Promise((r) => setTimeout(r, 20));
  assert(lateErr instanceof FiberInvariantError);
});

test("scheduler: two competing async resumes — first one wins, second errors", async () => {
  let lateErr: unknown = null;
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    setTimeout(() => resume(1), 5);
    setTimeout(() => {
      try {
        resume(2);
      } catch (e) {
        lateErr = e;
      }
    }, 20);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 1);
  await new Promise((r) => setTimeout(r, 40));
  assert(lateErr instanceof FiberInvariantError, "second async resume must error");
});

// =============================================================================
// Concurrent runs (separate fibers don't interfere)
// =============================================================================

test("scheduler: many concurrent runs of the same generator don't cross-contaminate", async () => {
  function* gen(id: number) {
    const a = (yield ["a", id]) as number;
    const b = (yield ["b", id]) as number;
    return id * 100 + a + b;
  }
  // Dispatch returns the id+ marker so we can detect misrouting.
  const dispatch: Dispatch<number> = (eff, resume) => {
    const [_kind, id] = eff as [string, number];
    setTimeout(() => resume(id * 10), Math.random() * 10); // jitter
  };
  const runs = Array.from({ length: 50 }, (_, i) => run(() => gen(i), dispatch));
  const results = await Promise.all(runs);
  for (let i = 0; i < 50; i++) {
    // Each run: id*100 + (id*10) + (id*10) = id*120
    assertEq(results[i], i * 120, `run ${i} should be ${i * 120}`);
  }
});

test("scheduler: run inside a clause (a 'nested' run) works correctly", async () => {
  // A clause that itself starts another run. Two separate fibers, two separate
  // scheduler loops. The outer fiber must suspend properly, the inner must
  // run to completion before resuming the outer.
  function* inner() {
    const x = (yield "inner-eff") as number;
    return x + 1;
  }
  function* outer() {
    const v = (yield "outer-eff") as number;
    return v * 10;
  }
  const innerDispatch: Dispatch<number> = (_eff, resume) => resume(5);
  const outerDispatch: Dispatch<number> = (_eff, resume) => {
    run(inner, innerDispatch).then(resume);
  };
  const r = await run(outer, outerDispatch);
  assertEq(r, 60); // inner returns 6, outer multiplies by 10
});

// =============================================================================
// Wake / suspension lifecycle
// =============================================================================

test("scheduler: signal clears wake before invoking it (no double-wake)", async () => {
  // Construct a clause that synchronously calls resume from inside resume's
  // own continuation. If signal() didn't null out wake first, this would
  // call the previous wake's callback twice. Verified indirectly by checking
  // results aren't duplicated.
  let yields = 0;
  function* gen() {
    let total = 0;
    while (yields < 3) {
      total += (yield "x") as number;
      yields++;
    }
    return total;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    setTimeout(() => resume(1), 0);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 3, "exactly 3 yields, exactly 3 resumes");
});

// =============================================================================
// Generators returning special values
// =============================================================================

test("scheduler: generator returning Infinity / -Infinity / very large numbers", async () => {
  function* g1() {
    yield "x";
    return Infinity;
  }
  function* g2() {
    yield "x";
    return -Infinity;
  }
  function* g3() {
    yield "x";
    return Number.MAX_SAFE_INTEGER;
  }
  const d: Dispatch<number> = (_e, r) => r(undefined);
  assertSame(await run(g1, d), Infinity);
  assertSame(await run(g2, d), -Infinity);
  assertSame(await run(g3, d), Number.MAX_SAFE_INTEGER);
});

test("scheduler: generator returning a function", async () => {
  const fn = () => 42;
  function* gen() {
    yield "x";
    return fn;
  }
  const r = await run(gen, (_e, resume) => resume(undefined));
  assertSame(r, fn);
  assertEq(r(), 42);
});

test("scheduler: generator yields the same effect object twice (referential reuse)", async () => {
  // The user might cache an effect object. The scheduler must not freak out.
  const cached = { tag: "cached" };
  function* gen() {
    const a = (yield cached) as number;
    const b = (yield cached) as number;
    return a + b;
  }
  let n = 0;
  const dispatch: Dispatch<number> = (eff, resume) => {
    assertSame(eff, cached, "yielded the cached object");
    resume(++n);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 3); // 1+2
});

// =============================================================================
// perform() helper (from advanced)
// =============================================================================

test("perform: yields the effect and returns the typed response (branded)", async () => {
  // The perform helper is mostly useful in the bare style with Resp brands.
  type GetEff = { tag: "get"; key: string } & { readonly __response?: (_: never) => string };
  const get = (key: string): GetEff => ({ tag: "get", key });
  function* prog() {
    const v = yield* perform(get("foo"));
    return v.toUpperCase();
  }
  const r = await run(prog, (eff, resume) => {
    resume(`val-of-${(eff as GetEff).key}`);
  });
  assertEq(r, "VAL-OF-FOO");
});

test("perform: works for an unbranded effect (response type is unknown but runtime works)", async () => {
  // No Resp<T> brand — perform still works, response type just becomes unknown.
  const plain = { tag: "x" };
  function* prog() {
    const v = (yield* perform(plain as any)) as number;
    return v + 1;
  }
  const r = await run(prog, (_e, resume) => resume(41));
  assertEq(r, 42);
});

// =============================================================================
// Infinite generators terminated externally
// =============================================================================

test("scheduler: an infinite generator (while(true) yield) is terminated by abort", async () => {
  let yields = 0;
  function* infinite(): Generator<string, never, any> {
    while (true) {
      yield "tick";
      yields++;
    }
  }
  let count = 0;
  const dispatch: Dispatch<string> = (_eff, resume, abort) => {
    if (++count < 5) resume(undefined);
    else abort("stopped");
  };
  const r = await run<string>(infinite, dispatch);
  assertEq(r, "stopped");
  assertEq(yields, 4, "yielded 4 times, then aborted on the 5th");
});

// =============================================================================
// Stress: deep yield* with mixed sync/async + abort somewhere in the middle
// =============================================================================

test("scheduler: abort halts deep yield* chain immediately, no further code runs", async () => {
  let inner_after = 0;
  let outer_after = 0;
  function* inner() {
    yield "inner-1";
    inner_after++; // should not run
    return 0;
  }
  function* outer() {
    yield* inner();
    outer_after++; // should not run
    return 1;
  }
  const dispatch: Dispatch<number> = (_eff, _resume, abort) => abort(99);
  const r = await run(outer, dispatch);
  assertEq(r, 99);
  assertEq(inner_after, 0);
  assertEq(outer_after, 0);
});

test("scheduler: throwInto in a subgenerator can be caught in the outer", async () => {
  function* inner(): Generator<string, number, any> {
    yield "i";
    return 0;
  }
  function* outer(): Generator<string, string, any> {
    try {
      yield* inner();
      return "no-catch";
    } catch (e) {
      return `outer-caught: ${(e as Error).message}`;
    }
  }
  const dispatch: Dispatch<string> = (_eff, _r, _a, throwInto) =>
    throwInto(new Error("from-inner"));
  const r = await run(outer, dispatch);
  assertEq(r, "outer-caught: from-inner");
});

// =============================================================================
// Dispatch contract violations
// =============================================================================

test("scheduler: dispatch that calls nothing causes run to hang (not a bug, documented)", async () => {
  // If a clause never calls resume/abort/throwInto, the fiber stays suspended
  // forever and the run promise never resolves. We can't test that it hangs
  // (would hang the test), so we test the inverse: a quick deadline showing
  // the run hasn't resolved within it.
  function* gen() {
    yield "x";
    return 1;
  }
  const dispatch: Dispatch<number> = (_eff, _resume) => {
    /* nothing */
  };
  const runPromise = run(gen, dispatch);
  const timeout = new Promise((r) => setTimeout(() => r("timeout"), 30));
  const winner = await Promise.race([runPromise.then(() => "run"), timeout]);
  assertEq(winner, "timeout", "run should NOT resolve if dispatch never resumes");
});

// =============================================================================
// Effect-value identity edge cases — the dispatch must not introspect the
// yielded value beyond passing it through.
// =============================================================================

test("scheduler: yielding null is dispatched (regression for null-sentinel bug)", async () => {
  // The fiber previously used `null` as a "done" sentinel from step(); a
  // generator that yielded `null` looked like "done" and the run hung. The
  // discriminated `{done, effect}` result fixes this.
  function* gen() {
    const r = (yield null) as string;
    return r;
  }
  let received: unknown = "not called";
  const dispatch: Dispatch<string> = (eff, resume) => {
    received = eff;
    resume("ok");
  };
  const r = await run(gen, dispatch);
  assertSame(received, null, "clause should be called with null");
  assertEq(r, "ok");
});

test("scheduler: yielding undefined is dispatched (sibling to the null-yield test)", async () => {
  function* gen() {
    const r = (yield undefined) as string;
    return r;
  }
  let received: unknown = "not called";
  const dispatch: Dispatch<string> = (eff, resume) => {
    received = eff;
    resume("ok");
  };
  const r = await run(gen, dispatch);
  assertSame(received, undefined, "clause should be called with undefined");
  assertEq(r, "ok");
});

test("scheduler: yielding 0 / false / '' / NaN are all dispatched", async () => {
  function* gen() {
    const a = yield 0;
    const b = yield false;
    const c = yield "";
    const d = yield NaN;
    return [a, b, c, d];
  }
  const seen: unknown[] = [];
  const dispatch: Dispatch<unknown[]> = (eff, resume) => {
    seen.push(eff);
    resume(eff);
  };
  const r = (await run(gen as any, dispatch)) as unknown[];
  assertEq(seen.length, 4);
  assertSame(seen[0], 0);
  assertSame(seen[1], false);
  assertSame(seen[2], "");
  assert(Number.isNaN(seen[3] as number), "NaN was yielded and dispatched");
  // round-trip: each resume value matches the yielded effect
  assertSame(r[0], 0);
  assertSame(r[1], false);
  assertSame(r[2], "");
  assert(Number.isNaN(r[3] as number));
});

// =============================================================================
// Continuation-reuse semantics (single-shot, last yield wins)
// =============================================================================

test("scheduler: stashed resume from yield N, called during yield N+1, resumes N+1", async () => {
  // The `resume` callback closes over the fiber, not any specific yield.
  // If a clause stashes resume from yield #1 and the run progresses to yield
  // #2, calling the stashed resume will resume yield #2 (whichever yield is
  // currently suspended). This documents the single-shot, fiber-scoped
  // nature of resume.
  let stashed: ((v: unknown) => void) | null = null;
  function* gen() {
    const a = (yield "first") as string;
    const b = (yield "second") as string;
    return `${a}-${b}`;
  }
  const dispatch: Dispatch<string> = (eff, resume) => {
    if (eff === "first") {
      stashed = resume;
      resume("A"); // legitimate resume of #1
    } else {
      // We're now suspended on yield #2. Call the stashed resume — it acts on
      // the currently-suspended state, which is yield #2, not #1.
      stashed?.("STASH_WINS");
    }
  };
  const r = await run(gen, dispatch);
  // The stashed call to resume during yield #2 set the input to "STASH_WINS",
  // so b becomes "STASH_WINS".
  assertEq(r, "A-STASH_WINS");
});

test("scheduler: stashed resume called after run completes throws", async () => {
  // Documented above (late-async-resume test), but specifically here: even
  // calling the resume *synchronously after the run resolves* throws.
  let stashed: ((v: unknown) => void) | null = null;
  function* gen() {
    return (yield "x") as string;
  }
  const dispatch: Dispatch<string> = (_eff, resume) => {
    stashed = resume;
    resume("ok");
  };
  const r = await run(gen, dispatch);
  assertEq(r, "ok");
  // Now the fiber is done. Stashed resume should refuse.
  let caught: unknown = null;
  try {
    stashed?.("late");
  } catch (e) {
    caught = e;
  }
  assert(caught instanceof FiberInvariantError);
});

// =============================================================================
// Invariant: extra transition pairs not covered by earlier tests
// =============================================================================

test("invariant: abort twice from the same clause throws on the second", async () => {
  let caught: unknown = null;
  function* gen() {
    yield "x";
    return "unreachable";
  }
  const dispatch: Dispatch<string> = (_eff, _resume, abort) => {
    abort("first");
    try {
      abort("second");
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "first");
  assert(caught instanceof FiberInvariantError);
});

test("invariant: resume after throwInto throws", async () => {
  let caught: unknown = null;
  function* gen() {
    try {
      yield "x";
    } catch {
      return "caught";
    }
    return "no-throw";
  }
  const dispatch: Dispatch<string> = (_eff, resume, _abort, throwInto) => {
    throwInto(new Error("boom"));
    try {
      resume("late");
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "caught");
  assert(caught instanceof FiberInvariantError);
});

test("invariant: abort after throwInto throws", async () => {
  let caught: unknown = null;
  function* gen() {
    try {
      yield "x";
    } catch {
      return "caught";
    }
    return "no-throw";
  }
  const dispatch: Dispatch<string> = (_eff, _resume, abort, throwInto) => {
    throwInto(new Error("boom"));
    try {
      abort("late");
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "caught");
  assert(caught instanceof FiberInvariantError);
});

test("invariant: throwInto after abort throws", async () => {
  let caught: unknown = null;
  function* gen() {
    yield "x";
    return "unreachable";
  }
  const dispatch: Dispatch<string> = (_eff, _resume, abort, throwInto) => {
    abort("ok");
    try {
      throwInto(new Error("late"));
    } catch (e) {
      caught = e;
    }
  };
  const r = await run(gen, dispatch);
  assertEq(r, "ok");
  assert(caught instanceof FiberInvariantError);
});

// =============================================================================
// More wake / signal edge cases
// =============================================================================

test("scheduler: many setTimeout(0) clauses in a row maintain ordering", async () => {
  function* gen() {
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) seen.push((yield i) as number);
    return seen;
  }
  const dispatch: Dispatch<number[]> = (eff, resume) => {
    setTimeout(() => resume((eff as number) * 2), 0);
  };
  const r = await run(gen, dispatch);
  for (let i = 0; i < 20; i++) {
    assertEq(r[i], i * 2, `index ${i}`);
  }
});

test("scheduler: dispatch can pass resume to setImmediate-like deferral", async () => {
  // queueMicrotask schedules into the microtask queue, which fires sooner
  // than setTimeout but still asynchronously.
  function* gen() {
    return (yield "x") as number;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    queueMicrotask(() => resume(7));
  };
  const r = await run(gen, dispatch);
  assertEq(r, 7);
});

// =============================================================================
// Concurrency and isolation
// =============================================================================

test("scheduler: two runs on independent generators with shared dispatch don't share state", async () => {
  // Each run has its own Fiber. The dispatch closure can be shared, as long
  // as it doesn't itself hold mutable state per-fiber.
  function* gen(label: string) {
    const r = (yield label) as string;
    return r;
  }
  let counter = 0;
  const dispatch: Dispatch<string> = (eff, resume) => {
    resume(`${eff}-${++counter}`);
  };
  // Two runs sequentially.
  const [r1, r2] = await Promise.all([
    run(() => gen("a"), dispatch),
    run(() => gen("b"), dispatch),
  ]);
  // Whichever started first gets counter=1, the other gets counter=2.
  assert(r1 === "a-1" || r1 === "a-2");
  assert(r2 === "b-1" || r2 === "b-2");
  assert(r1 !== r2, "different runs got different counter values");
});

test("scheduler: parallel runs with async dispatch — both complete", async () => {
  function* gen(n: number) {
    let total = 0;
    for (let i = 0; i < n; i++) total += (yield i) as number;
    return total;
  }
  const dispatch: Dispatch<number> = (eff, resume) => {
    setTimeout(() => resume(eff as number), 1);
  };
  const [a, b] = await Promise.all([run(() => gen(10), dispatch), run(() => gen(5), dispatch)]);
  assertEq(a, 45);
  assertEq(b, 10);
});

// =============================================================================
// Generator semantics — gen.return() is not used, abort just halts.
// =============================================================================

test("scheduler: gen.return is NOT invoked on abort (no cleanup)", async () => {
  // Confirms the implementation choice: abort sets state to "aborted" and
  // exits, but never calls gen.return(). The generator's body is left
  // suspended at its last yield; finally blocks do not run. (Tested already
  // for finally, but this is the explicit mechanical guarantee.)
  const trace: string[] = [];
  function* gen() {
    trace.push("before-yield");
    try {
      yield "x";
      trace.push("after-yield");
    } finally {
      trace.push("finally");
    }
    return "ok";
  }
  await run<string>(gen, (_eff, _resume, abort) => abort("aborted"));
  assertEq(trace, ["before-yield"]);
});

// =============================================================================
// Implementation invariant: resumed() can only be called once between signals
// =============================================================================

test("invariant: fiber.resumed() is the scheduler's only awaiter (single suspend)", async () => {
  // The scheduler always awaits resumed() before stepping. This test makes
  // sure the loop never enters a state where two awaits race. We do this
  // by running a long-suspended fiber and checking nothing crashes — if the
  // invariant were broken, the second resumed() call would throw
  // FiberInvariantError.
  function* gen() {
    for (let i = 0; i < 10; i++) yield i;
    return 42;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    setTimeout(() => resume(undefined), 0);
  };
  const r = await run(gen, dispatch);
  assertEq(r, 42);
});

// =============================================================================
// Dispatch-side error propagation
// =============================================================================

test("scheduler: synchronous dispatch throw propagates out of run as rejection", async () => {
  // If the dispatch function itself throws (not via throwInto), the exception
  // should propagate out of the awaiting run() promise as a rejection.
  function* gen() {
    yield "x";
    return 1;
  }
  const dispatch: Dispatch<number> = () => {
    throw new Error("dispatch-broken");
  };
  await assertThrows(
    () => run(gen, dispatch),
    (e) => e instanceof Error && (e as Error).message === "dispatch-broken",
  );
});

test("scheduler: dispatch resumes then throws — resume committed, throw escapes", async () => {
  // If a clause resumes and then throws synchronously, the resume already
  // committed (state went to runnable), but the throw escapes the dispatch
  // call and rejects the run.
  function* gen() {
    const x = (yield "x") as number;
    return x;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => {
    resume(42);
    throw new Error("after-resume");
  };
  await assertThrows(
    () => run(gen, dispatch),
    (e) => e instanceof Error && (e as Error).message === "after-resume",
  );
});

test("scheduler: comp() factory itself throws (before producing a generator) — propagates", async () => {
  // The user passes `comp` as a thunk. If the thunk itself throws (before
  // producing a generator), the exception rejects the run promise.
  const comp = (): Generator<unknown, number, unknown> => {
    throw new Error("comp-threw");
  };
  const dispatch: Dispatch<number> = (_eff, resume) => resume(undefined);
  await assertThrows(
    () => run(comp, dispatch),
    (e) => e instanceof Error && (e as Error).message === "comp-threw",
  );
});

// =============================================================================
// Effect-value flow: identity from yield to dispatch
// =============================================================================

test("scheduler: yielded effect object identity is preserved through dispatch (referential)", async () => {
  // The exact reference yielded by the generator should be the exact same
  // reference passed to dispatch — no wrapping, no cloning.
  const marker = { sentinel: Symbol("identity-check") };
  let seen: unknown = null;
  function* gen() {
    yield marker;
    return 0;
  }
  const dispatch: Dispatch<number> = (eff, resume) => {
    seen = eff;
    resume(undefined);
  };
  await run(gen, dispatch);
  assertSame(seen, marker);
});

test("scheduler: clause that mutates the yielded effect — mutation observable to generator", async () => {
  // Documents that we do NOT freeze or clone effects. Whether mutation is a
  // good idea is a separate question; this test asserts the observable
  // behavior so any change is intentional.
  const obj: { hit: boolean } = { hit: false };
  let observed: boolean | "not-set" = "not-set";
  function* gen() {
    yield obj;
    observed = obj.hit; // see the mutation the clause did
    return 0;
  }
  const dispatch: Dispatch<number> = (eff, resume) => {
    (eff as { hit: boolean }).hit = true;
    resume(undefined);
  };
  await run(gen, dispatch);
  assertEq(observed, true);
});

test("scheduler: effects can be primitives (number, string, boolean)", async () => {
  // Effects don't have to be objects. Anything yielded goes through dispatch
  // unchanged.
  const seen: unknown[] = [];
  function* gen() {
    yield 42;
    yield "hello";
    yield true;
    return 0;
  }
  await run(gen, (eff, resume) => {
    seen.push(eff);
    resume(undefined);
  });
  assertEq(seen, [42, "hello", true]);
});

// =============================================================================
// Stack-depth resilience
// =============================================================================

test("scheduler: 500 sync yields don't blow the stack", async () => {
  // The fiber loop is a `while(true)` — sync resumes should reuse the same
  // stack frame indefinitely. Pick a depth that would clearly blow a
  // naive recursive impl.
  function* gen() {
    let total = 0;
    for (let i = 0; i < 500; i++) total += (yield i) as number;
    return total;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => resume(1);
  const r = await run(gen, dispatch);
  assertEq(r, 500);
});

test("scheduler: 200-level deep sync yield* doesn't blow the stack", async () => {
  // Deeper than the existing 50-level test. 200 is well within engine limits
  // but deep enough that any regression in the recursive call path would
  // surface.
  function* rec(n: number): Generator<string, number, unknown> {
    if (n === 0) return 0;
    const v = (yield `lvl-${n}`) as number;
    const rest = yield* rec(n - 1);
    return v + rest;
  }
  const dispatch: Dispatch<number> = (_eff, resume) => resume(1);
  const r = await run(() => rec(200), dispatch);
  assertEq(r, 200);
});

// =============================================================================
// Microtask scheduling
// =============================================================================

test("scheduler: sync resumes do not yield to the microtask queue between effects", async () => {
  // When dispatch resumes synchronously, the fiber should run end-to-end
  // without microtask hops. Observable: a microtask queued BEFORE run starts
  // should not fire until after run resolves.
  let microtaskFired = false;
  Promise.resolve().then(() => {
    microtaskFired = true;
  });
  let progressedTo = 0;
  function* gen() {
    yield "a";
    progressedTo = 1;
    yield "b";
    progressedTo = 2;
    yield "c";
    progressedTo = 3;
    return progressedTo;
  }
  // Note: run() is async, so it returns a Promise; the synchronous portion
  // runs until the first await. With all-sync dispatch, run never awaits.
  // The result: progressedTo reaches 3 before any microtask fires.
  const p = run(gen, (_eff, resume) => resume(undefined));
  // We're still in the same microtask as the run-starter. The microtask
  // queued above hasn't run yet.
  assertEq(microtaskFired, false, "sync run completed without yielding to microtasks");
  // Should have reached the end synchronously
  assertEq(progressedTo, 3);
  await p;
});

test("scheduler: async clause does yield to microtask queue", async () => {
  // The inverse: with async dispatch, there must be at least one microtask
  // turn between yields (the await fiber.resumed()).
  let microtaskFired = false;
  Promise.resolve().then(() => {
    microtaskFired = true;
  });
  function* gen() {
    yield "x";
    return 0;
  }
  await run(gen, (_eff, resume) => {
    Promise.resolve().then(() => resume(undefined));
  });
  assertEq(microtaskFired, true, "the queued microtask must have run while we were awaiting");
});

// =============================================================================
// Mixed continuation patterns (cross-cycle)
// =============================================================================

test("scheduler: throwInto + caught + resume — full cycle of mixed continuations", async () => {
  // The most demanding control flow: first yield is throwInto'd, generator
  // catches it, yields again (with the caught error's message as data),
  // second clause resumes with a final value. Tests that the input channel
  // (value vs throw) is reset between cycles.
  function* gen() {
    try {
      yield "first";
    } catch (e) {
      const x = (yield (e as Error).message) as string;
      return x;
    }
    return "no-throw";
  }
  let n = 0;
  const dispatch: Dispatch<string> = (eff, resume, _abort, throwInto) => {
    n++;
    if (n === 1) throwInto(new Error("boom"));
    else if (n === 2) resume(`recovered:${eff}`);
  };
  const r = await run(gen, dispatch);
  assertEq(r, "recovered:boom");
});

test("scheduler: alternating throwInto and resume across multiple yields keeps state correct", async () => {
  function* gen() {
    let acc = 0;
    for (let i = 0; i < 3; i++) {
      try {
        acc += (yield i) as number;
      } catch (e) {
        acc += (e as Error).message.length;
      }
    }
    return acc;
  }
  let n = 0;
  const dispatch: Dispatch<number> = (eff, resume, _abort, throwInto) => {
    n++;
    if (n === 1)
      resume((eff as number) + 10); // 0+10 = 10
    else if (n === 2)
      throwInto(new Error("ab")); // caught, +2
    else resume(99); // +99
  };
  const r = await run(gen, dispatch);
  assertEq(r, 10 + 2 + 99);
});

// =============================================================================
// Parallelism integrity
// =============================================================================

test("scheduler: many independent runs in parallel don't interfere with each other's state", async () => {
  // Start N runs simultaneously, each driving its own generator that loops
  // until it reaches a target. Each should produce its correct result
  // independent of the others, even though the same dispatch is shared.
  function* gen(target: number) {
    let n = 0;
    while (n < target) {
      n = (yield n) as number;
    }
    return n;
  }
  const dispatch: Dispatch<number> = (eff, resume) => {
    setTimeout(() => resume((eff as number) + 1), Math.random() * 5);
  };
  const results = await Promise.all([
    run(() => gen(3), dispatch),
    run(() => gen(7), dispatch),
    run(() => gen(5), dispatch),
    run(() => gen(2), dispatch),
    run(() => gen(9), dispatch),
  ]);
  assertEq(results, [3, 7, 5, 2, 9]);
});

runAll("internals (scheduler & fiber)");
