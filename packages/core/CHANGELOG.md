# Changelog

## 0.10.0

### Minor Changes

- 7a9ba7e: `defineBarrier` — a sibling-coordination primitive for compound components.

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

## 0.9.0

### Minor Changes

- 132a765: Add `injectProps` as the sanctioned provider entry point for
  `MergePropsCtx`, and reject multi-root injection at the type and
  runtime levels via a platform-neutral `SingleRoot` brand.

  ### Why

  `MergePropsCtx` targets a _single_ root — the first `$`-created
  element merges the props into its own attrs and clears the Tag for
  descendants. A fragment emits _many_ roots, so providing non-empty
  ctx to one has no canonical adopter. Before this change, nothing at
  either compile time or runtime warned about that shape; the
  "transparent fragment" semantics introduced in the previous release
  masked the problem by letting every direct child independently
  consume, which is almost never what the author of the injection
  intended (and conflicts with the one-root asChild convention).

  ### What

  **`injectProps` (new, `@stax-ui/core`).** The sanctioned way to
  provide `MergePropsCtx`. Dual-overload, data-first and pipeable:

  ```ts
  import { injectProps } from "@stax-ui/core"; // re-exported from @stax-ui/dom

  injectProps($.form(children), { onSubmit: handle });
  children.pipe(injectProps({ onSubmit: handle }));
  ```

  **`SingleRoot` brand (new, `@stax-ui/core`).** A nominal, phantom
  brand carried on the Element's `A` channel. Backends intersect their
  single-root factory outputs with `SingleRoot`
  (`Element<HTMLDivElement & SingleRoot, …>` for `$.div`) and leave
  multi-root factories unbranded (`Element<DocumentFragment, …>` for
  `$.fragment`). `injectProps` constrains its target to
  `A extends SingleRoot`, so a fragment-rooted Element — whether
  written as `$.fragment(...)` directly or returned by a container
  whose body is a fragment — is a **type error at the provider site**.

  Core carries no DOM knowledge. The brand is defined abstractly and
  each backend attaches it to its own node types, so a future native
  backend can gate the same APIs without naming any DOM type. A
  `SingleRootElement<N, E, R>` convenience alias (equivalent to
  `Element<N & SingleRoot, E, R>`) is exported for hand-annotation.

  Because the brand rides on `A` and Effect's inference threads `A`
  through `yield*`, containers whose body yields a single-root element
  preserve the brand automatically — no special plumbing in
  `container`. Reading from the Tag is unchanged; the two-way
  stability contract still holds, now via the helper on the provider
  side and `yield* Effect.serviceOption(MergePropsCtx)` on the reader
  side.

  **Runtime guard in `$.fragment` (`@stax-ui/dom`).** Any direct
  `Effect.provideService(..., MergePropsCtx, {nonempty})` that reaches
  a `$.fragment` runtime-dies with a message pointing at `injectProps`.
  An empty record (`{}`) still passes — that's the "a parent $-element
  already consumed and cleared" case where the fragment is harmlessly a
  no-op.

  **`$`-factory return types (`@stax-ui/dom`).** `ElementFactory` and
  `SVGElementFactory` now intersect their node types with `SingleRoot`.
  This is backwards-compatible — `HTMLDivElement & SingleRoot` is
  assignable to `HTMLDivElement` — but it does mean an element returned
  from a factory now shows up as `HTMLDivElement & SingleRoot` in
  hover types.

  **`Form.provide` migration (`@stax-ui/form`).** `Form.provide` is now
  documented as a context installer first: it creates live form state,
  installs `FormCtx`, and makes `MergePropsCtx` ambient so the first
  `$`-element inside picks up `onSubmit` / `action` / `method`. The
  `A` channel is unconstrained — children can be a `$.form(...)`, any
  other `$`-element, or an Effect that reads form state and returns a
  non-element result (tests, non-rendering workflows). When children do
  render a form-shaped element, the single-root merge is unchanged;
  when they render a `$.fragment(...)` with non-empty form props, the
  fragment's runtime guard still dies with a message pointing at
  `injectProps`. The compile-time single-root guarantee lives on
  `injectProps` directly.

  ### Migration

  For most callers, nothing changes:

  ```ts
  // Before
  Effect.provideService($.form(children), MergePropsCtx, { onSubmit });
  // After — recommended
  injectProps($.form(children), { onSubmit });
  ```

  The raw `Effect.provideService(..., MergePropsCtx, ...)` form stays
  compilable — the Tag is public — but loses the compile-time
  single-root constraint and will die at runtime if its target is a
  fragment. Use `injectProps` unless you have a specific reason to
  reach for the Tag directly.

  Passing `Form.provide(cfg, $.fragment(...))` with non-empty form
  props still fails — but now at runtime, inside the fragment's own
  guard, with a message pointing at `injectProps`. Wrap the fragment
  in a single root element (`$.div`, `$.span`, etc.) that owns the
  injection; the fragment inside flattens its children into the
  wrapper's DOM children. For a compile-time check, call `injectProps`
  directly on the child element.

  **Hand-annotated root types.** Authors who hand-annotate as
  `Element<HTMLFormElement>` (plain, unbranded) will hit a type error
  from `injectProps` — `HTMLFormElement` alone doesn't carry
  `SingleRoot`. Fix either by removing the annotation (let inference
  carry the brand from the `$`-factory) or by using the
  `SingleRootElement<HTMLFormElement>` convenience alias.

