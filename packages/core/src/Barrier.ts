/**
 * Sibling-coordination primitive for compound components.
 *
 * A {@link Barrier} lets a family of Effects run under one `collect`
 * publish facts into a shared shape, then read back the final merged
 * shape to drive their own render. The motivating problem: in a
 * compound like `Field.Root(Label, Control, Description, Error)` each
 * child needs to know facts only discoverable once every sibling has
 * been inspected — whether a Description is present, which id the user
 * put on Control, and so on. Signals don't help during the initial
 * render; a barrier lets each child declare what it contributes up
 * front, read what the siblings contributed, and then emit its DOM in
 * one pass.
 *
 * The handle splits into two operations:
 *
 * - {@link Barrier.participate} — synchronously publish an optional
 *   update to the shared shape. **Does not park.** Any descendant of a
 *   `collect` may call it, any number of times.
 *
 * - {@link Barrier.released} — park until every direct child of the
 *   enclosing `collect` has either also parked at `released` or run to
 *   completion. Resolves with the merged final shape.
 *
 * Splitting the two lets nested participants register without being
 * blocked by an earlier sibling parking, and lets a single fiber apply
 * more than one update over the course of its render. A late update —
 * one attempted after the barrier has already released — fails loudly
 * with {@link LateParticipation} instead of being silently dropped.
 *
 * Renderer-agnostic: lives in `@stax-ui/core` and is re-exported by
 * `@stax-ui/dom` through its platform-neutral barrel. Compound
 * libraries that target non-DOM renderers use the same primitive.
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
 *     if (attrs.id) yield* bar.participate((s) => ({ ...s, controlId: attrs.id }));
 *     const { controlId, descId, hasDescription } = yield* bar.released;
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
 *     yield* bar.participate((s) => ({ ...s, hasDescription: true }));
 *     const { descId } = yield* bar.released;
 *     return yield* $.p({ id: descId }, text);
 *   });
 * ```
 *
 * @module
 */

import { Context, Data, Deferred, Effect, Option, Ref } from "effect";

import { getSlotHint, RendererContext, setSlotHint } from "./Renderer.js";

/**
 * Marker service that tells `combineChildren` (and any other
 * sibling-fanout point) to run its children as forked fibers rather
 * than sequentially. `collect` provides it to every descendant so a
 * layout wrapper (`$.div({class:"row"}, Label, Control)`) inside a
 * barrier subtree renders its children in parallel — participants
 * then all land their `participate` writes before any one of them
 * fires release.
 *
 * Outside a barrier subtree the service is absent and children render
 * sequentially (today's fast path, zero fiber-fork overhead).
 */
export class ConcurrentChildrenCtx extends Context.Tag(
  "@stax-ui/core/ConcurrentChildrenCtx",
)<ConcurrentChildrenCtx, true>() {}

/**
 * Raised from a parked `released` when the barrier is abandoned —
 * every sibling failed, the enclosing scope closed, or (future) the
 * dev-mode deadlock watchdog fired.
 */
export class BarrierAbandoned extends Data.TaggedError("BarrierAbandoned")<{
  readonly reason: string;
}> {}

/**
 * Raised from `participate` when the barrier has already released.
 *
 * In practice this means an earlier sibling's `released` read fired
 * the barrier before this fiber got its turn to register. The usual
 * culprit is a layout wrapper (like a plain `$.div`) that renders its
 * children sequentially: if the first child parks on `released`, later
 * siblings never run until after release, and their `participate`
 * calls arrive too late.
 *
 * Mitigations, in rough order:
 *
 * 1. Call `participate` *before* any yield that could park (reading
 *    `released`, awaiting a Deferred, waiting on a Scope). Writes that
 *    happen entirely before the first park are always in time.
 * 2. Keep participants as direct children of `collect`, where they
 *    render concurrently.
 * 3. If you need participants under a shared layout node, render that
 *    layer concurrently rather than through a sequential container.
 */
export class LateParticipation extends Data.TaggedError("LateParticipation")<{
  readonly barrierName: string;
}> {}

/**
 * A handle a descendant uses to interact with its sibling barrier.
 */
export interface Barrier<S> {
  /**
   * Publish an optional update to the shared shape. Synchronous —
   * this does not park. Any descendant under the enclosing `collect`
   * may call it any number of times; updates compose in call order
   * through the shared `Ref`.
   *
   * Fails with {@link LateParticipation} if the barrier has already
   * released before this call lands. See the class docstring for the
   * typical causes and fixes.
   */
  readonly participate: (
    update?: (prev: S) => S,
  ) => Effect.Effect<void, LateParticipation>;

