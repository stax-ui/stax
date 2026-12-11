/**
 * Hydration renderer that attaches to existing DOM using tree walking.
 */

import { Effect, FiberRef, Stream } from "effect";

import { getSlotHint, Readable, type Renderer, type Slot } from "@stax-ui/core";

import type { HydrateOptions } from "./index.js";

/**
 * One frame of the hydration walker's parent stack. `childIndex` is
 * where the next `createNode` / `createTextNode` / etc. should start
 * scanning in `parent.childNodes`.
 */
interface Frame {
  readonly parent: Node;
  readonly childIndex: number;
}

const topOf = (stack: readonly Frame[]): Frame => stack[stack.length - 1];

const replaceTop = (
  stack: readonly Frame[],
  frame: Frame,
): readonly Frame[] => {
  const next = stack.slice(0, -1) as Frame[];
  next.push(frame);
  return next;
};

const advanceTop = (
  stack: readonly Frame[],
  childIndex: number,
): readonly Frame[] =>
  replaceTop(stack, { parent: topOf(stack).parent, childIndex });

const push = (stack: readonly Frame[], frame: Frame): readonly Frame[] => {
  const next = stack.slice() as Frame[];
  next.push(frame);
  return next;
};

const pop = (stack: readonly Frame[]): readonly Frame[] => stack.slice(0, -1);

/**
 * Context for tracking current hydration state.
 * Used by control flow components to find their containers.
 */
export interface HydrationState {
  readonly root: HTMLElement | SVGElement;
  readonly onMismatch: (message: string, node: Node | null) => void;
}

/**
 * Create a hydration renderer that attaches to existing DOM.
 *
 * Unlike DOMRenderer which creates new elements, HydrationRenderer
 * finds existing elements via tree walking and attaches handlers.
 *
 * The renderer uses a stack-based approach to track the current parent
 * and child index, properly handling nested element structures.
 */
