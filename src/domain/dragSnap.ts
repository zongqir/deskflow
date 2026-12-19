import type { NodeRect } from "./cardBox.js";

export interface SnapGuidesState {
  vertical: number[];
  horizontal: number[];
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuidesState | null;
}

/**
 * 6-axis smart snapping (Left/Center/Right & Top/Middle/Bottom) plus equal-gap distribution snapping.
 * Pure world-space geometry operating on Top-Left NodeRects.
 */
export function computeBoxSnapGuides(
  moving: NodeRect,
  others: ReadonlyArray<NodeRect>,
  threshold = 6
): SnapResult {
  if (others.length === 0) {
    return { dx: 0, dy: 0, guides: null };
  }

  let bestDx = threshold + 1;
  let bestXGuide: number | null = null;
  let bestDy = threshold + 1;
  let bestYGuide: number | null = null;

  const tryX = (delta: number, guide: number) => {
    const abs = Math.abs(delta);
    if (abs <= threshold && abs < Math.abs(bestDx)) {
      bestDx = delta;
      bestXGuide = guide;
    }
  };

  const tryY = (delta: number, guide: number) => {
    const abs = Math.abs(delta);
    if (abs <= threshold && abs < Math.abs(bestDy)) {
      bestDy = delta;
      bestYGuide = guide;
    }
  };

  for (const o of others) {
    // Vertical guide lines (aligning X edges & centers)
    tryX(o.left - moving.left, o.left);
    tryX(o.right - moving.right, o.right);
    tryX(o.cx - moving.cx, o.cx);
    tryX(o.right - moving.left, o.right);
    tryX(o.left - moving.right, o.left);

    // Horizontal guide lines (aligning Y edges & centers)
    tryY(o.top - moving.top, o.top);
    tryY(o.bottom - moving.bottom, o.bottom);
    tryY(o.cy - moving.cy, o.cy);
    tryY(o.bottom - moving.top, o.bottom);
    tryY(o.top - moving.bottom, o.top);
  }

  // Equal-spacing snap along X for horizontally overlapping row bands
  if (bestXGuide === null && others.length >= 2) {
    const rowPeers = others
      .filter((o) => o.top < moving.bottom + 12 && o.bottom > moving.top - 12)
      .sort((a, b) => a.left - b.left);
    if (rowPeers.length >= 2) {
      for (let i = 0; i < rowPeers.length - 1; i++) {
        const gap = rowPeers[i + 1].left - rowPeers[i].right;
        if (gap < 8 || gap > 260) continue;
        // Snap immediately right of last peer or left of first peer with identical gap
        const rightTarget = rowPeers[i + 1].right + gap;
        tryX(rightTarget - moving.left, rightTarget);
        const leftTarget = rowPeers[i].left - gap - moving.w;
        tryX(leftTarget - moving.left, leftTarget);
      }
    }
  }

  // Equal-spacing snap along Y for vertically overlapping column bands
  if (bestYGuide === null && others.length >= 2) {
    const colPeers = others
      .filter((o) => o.left < moving.right + 12 && o.right > moving.left - 12)
      .sort((a, b) => a.top - b.top);
    if (colPeers.length >= 2) {
      for (let i = 0; i < colPeers.length - 1; i++) {
        const gap = colPeers[i + 1].top - colPeers[i].bottom;
        if (gap < 8 || gap > 220) continue;
        const bottomTarget = colPeers[i + 1].bottom + gap;
        tryY(bottomTarget - moving.top, bottomTarget);
        const topTarget = colPeers[i].top - gap - moving.h;
        tryY(topTarget - moving.top, topTarget);
      }
    }
  }

  const dx = bestXGuide !== null ? Math.round(bestDx) : 0;
  const dy = bestYGuide !== null ? Math.round(bestDy) : 0;
  const vertical = bestXGuide !== null ? [bestXGuide] : [];
  const horizontal = bestYGuide !== null ? [bestYGuide] : [];

  return {
    dx,
    dy,
    guides: vertical.length > 0 || horizontal.length > 0 ? { vertical, horizontal } : null,
  };
}
