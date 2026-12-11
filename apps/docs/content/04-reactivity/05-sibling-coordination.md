---
title: "Sibling Coordination"
description: "Collect facts from a family of sibling children during render with defineBarrier, then wire them together in one pass."
order: 5
---

# Sibling Coordination

Some compound components need each child to know things it can only learn once every sibling has been inspected: a `Label` needs the sibling `Control`'s `id`; a `Control` needs to know whether a `Description` is present to decide if it should set `aria-describedby`; a `Tabs` panel needs to know about every `Tab` to wire `aria-controls` both ways.

Signals don't solve this during the initial render — reactive subscriptions aren't live yet, so a child publishing a value through a signal won't be observed by a sibling reading it the same tick. The first HTML paint would be wrong and hydration would warn.

`defineBarrier` is the primitive for this. It lets a family of Effects run under one **`collect`** publish facts into a shared shape, then read the merged shape back to drive their own DOM.

## The Primitive

```typescript
import { defineBarrier } from "@stax-ui/core";

const FieldBarrier = defineBarrier<{
  controlId: string;
  descId: string;
  hasDescription: boolean;
}>("Field");
```

`defineBarrier<S>(name)` returns `{ Tag, collect }`:

- **`collect(seed, ...children)`** — the Root uses this to run its children concurrently under a fresh barrier initialized with `seed`.
- **`Tag`** — a context tag children `yield*` to obtain their barrier handle.

The handle has two operations: **`participate`** (write) and **`released`** (read).

```typescript
const bar = yield* FieldBarrier.Tag;

// WRITE: register a contribution. Synchronous — does not park.
// Any descendant may call it any number of times.
yield* bar.participate((prev) => ({ ...prev, hasDescription: true }));

// READ: park until every direct child has also parked or returned.
// Resolves with the final merged shape.
const shape = yield* bar.released;
```

