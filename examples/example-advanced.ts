// example-advanced.ts — ADVANCED USAGE.
//
// This example shows the escape-hatch API for users who want to bypass the DSL
// and provide their own effect data shapes and dispatch logic. Most users
// should NOT use this style — see `./example.ts` for the standard usage.
//
// When to use this style:
//   - Hot loops where every nanosecond matters (a switch-based dispatch is
//     significantly faster than the DSL's Map-based one)
//   - Integrating with a pre-existing effect representation
//   - Building custom dispatch logic (e.g. tracing, multi-handler chains)

import type { Dispatch } from "../src/advanced.js";
import { run } from "../src/index.js";

// =============================================================================
// User declares effects however they like. Here, a plain discriminated union.
// =============================================================================

type Effect =
  | { tag: "get"; key: string }
  | { tag: "put"; key: string; value: string }
  | { tag: "log"; message: string };

// =============================================================================
// Programs yield effect literals. The `as` cast is how you tell TypeScript
// the response type for each yield.
// =============================================================================

function* program(): Generator<Effect, number, any> {
  yield { tag: "log", message: "start" };
  const v = (yield { tag: "get", key: "counter" }) as string;
  const n = parseInt(v, 10) + 1;
  yield { tag: "put", key: "counter", value: String(n) };
  return n;
}

// =============================================================================
// Dispatch is yours. Here, a switch on the tag — V8's fastest dispatch shape.
// =============================================================================

const store: Record<string, string> = { counter: "41" };

const dispatch: Dispatch<number> = (eff, resume) => {
  switch ((eff as Effect).tag) {
    case "get":
      resume(store[eff.key] ?? "");
      break;
    case "put":
      store[eff.key] = eff.value;
      resume(undefined);
      break;
    case "log":
      console.log(`[log] ${eff.message}`);
      resume(undefined);
      break;
  }
};

(async () => {
  const result = await run(program, dispatch);
  console.log("result:", result); // 42
})();