### Patch Changes

- fca845a: Extend the fragment-style `MergePropsCtx` guard to control-flow primitives.

  ### Why

  `$.fragment` already runtime-dies when it sees a non-empty ambient
  `MergePropsCtx` — a fragment emits many roots and has no canonical
  single root for the injection to land on. The same multi-root problem
  exists for `each`, `redraw`, and any control-flow primitive that
  reconciles into more than one slot: every slot's first `$`-element
  would merge the same props into its own attrs, silently.

  `injectProps` already catches this at compile time — control-flow
  primitives return `Element<unknown, …>` with no `SingleRoot` brand, so
  they're rejected at the provider site. But the escape hatches — raw
  `Effect.provideService(..., MergePropsCtx, …)` or a provider that
  doesn't constrain its child to `SingleRoot` (like `Form.provide`) —
  compile fine and would otherwise reach the control-flow slot machinery
  with no runtime check.

  ### What

  Added a guard in `reconcile` (the shared core of `when`, `match`,
  `matchOption`, `matchEither`, `each`, and `redraw`). When a sync is
  about to render more than one slot and the ambient `MergePropsCtx` is
  non-empty, the reconcile dies with a message pointing at `injectProps`.

  Single-slot primitives (`when`, `match`, `redraw`, and `each` whose
  current value holds at most one item) pass through unchanged — exactly
  one root exists to consume the injection, matching the `SingleRoot`
  contract at that moment. The guard checks `targetKeys.length > 1`
  per-sync, so an `each` that starts single-slot and transitions to
  multi-slot fires on the transitioning sync, not the initial render.

  ### Migration

  For callers using `injectProps(control, …)` — no change, already a
  type error. For callers using raw `Effect.provideService(..., MergePropsCtx, …)`
  to inject into an `each` or similar, the inject must now either land
  on a single-root wrapper (`$.div(each(…))` and inject into the div) or
  reach a specific slot by reading `MergePropsCtx` inside the render
  callback. The sanctioned helper is `injectProps`; prefer it over the
  raw tag whenever possible.

## 0.8.1

### Patch Changes

- 5b805f3: Document `MergePropsCtx` as a stable extension point in both directions

  `MergePropsCtx` has been exported from `@stax-ui/core` (and re-exported
  from `@stax-ui/dom`) since the beginning, but its JSDoc only covered
  the "provide into it" half — the `asChild` / `Form.provide` use case
  where a wrapper injects `onSubmit` or similar into whichever element
  sits first in its children.

  The "read from it" half is equally supported, and is the right
  pattern for any component that needs to interleave its own behaviour
  with props a parent injected — most obviously a validated form that
  runs its own validation before calling a parent-provided `onSubmit`.
  Nothing about the implementation changes; this release just commits
  to that pattern staying stable, and adds the guardrails to prove it.

  Changes:

  - Expanded the JSDoc on `MergePropsCtx` to describe both patterns
    (providing and reading), with examples, and state that the Tag's
    `Identifier` (`"MergePropsCtx"`) and Service shape
    (`Record<string, unknown>`) are part of the public API and will not
    change without a major bump.
  - Added `packages/core/src/Element.test-d.ts` with three type-level
    invariants: the Service shape is exactly `Record<string, unknown>`,
    the Identifier resolves to the nominal `MergePropsCtx` class, and
    the string key is exactly `"MergePropsCtx"`. CI breaks on a quiet
    rename, loosening, or re-tagging.
  - Added an **Injecting Props into Children** section to the dom
    components doc page covering both patterns with worked examples.

