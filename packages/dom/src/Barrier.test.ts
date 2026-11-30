import { Effect, Exit, Ref, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { RendererContext } from "@stax-ui/core";

import {
  defineBarrier,
  type BarrierAbandoned,
  type BarrierTag,
} from "./Barrier.js";
import { $ } from "./Element/index.js";
import { DOMRendererLive } from "./Render/DOMRenderer.js";
import { makeIdGeneratorLayer, UniqueId } from "./UniqueId.js";

interface FieldShape {
  readonly controlId: string;
  readonly descId: string;
  readonly hasDescription: boolean;
  readonly hasError: boolean;
}

const seed: FieldShape = {
  controlId: "ctl",
  descId: "desc",
  hasDescription: false,
  hasError: false,
};

describe("Barrier", () => {
  it("every participant sees the merged final shape, not its seed", async () => {
    const Field = defineBarrier<FieldShape>("Test1");

    const Label = Effect.gen(function* () {
      const bar = yield* Field.Tag;
      const s = yield* bar.participate();
      return { tag: "label", saw: s } as const;
    });
    const Control = Effect.gen(function* () {
      const bar = yield* Field.Tag;
      const s = yield* bar.participate();
      return { tag: "control", saw: s } as const;
    });
    const Description = Effect.gen(function* () {
      const bar = yield* Field.Tag;
      const s = yield* bar.participate((prev) => ({
        ...prev,
        hasDescription: true,
      }));
      return { tag: "description", saw: s } as const;
    });

    const result = await Effect.runPromise(
      Field.collect(seed, Label, Control, Description),
    );

    expect(result).toHaveLength(3);
    for (const r of result) {
      expect(r.saw.hasDescription).toBe(true);
    }
    expect(result.map((r) => r.tag)).toEqual([
      "label",
      "control",
      "description",
    ]);
  });

  it("preserves input order in the returned results", async () => {
    const Order = defineBarrier<{ n: number }>("Order");

    const children = Array.from({ length: 10 }, (_, i) =>
      Effect.gen(function* () {
        const bar = yield* Order.Tag;
        yield* bar.participate();
        return i;
      }),
    );

    const result = await Effect.runPromise(
      Order.collect({ n: 0 }, ...children),
    );

    expect(result).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("children that never participate still release the barrier", async () => {
    const B = defineBarrier<{ hits: number }>("NoParticipate");

    const Participator = Effect.gen(function* () {
      const bar = yield* B.Tag;
      const s = yield* bar.participate((p) => ({ hits: p.hits + 1 }));
      return s.hits;
    });
    const NonParticipator = Effect.succeed("done" as const);

    // One real participant, two silent ones. Should NOT hang.
    const result = await Effect.runPromise(
      B.collect({ hits: 0 }, NonParticipator, Participator, NonParticipator),
    );

    expect(result).toEqual(["done", 1, "done"]);
  });

  it("supports a child that participates with no update", async () => {
    const B = defineBarrier<{ n: number }>("NoUpdate");

    const result = await Effect.runPromise(
      B.collect(
        { n: 42 },
        Effect.gen(function* () {
          const bar = yield* B.Tag;
          return yield* bar.participate();
        }),
      ),
    );

    expect(result).toEqual([{ n: 42 }]);
  });

  it("empty children list resolves immediately with []", async () => {
    const B = defineBarrier<{ n: number }>("Empty");
    const result = await Effect.runPromise(
      B.collect({ n: 0 }) as Effect.Effect<[], never, never>,
    );
    expect(result).toEqual([]);
  });

  it("second call to participate is a no-op but returns the final shape", async () => {
    const B = defineBarrier<{ n: number }>("DoubleCall");
    const observed: number[] = [];

    const Repeat = Effect.gen(function* () {
      const bar = yield* B.Tag;
      const a = yield* bar.participate((s) => ({ n: s.n + 1 }));
      const b = yield* bar.participate((s) => ({ n: s.n + 100 })); // ignored
      observed.push(a.n, b.n);
      return b;
    });
    const Other = Effect.gen(function* () {
      const bar = yield* B.Tag;
      yield* bar.participate((s) => ({ n: s.n + 10 }));
    });

    await Effect.runPromise(B.collect({ n: 0 }, Repeat, Other));

    // Final n is 1 (Repeat) + 10 (Other) = 11. Repeat's second
    // participate must not add 100 or be counted as a new sibling.
    expect(observed).toEqual([11, 11]);
  });

  it("multiple patches compose through the reducer", async () => {
    const B = defineBarrier<{ tags: readonly string[] }>("Compose");

    const tagger = (t: string) =>
      Effect.gen(function* () {
        const bar = yield* B.Tag;
        return yield* bar.participate((s) => ({ tags: [...s.tags, t] }));
      });

    const result = await Effect.runPromise(
      B.collect({ tags: [] }, tagger("a"), tagger("b"), tagger("c")),
    );

    // Every child sees all tags — order between them is a race, but the
    // set is deterministic.
    for (const r of result) {
      expect(new Set(r.tags)).toEqual(new Set(["a", "b", "c"]));
      expect(r.tags).toHaveLength(3);
    }
  });

  it("child failure before participating propagates and does not hang others", async () => {
    const B = defineBarrier<{ n: number }>("FailEarly");

    const Fail = Effect.fail("boom" as const);
    const Sibling = Effect.gen(function* () {
      const bar = yield* B.Tag;
      return yield* bar.participate();
    });

    const exit = await Effect.runPromiseExit(
      B.collect({ n: 0 }, Fail, Sibling),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("sibling barriers are independent (nesting)", async () => {
    const Outer = defineBarrier<{ seen: string }>("Outer");
    const Inner = defineBarrier<{ seen: string }>("Inner");

    const InnerChild = Effect.gen(function* () {
      const b = yield* Inner.Tag;
      return yield* b.participate((s) => ({ seen: s.seen + "-inner" }));
    });

    const OuterChild = Effect.gen(function* () {
      const b = yield* Outer.Tag;
      // Nested collect — the Inner barrier is completely independent.
      const innerResults = yield* Inner.collect(
        { seen: "I" },
        InnerChild,
        InnerChild,
      );
      const outerShape = yield* b.participate((s) => ({
        seen: s.seen + "-outer",
      }));
      return { inner: innerResults, outer: outerShape };
    });

    const result = await Effect.runPromise(
      Outer.collect({ seen: "O" }, OuterChild, OuterChild),
    );

    expect(result).toHaveLength(2);
    for (const r of result) {
      expect(r.outer.seen).toBe("O-outer-outer");
      expect(r.inner).toHaveLength(2);
      for (const i of r.inner) {
        expect(i.seen).toBe("I-inner-inner");
      }
    }
  });

  describe("end-to-end Field compound", () => {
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

  it("runs children concurrently, not sequentially", async () => {
    // If children ran sequentially, child 1 would park forever waiting
    // for siblings that haven't been started yet. If this test finishes
    // at all, concurrency is working.
    const B = defineBarrier<{ n: number }>("Concurrent");

    const started = await Effect.runPromise(Ref.make(0));

    const child = Effect.gen(function* () {
      yield* Ref.update(started, (n) => n + 1);
      const bar = yield* B.Tag;
      return yield* bar.participate();
    });

    await Effect.runPromise(
      B.collect({ n: 0 }, child, child, child, child, child),
    );

    const count = await Effect.runPromise(Ref.get(started));
    expect(count).toBe(5);
  });
});
