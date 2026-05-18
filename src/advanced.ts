// advanced.ts — escape hatches for users who need to go below the DSL.
//
// Most users should use the main entry point (`./index`). Reach for this
// module only when you need to:
//
//   - Yield arbitrary objects, not just DSL-declared effects
//   - Implement a custom dispatch (e.g. for performance, instrumentation, or
//     interop with another effect system)
//   - Inspect or manipulate effect values without going through the DSL
//
// Example: bare-style program with manual dispatch:
//
//   import { run } from "effects";
//   import type { Dispatch } from "effects/advanced";
//
//   type MyEffect =
//     | { tag: "get"; key: string }
//     | { tag: "put"; key: string; value: string };
//
//   function* prog(): Generator<MyEffect, number, any> {
//     const v = (yield { tag: "get", key: "n" }) as string;
//     yield { tag: "put", key: "n", value: v + "!" };
//     return v.length;
//   }
//
//   const dispatch: Dispatch<number> = (eff, resume) => {
//     switch ((eff as MyEffect).tag) {
//       case "get": resume(store[eff.key]); break;
//       case "put": store[eff.key] = eff.value; resume(undefined); break;
//     }
//   };
//
//   await run(prog, dispatch);

export { perform } from "./effects-bare.js";
export { tagOf } from "./effects-dsl.js";
export type { Dispatch, Resp, ResponseOf } from "./types.js";
