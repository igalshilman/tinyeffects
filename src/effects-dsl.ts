// effects-dsl.ts — declarative layer with symbol-based effect identity.
//
// Each effect gets a fresh symbol at declaration time. Every effect value
// carries [tagSym] set to that symbol — hidden, stable, pointer-identity-unique.
// Dispatch is Map<effectSymbol, clause>, looked up by the value at [tagSym].

import type { ClauseFor, Dispatch, EffectCtor, Resp } from "./types.js";
import { tagSym } from "./types.js";

// =============================================================================
// effect — declare an effect; the result is BOTH a constructor and a typed
// "perform" in one. Call it with the payload and `yield*` the result.
// =============================================================================

/** Declare an effect.
 *
 *   const Get = effect<{ key: string }, string>();
 *
 *   function* prog() {
 *     const v = yield* Get({ key: "foo" });   // v: string
 *   }
 *
 * Type params: payload shape and response type. No runtime arg — identity is
 * by symbol, allocated fresh per call to `effect()`. */
export function effect<P, R>(): EffectCtor<P, R> {
  const sym = Symbol();
  const ctor = function* (
    payload: P,
  ): Generator<P & Resp<R> & { readonly [tagSym]: symbol }, R, any> {
    const eff: any = { ...payload };
    eff[tagSym] = sym;
    return (yield eff) as R;
  } as any;
  ctor[tagSym] = sym;
  return ctor;
}

/** Read the effect symbol from an effect value (for user-built custom dispatch).
 *  Returns `undefined` for values that aren't branded effect objects. */
export function tagOf(eff: unknown): symbol | undefined {
  if (eff === null || typeof eff !== "object") return undefined;
  return (eff as any)[tagSym];
}

// =============================================================================
// handlers — typed dispatch from a bundle + clauses
// =============================================================================

/** Build a dispatch from a bundle of effect constructors and a parallel clauses
 *  object. Keys must match — TypeScript enforces exhaustiveness, and each
 *  clause's payload + resume are narrowed to that effect's types.
 *
 *  Hot path: `eff[tagSym]` (one symbol-keyed property read) → `Map.get(sym)`. */
export function handlers<Spec extends Record<string, EffectCtor<any, any>>, T>(
  effects: Spec,
  clauses: { [K in keyof Spec]: ClauseFor<Spec[K], T> },
): Dispatch<T> {
  const bySym = new Map<symbol, ClauseFor<any, T>>();
  for (const k in effects) bySym.set(effects[k][tagSym], clauses[k]);

  return (eff, resume, abort, throwInto) => {
    const sym = eff !== null && typeof eff === "object" ? (eff as any)[tagSym] : undefined;
    const clause = sym !== undefined ? bySym.get(sym) : undefined;
    if (clause === undefined) {
      throw new Error(`unhandled effect`);
    }
    clause(eff, resume, abort, throwInto);
  };
}
