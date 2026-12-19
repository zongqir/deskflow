import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import {
  extendSelectionWithStack,
  pickInitialLinkTarget,
  stepLinkTarget,
} from "../src/domain/kbNavigation.js";

function mkNode(id: string, x: number, y: number): CardNode {
  return {
    id,
    html: `<p>${id}</p>`,
    title: id,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
  };
}

describe("keyboard multi-select stack & linking candidate navigation", () => {
  const layer: CanvasLayer = {
    nodes: [mkNode("a", 0, 0), mkNode("b", 220, 0), mkNode("c", 440, 0)],
    edges: [
      { id: "e1", from: "a", to: "b" },
      { id: "e2", from: "b", to: "c" },
    ],
  };

  it("extends selection forward with Shift+Right and shrinks symmetrically with Shift+Left", () => {
    const step1 = extendSelectionWithStack(layer, new Set(["a"]), ["a"], "right");
    expect(step1).not.toBeNull();
    expect(Array.from(step1!.nextSelectedIds)).toEqual(["a", "b"]);
    expect(step1!.nextStack).toEqual(["a", "b"]);

    const step2 = extendSelectionWithStack(layer, step1!.nextSelectedIds, step1!.nextStack, "right");
    expect(step2).not.toBeNull();
    expect(Array.from(step2!.nextSelectedIds)).toEqual(["a", "b", "c"]);

    const shrink = extendSelectionWithStack(layer, step2!.nextSelectedIds, step2!.nextStack, "left");
    expect(shrink).not.toBeNull();
    expect(Array.from(shrink!.nextSelectedIds)).toEqual(["a", "b"]);
    expect(shrink!.nextStack).toEqual(["a", "b"]);
  });

  it("picks initial link target and steps across cards without ever landing on sourceId", () => {
    const init = pickInitialLinkTarget(layer, "a");
    expect(init?.targetId).toBe("b");

    const next = stepLinkTarget(layer, "a", "b", "right");
    expect(next?.targetId).toBe("c");

    // Stepping back left from b skips source a cleanly
    const back = stepLinkTarget(layer, "a", "b", "left");
    expect(back?.targetId !== "a").toBe(true);
  });
});