  /**
   * Suspend until every direct child of this `collect` has either
   * also reached `released` or returned, and resume with the final
   * merged shape.
   *
   * Reading `released` more than once from the same direct-child
   * subtree is idempotent — only the first read counts that subtree
   * as "waiting".
   */
  readonly released: Effect.Effect<S, BarrierAbandoned>;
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
    (seed: S): Effect.Effect<[], never, never>;
    <const CS extends ReadonlyArray<Effect.Effect<unknown, unknown, unknown>>>(
      seed: S,
      ...children: CS
    ): Effect.Effect<
      { -readonly [K in keyof CS]: Effect.Effect.Success<CS[K]> },
      Effect.Effect.Error<CS[number]>,
      Exclude<Effect.Effect.Context<CS[number]>, BarrierTag<S>>
    >;
  };
}

/**
 * Create a new barrier family. Call once per compound at module scope —
 * the returned `Tag` and `collect` are what Root and children consume.
 *
 * @param name - Used in debug output and the underlying `Context.Tag`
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
      const releasedDef = yield* Deferred.make<S, BarrierAbandoned>();
      const resolved = yield* Ref.make(false);
      const pending = yield* Ref.make(children.length);

      const fireRelease = Effect.gen(function* () {
        yield* Ref.set(resolved, true);
        const final = yield* Ref.get(shape);
        yield* Deferred.succeed(releasedDef, final);
      });

      const releaseIfDone = Ref.get(pending).pipe(
        Effect.flatMap((n) => (n <= 0 ? fireRelease : Effect.void)),
      );

      const decrement = Ref.update(pending, (n) => n - 1).pipe(
        Effect.andThen(releaseIfDone),
      );

      // Shared across every descendant of this `collect`. Writes land
      // on the same Ref; a call that arrives after release is loud.
      const participate: Barrier<S>["participate"] = (update) =>
        Effect.gen(function* () {
          const already = yield* Ref.get(resolved);
          if (already) {
            return yield* new LateParticipation({ barrierName: name });
          }
          if (update) yield* Ref.update(shape, update);
        });

      // Each direct child gets its own `released` so first-read
      // decrements exactly once per subtree. The finalizer decrements
      // for "ran to completion without reading released" without
      // double-counting a subtree that did.
      //
      // Prepare each child upfront so we can hand the already-wrapped
      // list to the renderer's `renderConcurrent`. Hand-off to the
      // renderer is the hook the hydration walker uses to reserve one
      // childIndex slice per forked fiber; without it, every fork
      // would scan from the parent's current cursor and only the
      // first-run child would find its SSR counterpart.
      const prepared: Array<Effect.Effect<unknown, unknown, unknown>> = [];
      for (const child of children) {
        const parked = yield* Ref.make(false);
        const released = Effect.gen(function* () {
          const already = yield* Ref.getAndSet(parked, true);
          if (!already) {
            // Give concurrent sibling fibers a chance to land their
            // `participate` writes before we decrement and risk firing
            // release. Without this, a fiber that races to `released`
            // before its siblings have had a turn would resolve the
            // deferred while its siblings still think they can
            // participate — they'd then hit LateParticipation on a
            // `participate` call that was in their sync prefix.
            yield* Effect.yieldNow();
            yield* decrement;
          }
          return yield* Deferred.await(releasedDef);
        });
        const bar: Barrier<S> = { participate, released };
        const wrapped = child.pipe(
          Effect.provideService(Tag, bar),
          Effect.provideService(ConcurrentChildrenCtx, true as const),
          Effect.ensuring(
            Ref.get(parked).pipe(
              Effect.flatMap((p) => (p ? Effect.void : decrement)),
            ),
          ),
        );
        // Carry the child's slot hint through the pipe wrapper so the
        // hydration carver reserves the right number of top-level slots
        // (e.g. a `$.fragment(A, B)` child registers a hint of 2).
        const hint = getSlotHint(child as object);
        if (hint !== 1) setSlotHint(wrapped, hint);
        prepared.push(wrapped);
      }

      const rendererOpt = yield* Effect.serviceOption(RendererContext);
      const results = yield* Option.match(rendererOpt, {
        onSome: (renderer) => renderer.renderConcurrent(prepared),
        onNone: () =>
          Effect.forEach(prepared, (c) => c, { concurrency: "unbounded" }),
      });

      return results;
    });
  }) as BarrierFactory<S>["collect"];

  return { Tag: Tag as unknown as BarrierTag<S>, collect };
};