## 0.8.0

### Minor Changes

- 0ed74c9: feat(core,dom): reactive `Boundary.error` catches subscription-path failures

  Closes the loop on typed errors from Outlet (and any other long-running `reconcile` subscription — `each`, `when`, `match`, `redraw`, `animated`): a `Boundary.error` wrapping the subtree now catches failures that fire on subscription-driven syncs, not just the initial render.

  ### How it works
  - **`ErrorBoundaryCtx`** (new) in `@stax-ui/core`. Context tag whose service exposes `report(cause)` + `clear`.
  - **`reconcile`'s `safeSync`** reads the ambient `ErrorBoundaryCtx` via `Effect.serviceOption`. On failure it calls `report`. On success it calls `clear`. If no boundary is installed, both calls short-circuit and the historical "log + swallow" behavior stays — no change for existing callers.
  - **`Boundary.error` in `@stax-ui/dom`** now:
    - Owns a `Signal<Option<Cause>>` reflecting the latest sync outcome.
    - Provides `ErrorBoundaryCtx` into its subtree.
    - Uses `matchOption` to swap between child and fallback based on the signal.
    - Pre-runs the initial render once so the signal is set synchronously before `matchOption`'s first evaluation; the mounted node is one-shot cached so a successful initial render isn't re-run.

  ### Semantics
  - **Initial render fails** → fallback mounts (same as today).
  - **Subscription-path failure in the subtree** → report fires → signal flips to `Some` → `matchOption` swaps to fallback.
  - **Subsequent successful sync** → `clear` fires → signal flips to `None` → `matchOption` swaps back to the child (fresh mount, not the stale pre-render cache).
  - **No boundary installed** → same behavior as today (log + swallow).

  ### New option

  `Boundary.error(tryRender, catchRender, { catchDefects: boolean })`

  - Default `false` — only typed `Effect.fail(...)` failures route to the fallback.
  - `true` — defects (`Effect.die`, uncaught sync throws) also route to the fallback. For top-level app boundaries that want to catch runtime bugs too.

  ### Backward compatibility

  Signature grew by one optional argument. Return type `R` now includes `ControlCtx` because the reactive swap uses `matchOption` internally. In practice every call site already has `ControlCtx` available (any component mounted via `mount` / `hydrate`), so this is a type-only change for most callers. The old non-reactive `Boundary.error` is unchanged in `@stax-ui/core` — the reactive upgrade is DOM-side only.

- ab711af: feat(core): `Signal.controllable` for the controlled/uncontrolled component pattern

  Adds `Signal.controllable(options)`, returning a `Signal<A>` that behaves two different ways depending on whether a `value` prop was passed:

  - **Uncontrolled** (`value` omitted) — the returned Signal owns its own state, initialised to `defaultValue`. `.set` / `.update` commit and fire `onChange`.
  - **Controlled** (`value` defined) — the returned Signal's reads delegate to the consumer's Readable, so it always reflects whatever the consumer currently holds. `.set` / `.update` fire `onChange` with the requested value and otherwise do nothing — the value only changes when the consumer updates their own state in response.

  From the component's perspective it's a Signal either way: read via `.get` / `.changes`, write via `.set` / `.update`. Which writes stick is the consumer's call.

  Mode is fixed at construction — stax props are evaluated once, so a prop can't flip from defined to undefined later. A plain value in controlled mode is legitimate (component is pinned read-only). Writes are serialized under a one-permit semaphore so `update((n) => n + 1)` called twice in uncontrolled mode goes 0 → 1 → 2.

  Outside changes to the consumer's Readable do NOT fire `onChange` — that would invite feedback loops.

  ### Deprecations

  `Signal.fromNullable` and `Signal.fromReactive` are deprecated in favour of `Signal.controllable`:

  - `fromNullable` handed the consumer's Signal through unmodified, so the component wrote to it directly with no hook for validation or notification.
  - `fromReactive`'s Readable path read the Readable once and never followed later changes — components using it with a Readable prop looked controlled but silently stopped tracking the consumer after the first render.

  ### Bug fix

  `Signal.fromReactive`'s Readable path now subscribes to the Readable and writes each emission into the returned Signal, so a controlled-via-Readable component actually tracks the consumer. The broader design limitation (writes don't flow back to the consumer, there's no `onChange` hook) remains — switch to `Signal.controllable` for the full fix.

