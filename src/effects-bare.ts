// effects-bare.ts — fiber + scheduler, dispatch is whatever the user provides.

import type { Dispatch, Resp, ResponseOf } from "./types.js";

export class FiberInvariantError extends Error {}

/** Yield an effect and get its typed response back, no cast needed at the
 *  call site. The user calls this as `yield* perform(MyEffect(args))`. */
export function* perform<E extends Resp<any>>(eff: E): Generator<E, ResponseOf<E>, any> {
  return (yield eff) as ResponseOf<E>;
}

// =============================================================================
// Fiber + scheduler
// =============================================================================

type Input = { kind: "value"; v: unknown } | { kind: "throw"; e: unknown };

type FiberState<T> =
  | { tag: "runnable"; input: Input }
  | { tag: "suspended" }
  | { tag: "done"; value: T }
  | { tag: "aborted"; value: T };

class Fiber<T> {
  state: FiberState<T> = { tag: "runnable", input: { kind: "value", v: undefined } };
  private wake: (() => void) | null = null;

  constructor(private gen: Generator<any, T, any>) {}

  resume(value: unknown): void {
    if (this.state.tag !== "suspended") throw new FiberInvariantError();
    this.state = { tag: "runnable", input: { kind: "value", v: value } };
    this.signal();
  }
  throwInto(error: unknown): void {
    if (this.state.tag !== "suspended") throw new FiberInvariantError();
    this.state = { tag: "runnable", input: { kind: "throw", e: error } };
    this.signal();
  }
  abort(value: T): void {
    if (this.state.tag !== "suspended") throw new FiberInvariantError();
    this.state = { tag: "aborted", value };
    this.signal();
  }
  step(): { done: true } | { done: false; effect: unknown } {
    if (this.state.tag !== "runnable") throw new FiberInvariantError();
    const { input } = this.state;
    const r = input.kind === "value" ? this.gen.next(input.v) : this.gen.throw(input.e);
    if (r.done) {
      this.state = { tag: "done", value: r.value };
      return { done: true };
    }
    this.state = { tag: "suspended" };
    return { done: false, effect: r.value };
  }
  resumed(): Promise<void> {
    if (this.state.tag !== "suspended") throw new FiberInvariantError();
    if (this.wake !== null) throw new FiberInvariantError();
    return new Promise<void>((r) => {
      this.wake = r;
    });
  }
  private signal(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
}

/** Run a generator-based computation with a user-provided dispatch. */
export async function run<T>(
  comp: () => Generator<any, T, any>,
  dispatch: Dispatch<T>,
): Promise<T> {
  const fiber = new Fiber<T>(comp());
  const resume = (v: unknown) => fiber.resume(v);
  const abort = (v: T) => fiber.abort(v);
  const throwInto = (e: unknown) => fiber.throwInto(e);

  while (true) {
    switch (fiber.state.tag) {
      case "runnable": {
        const r = fiber.step();
        if (r.done) break;
        dispatch(r.effect, resume, abort, throwInto);
        break;
      }
      case "suspended":
        await fiber.resumed();
        break;
      case "done":
      case "aborted":
        return fiber.state.value;
    }
  }
}
