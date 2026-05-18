// example.ts — the main demo. This is how you use the library 99% of the time.

import { effect, handlers, run } from "../src/index.js";

// =============================================================================
// 1. Declare effects with payload and response types.
// =============================================================================

const Get = effect<{ key: string }, string>();
const Put = effect<{ key: string; value: string }, void>();
const Log = effect<{ message: string }, void>();

// =============================================================================
// 2. Write programs. `yield*` an effect to invoke it and get a typed result.
// =============================================================================

function* program() {
  yield* Log({ message: "starting" });
  const v = yield* Get({ key: "counter" }); // v: string
  const n = parseInt(v, 10) + 1;
  yield* Put({ key: "counter", value: String(n) });
  return n;
}

// =============================================================================
// 3. Build a handler — clauses keyed by the same names as your effects.
//    TypeScript enforces exhaustiveness; each clause's payload is narrowed.
// =============================================================================

const store: Record<string, string> = { counter: "41" };

const handler = handlers(
  { Get, Put, Log },
  {
    Get: ({ key }, resume) => resume(store[key] ?? ""),
    Put: ({ key, value }, resume) => {
      store[key] = value;
      resume();
    },
    Log: ({ message }, resume) => {
      console.log(`[log] ${message}`);
      resume();
    },
  },
);

// =============================================================================
// 4. Run.
// =============================================================================

(async () => {
  const result = await run(program, handler);
  console.log("result:", result); // 42
})();
