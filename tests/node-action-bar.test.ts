import { describe, expect, it } from "vitest";
import type { CardNode, ViewportState } from "../shared/types.js";
import {
  computeSingleBarAnchor,
  computeSingleBarState,
  DEFAULT_SINGLE_BAR_SIZE,
  resolveSingleBarLayout,
} from "../src/canvas/canvasGeometry.js";

function makeCard(id: string, x: number, y: number): CardNode {
  return {
    id,
    x,
    y,
    title: "测试卡片",
    html: "<p>测试卡片</p>",
    weight: 0,
    flow: "none",
    done: false,
  };
}

describe("Single-card screen-space NodeActionBar geometry", () => {
  const stage = { w: 1440, h: 900 };
  const barSize = { w: 214, h: 36 };

  it("places bar cleanly above centered card with integer screen coordinates", () => {
    const anchor = { cx: 720, left: 640, right: 800, top: 400, bottom: 452 };
    const lay = resolveSingleBarLayout(anchor, barSize, stage);
    expect(lay.visible).toBe(true);
    expect(lay.placement).toBe("top");
    expect(lay.x).toBe(720);
    expect(lay.y).toBe(400 - 12 - 36);
    expect(Number.isInteger(lay.x)).toBe(true);
    expect(Number.isInteger(lay.y)).toBe(true);
  });

  it("flips bar below card near TopBar and symmetrically flips back when panned down", () => {
    const nearTop = { cx: 720, left: 640, right: 800, top: 72, bottom: 124 };
    const flipped = resolveSingleBarLayout(nearTop, barSize, stage);
    expect(flipped.visible).toBe(true);
    expect(flipped.placement).toBe("bottom");
    expect(flipped.y).toBe(124 + 12);

    const pannedBack = { cx: 720, left: 640, right: 800, top: 220, bottom: 272 };
    const restored = resolveSingleBarLayout(pannedBack, barSize, stage);
    expect(restored.visible).toBe(true);
    expect(restored.placement).toBe("top");
    expect(restored.y).toBe(220 - 12 - 36);
  });

  it("clamps bar horizontally within viewport edges on far-left and far-right cards", () => {
    const farLeft = { cx: 24, left: -20, right: 68, top: 320, bottom: 372 };
    const layLeft = resolveSingleBarLayout(farLeft, barSize, stage);
    expect(layLeft.visible).toBe(true);
    expect(layLeft.x).toBeGreaterThanOrEqual(barSize.w / 2 + 12);

    const farRight = { cx: 1420, left: 1370, right: 1470, top: 320, bottom: 372 };
    const layRight = resolveSingleBarLayout(farRight, barSize, stage);
    expect(layRight.visible).toBe(true);
    expect(layRight.x).toBeLessThanOrEqual(stage.w - barSize.w / 2 - 12);
  });

  it("keeps bar above OpticalDock when card sits at bottom edge", () => {
    const nearBottom = { cx: 720, left: 640, right: 800, top: 840, bottom: 892 };
    const lay = resolveSingleBarLayout(nearBottom, barSize, stage);
    expect(lay.visible).toBe(true);
    expect(lay.placement).toBe("top");
    expect(lay.y + barSize.h).toBeLessThanOrEqual(stage.h - 72);
  });

  it("hides bar when selected card is panned completely off-screen", () => {
    const offTop = { cx: 720, left: 640, right: 800, top: -90, bottom: -10 };
    expect(resolveSingleBarLayout(offTop, barSize, stage).visible).toBe(false);

    const offRight = { cx: 1600, left: 1500, right: 1700, top: 300, bottom: 350 };
    expect(resolveSingleBarLayout(offRight, barSize, stage).visible).toBe(false);
  });

  it("keeps screen gap scale-invariant across 0.45x and 2.0x zoom", () => {
    const node = makeCard("n1", -80, -25);
    const halfSizes = new Map([["n1", { hw: 80, hh: 25 }]]);
    const vpOut: ViewportState = { x: 0, y: 0, scale: 0.45 };
    const vpIn: ViewportState = { x: 0, y: 0, scale: 2.0 };

    const aOut = computeSingleBarAnchor({
      node,
      viewport: vpOut,
      stageSize: stage,
      worldNodeHalfSizes: halfSizes,
    });
    const aIn = computeSingleBarAnchor({
      node,
      viewport: vpIn,
      stageSize: stage,
      worldNodeHalfSizes: halfSizes,
    });

    const layOut = resolveSingleBarLayout(aOut, DEFAULT_SINGLE_BAR_SIZE, stage);
    const layIn = resolveSingleBarLayout(aIn, DEFAULT_SINGLE_BAR_SIZE, stage);

    // Exact 12px screen gap regardless of canvas scale
    expect(Math.round(aOut.top - (layOut.y + DEFAULT_SINGLE_BAR_SIZE.h))).toBe(12);
    expect(Math.round(aIn.top - (layIn.y + DEFAULT_SINGLE_BAR_SIZE.h))).toBe(12);
  });

  it("suppresses bar when editing, dragging, mobile, or null node", () => {
    const node = makeCard("n1", 0, 0);
    const halfSizes = new Map([["n1", { hw: 80, hh: 25 }]]);
    const vp: ViewportState = { x: 0, y: 0, scale: 1 };

    expect(
      computeSingleBarState({
        node,
        suppressed: true,
        viewport: vp,
        stageSize: stage,
        worldNodeHalfSizes: halfSizes,
        barSize,
      })
    ).toBeNull();
    expect(
      computeSingleBarState({
        node: null,
        suppressed: false,
        viewport: vp,
        stageSize: stage,
        worldNodeHalfSizes: halfSizes,
        barSize,
      })
    ).toBeNull();
    expect(
      computeSingleBarState({
        node,
        suppressed: false,
        viewport: vp,
        stageSize: stage,
        worldNodeHalfSizes: halfSizes,
        barSize,
      })?.layout.visible
    ).toBe(true);
  });
});