export const createHydrationRenderer = (
  container: HTMLElement | SVGElement,
  options: HydrateOptions = {},
): Renderer<Node> => {
  const onMismatch =
    options.onMismatch ??
    ((message, _node) => {
      if (typeof console !== "undefined") {
        console.warn(`[Stax Hydration] ${message}`);
      }
    });

  // Parent stack lives in a FiberRef so concurrent sibling fibers
  // (forked by `renderConcurrent`) each get their own view. Updates
  // are immutable — every mutation produces a new array so a fiber's
  // writes never bleed into a sibling that inherited the same
  // reference at fork time.
  const parentStackRef = FiberRef.unsafeMake<readonly Frame[]>([
    { parent: container, childIndex: 0 },
  ]);

  // Reactive hydration phase. Browser-only reactive values (Screen.match,
  // etc.) observe this to serve their SSR-safe fallback during the initial
  // walk and switch to the live value once `completeHydration` fires.
  //
  // A tiny hand-rolled pubsub — using SubscriptionRef would need a Scope
  // during renderer construction, and the renderer factory is a plain sync
  // function.
  let hydrating = true;
  const phaseSubscribers = new Set<(v: boolean) => void>();
  const hydrationPhase = Readable.make(
    Effect.sync(() => hydrating),
    () =>
      Stream.async<boolean>((emit) => {
        const cb = (v: boolean) => emit.single(v);
        phaseSubscribers.add(cb);
        return Effect.sync(() => {
          phaseSubscribers.delete(cb);
        });
      }),
  );

  const renderer: Renderer<Node> = {
    environment: "dom-hydration",
    createNode: (type: string, namespace?: string) =>
      Effect.gen(function* () {
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        let node: Node | null = null;
        let childIndex = ctx.childIndex;

        // Find the next element node of the expected type
        while (childIndex < children.length) {
          const child = children[childIndex];
          if (
            child.nodeType === Node.ELEMENT_NODE &&
            (child as Element).tagName.toLowerCase() === type
          ) {
            node = child;
            childIndex++;
            break;
          } else if (child.nodeType === Node.TEXT_NODE) {
            // Skip whitespace text nodes
            if (child.textContent?.trim() === "") {
              childIndex++;
              continue;
            }
          }
          childIndex++;
        }

        if (!node) {
          onMismatch(
            `Expected <${type}> but not found in ${(ctx.parent as Element).tagName || "root"}`,
            ctx.parent,
          );
          // Fallback: create the element (hydration failure recovery)
          return namespace
            ? document.createElementNS(namespace, type)
            : document.createElement(type);
        }

        // Advance the current frame past the found node and push a new
        // frame for its own children.
        yield* FiberRef.set(
          parentStackRef,
          push(advanceTop(stack, childIndex), {
            parent: node,
            childIndex: 0,
          }),
        );

        return node;
      }),

    createComment: (content: string) =>
      Effect.sync(() => document.createComment(content)),

    createFragment: () => Effect.sync(() => document.createDocumentFragment()),

    createTextNode: (text: string) =>
      Effect.gen(function* () {
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        let node: Node | null = null;
        let childIndex = ctx.childIndex;

        // Find the next text node
        while (childIndex < children.length) {
          const child = children[childIndex];
          if (child.nodeType === Node.TEXT_NODE) {
            node = child;
            childIndex++;
            break;
          } else if (
            child.nodeType === Node.ELEMENT_NODE &&
            (child as Element).tagName.toLowerCase() === "span" &&
            (child as Element).hasAttribute("data-stax-text")
          ) {
            // Reactive text is wrapped in a span
            node = child.firstChild ?? document.createTextNode(text);
            childIndex++;
            break;
          }
          childIndex++;
        }

        yield* FiberRef.set(parentStackRef, advanceTop(stack, childIndex));

        if (!node) {
          // Fallback: create the text node
          return document.createTextNode(text);
        }

        // Verify content matches
        if (node.textContent !== text) {
          onMismatch(
            `Text mismatch: expected "${text}", got "${node.textContent}"`,
            node,
          );
          node.textContent = text;
        }

        return node;
      }),

    appendChild: (_parent: Node, _child: Node) =>
      Effect.sync(() => {
        // During hydration, children are already in place — no-op.
        // Stack management is handled by createNode (push) and finalizeNode (pop).
      }),

    removeChild: (parent: Node, child: Node) =>
      Effect.sync(() => {
        if (parent.contains(child)) {
          parent.removeChild(child);
        }
      }),

    replaceChild: (parent: Node, newChild: Node, oldChild: Node) =>
      Effect.sync(() => {
        if (parent.contains(oldChild)) {
          parent.replaceChild(newChild, oldChild);
        }
      }),

    insertBefore: (parent: Node, child: Node, reference: Node | null) =>
      Effect.sync(() => {
        if (!parent.contains(child)) {
          parent.insertBefore(child, reference);
        }
      }),

    setAttribute: (node: Node, key: string, value: unknown) =>
      Effect.sync(() => {
        const el = node as HTMLElement;

        // Class attribute during hydration: merge the developer's classes
        // with whatever is already on the element. SSR may have added
        // classes on top of what the developer requested — most notably
        // `enterFrom` classes for `intro: true` controls (see
        // SSRControlCtx.addSlot). Overwriting the class here strips those
        // extras before the enter animation fiber gets a chance to run
        // its lifecycle, so the transition has no start state to move
        // away from — enterTo sets a value the property already has, no
        // transitionend fires, and every intro animation stalls until
        // the timeout.
        //
        // Merging is safe: SSR and hydration render the same tree so the
        // developer's `value` should be a subset of what's already there.
        // Any developer classes not in the DOM get added; SSR extras stay.
        if (key === "class" && typeof value === "string") {
          const requested = value.split(/\s+/).filter(Boolean);
          for (const cls of requested) el.classList.add(cls);
          return;
        }

        if (value === null || value === undefined) {
          el.removeAttribute(key);
        } else if (typeof value === "boolean") {
          if (value) {
            el.setAttribute(key, "");
          } else {
            el.removeAttribute(key);
          }
        } else {
          el.setAttribute(key, String(value));
        }
      }),

    removeAttribute: (node: Node, key: string) =>
      Effect.sync(() => {
        (node as HTMLElement).removeAttribute(key);
      }),

    setClassName: (node: Node, className: string) =>
      Effect.sync(() => {
        (node as HTMLElement).className = className;
      }),

    setStyleProperty: (node: Node, property: string, value: string) =>
      Effect.sync(() => {
        // Convert camelCase to kebab-case for CSS (setProperty requires kebab-case)
        const cssProperty = property.replace(
          /[A-Z]/g,
          (m) => `-${m.toLowerCase()}`,
        );
        (node as HTMLElement).style.setProperty(cssProperty, value);
      }),

    removeStyleProperty: (node: Node, property: string) =>
      Effect.sync(() => {
        const cssProperty = property.replace(
          /[A-Z]/g,
          (m) => `-${m.toLowerCase()}`,
        );
        (node as HTMLElement).style.removeProperty(cssProperty);
      }),

    toggleClass: (node: Node, className: string, force?: boolean) =>
      Effect.sync(() => {
        (node as HTMLElement).classList.toggle(className, force);
      }),

    setTextContent: (node: Node, text: string) =>
      Effect.sync(() => {
        node.textContent = text;
      }),

    setInnerHTML: (node: Node, html: string) =>
      Effect.sync(() => {
        (node as HTMLElement).innerHTML = html;
      }),

    setInputValue: (node: Node, value: string) =>
      Effect.sync(() => {
        const el = node as HTMLInputElement;
        if (el.value !== value) {
          el.value = value;
        }
      }),

    addEventListener: (
      node: Node,
      event: string,
      handler: (event: unknown) => void,
      options?: AddEventListenerOptions,
    ) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          (node as HTMLElement).addEventListener(event, handler, options);
        }),
        () =>
          Effect.sync(() => {
            (node as HTMLElement).removeEventListener(event, handler, options);
          }),
      ),

    getChildren: (node: Node) => Effect.sync(() => Array.from(node.childNodes)),

    hydrationPhase,

    completeHydration: Effect.sync(() => {
      if (!hydrating) return;
      hydrating = false;
      for (const cb of phaseSubscribers) cb(false);
    }),

    finalizeNode: (node: Node) =>
      Effect.gen(function* () {
        // Pop the context that was pushed by createNode for this element.
        // This must be called after the element's children have been processed,
        // so sibling elements are searched in the correct parent context.
        const stack = yield* FiberRef.get(parentStackRef);
        if (stack.length > 1 && topOf(stack).parent === node) {
          yield* FiberRef.set(parentStackRef, pop(stack));
        }
      }),

    pushHydrationParent: (node: Node) =>
      FiberRef.update(parentStackRef, (stack) =>
        push(stack, { parent: node, childIndex: 0 }),
      ),

    enterPreresolvedNode: (node: Node) =>
      Effect.gen(function* () {
        // Fast path for ID-based container lookup: given a node resolved
        // via the hydration pre-index, do two things atomically:
        //   1. Advance the current parent's cursor past `node` so sibling
        //      lookups resume after it.
        //   2. Push `node` as a new parent frame so subsequent child
        //      lookups walk inside it.
        //
        // Replaces the `createNode(type) + pushHydrationParent(container)`
        // pair that the slow (positional-walk) path uses. The caller
        // already knows which node to use, so there's no sibling scan.
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        // Scan forward from the cursor to locate `node`. In well-formed
        // SSR, `node` is at or just past the current index — but there
        // may be whitespace or comment siblings between the cursor and
        // the target node that we need to step over. If we reach the
        // end without finding `node`, treat it as a mismatch: leave the
        // cursor alone (callers can fall back) but still push the node
        // so children can hydrate against it.
        let next = ctx.childIndex;
        for (let i = ctx.childIndex; i < children.length; i++) {
          if (children[i] === node) {
            next = i + 1;
            break;
          }
        }
        yield* FiberRef.set(
          parentStackRef,
          push(advanceTop(stack, next), { parent: node, childIndex: 0 }),
        );
      }),

    enterSentinelAnchor: (start: Node) =>
      Effect.gen(function* () {
        // Sentinel-anchored control: `start` is the `<!--$stax-N-->`
        // comment, resolved via the hydration pre-index. The slots this
        // control manages are *siblings* of the sentinel (not children),
        // so just advance the current parent's cursor past `start` and
        // leave the stack where it is. Subsequent createNode calls from
        // the control's slot renders scan forward in the same frame and
        // find the slot elements between `start` and the matching end.
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        for (let i = ctx.childIndex; i < children.length; i++) {
          if (children[i] === start) {
            yield* FiberRef.set(parentStackRef, advanceTop(stack, i + 1));
            return;
          }
        }
        // Mismatch — cursor already past where the sentinel should be.
        // The surrounding control's addSlot renders will fall back to
        // mismatch recovery (createNode's createElement path).
      }),

    exitSentinelAnchor: (end: Node) =>
      Effect.gen(function* () {
        // Advance the current parent cursor past the end sentinel so
        // surrounding siblings resume walking from the correct position.
        // Paired with `enterSentinelAnchor(start)` at the start of the
        // control's initial sync.
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        for (let i = ctx.childIndex; i < children.length; i++) {
          if (children[i] === end) {
            yield* FiberRef.set(parentStackRef, advanceTop(stack, i + 1));
            return;
          }
        }
      }),

    createSlot: (): Effect.Effect<Slot<Node>> =>
      Effect.gen(function* () {
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const children = ctx.parent.childNodes;
        let marker: Comment | null = null;
        let childIndex = ctx.childIndex;

        // Find an existing comment marker
        while (childIndex < children.length) {
          const child = children[childIndex];
          if (
            child.nodeType === Node.COMMENT_NODE &&
            (child as Comment).textContent === "stax-slot"
          ) {
            marker = child as Comment;
            childIndex++;
            break;
          }
          childIndex++;
        }

        yield* FiberRef.set(parentStackRef, advanceTop(stack, childIndex));

        // Fallback: create a new marker if not found
        if (!marker) {
          marker = document.createComment("stax-slot");
        }

        let currentContent: Node | null = null;

        return {
          marker,
          setContent: (content: Node) =>
            Effect.sync(() => {
              const parent = marker!.parentNode;
              if (!parent) return;

              if (currentContent) {
                parent.replaceChild(content, currentContent);
              } else {
                parent.insertBefore(content, marker!.nextSibling);
              }
              currentContent = content;
            }),
          clear: () =>
            Effect.sync(() => {
              if (currentContent && currentContent.parentNode) {
                currentContent.parentNode.removeChild(currentContent);
                currentContent = null;
              }
            }),
        };
      }),

    renderConcurrent: <A, E, R>(
      children: ReadonlyArray<Effect.Effect<A, E, R>>,
    ): Effect.Effect<ReadonlyArray<A>, E, R> =>
      Effect.gen(function* () {
        // Pre-reserve one slice per child in the current parent frame.
        // Each forked fiber gets its own parent-stack view starting at
        // its slice, so concurrent `createNode` calls don't race on a
        // shared `childIndex`.
        //
        // A child Effect may carry a slot hint — the number of top-level
        // DOM nodes it emits. Fragments (`$.fragment(A, B, C)` → 3) are
        // the main case; a plain element defaults to 1. The carver
        // advances by each child's hint so the next sibling fiber is
        // anchored past the fragment's full footprint.
        const stack = yield* FiberRef.get(parentStackRef);
        const ctx = topOf(stack);
        const slotCounts = children.map((c) => getSlotHint(c as object));
        const sliceStarts = carveSlices(
          ctx.parent.childNodes,
          ctx.childIndex,
          slotCounts,
        );
        return yield* Effect.forEach(
          children,
          (child, i) =>
            child.pipe(
              Effect.locally(
                parentStackRef,
                advanceTop(stack, sliceStarts[i] ?? ctx.childIndex),
              ),
            ),
          { concurrency: "unbounded" },
        );
      }),
  };

  return renderer;
};

