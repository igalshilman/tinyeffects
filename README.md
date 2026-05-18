# effects

Algebraic effects for TypeScript, built on generators.

```ts
import { effect, handlers, run } from "effects";

const Get = effect<{ key: string }, string>();
const Put = effect<{ key: string; value: string }, void>();

function* program() {
  const v = yield* Get({ key: "counter" });    // v: string
  yield* Put({ key: "counter", value: v + "!" });
  return v.length;
}

const store: Record<string, string> = { counter: "41" };

await run(program, handlers({ Get, Put }, {
  Get: ({ key }, resume) => resume(store[key] ?? ""),
  Put: ({ key, value }, resume) => { store[key] = value; resume(); },
}));
```

## What this is

A small library that lets you write code in terms of *what* effects you want to perform, and separately define *how* those effects are interpreted.

The pattern: programs are generators that yield typed requests. A handler interprets each yielded request, possibly resuming the program with a result. The same program text can be run with different handlers — a real one in production, a fake one in tests, a recording one in development.

This is what people sometimes call "algebraic effects." Other tools in this space include [Effection](https://frontside.com/effection), [Effect](https://effect.website/), and the experimental [OCaml 5 effect handlers](https://v2.ocaml.org/manual/effects.html). This library is much smaller than any of those — it does one thing.

## What this is not

- Not a fully-featured effect system. No effect typing in the function signature ("this function performs `Get`"). Effects are tracked nominally by the union of constructors you import.
- Not a concurrency framework. There is no fiber-spawning, no cancellation propagation, no structured concurrency primitives. One fiber, one handler, run to completion.
- Not async/await replacement. Handlers can be async; programs are not. Programs see synchronous results from `yield*`.

If you need any of those, look at the projects linked above.

## Install

```sh
npm install effects
```

Requires a TypeScript target that supports generators (ES2018+).

## Core concepts

### Effects

An effect is a request for something to happen. You declare one with `effect<Payload, Response>()`:

```ts
const Sleep = effect<{ ms: number }, void>();
const HttpGet = effect<{ url: string }, { status: number; body: string }>();
const Random = effect<{}, number>();
```

`Payload` is the input data; `Response` is what the program receives back from the handler. Each call to `effect()` allocates a fresh internal symbol so two effects with the same shape are still distinct.

The result is a constructor *and* a generator function. You call it with a payload, then `yield*` the result:

```ts
function* program() {
  const value = yield* Random({});              // value: number
  const response = yield* HttpGet({ url: "/" }); // response: { status, body }
  yield* Sleep({ ms: 100 });                     // returns void
}
```

TypeScript infers the return type of each `yield*` from the effect declaration. No casts.

### Handlers

A handler is a function from a yielded effect to a side effect. You build one with `handlers()`, passing your effects bundle and a parallel object of clauses:

```ts
const handler = handlers({ Sleep, HttpGet, Random }, {
  Sleep:   ({ ms }, resume)   => setTimeout(() => resume(), ms),
  HttpGet: ({ url }, resume)  => fetch(url).then(r => r.text()).then(body => resume({ status: 200, body })),
  Random:  (_, resume)        => resume(Math.random()),
});
```

Each clause receives:

- the **payload** (narrowed to that effect's type)
- **`resume(value)`** — feed a result back into the awaiting `yield*`
- **`abort(value)`** — short-circuit the whole computation, `run` returns `value`
- **`throwInto(error)`** — throw `error` from the awaiting `yield*` site

Exactly one of `resume`, `abort`, or `throwInto` must be called per clause invocation. The library throws if you call more than one, or none.

Clauses can be **synchronous or asynchronous**. They can defer `resume` via promises, timers, callbacks — anything. The program suspends until the clause acts.

TypeScript enforces exhaustiveness: every effect in the bundle must have a matching clause.

### Running

```ts
const result = await run(program, handler);
```

`run` returns a `Promise<T>` where `T` is the program's return type. The promise resolves when the program returns normally or a clause calls `abort`. It rejects if the generator throws.

## Async, abort, throwing

```ts
const Confirm = effect<{ message: string }, boolean>();

function* checkout() {
  const ok = yield* Confirm({ message: "Pay $99?" });
  if (!ok) return "cancelled";
  // ...
  return "paid";
}

await run(checkout, handlers({ Confirm }, {
  // Async clause — defer resume across a real user prompt:
  Confirm: ({ message }, resume) => {
    showDialog(message, (answer) => resume(answer));
  },
}));
```

Short-circuit the whole computation with `abort`:

```ts
const Divide = effect<{ a: number; b: number }, number>();

function* compute() {
  const x = yield* Divide({ a: 10, b: 0 });
  return x * 2;
}

const result = await run<{ ok: true; v: number } | { ok: false }>(compute, handlers({ Divide }, {
  Divide: ({ a, b }, resume, abort) => {
    if (b === 0) abort({ ok: false });
    else resume(a / b);
  },
}));
// result === { ok: false }
```

Throw into the program with `throwInto`:

```ts
const Fetch = effect<{ url: string }, Response>();

function* program() {
  try {
    const r = yield* Fetch({ url: "/api" });
    return r.status;
  } catch (e) {
    return -1;
  }
}

await run(program, handlers({ Fetch }, {
  Fetch: ({ url }, resume, abort, throwInto) => {
    fetch(url).then(resume, throwInto);
  },
}));
```

## Type extraction

You can extract types from declared effects for use in helpers and tests:

```ts
import type { Payload, Response, Of } from "effects";

const Get = effect<{ key: string }, string>();

type GetPayload  = Payload<typeof Get>;   // { key: string }
type GetResponse = Response<typeof Get>;  // string
type GetEffect   = Of<typeof Get>;         // the yielded effect value
```

## Advanced usage

The library is layered. Most users only need `effect`, `handlers`, and `run`. For cases that need finer control, the runtime is exposed via `effects/advanced`:

```ts
import { run } from "effects";
import type { Dispatch } from "effects/advanced";

// Bring your own effect representation:
type MyEff = { kind: "tick" } | { kind: "halt"; reason: string };

function* prog(): Generator<MyEff, number, any> {
  let n = 0;
  while (n < 10) { (yield { kind: "tick" }) as void; n++; }
  yield { kind: "halt", reason: "done" };
  return n;
}

const dispatch: Dispatch<number> = (eff, resume) => {
  switch ((eff as MyEff).kind) {
    case "tick": resume(undefined); break;
    case "halt": resume(undefined); break;
  }
};

const result = await run(prog, dispatch);
```

When to reach for this:

- You're integrating with an existing effect representation (e.g. a workflow engine, a parser, a state machine library) whose effect type you don't control.
- You want a custom dispatch — for tracing, multi-handler chains, recording-and-replay, etc.
- You're in a performance-critical loop and benchmarks show that the DSL's per-effect overhead matters. A `switch`-based dispatch on a discriminated union is roughly 2-3× faster than the DSL's symbol+Map dispatch.

`effects/advanced` also exports `perform`, `Resp`, `ResponseOf`, and `tagOf` for building your own variant of the DSL.

## Performance

Throughput on a tight loop with three alternating effects (Node 22, MacBook):

| Style | Effects/sec |
|---|---|
| DSL (`yield* Get({...})`) | ~7.5M |
| Bare (`yield` literal + switch dispatch) | ~18M |

A real program's clauses do enough work that dispatch overhead is in the noise. Reach for the bare style only if you've measured.

## Caveats and footguns

- **Clauses must call exactly one of `resume`/`abort`/`throwInto`.** The library throws `FiberInvariantError` if you call two, or stash the resume callback and call it after the program has finished. You can call it asynchronously (after a timer, a fetch, etc.) — just not after the run resolves.
- **`yield*`, not `yield`.** Always use `yield* Get(...)` with the DSL, not `yield Get(...)`. The latter is a type error but a subtle one.
- **The `T` in `run<T>` is the program's return type, not the effect's.** Programs return one type; effects can yield many.
- **No fiber spawning.** If you want concurrency, you'll need to build it on top.

## License

MIT
