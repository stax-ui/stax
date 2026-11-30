# Changelog

## 0.16.1

### Patch Changes

- Updated dependencies [7a9ba7e]
  - @stax-ui/core@0.10.0

## 0.16.0

### Minor Changes

- 483f5e1: Public `mountScoped` and `hydrateScoped` for test harnesses, Storybook,
  and hot-reload.

  ### Why

  `mount` ends in `Effect.never` and returns a Promise that never
  resolves — correct for apps, no good for tests that need to tear a
  tree down and run every finalizer. `hydrate` forked its fiber with
  `Effect.runFork` and returned `Promise.resolve()` before the walk
  finished, leaving tests racing on a `setTimeout(0)` to see the
  hydrated DOM. The internal `_mountScoped` was already the right
  shape, just not exported; there was no hydrate counterpart.

  ### What
  - **`mountScoped(element, container)`** → `Effect<void, never, Scope>`.
    Provides the full client render stack to the element and inserts
    the node; closing the caller's scope runs the finalizer that pulls
    the node back out and tears down subscriptions. Promoted from
    the previously internal `_mountScoped`. `SignalRegistry` stays a
    caller responsibility — provide `SignalRegistry.Live` or a scoped
    test variant.
  - **`hydrateScoped(element, container, options)`** →
    `Effect<void, never, Scope>`. Does the full hydration walk and
    `completeHydration`, then returns. Scope stays open so subscription
    fibers live; closing it tears them down. Same shape as
    `mountScoped`.
  - **`hydrate`'s Promise now actually resolves after the walk**, not
    immediately. The returned-Promise-resolves-when-hydration-done
    contract matched the docstring but not the code until now.
    Subscription fibers still live past the resolve, backgrounded.

  ### Migration

  None required for app-level `mount` / `hydrate` callers. The internal
  `_mountScoped` export is gone — anyone hitting it through
  `dist/` (not the public entry) should switch to `mountScoped`.

## 0.15.0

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

- Updated dependencies [fca845a]
- Updated dependencies [132a765]
  - @stax-ui/core@0.9.0

## 0.14.0

### Minor Changes

- 285b295: Add `$.fragment` for returning sibling elements as one Element

  `container()` returns a single `Element`, so a component that needs to
  produce two siblings — the canonical case being a visible interactive
  element plus a hidden native `<input>` for form submission, as Base UI's
  Checkbox / Switch / Radio do — has no direct way to express that.

  `$.fragment(...children)` fills the gap. It returns
  `Element<DocumentFragment, E, R>` whose children flatten into the parent
  on append, matching `DocumentFragment.appendChild` semantics in the DOM
  and `VFragment.appendChild` in SSR.

  Three call shapes mirror `$.div`'s overloads minus attrs:

  - `$.fragment()` — empty fragment.
  - `$.fragment(...children)` — variadic, `E`/`R` channels union across
    each child the same way `$.div(...children)` does.
  - `$.fragment(children)` — forwarded-array form with a single `<E, R>`
    pair, for wrapper patterns that collect children into an array first.

  Example:

  ```ts
  const Checkbox = container((props: { name: string }, children) =>
    $.fragment(
      $.span({ role: "checkbox", class: "visible" }, children),
      $.input({ type: "hidden", name: props.name, value: "yes" }),
    ),
  );
  ```

  ### Design notes
  - **No sentinels.** `when` / `each` / `match` use sentinel comments to
    delimit a group of nodes they swap or re-order; `$.fragment` is
    static, so no delimiter is needed. The fragment's children flatten
    into the outer parent, serialize inline in SSR, and are picked up by
    the hydration walker through the outer cursor.
  - **MergePropsCtx is transparent.** Unlike `$.div`, `$.fragment` does
    not consume or clear `MergePropsCtx` — it has no DOM node of its own
    to consume the ctx into, and clearing anyway would make injected
    props silently vanish. Ambient ctx flows through to every direct
    child. For the Checkbox / Switch / Radio shape both the visible
    element and the hidden `<input>` inside the fragment adopt the
    injected prop; the hidden one picking it up alongside is harmless.
    To shield a specific child, wrap it with
    `Effect.provideService(child, MergePropsCtx, {})`.
  - No attrs, no `ref` — a `DocumentFragment` has no attributes, and the
    fragment itself is empty after the parent flattens its children in.

  Exposed as `$.fragment`, as a top-level `fragment` export, and the type
  `FragmentFactory` is exported from the dom root.

  Tests cover: variadic and forwarded-array call shapes, nested fragments
  flattening, Readable children updating in place, the MergePropsCtx
  transparency (including the Checkbox-style container wrapper where
  injected props reach visible + hidden sibling alike), SSR serialization
  without sentinels, and a full hydration round-trip including a
  Checkbox-style sibling pattern.

### Patch Changes

- Updated dependencies [5b805f3]
  - @stax-ui/core@0.8.1

## 0.13.0

### Minor Changes

- ed6f46b: Add `container.generic<F>()` for Roots typed by a value parameter

  `container()` fixes `Props` at factory-build time, so a generic Root
  whose `onValueChange` depends on a `defaultValue: ReadonlyArray<V>`
  cannot infer `V` from the call site — TypeScript only carries generics
  through a higher-order function when both sides are single,
  non-overloaded call signatures, and `ContainerFactory` is an
  intersection of overloaded interfaces.

  `container.generic<F>()` is an additive sibling that lifts `V` to each
  call site, using a `TypeLambda` to stand for "the props shape, given
  `V`":

  ```ts
  import type { TypeLambda } from "effect/HKT";

  interface RootProps<V> {
    readonly defaultValue: ReadonlyArray<V>;
    readonly onValueChange?: (v: ReadonlyArray<V>) => void;
  }
  interface RootPropsF extends TypeLambda {
    readonly type: RootProps<this["Target"]>;
  }

  const Root = container.generic<RootPropsF>()(
    (_props, children) => $.div(children),
  );

  Root({ defaultValue: ["a", "b"], onValueChange: v => … });
  //                                               ^? v: readonly ("a" | "b")[]
  ```

  `container.generic<F>().provides(Tag)(impl)` and
  `container.generic<F>().provides({ label: Tag, … })(impl)` mirror
  `container.provides` and carry the Tag's Identifier into the
  factory's `Provides` slot so children's `R` cancels through `Exclude`
  the same way.

  The runtime is identical to `container()` — only the exposed type
  surface differs. This is safe for impls that store and compare values
  without inspecting them (`===`), which covers every generic Root in
  Base UI-style component catalogues (Accordion, Tabs, Toggle Group,
  and so on).

