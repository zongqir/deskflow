import { describe, expect, it } from "vitest";
import {
  computeCurvedEdge,
  pickNearestPortSide,
  resolveDragSourcePortSide,
} from "../src/domain/edgeRouting.js";

describe("smart 4-way link port snapping and vertical source routing", () => {
  it("picks the nearest side across all 4 quadrants invariant to card aspect ratio", () => {
    const wideBox = { left: 100, top: 200, right: 380, bottom: 248 }; // 280x48 wide card
    expect(pickNearestPortSide({ x: 240, y: 196 }, wideBox)).toBe("top");
    expect(pickNearestPortSide({ x: 240, y: 254 }, wideBox)).toBe("bottom");
    expect(pickNearestPortSide({ x: 96, y: 224 }, wideBox)).toBe("left");
    expect(pickNearestPortSide({ x: 384, y: 224 }, wideBox)).toBe("right");

    const narrowBox = { left: 100, top: 200, right: 158, bottom: 246 }; // 58x46 short card
    expect(pickNearestPortSide({ x: 129, y: 198 }, narrowBox)).toBe("top");
    expect(pickNearestPortSide({ x: 129, y: 248 }, narrowBox)).toBe("bottom");
    expect(pickNearestPortSide({ x: 98, y: 223 }, narrowBox)).toBe("left");
    expect(pickNearestPortSide({ x: 160, y: 223 }, narrowBox)).toBe("right");
  });

  it("switches source port symmetrically to bottom/top only for vertically aligned facing ports", () => {
    const src = { left: 100, top: 100, right: 240, bottom: 148 };
    const below = { left: 104, top: 220, right: 244, bottom: 268 };
    const above = { left: 104, top: -20, right: 244, bottom: 28 };

    // Dragging from right or left port to the facing top of a card below exits cleanly from bottom
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 244 }, "right", "top", below)
    ).toBe("bottom");
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 244 }, "left", "top", below)
    ).toBe("bottom");

    // Symmetric: dragging to the facing bottom of a card above exits cleanly from top
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 4 }, "right", "bottom", above)
    ).toBe("top");
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 4 }, "left", "bottom", above)
    ).toBe("top");

    // Non-facing vertical ports on stacked cards keep the explicitly grabbed horizontal side
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 244 }, "left", "bottom", below)
    ).toBe("left");
    expect(
      resolveDragSourcePortSide(src, { x: 174, y: 4 }, "right", "top", above)
    ).toBe("right");
  });

  it("never flips explicit left/right choice across horizontally separated cards in all 4 quadrants", () => {
    // Real-world repro (Weekly War Room): lower-left card ("前置数据校验") left port -> upper-right ("核心方案") bottom port
    const lowerLeft = { left: -50, top: -323, right: 84, bottom: -275 };
    const upperRight = { left: 176, top: -398, right: 266, bottom: -350 };
    expect(
      resolveDragSourcePortSide(lowerLeft, { x: 221, y: -374 }, "left", "bottom", upperRight)
    ).toBe("left");
    expect(
      resolveDragSourcePortSide(lowerLeft, { x: 221, y: -374 }, "right", "bottom", upperRight)
    ).toBe("right");

    // Symmetric across all 4 diagonals and target sides (never hijacks left <-> right or steals into top/bottom)
    const upperLeft = { left: 100, top: 100, right: 220, bottom: 148 };
    const farRightBelow = { left: 420, top: 220, right: 540, bottom: 268 };
    const steepRightAbove = { left: 280, top: -180, right: 400, bottom: -132 };
    const sameRowRight = { left: 420, top: 100, right: 540, bottom: 148 };

    expect(
      resolveDragSourcePortSide(upperLeft, { x: 480, y: 244 }, "right", "top", farRightBelow)
    ).toBe("right");
    expect(
      resolveDragSourcePortSide(upperLeft, { x: 480, y: 244 }, "left", "top", farRightBelow)
    ).toBe("left");
    expect(
      resolveDragSourcePortSide(farRightBelow, { x: 160, y: 124 }, "right", "bottom", upperLeft)
    ).toBe("right");
    expect(
      resolveDragSourcePortSide(upperLeft, { x: 340, y: -156 }, "left", "bottom", steepRightAbove)
    ).toBe("left");
    expect(
      resolveDragSourcePortSide(upperLeft, { x: 340, y: -156 }, "right", "bottom", steepRightAbove)
    ).toBe("right");
    expect(
      resolveDragSourcePortSide(upperLeft, { x: 480, y: 124 }, "left", "left", sameRowRight)
    ).toBe("left");
    expect(
      resolveDragSourcePortSide(sameRowRight, { x: 160, y: 124 }, "right", "right", upperLeft)
    ).toBe("right");
  });

  it("handles wide-card horizontal alignment boundaries without 300px port jumps", () => {
    const wide = { left: 0, top: 100, right: 640, bottom: 148 };
    const directlyUnderRightHalf = { left: 545, top: 220, right: 645, bottom: 268 };
    const mostlyOutsideRightEdge = { left: 635, top: 220, right: 735, bottom: 268 };

    // Target center (595) lies inside wide card [0..640] -> vertical bottom -> top avoids backtracking
    expect(
      resolveDragSourcePortSide(wide, { x: 595, y: 244 }, "right", "top", directlyUnderRightHalf)
    ).toBe("bottom");
    // Target center (685) lies outside wide card [0..640] -> keep right -> top short L-arc
    expect(
      resolveDragSourcePortSide(wide, { x: 685, y: 244 }, "right", "top", mostlyOutsideRightEdge)
    ).toBe("right");
  });

  it("keeps side loop when deliberately snapping a stacked card on its left/right port", () => {
    const src = { left: 100, top: 100, right: 240, bottom: 148 };
    const below = { left: 100, top: 220, right: 240, bottom: 268 };
    expect(
      resolveDragSourcePortSide(src, { x: 170, y: 244 }, "right", "right", below)
    ).toBe("right");
    expect(
      resolveDragSourcePortSide(src, { x: 170, y: 244 }, "left", "left", below)
    ).toBe("left");
  });

  it("switches blank-canvas preview port to vertical only directly above/below the card body", () => {
    const src = { left: 100, top: 100, right: 240, bottom: 148 };
    expect(resolveDragSourcePortSide(src, { x: 170, y: 260 }, "right")).toBe("bottom");
    expect(resolveDragSourcePortSide(src, { x: 170, y: -20 }, "left")).toBe("top");
    // Dragging vertically along the outer left/right port margin preserves the grabbed side
    expect(resolveDragSourcePortSide(src, { x: 88, y: -20 }, "left")).toBe("left");
    expect(resolveDragSourcePortSide(src, { x: 252, y: 260 }, "right")).toBe("right");
    // Normal side spawn stays on initialSide
    expect(resolveDragSourcePortSide(src, { x: 360, y: 120 }, "right")).toBe("right");
    expect(resolveDragSourcePortSide(src, { x: -40, y: 120 }, "left")).toBe("left");
  });

  it("routes lower-left left-port to upper-right bottom-port from the true left edge without cutting cards", () => {
    const geom = computeCurvedEdge(
      { x: 17, y: -299 },
      { x: 221, y: -374 },
      67,
      24,
      45,
      24,
      "curve",
      "left",
      "bottom"
    );
    expect(geom).not.toBeNull();
    const startMatch = geom!.path.match(/^M\s+(-?[\d.]+)\s+(-?[\d.]+)/);
    const endMatch = geom!.path.match(/(-?[\d.]+)\s+(-?[\d.]+)$/);
    expect(startMatch).not.toBeNull();
    expect(endMatch).not.toBeNull();
    // Starts outside the LEFT border of source (-50 - 3 = -53), NOT the right border (+87)
    expect(Number(startMatch![1])).toBeCloseTo(-53, 1);
    expect(Number(startMatch![2])).toBeCloseTo(-299, 1);
    // Ends outside the BOTTOM border of target (-350 + 8 = -342)
    expect(Number(endMatch![1])).toBeCloseTo(221, 1);
    expect(Number(endMatch![2])).toBeCloseTo(-342, 1);
  });
});
