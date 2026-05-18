// index.ts — main public API.
//
// This is the default surface. Import from here unless you need something
// the DSL doesn't cover, in which case see `./advanced`.
//
//   import { effect, handlers, run } from "effects";
//
//   const Get = effect<{ key: string }, string>();
//   const Put = effect<{ key: string; value: string }, void>();
//
//   function* prog() {
//     const v = yield* Get({ key: "counter" });    // v: string
//     yield* Put({ key: "counter", value: v });
//   }
//
//   await run(prog, handlers({ Get, Put }, {
//     Get: ({ key }, resume) => resume(store[key]),
//     Put: ({ key, value }, resume) => { store[key] = value; resume(); },
//   }));

export { FiberInvariantError, run } from "./effects-bare.js";
export { effect, handlers } from "./effects-dsl.js";

// Type-level utilities that come up at user code call sites.
export type { ClauseFor, EffectCtor, Of, Payload, Response } from "./types.js";
