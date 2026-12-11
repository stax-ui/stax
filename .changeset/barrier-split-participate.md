---
"@stax-ui/core": minor
"@stax-ui/dom": minor
---

Split `defineBarrier`'s `participate` into two operations so nested
participants and multiple contributions from one fiber both work, and so a
contribution that arrives too late fails loudly instead of being silently
dropped. Inside a barrier subtree, element factories now fork their
children as concurrent fibers so a shared layout wrapper
(`$.div({class:"row"}, Label, Control)`) wires across correctly without
any special combinator at the call site.

**Before:**

```ts
const bar = yield* FieldBarrier.Tag;
const shape = yield* bar.participate((s) => ({ ...s, hasDescription: true }));
```

**Now:**

```ts
const bar = yield* FieldBarrier.Tag;
yield* bar.participate((s) => ({ ...s, hasDescription: true })); // write — sync, no park
const shape = yield* bar.released; // read — parks until collect resolves
```

`participate` is now a synchronous write to the shared shape: it never
parks, can be called any number of times from one fiber, and may be
called from any descendant of `collect` (not only direct children).
`released` is the read side — a per-direct-child Effect that parks until
every direct child has either also read `released` or returned.

A new `LateParticipation` error is raised from `participate` when the
barrier has already resolved. In practice this now only surfaces when a
participant's turn is deferred out of the synchronous render — e.g.
inside `Effect.async` or a scheduled microtask. The common nested-layout
case no longer trips it, because element factories inside a barrier
subtree render their children concurrently.

**New in `@stax-ui/dom` and the renderer interface:**

- `combineChildren` checks for a new `ConcurrentChildrenCtx` marker
  service (provided to every descendant by `collect`) and switches from
  sequential iteration to `renderer.renderConcurrent` when it's set. Outside
  a barrier subtree the service is absent and the sequential fast path
  stays in place (zero fiber-fork overhead).
- `Renderer.renderConcurrent(children)` fans out concurrent siblings in
  the current parent frame. The DOM mount and SSR string renderers
  implement it as a plain `Effect.forEach` with unbounded concurrency.
  The hydration renderer pre-reserves one `childNodes` slice per forked
  child (skipping whitespace, grouping sentinel-anchored control-flow
  slots as a single slot) and hands each fiber its own parent-stack view
  via `FiberRef`, so concurrent `createNode` calls don't race on the
  shared `childIndex`.
- The hydration renderer's `parentStack` is now immutable and lives in
  a `FiberRef` — modifications never cross fibers.

**Migration:** every call site that previously read the shape from
`participate`'s return value needs the second line. No change needed for
layout wrappers around participants — they now work.

**Fragments work.** `$.fragment` now carries its top-level child
count as a slot hint (`getSlotHint`/`setSlotHint`, exported from
`@stax-ui/core`) on the returned Effect; the hydration carver reserves
that many slots for it so the sibling after a fragment is anchored
past the fragment's full footprint. Nested fragments compose through
the same hint. `collect` propagates the hint through its pipe
wrapper so a fragment direct-child of `collect` works the same as a
fragment nested under a layout wrapper.

Doc update in `apps/docs/content/04-reactivity/05-sibling-coordination.md`
covers the new patterns in detail.
