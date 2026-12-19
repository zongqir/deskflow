import { describe, expect, it } from "vitest";
import type { CardNode, StageFrame } from "../shared/types.js";
import {
  computeBackdropContentBounds,
  computeBackdropOctaves,
  computeGridBreathGain,
  computeGridEdgeFalloff,
  computeOffscreenEdgeGlow,
  computeSpotlightAperture,
  DESKTOP_GRID_BASE_PX,
  MOBILE_GRID_BASE_PX,
} from "../src/domain/index.js";

function makeNode(id: string, x: number, y: number, frameId?: string): CardNode {
  return {
    id,
    title: id,
    html: `<p>${id}</p>`,
    x,
    y,
    weight: 0,
    done: false,
    frameId,
  };
}

describe("backdropModel domain invariants", () => {
  it("keeps multi-octave dot-grid steps strictly proportional to world scale across [0.35, 2.4] with zero clamp slip", () => {
    for (const scale of [0.35, 0.45, 0.56, 0.62, 1, 1.5, 2.4]) {
      const desktop = computeBackdropOctaves(scale, false);
      expect(desktop).toHaveLength(3);
      const [sub, base, major] = desktop;
      expect(base.step).toBeCloseTo(DESKTOP_GRID_BASE_PX * scale, 6);
      expect(major.step).toBeCloseTo(DESKTOP_GRID_BASE_PX * 4 * scale, 6);
      expect(sub.step).toBeCloseTo(DESKTOP_GRID_BASE_PX * 0.5 * scale, 6);
      // At every zoom level, at least the major octave remains visibly anchored
      expect(major.alpha).toBeGreaterThan(0.35);

      const mobile = computeBackdropOctaves(scale, true);
      expect(mobile[1].step).toBeCloseTo(MOBILE_GRID_BASE_PX * scale, 6);
      expect(mobile[0].alpha).toBe(0);
    }

    // Macro overview (<0.56) attenuates fine grid dots while macro major grid stays calm
    const macro = computeBackdropOctaves(0.45, false);
    const detail = computeBackdropOctaves(1.0, false);
    expect(macro[1].alpha).toBeLessThan(detail[1].alpha);
    expect(macro[2].alpha).toBeGreaterThan(0.5);

    // High zoom smoothly brings in sub-octave detail on desktop
    const zoomed = computeBackdropOctaves(2.2, false);
    expect(zoomed[0].alpha).toBeGreaterThan(0.2);
  });

  it("keeps kinetic breathing within a calm non-flicker band and honors reducedMotion", () => {
    expect(computeGridBreathGain("editing", 1, false)).toBeLessThan(0.45);
    expect(computeGridBreathGain("dragging", 0, false)).toBe(1);
    expect(computeGridBreathGain("normal", 0, false)).toBeCloseTo(0.54, 4);
    expect(computeGridBreathGain("normal", 1, false)).toBeCloseTo(1.0, 4);
    expect(computeGridBreathGain("normal", 0, true)).toBe(computeGridBreathGain("normal", 1, true));
  });

  it("applies smooth radial edge falloff without vanishing completely", () => {
    expect(computeGridEdgeFalloff(720, 450, 1440, 900)).toBe(1);
    const mid = computeGridEdgeFalloff(1200, 450, 1440, 900);
    const corner = computeGridEdgeFalloff(1440, 900, 1440, 900);
    expect(mid).toBeLessThanOrEqual(1);
    expect(corner).toBeLessThan(mid);
    expect(corner).toBeGreaterThanOrEqual(0.28);
  });

  it("computes content bounds with centroid (or origin when empty)", () => {
    const empty = computeBackdropContentBounds([], []);
    expect(empty.hasContent).toBe(false);
    expect(empty.cx).toBe(0);
    expect(empty.cy).toBe(0);

    const frame: StageFrame = { id: "f1", title: "Phase", x: -300, y: -200, w: 600, h: 400, tint: "sky" };
    const nodes = [makeNode("a", 0, 0, "f1"), makeNode("b", 200, 100)];
    const bounds = computeBackdropContentBounds(nodes, [frame]);
    expect(bounds.hasContent).toBe(true);
    expect(bounds.minX).toBeLessThan(0);
    expect(bounds.maxX).toBeGreaterThan(200);
  });

  it("activates directional offscreen edge glow strictly when all content leaves the viewport", () => {
    const bounds = computeBackdropContentBounds([makeNode("a", -60, -25), makeNode("b", 80, 40)], []);

    // Centered -> onscreen, glow hidden
    const onscreen = computeOffscreenEdgeGlow(bounds, { x: 0, y: 0, scale: 1 }, 1440, 900);
    expect(onscreen.visible).toBe(false);
    expect(onscreen.intensity).toBe(0);

    // Panned far left (viewport.x = -2400 -> content sits off left edge)
    const offLeft = computeOffscreenEdgeGlow(bounds, { x: -2400, y: 0, scale: 1 }, 1440, 900);
    expect(offLeft.visible).toBe(true);
    expect(offLeft.x).toBe(0);
    expect(offLeft.intensity).toBeGreaterThan(0.5);

    // Panned far down-right (content sits off bottom-right corner)
    const offBR = computeOffscreenEdgeGlow(bounds, { x: 2400, y: 1800, scale: 1 }, 1440, 900);
    expect(offBR.visible).toBe(true);
    expect(offBR.x).toBe(1440);
    expect(offBR.y).toBe(900);
    expect(offBR.intensity).toBeGreaterThan(0.5);
  });

  it("locks spotlight aperture center onto anchor card across pans/zooms and clamps cleanly at stage edges", () => {
    const inactive = computeSpotlightAperture(null, { x: 0, y: 0, scale: 1 }, 1440, 900);
    expect(inactive.active).toBe(false);

    const target = {
      anchorCx: 320,
      anchorCy: -120,
      anchorW: 220,
      anchorH: 88,
      chainBounds: { minX: -200, maxX: 430, minY: -180, maxY: 60 },
    };

    // Anchor onscreen at (720 + 320 - 140, 450 - 120 + 60) = (900, 390)
    const atRest = computeSpotlightAperture(target, { x: -140, y: 60, scale: 1 }, 1440, 900);
    expect(atRest.active).toBe(true);
    expect(atRest.x).toBeCloseTo(900, 1);
    expect(atRest.y).toBeCloseTo(390, 1);
    expect(atRest.rx).toBeGreaterThanOrEqual(1440 * 0.64);
    expect(atRest.rx).toBeLessThanOrEqual(1440 * 0.84);
    expect(atRest.ry).toBeGreaterThanOrEqual(900 * 0.6);
    expect(atRest.ry).toBeLessThanOrEqual(900 * 0.78);

    // Manual pan shifts aperture 1:1 with anchor screen coordinates
    const panned = computeSpotlightAperture(target, { x: -40, y: 110, scale: 1 }, 1440, 900);
    expect(panned.x - atRest.x).toBeCloseTo(100, 1);
    expect(panned.y - atRest.y).toBeCloseTo(50, 1);

    // Zooming scales chain reach radii cleanly
    const zoomedOut = computeSpotlightAperture(target, { x: 0, y: 0, scale: 0.6 }, 1440, 900);
    const zoomedIn = computeSpotlightAperture(target, { x: 0, y: 0, scale: 1.5 }, 1440, 900);
    expect(zoomedIn.rx).toBeGreaterThanOrEqual(zoomedOut.rx);

    // Far offscreen anchor clamps smoothly to nearest stage edge instead of vanishing
    const offscreen = computeSpotlightAperture(target, { x: -3000, y: 2400, scale: 1 }, 1440, 900);
    expect(offscreen.active).toBe(true);
    expect(offscreen.x).toBe(0);
    expect(offscreen.y).toBe(900);
  });
});
