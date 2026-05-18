// types.ts — all the type-level contracts for the library.
//
// Runtime values are in `effects-bare.ts` and `effects-dsl.ts`. This file
// holds the shapes those modules pass between themselves and expose to users.

// =============================================================================
// Bare-runtime types
// =============================================================================

/** Phantom type-only brand: declares that performing this effect yields a `T`.
 *  The `__response` field is type-only and never set at runtime. */
export type Resp<T> = { readonly __response?: (_: never) => T };

/** Extract the response type from a branded effect. Returns `unknown` for
 *  effects without a brand (so the user gets a noisy result instead of `any`). */
export type ResponseOf<E> = E extends Resp<infer T> ? T : unknown;

/** A dispatch function: given a yielded value, call `resume` to feed a result
 *  back into the awaiting yield, `abort` to short-circuit the whole computation,
 *  or `throwInto` to inject an exception at the yield site. The dispatch may be
 *  sync or async (defer via setTimeout / await / promise / etc).
 *
 *  Exactly one of resume/abort/throwInto must be called per yielded effect.
 *  Calling more than one is a programmer error and will throw. */
export type Dispatch<T> = (
  effect: any,
  resume: (value: any) => void,
  abort: (value: T) => void,
  throwInto: (error: unknown) => void,
) => void;

// =============================================================================
// DSL types
// =============================================================================

/** The hidden slot key. All effect values carry `[tagSym]: <their symbol>`. */
export const tagSym = Symbol.for("effects.tag");

/** An effect constructor: a generator function carrying the effect's identity.
 *
 *  Call it with the payload to get a generator. Use it as `yield* Get(payload)`
 *  to perform the effect and receive the typed response. */
export interface EffectCtor<P, R> {
  (payload: P): Generator<P & Resp<R> & { readonly [tagSym]: symbol }, R, any>;
  readonly [tagSym]: symbol;
}

/** Extract the payload type from an effect constructor. */
export type Payload<E> = E extends EffectCtor<infer P, any> ? P : never;

/** Extract the response type from an effect constructor. */
export type Response<E> = E extends EffectCtor<any, infer R> ? R : never;

/** The effect-value type yielded by a constructor (the data that flows to dispatch). */
export type Of<E> =
  E extends EffectCtor<infer P, infer R> ? P & Resp<R> & { readonly [tagSym]: symbol } : never;

/** A handler clause for a specific effect: receives the narrowed effect, plus
 *  typed `resume` / `abort` / `throwInto`. */
export type ClauseFor<E extends EffectCtor<any, any>, T> = (
  effect: Of<E>,
  resume: (value: Response<E>) => void,
  abort: (value: T) => void,
  throwInto: (error: unknown) => void,
) => void;
