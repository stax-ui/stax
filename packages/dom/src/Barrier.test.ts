import { Effect, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  defineBarrier,
  RendererContext,
  type BarrierAbandoned,
  type BarrierTag,
} from "@stax-ui/core";

import { $ } from "./Element/index.js";
import { DOMRendererLive } from "./Render/DOMRenderer.js";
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
      const { controlId } = yield* bar.participate();
      return yield* $.label({ for: controlId }, text);
    });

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

  type FieldChild = Effect.Effect<
    HTMLElement | SVGElement,
    BarrierAbandoned,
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
});