Why the split: so a single fiber can register multiple facts, so descendants nested below a direct child can register their own facts, and so a write that arrives after release fails loudly with [`LateParticipation`](#lateparticipation) instead of being silently dropped.

## A Field Compound in Full

```typescript
import { Effect } from "effect";
import { $, defineBarrier, UniqueId } from "@stax-ui/dom";

interface FieldCtx {
  readonly controlId: string;
  readonly descId: string;
  readonly hasDescription: boolean;
}

const FieldBarrier = defineBarrier<FieldCtx>("Field");

export const Root = (
  props: { id?: string } = {},
  ...children: Array<Effect.Effect<HTMLElement, never, any>>
) =>
  Effect.gen(function* () {
    const controlId = props.id ?? (yield* UniqueId.make("field"));
    const descId = yield* UniqueId.make("desc");
    return yield* $.div(
      FieldBarrier.collect(
        { controlId, descId, hasDescription: false },
        ...children,
      ),
    );
  });

export const Label = (text: string) =>
  Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    yield* bar.participate();
    const { controlId } = yield* bar.released;
    return yield* $.label({ for: controlId }, text);
  });

export const Control = (attrs: { id?: string; type?: string }) =>
  Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    if (attrs.id)
      yield* bar.participate((s) => ({ ...s, controlId: attrs.id! }));
    const info = yield* bar.released;
    return yield* $.input({
      id: info.controlId,
      type: attrs.type,
      "aria-describedby": info.hasDescription ? info.descId : undefined,
    });
  });

export const Description = (text: string) =>
  Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    yield* bar.participate((s) => ({ ...s, hasDescription: true }));
    const { descId } = yield* bar.released;
    return yield* $.p({ id: descId }, text);
  });
```

Called like this:

```typescript
Root(
  { },
  Label("Email"),
  Control({ id: "signup-email", type: "email" }),
  Description("We'll never share it."),
);
```

The output is one pass, no signals, correct HTML immediately:

```html
<div>
  <label for="signup-email">Email</label>
  <input id="signup-email" type="email" aria-describedby="desc-2" />
  <p id="desc-2">We'll never share it.</p>
</div>
```

Drop `Description` from the call and `aria-describedby` is omitted; swap the user's `id` out and `Label`'s `for` follows, because `Control` published the user's id into the shape before `Label` resumed.

## A Second Shape: Tabs

Not every barrier shape is a struct. For `Tabs`, each child registers an entry into an array:

```typescript
const TabsBarrier = defineBarrier<{
  value: string;
  entries: ReadonlyArray<{
    triggerId: string;
    panelId: string;
    value: string;
  }>;
}>("Tabs");

export const Tab = (
  { value }: { value: string },
  ...label: ChildInput[]
) =>
  Effect.gen(function* () {
    const triggerId = yield* UniqueId.make("tab-trigger");
    const panelId = yield* UniqueId.make("tab-panel");
    const bar = yield* TabsBarrier.Tag;
    yield* bar.participate((s) => ({
      ...s,
      entries: [...s.entries, { triggerId, panelId, value }],
    }));
    const shape = yield* bar.released;
    const selected = shape.value === value;
    return yield* $.button(
      {
        id: triggerId,
        role: "tab",
        "aria-selected": selected,
        "aria-controls": panelId,
        tabindex: selected ? 0 : -1,
      },
      ...label,
    );
  });
```

The `Panel` counterpart reads the matching `entries` row and wires `aria-labelledby` back to its trigger — both sides end up with correct ARIA because each learned about the other through the barrier.

## What `collect` Does

Concretely:

1. Builds a fresh shared shape (initialized with `seed`) and a release signal.
2. Starts every direct child concurrently — not sequentially, because a sequential run would deadlock the moment the first child parked on `released`.
3. Tracks each direct child's progress. A subtree is "heard" when it either reads `released` or runs to completion without touching the barrier.
4. When every direct child is heard, snapshots the final shape and releases every parked `released`. All parked reads resolve with that final shape.
5. Returns the children's results as a tuple in input order, so heterogeneous children keep their individual types.

If a child fails before releasing the barrier, every other parked child surfaces the failure rather than hanging the render.

## Layout wrappers work

Participants nested under a shared layout node — a `$.div({class:"row"})` wrapping `Label` and `Control`, a grid cell wrapping a group of fields — render correctly without any special API. Inside a barrier subtree, element factories fork their children as concurrent fibers so every descendant's `participate` write lands before any sibling's `released` fires. The rendered DOM is in input order; the only thing that differs from the non-barrier case is the Effect-graph shape (fiber-forked rather than sequential), and that's invisible to the consumer.

```typescript
Field.Root(
  { },
  $.div(
    { class: "row" },
    Field.Label("Email"),          // reads released, parks
    Field.Control({ id: "e" }),    // participates concurrently — makes its turn
  ),
  Field.Description("optional"),
);
```

Outside a barrier subtree, element children render sequentially (the default, no fiber-fork cost). The switch is driven by a marker service (`ConcurrentChildrenCtx`) that `collect` provides to its subtree.

Fragments (`$.fragment(Label, Control)`) work too. `$.fragment` carries its top-level child count as a hydration slot hint on the returned Effect; the carver reserves that many slots for it so the sibling right after a fragment is anchored past the fragment's full footprint. Nested fragments compose through the same hint (`$.fragment(A, $.fragment(B, C))` → 3 slots).

## LateParticipation

`participate` is synchronous — it just writes to the shared shape. If it is called **after** the barrier has already released, it fails with `LateParticipation`. In practice this only shows up when a participant's turn arrives truly out of band — for example, a participant inside an `Effect.async` boundary (or scheduled on a later microtask) under a barrier that's already fired release. The common nested-layout trap is no longer one: concurrent sibling rendering inside the barrier subtree ensures every participant lands its write first.

```typescript
import { LateParticipation } from "@stax-ui/core";
```

- **Write before you park.** If a nested participant only needs to write, call `participate` at the top of its Effect and skip `released` entirely. The write is never late, at any depth:

  ```typescript
  const RegisterOnly = Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    yield* bar.participate((s) => ({ ...s, hasExtra: true }));
    // No `released` read — this fiber just contributes and returns.
  });
  ```

## Rules of Thumb

- **Phase 1 is `participate`; phase 2 is DOM.** Everything you `yield*` *before* `participate` is phase 1 — reading props, computing ids, deciding whether to register. The DOM work (`$.input(...)`) goes after `released`. If a sibling fails and the barrier is abandoned, phase-1 DOM leaks.

- **One shared shape; many writes.** Any descendant can call `participate` any number of times. Updates compose through the reducer in call order.

- **Pick an updater that's a pure function of `prev`.** `participate((prev) => ({ ...prev, hasError: true }))` composes correctly when multiple siblings participate in any order. `participate({ ...fixed, hasError: true })` doesn't — later writes clobber earlier ones.

- **One barrier per compound family.** `defineBarrier` at module scope, shared between `Root` and every child type. A second compound (`Tabs`, `Accordion`) gets its own `defineBarrier` call — each has its own Tag identity, so nested `Field` inside `Tabs` doesn't cross wires.

- **Don't reach for a barrier when prop-drilling fits.** If every piece of information lives on `Root`'s props already, pass it down through [`container.provides`](/docs/03-dom/01-components#providing-services-to-descendants) and skip the barrier. Barriers earn their keep when a child publishes information that only *it* knows — the user's chosen `id`, the presence of an optional sibling, the per-child values in a `Tabs` list.

## Caveats

- The barrier runs during phase 1 for every participant on every `collect` call. Children added later via reactive signals (`Signal.map(xs, x => Field.Description(x))`) are **not** part of the initial barrier — the initial children participate, the barrier releases, and anything that appears later renders outside it. If a signal might swap a `Description` in later, declare it with the right barrier shape up front (e.g. pass a `describedBy` flag to `Root`) rather than relying on sibling discovery.

- A parked child with no siblings reaching `released` *and* no siblings finishing will hang the render. In practice this means: every direct child in the `collect(...)` call must either read `released` or terminate on its own. A dev-mode deadlock watchdog is on the roadmap.

- The Tag is a `Context.Tag` with an opaque brand. Two `defineBarrier` calls with the same `name` string are still **different barriers**; the `name` is only used for debugging. Don't rely on it for identity.

## Where It Lives

`defineBarrier` ships from `@stax-ui/core` and is re-exported by `@stax-ui/dom`, so either import works:

```typescript
import { defineBarrier } from "@stax-ui/core";
// or
import { defineBarrier } from "@stax-ui/dom";
```

The primitive has no DOM dependencies, so compound-component libraries that target non-DOM renderers (future RN, native, server-only) use the same API.