## 0.7.0

### Minor Changes

- 4cffac7: fix(core): `AsyncReadable` no longer suspends its caller on the initial fetch

  `AsyncReadable.make` used to `await` its initial `runFetch()` before returning
  the handle, so `const data = yield* AsyncReadable.make(...)` inside a component
  suspended construction of that component and everything below it in the tree
  until the request settled. Two consequences:

  - `isLoading` was unobservable on first load. By the time a consumer held the
    handle, loading was already `false`. The flag only meant anything during a
    later `refetch()`, contradicting the documented intent
    (`userData.isLoading: Readable<boolean>` was supposed to be reactive from the
    first render).
  - Sibling animation gates could resolve empty. An intro `Animation.sequence`
    above the creator opened its first gate, waited a tick, saw no registrants,
    and force-resolved — all before the awaited HTTP request settled and the
    actual `animated` elements mounted. The animation "just stopped working" with
    no error surface anywhere.

  The initial fetch now runs in a forked fiber, and `isLoading` is flipped to
  `true` synchronously in the outer scope before the fork so consumers reading it
  on the very next line (or wiring a subscribe callback right after `make()`
  returns) see the loading state.

  **This is a behaviour change.** Code that reads `ar.value` (or `ar.error`)
  immediately after `yield* AsyncReadable.make(...)` and expects a populated
  `Option` will now see `Option.none()` on the next line. Reactive uses (via
  `.get` in subscribers, or by passing `ar.value` into an element's attribute
  binding) require no change — they observe the value flip when the fetch
  settles. Callers that want the old blocking UX should wrap the component in
  `Boundary.suspense`.

  Same treatment for `AsyncReadable.fromReadable`, which had the identical
  suspend-on-initial pattern for its first computation. `AsyncCache`'s
  non-seeded path delegates to `AsyncReadable.make`, so the fix propagates
  there transparently.

  Design story: `Boundary.suspense` remains the suspending primitive. With this
  change, the composable split is clean — `AsyncReadable` never suspends
  (TanStack `useQuery` analogue), wrap in `Boundary.suspense` when the subtree
  should block (TanStack `useSuspenseQuery` analogue).

  Related but out of scope: `AsyncCache` with `initialData` currently means
  "never fetch"; TanStack treats `initialData` as stale and revalidates. Left
  as-is pending a separate decision — the SSR-hydration use case may want
  today's behaviour.

### Patch Changes

