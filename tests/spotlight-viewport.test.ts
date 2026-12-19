import { describe, expect, it } from "vitest";
import type { CardNode } from "../shared/types.js";
import {
  computeSpotlightViewport,
  DESKTOP_SPOTLIGHT_MIN_SCALE,
  DESKTOP_SPOTLIGHT_OVERFLOW_SCALE,
  MOBILE_READABLE_MIN_SCALE,
  worldToScreen,
} from "../src/domain/index.js";

function makeCard(id: string, x: number, y: number, w = 220): CardNode {
  return {
    id,
    title: id,
    html: `<p>${id}</p>`,
    x,
    y,
    w,
    weight: 0,
    done: false,
  };
}

describe("computeSpotlightViewport invariants", () => {
  it("centers the full causal chain inside unobstructed desktop safe insets including an open right panel", () => {
    const a = makeCard("a", 0, 0, 220);
    const b = makeCard("b", 300, 0, 220);
    const c = makeCard("c", 600, 0, 220);
    const measured = new Map([
      ["a", { w: 220, h: 80 }],
      ["b", { w: 220, h: 80 }],
      ["c", { w: 220, h: 80 }],
    ]);
    // Open ExecutionPanel (~370px + 24px gap = 394px right inset) + spotlight pill top inset
    const insets = { top: 116, bottom: 96, left: 56, right: 394 };
    const vp = computeSpotlightViewport([a, b, c], c, 1440, 900, false, {
      measuredSizes: measured,
      insets,
    });

    expect(vp.scale).toBe(1);
    const leftEdge = worldToScreen(0, 0, vp, 1440, 900).x;
    const rightEdge = worldToScreen(820, 0, vp, 1440, 900).x;
    const topEdge = worldToScreen(0, 0, vp, 1440, 900).y;
    const bottomEdge = worldToScreen(0, 80, vp, 1440, 900).y;

    const expectedSafeCx = (insets.left + (1440 - insets.right)) / 2;
    const expectedSafeCy = (insets.top + (900 - insets.bottom)) / 2;
    expect(Math.abs((leftEdge + rightEdge) / 2 - expectedSafeCx)).toBeLessThanOrEqual(2);
    expect(Math.abs((topEdge + bottomEdge) / 2 - expectedSafeCy)).toBeLessThanOrEqual(2);
    expect(leftEdge).toBeGreaterThanOrEqual(insets.left - 1);
    expect(rightEdge).toBeLessThanOrEqual(1440 - insets.right + 1);
  });

  it("centers the clicked anchor card (symmetrically for first, middle, or last node) on sprawling desktop chains instead of shrinking into macro LOD", () => {
    const chain = Array.from({ length: 9 }, (_, i) => makeCard(`n${i}`, i * 320, 0, 240));
    const measured = new Map(chain.map((n) => [n.id, { w: 240, h: 90 }]));
    const insets = { top: 116, bottom: 96, left: 56, right: 56 };
    const expectedSafeCx = 720;
    const expectedSafeCy = (insets.top + (900 - insets.bottom)) / 2;

    for (const anchor of [chain[0], chain[4], chain[8]]) {
      const vp = computeSpotlightViewport(chain, anchor, 1440, 900, false, {
        measuredSizes: measured,
        insets,
      });
      // Must NOT shrink below desktop readability floor into macro LOD
      expect(vp.scale).toBeGreaterThanOrEqual(DESKTOP_SPOTLIGHT_MIN_SCALE);
      expect(vp.scale).toBeCloseTo(DESKTOP_SPOTLIGHT_OVERFLOW_SCALE, 3);

      const anchorCenter = worldToScreen(anchor.x + 120, anchor.y + 45, vp, 1440, 900);
      expect(Math.abs(anchorCenter.x - expectedSafeCx)).toBeLessThanOrEqual(2);
      expect(Math.abs(anchorCenter.y - expectedSafeCy)).toBeLessThanOrEqual(2);
    }
  });

  it("centers the clicked downstream anchor card on mobile instead of snapping to chain top-left", () => {
    const a = makeCard("a", 0, 0, 220);
    const b = makeCard("b", 300, 120, 220);
    const c = makeCard("c", 600, 240, 220);
    const measured = new Map([
      ["a", { w: 220, h: 84 }],
      ["b", { w: 220, h: 84 }],
      ["c", { w: 220, h: 84 }],
    ]);
    const insets = { top: 108, bottom: 86, left: 16, right: 16 };
    const vp = computeSpotlightViewport([a, b, c], c, 390, 844, false, {
      measuredSizes: measured,
      insets,
    });

    expect(vp.scale).toBeCloseTo(MOBILE_READABLE_MIN_SCALE, 3);
    const cCenter = worldToScreen(c.x + 110, c.y + 42, vp, 390, 844);
    const cLeft = worldToScreen(c.x, c.y, vp, 390, 844).x;
    const cRight = worldToScreen(c.x + 220, c.y, vp, 390, 844).x;
    const expectedSafeCx = 195;
    const expectedSafeCy = (insets.top + (844 - insets.bottom)) / 2;

    expect(Math.abs(cCenter.x - expectedSafeCx)).toBeLessThanOrEqual(2);
    expect(Math.abs(cCenter.y - expectedSafeCy)).toBeLessThanOrEqual(2);
    expect(cLeft).toBeGreaterThanOrEqual(insets.left);
    expect(cRight).toBeLessThanOrEqual(390 - insets.right);
  });

  it("clamps overflowing-axis scale when an abnormally wide anchor card exceeds mobile width", () => {
    const wide = makeCard("wide", 0, 0, 620);
    const other = makeCard("other", 760, 0, 220);
    const measured = new Map([
      ["wide", { w: 620, h: 90 }],
      ["other", { w: 220, h: 90 }],
    ]);
    const insets = { top: 108, bottom: 86, left: 16, right: 16 };
    const vp = computeSpotlightViewport([wide, other], wide, 390, 844, false, {
      measuredSizes: measured,
      insets,
    });
    const availW = 390 - 32;
    expect(vp.scale).toBeLessThanOrEqual(availW / 620 + 0.002);
    const wideLeft = worldToScreen(0, 0, vp, 390, 844).x;
    const wideRight = worldToScreen(620, 0, vp, 390, 844).x;
    expect(wideLeft).toBeGreaterThanOrEqual(insets.left - 2);
    expect(wideRight).toBeLessThanOrEqual(390 - insets.right + 2);
  });

  it("avoids needless vertical clipping when a chain overflows horizontally but fits vertically", () => {
    const chain = [
      makeCard("top", 0, -240, 240),
      makeCard("mid", 400, 0, 240),
      makeCard("bot", 800, 220, 240),
      makeCard("far", 1400, 220, 240),
      makeCard("end", 2000, 220, 240),
    ];
    const measured = new Map(chain.map((n) => [n.id, { w: 240, h: 80 }]));
    const insets = { top: 116, bottom: 96, left: 56, right: 56 };
    const vp = computeSpotlightViewport(chain, chain[4], 1440, 900, false, {
      measuredSizes: measured,
      insets,
    });

    // Horizontal axis overflows -> anchor centered on X
    const endCenter = worldToScreen(chain[4].x + 120, chain[4].y + 40, vp, 1440, 900);
    expect(Math.abs(endCenter.x - 720)).toBeLessThanOrEqual(2);
    // Vertical span (540 * 0.9 = 486 <= 688 availH) must remain fully inside vertical safe area
    const topScreen = worldToScreen(0, -240, vp, 1440, 900).y;
    const botScreen = worldToScreen(0, 300, vp, 1440, 900).y;
    expect(topScreen).toBeGreaterThanOrEqual(insets.top - 2);
    expect(botScreen).toBeLessThanOrEqual(900 - insets.bottom + 2);
  });
});