/**
 * Pre-scan `childNodes` starting at `startCursor` to find the starting
 * cursor position for each child slot, given each child's top-level
 * slot count.
 *
 * A single "slot unit" is one element or text node, with whitespace text
 * skipped as leading padding; a sentinel-anchored control
 * (`<!--$stax-N-->…<!--/stax-N-->`) counts as one slot unit and consumes
 * everything from its start sentinel to its matching end sentinel.
 *
 * `slotCounts[i]` is how many slot units child `i` will emit. A plain
 * element is 1; `$.fragment(A, B, C)` is 3; nested fragments contribute
 * their recursive total. The carver advances past `slotCounts[i]` units
 * before placing child `i+1`, so a fragment child's full footprint is
 * skipped before the next sibling's cursor is anchored.
 */
const carveSlices = (
  nodes: NodeListOf<ChildNode>,
  startCursor: number,
  slotCounts: readonly number[],
): number[] => {
  const starts: number[] = [];
  let i = startCursor;
  for (const count of slotCounts) {
    // Skip leading whitespace text to find this child's start.
    while (i < nodes.length && isWhitespaceText(nodes[i])) i++;
    starts.push(i < nodes.length ? i : nodes.length);
    for (let c = 0; c < count && i < nodes.length; c++) {
      // Skip whitespace between this child's own slot units too.
      while (i < nodes.length && isWhitespaceText(nodes[i])) i++;
      if (i >= nodes.length) break;
      i = advancePastOneSlot(nodes, i);
    }
  }
  return starts;
};

const isWhitespaceText = (node: Node): boolean =>
  node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() === "";

const advancePastOneSlot = (
  nodes: NodeListOf<ChildNode>,
  i: number,
): number => {
  const node = nodes[i];
  if (
    node.nodeType === Node.COMMENT_NODE &&
    (node.textContent ?? "").startsWith("$stax-")
  ) {
    const endMarker = "/" + (node.textContent ?? "").slice(1);
    for (let j = i + 1; j < nodes.length; j++) {
      const other = nodes[j];
      if (
        other.nodeType === Node.COMMENT_NODE &&
        other.textContent === endMarker
      ) {
        return j + 1;
      }
    }
    // No matching end sentinel found — treat the start sentinel as
    // consuming only itself; callers will hit a mismatch on their
    // slot renders.
    return i + 1;
  }
  return i + 1;
};

/**
 * Type alias for the hydration renderer.
 */
export type HydrationRenderer = Renderer<Node>;