- f2b4ee0: fix(core): `reconcile` — `each` is now O(n), not O(n²), per sync

  `each`'s `getItemForKey` was a linear scan (`arr.find` re-invoking `config.key`
  each step), and `reconcile` called it once per slot per sync — including for
  slots that already existed. So every update paid `n(n+1)/2` invocations of the
  user's `key` function. Measured: 30 rows ≈ 0.034 ms/sync; 500 rows ≈ 6.2 ms/sync,
  which is ~31% of wall-clock at 50 updates/sec before any DOM work. Doubling n
  roughly quadrupled time — clean quadratic. Surfaced by a streaming chat UI
  (high-frequency updates over a keyed list).

  The fix adds an optional `prepare?: (value) => unknown` field to
  `ReconcileConfig` and threads its return through every `getItemForKey` call in
  that sync. `each` uses it to build a `Map<key, item>` once per sync and looks
  up in O(1) per slot. Total `config.key` calls per sync drop from
  `n + n(n+1)/2` to `2n`.

  `prepare` is deliberately per-sync, NOT cached across syncs: `SignalArray`
  mutates its backing array in place and re-emits the same reference, so an
  identity-keyed memo would go stale and mis-render on
  `push` / `replaceAt` / `splice` / etc. A regression test drives `each` off a
  `SignalArray` to catch future reintroduction of an identity-keyed cache.

  Duplicate-key semantics preserved: the Map is built with `if (!has) set` so
  first occurrence wins — matches `arr.find`. Using `new Map(arr.map(...))`
  would keep the LAST and silently drift; a duplicate-keys test locks in the
  current behaviour.

  `when` / `match` / `matchOption` / `matchEither` don't pass `getItemForKey`
  or `prepare`, so their code paths are untouched.

  New API surface (optional, backward-compatible): `ReconcileConfig.prepare?:
(value: A) => unknown` and a widened `getItemForKey?: (key, value, prepared) => unknown`.
  Custom reconcile-based combinators can now precompute per-sync state once
  and thread it through their per-slot lookups.

  Also fixed defensively: `each`'s `getItemForKey` now uses optional chaining
  on the cast (`(prepared as Map<...> | undefined)?.get(key)`) so the type
  matches the `prepared: unknown` signature.

## 0.6.0

### Minor Changes

