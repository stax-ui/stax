/**
 * Sibling-coordination primitive for compound components.
 *
 * A {@link Barrier} lets a family of sibling Effects run a *phase 1*
 * block — in which they publish facts into a shared shape — and then
 * suspend until every sibling has either also parked at the barrier or
 * run to completion. Each `participate` call then returns the final,
 * merged shape, and phase 2 runs with the full picture available.
 *
 * The motivating problem: a compound like `Field.Root(Label, Control,
 * Description, Error)` needs each child to know facts that are only
 * discoverable once every child has been inspected — whether a
 * Description is present, which id the user put on Control, etc.
 * Signals don't help here because reactive subscriptions aren't live
 * during the initial render. A barrier lets each child declare what it
 * contributes up front, read what the siblings contributed, and then
 * emit its DOM in one pass.
 *
 * Renderer-agnostic: lives in `@stax-ui/core` and is re-exported by
 * `@stax-ui/dom` through its platform-neutral barrel. Compound libraries
 * that target non-DOM renderers (future RN, native) use the same
 * primitive.
 *
 * @example
 * ```ts
 * import { defineBarrier } from "@stax-ui/core";
 *
 * const FieldBarrier = defineBarrier<{
 *   controlId: string;
 *   descId: string;
 *   hasDescription: boolean;
 * }>("Field");
 *
 * const Root = (props, ...children) =>
 *   Effect.gen(function* () {
 *     const controlId = yield* UniqueId.make("field");
 *     const descId = yield* UniqueId.make("desc");
 *     return yield* $.div(
 *       FieldBarrier.collect(
 *         { controlId, descId, hasDescription: false },
 *         ...children,
 *       ),
 *     );
 *   });
 *
 * const Control = (attrs) =>
 *   Effect.gen(function* () {
 *     const bar = yield* FieldBarrier.Tag;
 *     const { controlId, descId, hasDescription } = yield* bar.participate();
 *     return yield* $.input({
 *       ...attrs,
 *       id: controlId,
 *       "aria-describedby": hasDescription ? descId : undefined,
 *     });
 *   });
 *
 * const Description = (text) =>
 *   Effect.gen(function* () {
 *     const bar = yield* FieldBarrier.Tag;
 *     const { descId } = yield* bar.participate(
 *       (s) => ({ ...s, hasDescription: true }),
 *     );
 *     return yield* $.p({ id: descId }, text);
 *   });
 * ```
 *
 * @module
 */

import { Context, Deferred, Effect, Ref } from "effect";

/**
 * Raised when `participate` is awoken by something other than its
 * own barrier completing — the parent's scope closed, every sibling
 * failed, or the dev-mode deadlock watchdog fired.
 */
export class BarrierAbandoned {
  readonly _tag = "BarrierAbandoned" as const;
  constructor(readonly reason: string) {}
}

/**
 * A handle a child uses to register with its sibling barrier.
 */
export interface Barrier<S> {
  /**
   * Publish an optional update to the shared shape, then suspend
   * until every sibling has also participated or finished. Resolves
   * with the final shape — guaranteed to reflect every sibling's
   * contributions.
   *
   * Calling `participate` more than once from the same child is a
   * no-op for the sibling count; later calls just re-read the final
   * shape without modifying it.
   */
  readonly participate: (
    update?: (prev: S) => S,
  ) => Effect.Effect<S, BarrierAbandoned>;
}

/**
 * Opaque tag identity for a barrier family. The `__barrierBrand` field
 * is the identity carrier each child's `Effect.Effect.Context` sees —
 * it's what `collect` strips from `R` with `Exclude`. Not callable or
 * constructible from outside.
 */
export interface BarrierTag<S> extends Context.Tag<BarrierTag<S>, Barrier<S>> {
  readonly __barrierBrand: S;
}

/**
 * The surface returned by {@link defineBarrier}. Explicit so the public
 * types never leak Effect's internal tag symbols.
 */
export interface BarrierFactory<S> {
  readonly Tag: BarrierTag<S>;
  readonly collect: {
    /** Zero-children fast path — no barrier is actually built. */
    (seed: S): Effect.Effect<[], BarrierAbandoned, never>;
    <const CS extends ReadonlyArray<Effect.Effect<unknown, unknown, unknown>>>(
      seed: S,
      ...children: CS
    ): Effect.Effect<
      { -readonly [K in keyof CS]: Effect.Effect.Success<CS[K]> },
      Effect.Effect.Error<CS[number]> | BarrierAbandoned,
      Exclude<Effect.Effect.Context<CS[number]>, BarrierTag<S>>
    >;
  };
}

/**
 * Create a new barrier family. Call once per compound at module scope —
 * the returned `Tag` and `collect` are what Root and children consume.
 *
 * The returned object's `Tag` is what children yield to obtain their
 * handle; `collect` is what Root wraps its children with.
 *
 * @param name - Used for debugging and the underlying `Context.Tag`
 * identifier. Pick something stable across versions.
 */
export const defineBarrier = <S>(name: string): BarrierFactory<S> => {
  class Tag extends Context.Tag(`@stax-ui/core/Barrier/${name}`)<
    Tag,
    Barrier<S>
  >() {}

  const collect = ((
    seed: S,
    ...children: ReadonlyArray<Effect.Effect<unknown, unknown, unknown>>
  ) => {
    if (children.length === 0) {
      return Effect.succeed([]);
    }

    return Effect.gen(function* () {
      const shape = yield* Ref.make(seed);
      const released = yield* Deferred.make<S, BarrierAbandoned>();
      const pending = yield* Ref.make(children.length);

      const releaseIfDone = Ref.get(pending).pipe(
        Effect.flatMap((n) =>
          n <= 0
            ? Ref.get(shape).pipe(
                Effect.flatMap((s) => Deferred.succeed(released, s)),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      );

      const decrement = Ref.update(pending, (n) => n - 1).pipe(
        Effect.andThen(releaseIfDone),
      );

      // Each child gets its OWN handle so we can tell per-child whether
      // it parked. Finalizer below decrements for the "ran to completion
      // without participating" case without double-counting a child that
      // did participate.
      const results = yield* Effect.forEach(
        children,
        (child) =>
          Effect.gen(function* () {
            const parked = yield* Ref.make(false);
            const bar: Barrier<S> = {
              participate: (update) =>
                Effect.gen(function* () {
                  const already = yield* Ref.getAndSet(parked, true);
                  if (!already) {
                    if (update) yield* Ref.update(shape, update);
                    yield* decrement;
                  }
                  return yield* Deferred.await(released);
                }),
            };
            return yield* child.pipe(
              Effect.provideService(Tag, bar),
              Effect.ensuring(
                Ref.get(parked).pipe(
                  Effect.flatMap((p) => (p ? Effect.void : decrement)),
                ),
              ),
            );
          }),
        { concurrency: "unbounded" },
      );

      return results;
    });
  }) as BarrierFactory<S>["collect"];

  return { Tag: Tag as unknown as BarrierTag<S>, collect };
};