### Patch Changes

- ed6f46b: Fix `container.provides` resolving to `any` in the published `.d.ts`

  In 0.12.0 the public `container` was declared as a function with a
  namespace merge:

  ```ts
  declare function container<…>(impl: …): ContainerFactory<…>;
  declare namespace container {
      var provides: typeof provides;
  }
  ```

  Inside `namespace container`, `typeof provides` resolved to the
  namespace member (self-reference) instead of the top-level `provides`
  function. Under `skipLibCheck: false` that surfaced as TS2502;
  under `skipLibCheck: true` (the default in most downstream projects)
  `container.provides` silently collapsed to `any`, so:

  - `(props, provide) => …` had `provide: any` under `strict`.
  - The factory a `.provides(Tag)` Root returned was `any`, so the Tag
    wasn't removed from children's `R` via `Exclude`. "Sub-part outside
    its Root" stopped being a type error.

  Fixed by building `container` as
  `Object.assign(containerImpl, { provides, generic })` with an
  explicit intersection type, so the emitted `.d.ts` is
  `declare const container: typeof containerImpl & { provides: typeof provides; generic: typeof genericContainer }`
  and the `typeof` lookups resolve unambiguously at the top level.

  Also fixed a related bundler artifact in `dist/index.d.ts` where
  tsup renamed the stax `Element` namespace to `Element$1` and then
  over-rewrote references to the DOM global `Element` interface in
  `ref.ts`'s generic constraints. The source now uses a local
  `type DOMElement = globalThis.Element` alias so the bundled output
  no longer conflates the two.

  A new `verify-dist-types` script type-checks a fixture against the
  built `dist/` with `skipLibCheck: false` to catch future regressions
  of this class. It runs in CI after the build step.

## 0.12.0

### Minor Changes

- ab4ea82: Add `container()` factory for components that accept children

  `container(impl)` returns a factory that accepts the same
  `(props, ...children)` and `(props, children[])` call shapes as the
  `$.div` / `$.span` factories, and threads each child's `E` and `R`
  into the output element automatically — so impl doesn't need generics
  for children's error and requirement channels.

  When every prop on impl is optional, three call shapes are allowed:

  ```ts
  const Leaf = container((props: { tone?: "soft" | "loud" }, children) =>
    $.span(children),
  );

  Leaf(); // no args
  Leaf("hello"); // children-only
  Leaf({ tone: "loud" }, "hello");
  ```

  With at least one required prop, the no-args / children-only
  overloads disappear and TypeScript demands the props object.

  `container.provides(Tag)` builds a container that **supplies** a
  service to its children instead of reading one. Impl receives a
  `provide(service)` closure that scopes the container's children under
  the Tag; the Tag's Identifier appears in the factory's `Provides`
  slot so it cancels against children's R via `Exclude`. A record form,
  `container.provides({ label: Tag, ... })`, provides multiple
  services in one go.

  The name `container` was picked over the earlier `component` to
  match what the factory actually does: it exists specifically for
  components that accept children. Plain functions returning Elements
  remain the right shape for components that don't.

- 9a51962: Export `Element.splitArgs` and `Element.isAttrsObject`

  Component authors who want their components to accept the same
  `(attrs?, ...children)` / `(attrs?, children[])` call shapes as the
  `$` factories now get the exact same runtime disambiguation rule
  instead of having to reproduce it. Reusing it is also the only way a
  user component and a `$` factory can read a given call the same way,
  and if stax later adds a new kind of child it propagates everywhere
  automatically.

  `splitArgs` returns `attrs: undefined` (not `{}`) when no attrs were
  passed, so a component author can tell "no props" from "empty props".
  The `$` factories themselves default the undefined through at their
  own call site, so their observable behavior is unchanged.

## 0.11.1

### Patch Changes

- 4a0a080: Fix `Element.bindVisible` + `hiddenValue: "until-found"`, and expose the
  `$`-factory types from the package root.

  **`bindVisible` + `until-found`.** When `hiddenValue` is `"until-found"`,
  `manageDisplay` now defaults to `false`. The browser's find-in-page
  mechanism only reveals `hidden="until-found"` content when the element is
  **not** `display: none` (it relies on `content-visibility: hidden`), so the
  previous default silently defeated the attribute it exists for. Explicit
  `manageDisplay: true` with `"until-found"` still applies the inline rule,
  for callers who want it. No change for the default `hiddenValue: ""` path.

  **Package-root exports.** `HTMLAttributes`, `SVGAttributes`,
  `ElementFactory`, `SVGElementFactory`, `BaseElementAttributes`,
  `AttributeValue`, `EventAttributes`, and `StyleValue` are now re-exported
  from `@stax-ui/dom`. They were already exported from `Element/index.ts`
  but the package `exports` map only exposes the root, so downstream
  libraries couldn't reach them without redeclaring the types locally.

## 0.11.0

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