- 904a41b: feat(dom): `Screen.match` is now hydration-safe by construction

  Using `Screen.match` on an SSR'd page could produce hydration mismatches:
  the server rendered the "SSR-safe" default (`initial ?? false`), but on
  the client `matchMedia` reads the real viewport immediately, so the
  first client render could render a different subtree than the SSR HTML
  already contained. `when`, `each`, and any other reactive control flow
  consuming a `Screen.match` result would then trip a hydration
  mismatch.

  `Screen.match` now gates on the renderer's hydration phase:

  - **SSR** (`StringRenderer`): `.get` returns `initial` — no `matchMedia`
    access, no observation of `hydrationPhase`.
  - **Client hydration** (`HydrationRenderer`): `.get` returns `initial`
    while the initial walk is in progress. Once `hydrate()` finishes and
    fires `completeHydration`, the `.changes` stream emits the live
    `matchMedia` value once, and reconcile swaps the DOM off the SSR
    fallback in a follow-up pass.
  - **Fresh client** (`DOMRenderer`, no SSR): the phase is `false` from
    the outset, so `.get` returns `matchMedia().matches` immediately and
    only `matchMedia` `change` events drive updates.

  `Screen.match`'s type is now
  `Effect<Readable<boolean>, never, RendererContext>` — call it with
  `yield*` (matching `Signal.make`'s shape). This is what lets it pull
  the current renderer's phase from context.

  ### Renderer interface change (`@stax-ui/core`)

  `Renderer.isHydrating: Effect<boolean>` is replaced with:

  - `Renderer.hydrationPhase: Readable<boolean>` — observably `true` while
    hydration is in progress, `false` otherwise
  - `Renderer.completeHydration: Effect<void>` — flips the phase to
    `false` and emits the transition to subscribers; no-op on the DOM
    and SSR renderers

  `hydrate()` awaits the initial `Effect.provide(element, context)`, then
  `yield*`s `renderer.completeHydration` before the `Effect.never` that
  keeps the scope alive.

  Only the internal DOMRenderer test consumed the removed `isHydrating`
  field — external Renderer implementations (if any) will need to swap
  the field.

## 0.5.0

### Minor Changes

- 8a13e9b: feat(core): `Signal.trace(id)` — pipeable write-tracing across every Signal variant

  Every Signal type — plain `Signal`, `Signal.Array`, `Signal.Map`,
  `Signal.Set`, `Signal.Struct` — now has a `.trace(id)` combinator that
  mirrors `Readable.debug` for the write side. Wraps every mutation
  method so each call emits at Debug level, tagged under the
  `stax.signal` subsystem, with the caller's stack trace captured
  synchronously — the answer to "where in the code did this update come
  from?"

  ```ts
  const count = yield * Signal.make(0).pipe(Signal.trace("count"));
  yield * count.set(1);
  // stax.signal  "write"  { id: "count", from: 0, to: 1, callSite: "..." }

  const todos =
    yield * Signal.Array.make<Todo>().pipe(Signal.Array.trace("todos"));
  yield * todos.push({ id: 1, text: "buy milk" });
  // stax.signal  "push"  { id: "todos", args: [{...}], callSite: "..." }

  const users =
    yield * Signal.Map.make<string, User>().pipe(Signal.Map.trace("users"));
  yield * users.set("ada", ada);
  // stax.signal  "set"  { id: "users", args: ["ada", {...}], callSite: "..." }
  ```

  Each `<Kind>.trace(id)` covers every mutation on its collection:

  - `Signal.trace` — `set`, `update` (logs `from`/`to`)
  - `Signal.Array.trace` — `set`, `update`, `push`, `pop`, `unshift`,
    `shift`, `splice`, `insertAt`, `removeAt`, `replaceAt`, `modifyAt`,
    `remove`, `move`, `swap`, `sort`, `reverse`, `clear`
  - `Signal.Map.trace` — `set`, `delete`, `clear`, `replace`, `update`,
    `modifyAt`
  - `Signal.Set.trace` — `add`, `delete`, `toggle`, `clear`, `replace`,
    `update`
  - `Signal.Struct.trace` — struct-level `update` and `replace` (field
    signals like `struct.name` can be traced individually with
    `Signal.trace`)

  Zero cost at the default log level: each pipe reads the current
  minimum log level once at construction, and if Debug isn't enabled it
  returns the underlying signal unwrapped — no proxied methods, no
  `new Error()` per write, no branch. The log-level check is captured
  at pipe time, which matches how tracing is usually turned on (once, at
  startup) and keeps the fast path branchless.

  Collection tracing logs method name + args rather than snapshotting
  the whole collection on every write — a full copy of a large map or
  array would be expensive and rarely what you want. Pair with
  `Readable.debug` if you also want a "value changed" line.

  `Signal.trace`'s `update` runs its reducer once (so non-pure updates
  don't double-fire); the result is applied via `set`. If you need the
  atomic read-modify-write semantics, don't pipe `trace` on that signal.

  A stepping-stone toward the full Signal DevTools story: the same event
  shape can eventually feed a `SignalRegistry`-backed devtools panel
  without any API change here.

## 0.4.0

### Minor Changes

- b1f07e5: fix(dom): stop leaking DOM event listeners on component unmount

  `Element.on` and `Element.once` registered a scope finalizer that
  flipped an internal `isActive` flag but never called
  `removeEventListener` — the DOM listener stayed attached to the
  element forever after the enclosing scope closed. Every mount/unmount
  cycle (dialog, route change, list-item update) leaked one native
  listener per binding. Handlers didn't visibly fire because the
  `isActive` gate short-circuited them, but the leak was real and
  compounded.

  The bare `Element.addEventListener` was affected too: it was
  documented as "you must call `removeEventListener`" but the low-level
  `Renderer.addEventListener` didn't return a cleanup handle, so
  manual removal was structurally impossible.

  ## What changed
  - **`Renderer.addEventListener`** now returns `Effect<void, never,
Scope.Scope>` and accepts `AddEventListenerOptions`. Uses
    `Effect.acquireRelease` internally so the DOM listener is properly
    detached when the enclosing scope closes. The `options` param means
    `Element.once` can pass `{ once: true }` for correct native
    auto-remove-on-first-fire semantics.
  - **DOMRenderer / HydrationRenderer** updated to `acquireRelease`.
    `StringRenderer` stays `Effect.void` (SSR still no-ops).
  - **`Element.on` / `Element.once` / `Element.addEventListener`** drop
    their `isActive`-flag pattern. Cleanup is now handled uniformly by
    the scoped renderer contract.

  ## Audit

  Full sweep of `packages/dom/src/Element/core.ts` for similar
  resource-lifecycle bugs. Only the three event-listener call sites
  above were affected. Every other resource in the file (streams
  subscribed by `bindAttribute`, `bindClass`, `bindStyle`, `bindData`,
  `bindTextContent`) uses `Effect.forkIn(scope)` correctly.

  ## Tests

  Five new tests in `Element/events.test.ts` that dispatch events after
  the scope closes and verify the handler doesn't fire. These would
  have failed under the pre-fix code.

  ## Compatibility

  `core` gets a **minor** bump because the `Renderer` interface signature
  changed. Custom `Renderer` implementations (rare — meant for framework
  integrators) need to widen their `addEventListener` return to
  `Effect<void, never, Scope.Scope>` and accept the optional `options`
  param. The DOM package's own three renderers are updated in this PR.

## 0.3.0

### Minor Changes

- 2644592: feat(core): keyed / indexed mutators for SignalMap + SignalArray, and Readable.valuesAt

  Three additions that fill in real gaps in the reactive primitives.

  ## `SignalArray.replaceAt` / `SignalArray.modifyAt`

  Positional updates by index. Both fail with a typed
  `OutOfBoundsError` when the index is outside `[0, length)`, so bugs
  (updating a stale index, arithmetic slip) show up in the error
  channel instead of silently no-op'ing:

  ```ts
  yield * todos.replaceAt(index, newTodo);
  yield * todos.modifyAt(index, (t) => ({ ...t, done: !t.done }));
  ```

  `modifyAt` composes better than `set` when the new value depends on
  the old one — the function receives the current element and returns
  the next one, no round-trip through `get`. `replaceAt` is a plain
  positional set for when you already have the new value in hand.

  ## `SignalMap.modifyAt`

  Same idea for `SignalMap` — apply a function to the value at a key.
  Fails with a typed `KeyNotFoundError` when the key isn't present:

  ```ts
  yield * users.modifyAt("u1", (u) => ({ ...u, role: "moderator" }));
  ```

  ## `Readable.valuesAt`

  Take a `Readable<T>` whose value is an object plus an explicit list of
  keys, get back a record of per-key `Readable`s:

  ```ts
  const state = yield * Signal.make({ name: "Ada", age: 36 });
  const { name, age } = Readable.valuesAt(state, ["name", "age"]);
  // name: Readable<string>
  // age: Readable<number>
  ```

  Synchronous, no failure channel. Keys are explicit — the shape can't
  drift out of sync if new fields appear on the source object. Handy
  for passing individual fields as reactive props into different
  children without exposing the whole object.

  ## Error tags

  The two new error classes use namespaced tags for discoverability:

  - `stax/SignalArray/OutOfBoundsError`
  - `stax/SignalMap/KeyNotFoundError`

  Existing errors in the codebase still use unnamespaced tags. New
  errors should follow the namespaced convention going forward — worth
  a follow-up sweep to bring the older ones (`RedirectError`,
  `NoSuchElementException`, `AttributeNotFound`, `HydrationMismatchError`,
  `NoRenderError`) in line.

## 0.2.0

### Minor Changes

- 4bc4315: chore: relicense from MIT to Mozilla Public License 2.0

  Stax is now distributed under [MPL 2.0](../LICENSE). Nothing about how
  you _use_ Stax changes — commercial and proprietary projects can
  continue to depend on it freely, at any license. What changes is what
  happens when someone _modifies_ Stax's own source files: those
  modifications must be released under MPL 2.0. In short:

  - **Depend on Stax** — any license, including proprietary. No change.
  - **Fork or patch Stax itself** — those source files, and any files
    that contain Covered Software, must be released under MPL 2.0.

  MPL 2.0 is file-level copyleft. It does not "infect" downstream apps
  the way GPL / AGPL do; the boundary is at the file, not at the linked
  program. Adobe, Cisco, and Mozilla itself ship products using
  MPL 2.0-licensed components without opening the enclosing code.

  The intent: guarantee that Stax stays open source in perpetuity, and
  that no single party — including the current maintainer — can take
  the framework closed and start charging for it. Combined with the
  project's inbound = outbound contribution model (contributors retain
  copyright and license their work under the project's license), a
  future relicensing to a closed-source arrangement is effectively
  impossible once multiple contributors are involved.

  Every package version published at `0.1.x` was released under MIT and
  remains MIT forever — irrevocable per license terms. This changeset
  covers the switch to MPL 2.0 for `0.2.0` and onward. If you have
  downstream code that depends on the MIT permissive terms for a
  particular reason, you can pin to a `0.1.x` version indefinitely; the
  tags remain on npm.

## 0.1.0

Initial release. Renamed from the `@effex/*` scope.
