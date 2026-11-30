---
"@stax-ui/core": minor
---

`defineBarrier` — a sibling-coordination primitive for compound components.

Lives in `@stax-ui/core` (platform-agnostic) and is re-exported by
`@stax-ui/dom` for existing import paths.

### Why

Headless compounds like `Field.Root(Label, Control, Description, Error)`
need each child to know facts that are only discoverable once every
child has been inspected: whether a Description is present, which id
the user put on Control, which values a Tabs child registered. Signals
don't help because reactive subscriptions aren't live during the initial
render. Prop-drilling solves it by hoisting everything to Root, which
trades one ergonomic problem for another.

### What

`defineBarrier<S>(name)` returns a `{ Tag, collect }` pair for a family
of sibling Effects:

- `collect(seed, ...children)` runs the children concurrently under a
  fresh barrier. Each child can `yield* bar.participate(update?)` to
  publish an update to the shared shape and suspend until every sibling
  has also participated or finished. Every parked child then resumes
  with the final merged shape — phase 2 runs with the full picture.
- Child results come back as a tuple in input order, so heterogeneous
  children keep their individual return types.
- A child that never participates still counts toward release via an
  ensuring finalizer, so silent siblings don't hang the barrier.
- Calling `participate` twice from the same child is a no-op for the
  sibling count; later calls just re-read the final shape.
- Nested barriers are independent — a `Field.Root` inside another
  `Field.Root` gets its own context tag identity.

### Example

```ts
import { defineBarrier } from "@stax-ui/dom";

const FieldBarrier = defineBarrier<{
  controlId: string;
  descId: string;
  hasDescription: boolean;
}>("Field");

const Control = (attrs: { id?: string; type?: string }) =>
  Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    const info = yield* bar.participate(
      attrs.id ? (s) => ({ ...s, controlId: attrs.id! }) : undefined,
    );
    return yield* $.input({
      id: info.controlId,
      type: attrs.type,
      "aria-describedby": info.hasDescription ? info.descId : undefined,
    });
  });

const Description = (text: string) =>
  Effect.gen(function* () {
    const bar = yield* FieldBarrier.Tag;
    const { descId } = yield* bar.participate((s) => ({
      ...s,
      hasDescription: true,
    }));
    return yield* $.p({ id: descId }, text);
  });
```

### Known caveats

- Phase-1 side effects (DOM created before `participate`) leak if the
  barrier is abandoned. Doc rule for now: keep DOM creation strictly in
  phase 2. A renderer-side assertion in dev mode is a follow-up.
- Interaction with reactive children (`Signal.map(xs, x => Child(x))`)
  isn't exercised yet; the initial children participate normally, later
  signal-driven additions do not. Will formalize if it comes up.
- Dev-mode deadlock watchdog isn't wired yet — a child that parks and
  never has siblings who park or finish will hang the whole render.
