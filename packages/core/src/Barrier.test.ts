import { Effect, Exit, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { defineBarrier, LateParticipation } from "./Barrier.js";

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
      yield* bar.participate();
      const s = yield* bar.released;
      return { tag: "label", saw: s } as const;
    });
    const Control = Effect.gen(function* () {
      const bar = yield* Field.Tag;
      yield* bar.participate();
      const s = yield* bar.released;
      return { tag: "control", saw: s } as const;
    });
    const Description = Effect.gen(function* () {
      const bar = yield* Field.Tag;
      yield* bar.participate((prev) => ({ ...prev, hasDescription: true }));
      const s = yield* bar.released;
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
        yield* bar.released;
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
      yield* bar.participate((p) => ({ hits: p.hits + 1 }));
      const s = yield* bar.released;
      return s.hits;
    });
    const NonParticipator = Effect.succeed("done" as const);

    // One real participant, two silent ones. Should NOT hang.
    const result = await Effect.runPromise(
      B.collect({ hits: 0 }, NonParticipator, Participator, NonParticipator),
    );

    expect(result).toEqual(["done", 1, "done"]);
  });

  it("a fiber that only reads released (no participate) still works", async () => {
    const B = defineBarrier<{ n: number }>("ReadOnly");

    const result = await Effect.runPromise(
      B.collect(
        { n: 42 },
        Effect.gen(function* () {
          const bar = yield* B.Tag;
          return yield* bar.released;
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

  it("participate is additive — multiple calls from one fiber all apply", async () => {
    const B = defineBarrier<{ n: number }>("Additive");

    const Repeat = Effect.gen(function* () {
      const bar = yield* B.Tag;
      yield* bar.participate((s) => ({ n: s.n + 1 }));
      yield* bar.participate((s) => ({ n: s.n + 100 }));
      const s = yield* bar.released;
      return s.n;
    });
    const Other = Effect.gen(function* () {
      const bar = yield* B.Tag;
      yield* bar.participate((s) => ({ n: s.n + 10 }));
      const s = yield* bar.released;
      return s.n;
    });

    const [r1, r2] = await Effect.runPromise(
      B.collect({ n: 0 }, Repeat, Other),
    );

    // Final n = 0 + 1 + 100 + 10 = 111. Both fibers see the same shape.
    expect(r1).toBe(111);
    expect(r2).toBe(111);
  });

  it("multiple patches compose through the reducer", async () => {
    const B = defineBarrier<{ tags: readonly string[] }>("Compose");

    const tagger = (t: string) =>
      Effect.gen(function* () {
        const bar = yield* B.Tag;
        yield* bar.participate((s) => ({ tags: [...s.tags, t] }));
        return yield* bar.released;
      });

    const result = await Effect.runPromise(
      B.collect({ tags: [] }, tagger("a"), tagger("b"), tagger("c")),
    );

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
      yield* bar.participate();
      return yield* bar.released;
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
      yield* b.participate((s) => ({ seen: s.seen + "-inner" }));
      return yield* b.released;
    });

    const OuterChild = Effect.gen(function* () {
      const b = yield* Outer.Tag;
      // Nested collect — the Inner barrier is completely independent.
      const innerResults = yield* Inner.collect(
        { seen: "I" },
        InnerChild,
        InnerChild,
      );
      yield* b.participate((s) => ({ seen: s.seen + "-outer" }));
      const outerShape = yield* b.released;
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

  it("runs children concurrently, not sequentially", async () => {
    const B = defineBarrier<{ n: number }>("Concurrent");

    const started = await Effect.runPromise(Ref.make(0));

    const child = Effect.gen(function* () {
      yield* Ref.update(started, (n) => n + 1);
      const bar = yield* B.Tag;
      yield* bar.participate();
      return yield* bar.released;
    });

    await Effect.runPromise(
      B.collect({ n: 0 }, child, child, child, child, child),
    );

    const count = await Effect.runPromise(Ref.get(started));
    expect(count).toBe(5);
  });

  it("a descendant below a direct child can participate", async () => {
    // Nested participants are the whole point of the split-participate
    // API. Here a shared participate call from a deep fiber reaches the
    // same shared shape as the direct child's own call.
    const B = defineBarrier<{ parts: readonly string[] }>("Nested");

    const deepRegister = (label: string) =>
      Effect.gen(function* () {
        const bar = yield* B.Tag;
        yield* bar.participate((s) => ({ parts: [...s.parts, label] }));
      });

    const DirectChild = Effect.gen(function* () {
      const bar = yield* B.Tag;
      yield* bar.participate((s) => ({ parts: [...s.parts, "self"] }));
      // Register two deeper facts before parking.
      yield* deepRegister("deep-a");
      yield* deepRegister("deep-b");
      return yield* bar.released;
    });

    const result = await Effect.runPromise(
      B.collect({ parts: [] }, DirectChild),
    );

    expect(new Set(result[0].parts)).toEqual(
      new Set(["self", "deep-a", "deep-b"]),
    );
  });

  it("participate after release fails with LateParticipation", async () => {
    // The structural footgun ask 2 was complaining about: a second
    // participant whose turn doesn't come until after release should
    // fail loudly instead of silently dropping its update.
    const B = defineBarrier<{ n: number }>("Late");

    const EarlyRelease = Effect.gen(function* () {
      const bar = yield* B.Tag;
      yield* bar.participate((s) => ({ n: s.n + 1 }));
      return yield* bar.released;
    });

    const LatecomerParent = Effect.gen(function* () {
      // Simulate a sequential container by awaiting the first fiber
      // first, so our participate call happens *after* release.
      const bar = yield* B.Tag;
      yield* bar.released;
      yield* bar.participate((s) => ({ n: s.n + 100 }));
      return 0;
    });

    const exit = await Effect.runPromiseExit(
      B.collect({ n: 0 }, EarlyRelease, LatecomerParent),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const err = exit.cause.toJSON() as { failure?: unknown };
      // Flattened cause carries the LateParticipation instance.
      expect(JSON.stringify(err)).toContain("LateParticipation");
    }
  });

  it("LateParticipation carries the barrier name", () => {
    const err = new LateParticipation({ barrierName: "MyField" });
    expect(err._tag).toBe("LateParticipation");
    expect(err.barrierName).toBe("MyField");
  });
});
