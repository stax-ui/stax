import { Effect, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  defineBarrier,
  RendererContext,
  type BarrierAbandoned,
  type BarrierTag,
  type LateParticipation,
} from "@stax-ui/core";

import { $ } from "./Element/index.js";
import { DOMRendererLive } from "./Render/DOMRenderer.js";
import { hydrate } from "./Render/hydrate/index.js";
import { renderToString } from "./Render/server/index.js";
import { makeIdGeneratorLayer, UniqueId } from "./UniqueId.js";

// End-to-end exercise of `defineBarrier` (defined in @stax-ui/core)
// through a realistic Field compound rendered to real DOM. The barrier's
// semantic tests live next to the implementation in core; this file
// proves the whole wire-across-siblings story works when children are
// actual `$.label` / `$.input` / `$.p` effects.
describe("Barrier (Field compound e2e)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  interface FieldCtx {
    readonly controlId: string;
    readonly descId: string;
    readonly hasDescription: boolean;
  }

  const FieldBarrier = defineBarrier<FieldCtx>("FieldE2E");

  const Label = (text: string) =>
    Effect.gen(function* () {
      const bar = yield* FieldBarrier.Tag;
      yield* bar.participate();
      const { controlId } = yield* bar.released;
      return yield* $.label({ for: controlId }, text);
    });

  const Control = (attrs: { id?: string; type?: string }) =>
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

  const Description = (text: string) =>
    Effect.gen(function* () {
      const bar = yield* FieldBarrier.Tag;
      yield* bar.participate((s) => ({ ...s, hasDescription: true }));
      const { descId } = yield* bar.released;
      return yield* $.p({ id: descId }, text);
    });

  type FieldChild = Effect.Effect<
    HTMLElement | SVGElement | DocumentFragment,
    BarrierAbandoned | LateParticipation,
    Scope.Scope | BarrierTag<FieldCtx> | RendererContext
  >;

  const Root = (props: { id?: string }, ...children: FieldChild[]) =>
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

  const runRoot = <A, E>(
    eff: Effect.Effect<A, E, Scope.Scope | RendererContext>,
  ) =>
    Effect.runPromise(
      Effect.scoped(eff).pipe(
        Effect.provide(DOMRendererLive),
        Effect.provide(makeIdGeneratorLayer()),
      ),
    );

  it("wires htmlFor/id/aria-describedby across siblings in one render", async () => {
    const root = await runRoot(
      Root(
        { id: "signup-email" },
        Label("Email"),
        Control({ type: "email" }),
        Description("We'll never share it."),
      ),
    );

    const label = root.querySelector("label")!;
    const input = root.querySelector("input")!;
    const desc = root.querySelector("p")!;

    // Label's for attribute === user-supplied Control id
    expect(label.getAttribute("for")).toBe("signup-email");
    expect(input.id).toBe("signup-email");

    // Description id is generated; Control's aria-describedby points
    // to it because the Description sibling was present.
    expect(desc.id).toBeTruthy();
    expect(input.getAttribute("aria-describedby")).toBe(desc.id);
    expect(desc.textContent).toBe("We'll never share it.");
  });

  it("omits aria-describedby when no Description sibling renders", async () => {
    const root = await runRoot(
      Root({}, Label("Name"), Control({ type: "text" })),
    );

    const input = root.querySelector("input")!;
    const label = root.querySelector("label")!;

    // No Description → no aria-describedby wired.
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    // Label still correctly points at Control's auto-generated id.
    expect(label.getAttribute("for")).toBe(input.id);
    expect(input.id).toMatch(/^field-/);
  });

  it("participants under a layout $.div wrapper still wire across", async () => {
    // The sequential-$.div trap: before concurrent children inside a
    // barrier, `Label`'s read of `released` would fire release before
    // `Control`'s `participate` ran, so `Control` would raise
    // LateParticipation and the user-supplied id would be dropped.
    // With concurrent children in a barrier subtree, both participants
    // land their writes before any one of them hits `released`.
    const root = await runRoot(
      Root(
        {},
        $.div(
          { class: "row" },
          Label("Email"),
          Control({ id: "signup-email", type: "email" }),
        ),
        Description("We'll never share it."),
      ),
    );

    const label = root.querySelector("label")!;
    const input = root.querySelector("input")!;
    const desc = root.querySelector("p")!;

    expect(label.getAttribute("for")).toBe("signup-email");
    expect(input.id).toBe("signup-email");
    expect(input.getAttribute("aria-describedby")).toBe(desc.id);
    expect(root.querySelector("div.row")?.children).toHaveLength(2);
  });

  it("hydrates a Field whose participants sit inside a $.fragment", async () => {
    // Fragment emits N top-level nodes from one child Effect. Without
    // slot hints the carver would reserve 1 slot for the fragment, so
    // the sibling right after it (Description here) would get anchored
    // at the fragment's second node — guaranteed mismatch cascade.
    // With the fragment-arity hint, the carver reserves N slots and
    // Description's fiber starts cleanly after the fragment's footprint.
    const tree = () =>
      Root(
        {},
        $.fragment(
          Label("Email"),
          Control({ id: "signup-email", type: "email" }),
        ),
        Description("We'll never share it."),
      ).pipe(Effect.orDie);

    const html = await Effect.runPromise(
      Effect.scoped(renderToString(tree())).pipe(
        Effect.provide(makeIdGeneratorLayer()),
      ),
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    try {
      const mismatches: string[] = [];
      await hydrate(tree(), container, {
        layers: makeIdGeneratorLayer(),
        onMismatch: (msg) => mismatches.push(msg),
      });

      expect(mismatches).toEqual([]);

      const label = container.querySelector("label")!;
      const input = container.querySelector("input")!;
      const desc = container.querySelector("p")!;

      expect(label.getAttribute("for")).toBe("signup-email");
      expect(input.id).toBe("signup-email");
      expect(input.getAttribute("aria-describedby")).toBe(desc.id);
    } finally {
      document.body.removeChild(container);
    }
  });

  it("hydrates a Field with a layout wrapper without mismatching", async () => {
    // Prove the hydration cursor-slice reservation lets concurrent
    // sibling fibers walk an SSR'd tree without racing on childIndex.
    // We SSR the exact shape from the previous test, drop it in the
    // document, then hydrate — the attributes end up the same as in
    // the client-mount pass.
    const tree = () =>
      Root(
        {},
        $.div(
          { class: "row" },
          Label("Email"),
          Control({ id: "signup-email", type: "email" }),
        ),
        Description("We'll never share it."),
      ).pipe(Effect.orDie);

    const html = await Effect.runPromise(
      Effect.scoped(renderToString(tree())).pipe(
        Effect.provide(makeIdGeneratorLayer()),
      ),
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    try {
      const mismatches: string[] = [];
      await hydrate(tree(), container, {
        layers: makeIdGeneratorLayer(),
        onMismatch: (msg) => mismatches.push(msg),
      });

      expect(mismatches).toEqual([]);

      const label = container.querySelector("label")!;
      const input = container.querySelector("input")!;
      const desc = container.querySelector("p")!;

      expect(label.getAttribute("for")).toBe("signup-email");
      expect(input.id).toBe("signup-email");
      expect(input.getAttribute("aria-describedby")).toBe(desc.id);
    } finally {
      document.body.removeChild(container);
    }
  });
});