- c9ef356: feat(dom,platform): per-request Content Security Policy nonce support

  Lets a stax app serve strict `script-src 'nonce-…'` / `style-src 'nonce-…'` policies end-to-end, without the app having to pass the per-request nonce around by hand.

  ### What ships

  **`CspNonce` service in `@stax-ui/dom`.** New context tag + service type. Not required by anyone — every consumer reads it via `Effect.serviceOption(CspNonce)` so the nonce stays off `R`.

  **`enableCspNonce` pipeable modifier.** Applied at the factory definition site in `DOMElements.ts` — `$.script` and `$.style` are built via `enableCspNonce(makeElementFactory("script"))`, so the divergence from the stock behavior lives at the three CSP-sensitive factories, not inside `makeElementFactory`. Reads the ambient nonce and stamps it onto the attribute set unless the caller provided an explicit `nonce`.

  **`csp` option on `Platform.toHttpRoutes`.** Opts in per-route-group:

  ```ts
  Platform.toHttpRoutes(router, {
    app,
    document: { title: "My App", scripts: ["/assets/client.js"] },
    csp: {
      nonce: true, // or (request) => string
      policy: (nonce) =>
        `script-src 'nonce-${nonce}' 'strict-dynamic'; ` +
        `style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'`,
      reportOnly: false, // sends CSP-Report-Only when true
    },
  });
  ```

  - `nonce: true` generates 16 random bytes (base64) per request via `crypto.getRandomValues`.
  - `nonce: fn` sources from upstream middleware.
  - `policy` writes the response header. Omit to set it yourself (reverse proxy / middleware).
  - `reportOnly` switches to `Content-Security-Policy-Report-Only` for rollout.

  **Automatic client pickup.** `hydrate` and `mount` read `<meta property="csp-nonce" nonce="…">` from the document and provide `CspNonce` into the client-side render scope. Zero code change in the app — all `$.script` / `$.style` elements the client creates post-mount get the stamp automatically.

  **`generateDocument` emits the stamp.** When a nonce is passed:
  - `<meta property="csp-nonce" nonce="…">` lands in `<head>` so the client can pick it up.
  - `nonce="…"` is added to every `<script type="module">` and `<link rel="stylesheet">` the document shell emits.

  ### Design decisions worth calling out
  - **No change to `makeElementFactory`.** The CSP divergence lives at the factory definition site via `enableCspNonce`, keeping the stock factory uniform for all tags. `$.div`, `$.span`, etc. stay zero-overhead.
  - **`CspNonce` is never on anyone's `R`.** Readers use `Effect.serviceOption`, which returns `None` when no boundary provided it. Apps that don't use CSP pay nothing — no required service, no error, no behavioral change.
  - **Explicit nonce wins.** Rare but legitimate (embedding a third-party script with its own policy-matching nonce).

  ### Not in this release
  - `document.head` as a function (so raw head HTML can carry the nonce) — follow-up.
  - Dev-server integration (`html.cspNonce` placeholder swap in the Vite plugin) — follow-up, Vite-version brittle.
  - Node adapter CSP option — `toHttpRoutes` covers the request pipeline; adapter-level config would be redundant.
  - Build-time SHA256 hash support for user-embedded inline scripts in SSG output — defer indefinitely. Part 1 (`feat/platform-json-data-block`) removed stax's only inline executable script, so SSG runs under `script-src 'self'` without any hashes.

- 14b1cdd: feat(dom): `Element.bindVisible` + animation-runtime fixes

  ### `Element.bindVisible`

  New reactive show/hide binding for an element that stays mounted while hidden. Toggles the `hidden` attribute on a `Readable<boolean>` and runs enter/exit animations against the same `AnimationOptions` shape that `when` / `each` / `match` accept.

  ```ts
  const open = yield * Signal.make(false);

  yield *
    $.div({ class: "panel" }, ...content).pipe(
      Element.bindVisible(open, {
        animate: {
          enterFrom: "opacity-0 transition-opacity duration-150",
          enter: "!opacity-100",
          exit: "transition-opacity duration-150",
          exitTo: "!opacity-0",
        },
      }),
    );
  ```

  Fills the gap `when` / `each` / `match` leave open — they animate mounting and unmounting, which loses DOM state (scroll position, form values, focus returns) and prevents SEO indexing or find-in-page reveal of hidden content.

  - **Writes `display: none !important` by default** alongside the `hidden` attribute so Tailwind's display utilities don't override `[hidden] { display: none }`. Opt out with `manageDisplay: false`.
  - **`hidden="until-found"` support** via `hiddenValue: "until-found"`. When the browser's find-in-page reveals the element and fires `beforematch`, the consumer flips `visible` to `true`; `bindVisible` detects the already-removed `hidden` attribute and skips the enter animation.
  - **SSR renders the attribute and style** so the markup is correct before hydration. Hydration adopts whatever's already there.
  - **Interrupt handling.** Each change interrupts the previous animation fiber, so rapid toggles don't pile up. Combined with the `runAnimation` interrupt cleanup (below), mid-flight reverses leave the element clean.
  - **`intro: true`** runs the enter animation on first mount when the initial value is `true` — same contract as `intro` on control-flow functions.

  ### `runAnimation` cleans up its own classes on interrupt

  Fixes a latent class-leak: when an in-flight animation is interrupted (e.g. a rapid condition flip reverses a mid-exit animation), the next run inherits half-applied `enterFrom` / `enter` / `enterTo` / `exit` / `exitTo` classes and fights them. The lifecycle now tracks every class it adds or removes in a per-run `touched` set and strips them in an `Effect.ensuring` finalizer when the body didn't complete normally. Normal completions still leave `enterTo` on the element — the finalizer only fires on interrupt.

  ### `waitForAnimationEvent` uses `getAnimations()` where available

  Three gaps in the historical event-plus-timeout path:

  1. A descendant's `transitionend` bubbled and resolved the parent's wait early (hover color on a nested button under a `when`-animated parent).
  2. The shortest property's `transitionend` won — `transition: opacity 150ms, transform 300ms` resolved after 150ms, leaving transform unfinished.
  3. A declared-but-unchanging transition (hover rule the exit classes don't touch) emitted no event and waited out the full 5s timeout.

  The wait now prefers `element.getAnimations()` when it's available: filters to animations whose effect target is the element itself, waits on `Promise.allSettled(a.finished)` so the longest-running wins, and resolves immediately to `"skip"` when no animations are running (no declared-but-unchanging stall). The event-plus-timeout path stays as a fallback for jsdom, with a `event.target === element` guard added so a bubbled descendant can't resolve the parent's wait there either.

### Patch Changes

- Updated dependencies [0ed74c9]
- Updated dependencies [ab711af]
  - @stax-ui/core@0.8.0

## 0.10.0

### Minor Changes

- 19f02e6: fix(dom): `UniqueId` ids now line up between SSR and hydration (#173)

  Before: `UniqueId.make` used a module-global counter. On the server it kept growing across requests in the same process (first SSR request → `panel-1`, tenth → `panel-23`); on the client the counter restarted from zero on each page load. So SSR'd ARIA references pointed at ids the client's hydration generated differently, silently breaking `aria-controls` / `aria-labelledby` / `aria-describedby` wiring, or triggering a hydration-mismatch warning on the `id` attribute.

  Fix: add a per-render `IdGenerator` service (`Context.Tag`) and have `UniqueId.make` draw from it when it's in scope. The existing module-global counter stays as a fallback for callers that never pass through `mount` / `hydrate` / SSR (e.g. standalone tests, oddball embedding), so this is **not** a breaking change — SPA code that doesn't bother with the layer still gets sequential unique ids.

  Entry points provide a fresh `IdGenerator` each:

  - `mount(element, container, ...)` — one per app lifetime.
  - `hydrate(element, container, ...)` — one per hydration call.
  - `Platform.toHttpRoutes(router, ...)` — one per SSR request.
  - `Platform.buildStaticSite(...)` — one per generated page.

  Both server and client start from zero on the same tree, so ids match.

  ## New public API

  ```ts
  import { IdGenerator, makeIdGeneratorLayer, UniqueId } from "@stax-ui/dom";

  // Opt in manually (rare — entry points already do this):
  yield * myProgram.pipe(Effect.provide(makeIdGeneratorLayer()));

  // Access the service in a custom entry point:
  const gen = yield * IdGenerator;
  const id = yield * gen.next("widget");
  ```

  `UniqueId.make(prefix?)` keeps its existing signature; its behavior change is purely "use the service when one's available."

  ## Tests

  `UniqueId.test.ts` added. Covers:
  - Counter restarts at 1 for a fresh `makeIdGeneratorLayer()`
  - Two sequential renders with separate layers each start at 1 (SSR-isolation guarantee)
  - Identical render orders produce identical id sequences (the SSR/hydrate contract)
  - Fallback still produces unique ids when no layer is in scope (SPA backwards compat)
  - `_reset` only affects the fallback counter, not scoped layers

  Not part of this PR: an end-to-end integration test exercising `mount` + `hydrate` round-trip on a tree that uses `UniqueId.make` for ARIA relationships. The unit tests cover the mechanism; wiring is verified by inspection. Worth adding later with a Suspense-boundary variant, which is the one case most likely to desynchronize ids and should get special-case coverage.

  Fixes #173.

### Patch Changes

- 866f03d: deprecate: `collect(...)` and `$.of(...)` are now marked `@deprecated`

  Both are redundant now that element factories are variadic and accept
  primitives / `Readable`s directly as children.

  - `$.of(x)` → pass `x` directly. `$.p($.of("Hello"))` becomes `$.p("Hello")`;
    `$.span($.of(nameReadable))` becomes `$.span(nameReadable)`. Strings,
    numbers, and `Readable<string | number>` are all valid children.
  - `collect(a, b, c)` → spread into the parent factory's variadic children.
    `$.div({}, collect(a, b, c))` becomes `$.div({}, a, b, c)`. Error and
    context types propagate through the variadic just as they did through
    `collect`. Only use `collect` when you need a single `Effect<ChildNode[]>`
    for a receiver that takes exactly one child (e.g., `provide(tag, value, ...)` —
    its `children` slot is a single `Effect<A, E, R>`, not variadic).

  Both remain fully functional at runtime — nothing is being removed here.
  TypeScript surfaces the deprecation as an editor hint (strike-through in
  VS Code, "'X' is deprecated" in the tooltip); it does not fail builds or
  lint. No changes required in consumer code today.

  Internal sweep in the same PR modernizes all examples (`examples/**`),
  the package JSDoc `@example` blocks (`Provide`, `Animation/groups`,
  `Control`), the DOM README, and test-file incidental usages. Tests that
  specifically exercise the deprecated APIs' behavior are preserved as-is.

- b7bdf32: fix(dom): `FocusTrap` marks siblings `inert` and inserts focus guards (#174)

  `FocusTrap` already caught keyboard Tab navigation at the boundaries of its container and re-focused escapes via a `focusin` listener on `document`. That's enough to _mostly_ keep sighted keyboard users inside the container — but it's not enough for a proper modal:

  - **Screen-reader virtual cursors could reach outside the trap.** NVDA, JAWS, and VoiceOver let the user navigate the DOM independently of focus (arrow through headings, landmarks, etc.). Nothing marked content outside the container as unreachable, so the "trap" was a lie for AT users.
  - **The `focusin` fallback caught escape _after_ it happened.** A momentary flash of focus on the wrong element, programmatic focus moves to browser chrome, and click handlers that re-focused outside the container could all slip through.

  Now `FocusTrap.make`:

  1. Walks the container's ancestor chain up to `document.body` and sets `inert` on every sibling along the way. Siblings the caller had already marked inert are tracked separately so the finalizer only un-sets what the trap itself set. `inert` removes an element from the accessibility tree, blocks pointer events, prevents focus, and hides it from screen-reader virtual cursors — the browser's native "this is behind a modal" primitive.
  2. Inserts invisible `[tabindex=0]` sentinel guards as the container's immediate siblings. When focus lands on the before-guard the trap redirects to the last focusable in the container; the after-guard redirects to the first. This catches Tab-out of the container before focus has actually left it, including Tab from browser chrome.

  Guards are marked `aria-hidden="true"` and carry a `data-stax-focus-guard` attribute so the trap's own `getFocusableElements` scanner filters them out of the Tab-wrap list.

  Everything is torn down in the scope finalizer: siblings un-inerted (only the ones we set), guards removed, listeners detached, previous focus restored.

  Fixes #174.

## 0.9.2

### Patch Changes

- 4cffac7: fix(dom): `provide` preserves the caller's `Effect` shape instead of narrowing to `Child`

  `provide` is a pure passthrough over `Effect.provideService` but its type
  signature was over-specific — it took `Child<E, R>` and returned
  `Child<E, Exclude<R, I>>`, so any `Element<A, E, R>` passed in got downgraded
  to a plain `Child<E, R>` on the way out. Real callers hit this: passing
  `ThemedButton({...})` (an `Element<HTMLButtonElement, E, R>`) came back as
  `Child<E, R>`, losing the button-element type for any downstream binding.

  Generalized to shape-preserving generic-over-`Effect`:

  ```ts
  provide<A, E, R, I, S>(
    tag: Context.Tag<I, S>,
    value: S,
    children: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, Exclude<R, I>>
  ```

  Element in → Element out. Child in → Child out. Matches how
  `Effect.provideService` itself is typed — a thin wrapper shouldn't add
  narrowing the wrapped operation doesn't have.

  Behaviour is unchanged (implementation is still
  `children.pipe(Effect.provideService(tag, value))`).

- Updated dependencies [4cffac7]
- Updated dependencies [f2b4ee0]
  - @stax-ui/core@0.7.0

## 0.9.1

### Patch Changes

- bc7978e: fix(dom): exit-side `_register` now runs in `removeSlot`'s calling fiber

  `forkSlotRemoval` used to place group resolution + `_register` inside
  its forked animation body. `Animation.parallel(N)` (and `sequence`)
  open each group's gate immediately and schedule
  `Effect.forkDaemon(sleep(0))` to fire `_done` if `pending === 0` on
  the next tick — the empty-group fast-path, so downstream sequence
  steps don't stall on animations that never arrive.

  The forked body and the fast-path daemon both wake on the next
  scheduler tick. When the group is created in a different fiber than
  the one that will register on it (e.g. the router outlet's
  `getTransitionForKey` creates the exit group in one fiber, and
  `reconcile`'s `removeSlot` dispatches `forkSlotRemoval` in another),
  the daemon frequently won the race: `_done` fired with `pending ===
0`, before `_register` had a chance to run. Downstream
  `Animation.awaitDone(exitGroup)` — the router's per-nav exit gate,
  custom `Router.scrollBehavior` fns waiting for the outgoing slot to
  finish leaving — resolved immediately instead of gating on the
  exit animation.

  The fix mirrors `forkSlotEnter`: resolve the group and call
  `_register` in the caller's fiber (`removeSlot`'s dispatch), then
  fork only the animation body. `pending` is >= 1 by the time
  `yield* forkSlotRemoval(...)` returns, so the fast-path check sees a
  non-zero count and doesn't misfire.

  Regression test in `slotAnimation.test.ts` asserts `pending >= 1`
  synchronously after the `yield*` — no sleep between, so the fast-
  path daemon can't have run.

## 0.9.0

### Minor Changes

- 1d15d1a: feat(dom): `AnimationOptions` gains `enterGroup` + `exitGroup` + `AnimationGroupRef`

  Existing `group` still applies to both enter and exit — new `enterGroup`
  and `exitGroup` narrow it per side. All three fields share one type,
  `AnimationGroupRef`:

  ```ts
  type AnimationGroupRef = AnimationGroup | Effect<AnimationGroup | undefined>;
  ```

  - A plain `AnimationGroup` — resolved once at animation-fire time.
    Typical when the caller creates the group (`Animation.sequence(3)`)
    and hands it in directly.
  - An `Effect<AnimationGroup | undefined>` — resolved fresh at
    animation-fire time. This is what lets a stable
    `AnimationConfigCtx` point at a group that rotates over time (e.g.
    the router's per-nav `OutletCtx.enter`, read through a `Ref`)
    without freezing at Ctx-provision time. `undefined` means "no
    group active for this fire" and falls through to the next override
    in the `enterGroup ?? group` chain.

  Resolution order at animation-fire time is `enterGroup ?? group` for
  enter, `exitGroup ?? group` for exit.

  Also fixes a latent oversight: exit animations previously called
  `runExitAnimation` without `_register`/`_complete`-ing on the group,
  so `Animation.awaitDone(exitGroup)` would resolve via the
  empty-group fast-path even while the exit was still running. Exit
  animations now register and complete on their resolved group the same
  way enter animations do — `awaitDone` gates on the actual exit
  lifecycle.

- 6faf6a5: feat(dom): `Element.scrollTo` combinator

  Piped-through scroll for an Effect resolving to `HTMLElement | Window`.
  Both shapes expose `scrollTo(options)` identically, so a single
  combinator covers both the "scrollable ancestor" and the
  window-scrolled-document case without callers branching on null:

  ```ts
  Router.scrollBehavior((from, to) =>
    Effect.gen(function* () {
      const outlet = yield* OutletCtx;
      yield* Animation.awaitDone(outlet.exit);
      yield* Element.scrollTo(outlet.scrollContainer, {
        top: 0,
        behavior: "instant",
      });
    }),
  );
  ```

  Data-first + data-last supported via `dual`. Returns the target for
  chaining. Effect-only — no overload for a raw `HTMLElement | Window`;
  combinators in this namespace uniformly operate on Effects.

  Pairs with `OutletCtx.scrollContainer` (new in `@stax-ui/router`),
  which resolves to the same `HTMLElement | Window` shape.

## 0.8.0

### Minor Changes

- a8e1a51: feat(dom): `Animation.awaitDone(group)` — public wait-for-completion primitive

  Wrapper around the internal `Deferred.await(g._done)` so downstream
  code can coordinate off a group's completion without dipping into
  underscore-prefixed internals. Resolves once every registered
  animation on the group has completed (or the empty-group fast-path
  has fired), and returns immediately if `_done` has already fired.

  Prime use cases:

  - A page component sequencing its own intro off a parent transition:

    ```ts
    const HomePage = () =>
      Effect.gen(function* () {
        const outlet = yield* OutletCtx;
        const [entrance] = yield* Animation.sequence(1, {
          group: outlet.transition,
        });
        // ...
      });
    ```

  - A custom `Router.scrollBehavior` fn that defers the scroll until the
    outlet's transition finishes:

    ```ts
    Router.scrollBehavior((from, to) =>
      Effect.gen(function* () {
        const outlet = yield* OutletCtx;
        yield* Animation.awaitDone(outlet.transition);
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      }),
    );
    ```

## 0.7.1

### Patch Changes

- eb6df75: fix(dom): `Screen.match` delivers the live value to late `.changes` subscribers

  The initial hydration-safe `Screen.match` (0.6 release) emitted the
  post-hydration correction as a one-shot delta through `phase.changes`.
  Reconcile subscriptions attach via `Effect.forkScoped` (async) — if the
  forked fiber landed after `completeHydration` had already fired, the
  one-shot was gone and no live value was ever delivered. The DOM stayed
  on the SSR fallback branch until the user actually resized across the
  breakpoint.

  Seed the post-hydration correction from `phase.values` (which prepends
  the current phase on subscribe) with `Stream.take(1)`:

  - Subscribe before flip → current `true` is dropped by filter, wait for
    future `false`.
  - Subscribe after flip → current `false` passes filter immediately.
  - No hydration ever → subscribe sees `false` as current, emits
    `mql.matches` once (idempotent no-op — the seed value equals what
    `.get` just returned).

  The existing "emits on mql fires" test acknowledges the initial seed
  emission. New regression test fires `completeHydration` first, attaches
  a subscriber after, and asserts it still receives the live value.

## 0.7.0

### Minor Changes

- 1690c6d: fix(dom): `Animation.sequence` / `Animation.parallel` release their parent registration on scope close

  Previously, `Animation.sequence(N, { group: parent })` called
  `_register(parent)` synchronously and forked a daemon that awaited the
  last child's `_done` to fire `_complete(parent)`. If the enclosing
  scope tore down before that natural completion — for example a
  `when(condition, { onTrue: A, onFalse: B })` swap where each branch
  owned its own nested sub-sequence under the same `parent` — the losing
  branch's `_register` leaked forever. `parent.pending` never balanced,
  so every sibling downstream of `parent` in the sequence hung.

  Both `Animation.sequence` and `Animation.parallel` now install a scope
  finalizer alongside the natural-completion daemon. Whichever fires
  first — the child chain completing OR the enclosing scope closing —
  releases `parent`'s virtual registration exactly once (guarded by an
  internal `released` flag so the loser is a no-op). A `when` branch
  swap now cleanly releases the outgoing branch's registration when its
  slot scope closes, so the surviving branch's completion actually
  drives `parent._done`.

  ### API-visible change

  Overload set — no runtime break for existing callers, but the nested
  form now advertises Scope in its `R` channel:

  ```ts
  Animation.sequence(3); // Effect<AnimationGroup[]>
  Animation.sequence(3, { group: parent }); // Effect<AnimationGroup[], never, Scope>
  ```

  Element-shaped callers already run under a Scope, so this shows up
  only for standalone use.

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

### Patch Changes

- Updated dependencies [904a41b]
  - @stax-ui/core@0.6.0

## 0.5.1

### Patch Changes

- Updated dependencies [8a13e9b]
  - @stax-ui/core@0.5.0

## 0.5.0

### Minor Changes

- 6750110: feat(dom): add `Keyboard` module for declarative keyboard bindings

  Phase 1 of the a11y-primitives push. Ships a scoped, cross-platform
  keyboard-binding API that handles the load-bearing details users get
  wrong when writing ad-hoc: cleanup, cross-platform modifier
  mapping, and the "shortcut vs. typing in a text field" collision.

  ```ts
  import { Effect } from "effect";

  import { Keyboard } from "@stax-ui/dom";

  // Global — bound to `document`
  yield * Keyboard.on("mod+k", () => Effect.sync(() => paletteOpen.set(true)));

  // Element-local via ElementRef — auto (re)attaches on
  // mount/unmount, no manual bookkeeping.
  yield *
    Keyboard.on("Escape", () => Effect.sync(() => close()), {
      target: containerRef,
    });

  // Multiple bindings, one handler
  yield *
    Keyboard.on(["ArrowDown", "j"], moveDown, {
      target: containerRef,
    });
  ```

  ## What's in the module
  - **`Keyboard.on(binding, handler, options?)`** — Effect-scoped
    binding. Auto-cleanup on scope close.

  - **Handler type is `(KeyboardEvent) => Effect<void, never, never>`.**
    Deliberately does NOT accept plain `() => void` — plain-function
    handlers are exactly where uncaught exceptions and un-typed side
    effects sneak in. Wrap DOM writes in `Effect.sync` (small cost,
    big norm-shift toward error-typed code).

  - **Binding syntax.** `[modifier+]*key`. Modifiers: `mod`
    (platform-normalized — `meta` on macOS, `ctrl` elsewhere), `meta`,
    `ctrl`, `alt`, `shift`. Keys follow `KeyboardEvent.key` values,
    case-insensitive.

    One documented alias: `"Space"` (any casing) → `" "`. The literal
    `" "` also works because it's the canonical `KeyboardEvent.key`
    value — the alias exists only because `" "` is invisible in
    source and code-review-hostile.

  - **`parseBinding(string)`** — exported for callers building
    bindings dynamically. Returns `Effect<ParsedBinding,
KeyboardBindingError>`. `Keyboard.on` uses this internally with
    `Effect.orDie` so its E channel stays `never` — a bad binding
    string is a programmer bug, not a runtime failure a caller should
    handle. Dynamic-binding consumers can call `parseBinding` first
    and catch the typed error.

  - **Targets:** `"document"` (default), any `HTMLElement`, or an
    `ElementRef`. Ref targets subscribe to `isConnected` so the
    listener follows the element's mount lifecycle without manual
    bookkeeping.

  - **`preventDefault`** as `boolean | (KeyboardEvent) => boolean`.
    Omit for a smart default that skips preventDefault when the event
    target is an editable element (text `<input>`, `<textarea>`,
    contenteditable) — so global bindings like `"j"` for feed nav
    don't block typing in a search box.

  - **`stopPropagation`** off by default so a parent Keyboard binding
    for the same key still fires; opt in when a child scope should
    consume the event.

  - Named predicates exported alongside: `outsideInputs` (the
    default), `withModifier`, and the underlying `isEditableTarget`
    helper.

  ## Not shipped in this PR
  - `Keyboard.format` for rendering bindings as `⌘K` / `Ctrl+K` in
    UI. A display-side concern separate from binding; will land in a
    follow-up when we have a real widget consumer for it.
  - Multi-key sequences and chords.
  - Global shortcut registry / cheatsheet.

  ## Unlocks

  `Escape.on`, `RovingTabIndex`, and eventually the headless-widget
  `Dialog` all compose on top of this.

### Patch Changes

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

- Updated dependencies [b1f07e5]
  - @stax-ui/core@0.4.0

## 0.4.0

### Minor Changes

- 36b1d20: BREAKING: unify `runApp` + `mount` into a single `mount` for SPA startup

  (Marked `minor` — Stax is still pre-1.0, so we're using minor bumps
  for breaking changes. Once we hit `1.0.0` this would be `major`.)

  `runApp` is removed. Its responsibilities — providing `SignalRegistry`,
  merging caller layers, keeping the fiber alive via `Effect.never`, and
  pumping into a Promise — fold into `mount`. The new signature mirrors
  `hydrate`, so the two SPA entry points read as parallel intents rather
  than two different plumbing shapes:

  ```ts
  // SPA
  mount(App(), root, { layers: Navigation.makeLayer(router) });

  // SSR + hydration
  hydrate(App(), root, { layers: Navigation.makeLayer(router) });
  ```

  ## Migration

  Before:

  ```ts
  import { mount, runApp } from "@stax-ui/dom";

  runApp(
    Effect.gen(function* () {
      yield* mount(App(), document.getElementById("root")!);
    }),
  );
  ```

  After:

  ```ts
  import { mount } from "@stax-ui/dom";

  mount(App(), document.getElementById("root")!);
  ```

  With a layer:

  ```ts
  // Before
  runApp(mount(App(), root), { layer: Navigation.makeLayer(router) });

  // After
  mount(App(), root, { layers: Navigation.makeLayer(router) });
  ```

  Note that `options.layer` (singular) becomes `options.layers` (plural),
  matching `hydrate`. Compose multiple layers with `Layer.merge` or
  `Layer.mergeAll` as before.

  ## Why

  Every SPA in-tree did the same `runApp(Effect.gen(function* () { yield*
mount(App(), root) }))` dance — an `Effect.gen` wrapper that did one
  thing. The two-function form pushed a plumbing decision on every user
  of `mount` (they always chose the same one) and made SPA startup read
  differently than SSR hydration for no gained expressive power.

  The returned Promise from `mount` never resolves — this is intentional
  and matches the previous behavior of `runApp`. Mount is a terminal
  operation; it stakes out the fiber that owns the page's reactive
  lifetime.

- 3065684: feat(dom): preserve concrete element types through control-flow and Boundary wrappers

  Every DOM control-flow wrapper (`when`, `match`, `each`, `matchOption`,
  `matchEither`, `redraw`, `animated`) and both `Boundary.error` /
  `Boundary.suspense` used to pin their return element type to
  `HTMLElement | SVGElement`. Now the element type flows through:

  ```ts
  // Before
  each(todos, {
    container: () => $.ul({}), // ← Element<HTMLUListElement>
    key: (t) => t.id,
    render: (t) => $.li({}, t.text),
  });
  // inferred: Element<HTMLElement | SVGElement, ...>  — widened

  // After
  // inferred: Element<HTMLUListElement, ...>  — preserved
  ```

  For `Boundary.error`, the type unifies across both branches, so a
  `try`+`catch` that both return `Element<HTMLDivElement>` come back as
  `Element<HTMLDivElement>` — no more cast at `mount(App(), root)` sites.

  ## How it works

  Each config interface gains a trailing `N extends DOMElement = DOMElement`
  type parameter with a default. Container factories are typed
  `() => Element<N, never, never>`, so N is inferred from the container's
  concrete return type. Child branches (`onTrue`, `onFalse`, `onSome`, ...)
  keep the wider `Element<DOMElement, ...>` type — children can be any DOM
  element, only the container's type matters for the wrapper's return.

  Boundaries are different: `Boundary.error` and `Boundary.suspense` share
  N across all their branches (try, catch, render, fallback), because any
  of them can be the actually-rendered element. Inference unifies them at
  the call site.

  ## Back-compat

  Additive. The new type parameter has a default, so:

  - Existing callers that don't specify a container still get the same
    `Element<DOMElement, ...>` return type — behavior unchanged.
  - `EachConfig<Item, Error, Deps>` and other config annotations keep
    resolving; N falls back to `DOMElement`.
  - No runtime change. The generated JS is identical to before.

  ## Why

  Every user of `each`, `when`, `Boundary.error`, etc. previously had to
  either accept `HTMLElement | SVGElement` at every boundary or drop
  `as Element.Element<HTMLDivElement>` casts to narrow it. The casts
  weren't hiding bugs — they were papering over an artificial widening
  in the wrapper signatures. Removing the widening removes the casts.

### Patch Changes

- 05f94f9: fix(dom): stringify boolean `data-*` / `aria-*` values instead of using HTML boolean-attribute semantics

  `applyAttribute` was treating every boolean value as an HTML
  boolean-attribute — `true` set an empty string, `false` skipped the
  attribute entirely. That's correct for `disabled` / `checked` /
  `hidden` / etc., but wrong for `data-*` and `aria-*`, where consumers
  (CSS selectors, JS reads, ARIA state) expect the literal strings
  `"true"` and `"false"`.

  Fix: static boolean values only follow HTML boolean-attribute
  semantics when the key is in the fixed `BOOLEAN_ATTRIBUTES` set
  (`disabled`, `checked`, `selected`, `required`, `readonly`,
  `multiple`, `hidden`, `open`, `autofocus`, `autoplay`, `controls`,
  `default`, `defer`, `ismap`, `loop`, `muted`, `novalidate`,
  `reversed`). Everything else stringifies via `String(value)`.

  Before:

  ```ts
  $.div({ "data-active": true }); // <div data-active="">
  $.div({ "data-active": false }); // <div>              — attribute missing
  ```

  After:

  ```ts
  $.div({ "data-active": true }); // <div data-active="true">
  $.div({ "data-active": false }); // <div data-active="false">
  ```

  Also lifts the `EventHandler` type to the top-level `@stax-ui/dom`
  export so users writing typed `onClick` / `onSubmit` / etc. handlers
  don't have to reach into subpath modules.

  Callers that were working around the boolean-stringify gap with
  `Readable.map(v => v ? "true" : "false")` can drop the map entirely:

  ```ts
  // Before
  "data-active": Readable.map(active, (a) => (a === file.filename ? "true" : "false"))

  // After
  "data-active": Readable.map(active, (a) => a === file.filename)
  ```

  The `Readable<boolean>` path already stringifies via
  `Core.bindAttribute` — this change makes the static-boolean path
  consistent with that.

- Updated dependencies [2644592]
  - @stax-ui/core@0.3.0

## 0.3.0

### Minor Changes

- db36abb: feat(dom): auto-complete empty animation groups + `Animation.skip`

  Fixes a stall in `Animation.sequence` when a group has no registered
  animations — the previous behavior held the sequence forever waiting
  on `_done` that never fired. The typical trigger: a
  viewport-conditional branch (mobile hides the desktop-only
  `animated()` block, so the group never gets a registration), or a
  reduced-motion / error path that opts out of a step.

  Two new pieces:

  **Auto-complete on gate open.** When a group's gate opens, if no
  animation registers by the next tick, `_done` fires automatically so
  downstream sequence steps can advance. Registrations arriving later —
  reactive controls, late-mounted children — still run their
  animations; they just don't gate downstream, matching the existing
  "late arrivals don't re-open the signal" contract.

  ```ts
  // On mobile, don't render the chips step at all. The sequence
  // still cascades through `chips` to `cta` because `chips` completes
  // automatically with nothing registered.
  const [logo, chips, cta] = yield * Animation.sequence(3);
  return (
    yield *
    $.div(
      {},
      StaxLogo({ group: logo, intro: true }),
      yield * isMobile.get ? $.of("") : ChipRow({ group: chips, intro: true }),
      CtaButton({ group: cta, intro: true }),
    )
  );
  ```

  **Explicit `Animation.skip(group)`.** Forces a group's `_done` to
  fire without waiting on any registered animations to finish — the
  escape hatch for cases where the element IS rendered but the
  sequence should advance anyway (a "skip intro" button,
  `prefers-reduced-motion` fast-path, error branches, custom
  orchestrator logic). Idempotent, safe to call multiple times.
  Doesn't cancel in-flight animation fibers; they run to completion,
  they just no longer gate anything downstream.

  ```ts
  const [logo, chips, cta] = yield * Animation.sequence(3);
  if (yield * isMobile.get) {
    yield * Animation.skip(chips);
  }
  ```

  Purely additive. Existing sequences with real animations behave
  identically — the completion path from `_complete` (registered
  animation finished) is unchanged.

- 5b11e9d: feat(dom): add `Screen` — reactive viewport, media queries, and display metrics

  New primitive for reading viewport-level state as `Readable`s that
  compose with the rest of the reactivity system (`when`, `Readable.map`,
  `animated.group`, etc). Mirrors the shape of the browser's `Screen`
  interface, with two pragmatic tweaks:

  1. `Screen.width` / `Screen.height` return `window.innerWidth` /
     `innerHeight` — the VIEWPORT dimensions, which is what
     responsive-design code actually wants. The physical/logical
     display metrics from `window.screen` live under `Screen.display.*`.

  2. Adds `Screen.match(query)` — a `Readable<boolean>` from any
     `matchMedia` query. Closes the gap between viewport-conditional
     JS branches and the rest of the reactivity system.

  ```ts
  import { Screen } from "@stax-ui/dom";

  // Reactive viewport (window.innerWidth, updates on resize)
  const w = Screen.width;

  // Media-query matching — the main API
  const isMobile = Screen.match("(max-width: 767px)");
  const reducedMotion = Screen.match("(prefers-reduced-motion: reduce)");
  const prefersDark = Screen.match("(prefers-color-scheme: dark)");

  // Physical display metrics under `.display`
  const dpi = Screen.display.width;
  const orientation = Screen.display.orientation;
  ```

  **SSR-safe by construction.** On the server there's no `window`, so
  every reactive value stays at a sensible default (`0` for dimensions,
  `false` for match, `{ type: "landscape-primary", angle: 0 }` for
  orientation). `Screen.match` accepts an `initial:` option to override
  the boolean default per-query — useful when your SSR bias is known
  (portfolio site → mobile-first, ops dashboard → desktop-first). More
  sophisticated request-aware SSR defaults will land later via a
  Layer-based mechanism (tracked in a separate design issue).

  **Scope-clean.** Each Readable's change stream attaches its DOM
  event listener when subscribed and removes it when the enclosing
  scope closes. No lingering listeners, no leaks across route
  navigations.

  **Docs guidance to keep in mind.** For purely visual differences
  (hide at mobile, different padding), CSS `@media` is strictly better
  than `Screen.match` — both branches ship in the HTML for crawlers,
  no flash, no JS. `Screen.match` is for cases where the JS branch is
  fundamentally different code paths: skipping an animation sequence
  branch, deciding whether to mount a heavy component, choosing between
  two computed layouts.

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

### Patch Changes

- Updated dependencies [4bc4315]
  - @stax-ui/core@0.2.0

## 0.1.1

### Patch Changes

- 7bd0248: fix(dom): allow undefined/null/false and nested arrays in class values

  Widens `ClassItem` / `ClassValue` so a component can pass an optional
  `class?: ClassValue` prop straight through to `$.div({ class: [...] })`
  without a `?? ""` dance:

  ```ts
  export const Card = (props: { class?: ClassValue }) =>
    $.div({ class: ["rounded-lg border p-4", props.class] });
  ```

  Previously, the outer array position rejected `ClassValue | undefined`
  because `ClassItem` was only `string | Readable<string>` — no
  `undefined`, no nested arrays. `ClassItem` is now recursive and admits
  clsx-style falsy values:

  ```ts
  export type ClassItem =
    | string
    | undefined
    | null
    | false
    | Readable.Readable<string>
    | readonly ClassItem[];
  ```

  Runtime side: `applyClass` gains a small `flattenClassValue` helper
  that walks the tree once, strips `undefined | null | false | ""`, and
  produces a flat `(string | Readable<string>)[]`. Both the non-reactive
  fast path and the mixed-reactive per-item subscription path operate on
  that flat list, so nested arrays and falsy items behave end-to-end —
  including reactive items that live inside a nested branch.

  Purely additive: every previously-valid `class` value still typechecks
  and behaves the same.

## 0.1.0

Initial release. Renamed from the `@effex/*` scope.
