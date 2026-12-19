import type { CanvasLayer, EdgeItem, EdgeRouting, PortSide } from "../../shared/types.js";
import { estimateCardBox, type NodeRect } from "./cardBox.js";
import { clamp, type Point, type Rect } from "./coordinates.js";
import {
  buildRoundedPolylinePath,
  closestPointOnPolyline,
  computeObstacleFreeOrthoWaypoints,
  pointInRect,
  SIDE_NORMALS,
  simplifyOrthoPoints,
} from "./orthoRouter.js";

/** Pick which of the 4 card sides a cursor/point is closest to (aspect-ratio invariant quadrants) */
export function pickNearestPortSide(pt: Point, box: Rect): PortSide {
  const cx = (box.left + box.right) / 2;
  const cy = (box.top + box.bottom) / 2;
  const hw = Math.max(1, (box.right - box.left) / 2);
  const hh = Math.max(1, (box.bottom - box.top) / 2);
  const nx = (pt.x - cx) / hw;
  const ny = (pt.y - cy) / hh;
  if (Math.abs(nx) >= Math.abs(ny)) {
    return nx >= 0 ? "right" : "left";
  }
  return ny >= 0 ? "bottom" : "top";
}

/**
 * Resolve the effective source exit port while dragging a link from a card's left/right handle:
 * - Always respects the user's explicit left/right choice across horizontally separated cards
 *   (never flips `left` <-> `right` behind the user's back).
 * - Auto-promotes a horizontal handle to `bottom` / `top` ONLY when the two cards are vertically
 *   stacked (one card's horizontal center falls inside the other's horizontal span) and the cursor
 *   snaps to the target's facing vertical port (`top` below / `bottom` above), or when dragging
 *   into the blank-canvas vertical corridor directly above/below the card body.
 */
export function resolveDragSourcePortSide(
  srcBox: Rect,
  targetPt: Point,
  initialSide: PortSide,
  targetSide?: PortSide | null,
  targetBox?: Rect | null
): PortSide {
  if (initialSide === "top" || initialSide === "bottom") {
    return initialSide;
  }

  const srcCx = (srcBox.left + srcBox.right) / 2;
  const srcCy = (srcBox.top + srcBox.bottom) / 2;
  const srcHw = Math.max(1, (srcBox.right - srcBox.left) / 2);
  const srcHh = Math.max(1, (srcBox.bottom - srcBox.top) / 2);

  if (targetBox && targetSide) {
    const tgtCx = (targetBox.left + targetBox.right) / 2;
    const horizontallyAligned =
      (tgtCx >= srcBox.left && tgtCx <= srcBox.right) ||
      (srcCx >= targetBox.left && srcCx <= targetBox.right);

    if (horizontallyAligned) {
      if (targetSide === "top" && targetBox.top >= srcBox.bottom + 4) {
        return "bottom";
      }
      if (targetSide === "bottom" && srcBox.top >= targetBox.bottom + 4) {
        return "top";
      }
    }
    return initialSide;
  }

  // Blank-canvas drag preview: switch to vertical exit only directly above/below the card body
  const dx = targetPt.x - srcCx;
  const dy = targetPt.y - srcCy;
  const vertClear = Math.abs(dy) - srcHh;
  if (vertClear >= 16 && Math.abs(dx) <= srcHw && Math.abs(dy) > Math.abs(dx) * 1.15) {
    return dy >= 0 ? "bottom" : "top";
  }
  return initialSide;
}

function portAnchor(center: Point, hw: number, hh: number, side: PortSide, gap: number): Point {
  const n = SIDE_NORMALS[side];
  return {
    x: center.x + n.x * (hw + gap),
    y: center.y + n.y * (hh + gap),
  };
}

function cubicBezierPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

/** Resolve default source/target port sides from relative endpoint geometry (shared by curve & spread). */
export function resolveAutoEdgePorts(
  dx: number,
  dy: number,
  sourceHalfW: number,
  sourceHalfH: number,
  targetHalfW: number,
  targetHalfH: number,
  fromSide?: PortSide,
  toSide?: PortSide,
  scale = 1
): { horizontalFlow: boolean; from: PortSide; to: PortSide } {
  const horizGap = Math.abs(dx) - (sourceHalfW + targetHalfW);
  const vertGap = Math.abs(dy) - (sourceHalfH + targetHalfH);
  const horizontalFlow =
    horizGap >= 24 * scale || (horizGap >= 8 * scale && Math.abs(dx) >= Math.abs(dy) * 0.35)
      ? true
      : vertGap >= 8 * scale && Math.abs(dy) > Math.abs(dx) * 1.15
        ? false
        : Math.abs(dx) >= Math.abs(dy) * 0.7;
  return {
    horizontalFlow,
    from: fromSide ?? (horizontalFlow ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "bottom" : "top"),
    to: toSide ?? (horizontalFlow ? (dx >= 0 ? "left" : "right") : dy >= 0 ? "top" : "bottom"),
  };
}

/**
 * Compute edge path from source card border to target card border.
 */
export function computeCurvedEdge(
  from: Point,
  to: Point,
  sourceHalfW: number,
  sourceHalfH: number,
  targetHalfW: number,
  targetHalfH: number,
  routing: EdgeRouting = "curve",
  fromSide?: PortSide,
  toSide?: PortSide,
  bendScreen?: Point | null,
  autoSpreadVec?: Point | null,
  scale = 1
): { path: string; mid: Point; baseMid: Point } | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < Math.max(4, 12 * scale)) return null;

  const { horizontalFlow, from: resolvedFrom, to: resolvedTo } = resolveAutoEdgePorts(
    dx, dy, sourceHalfW, sourceHalfH, targetHalfW, targetHalfH, fromSide, toSide, scale
  );

  const srcGap = clamp(3 * scale, 1.5, 3);
  const tgtGap = clamp(8 * scale, 4.5, 8);
  let s = portAnchor(from, sourceHalfW, sourceHalfH, resolvedFrom, srcGap);
  let t = portAnchor(to, targetHalfW, targetHalfH, resolvedTo, tgtGap);

  if (!fromSide && !toSide) {
    const minSpan = Math.max(2, 6 * scale);
    if (horizontalFlow) {
      const dir = dx >= 0 ? 1 : -1;
      if ((t.x - s.x) * dir < minSpan) {
        const srcSc = Math.min((sourceHalfW + srcGap) / Math.max(1, Math.abs(dx)), 0.44);
        const tgtSc = Math.min((targetHalfW + tgtGap) / Math.max(1, Math.abs(dx)), 0.44);
        s = { x: from.x + dx * srcSc, y: from.y + dy * srcSc };
        t = { x: to.x - dx * tgtSc, y: to.y - dy * tgtSc };
      }
    } else {
      const dir = dy >= 0 ? 1 : -1;
      if ((t.y - s.y) * dir < minSpan) {
        const srcSc = Math.min((sourceHalfH + srcGap) / Math.max(1, Math.abs(dy)), 0.44);
        const tgtSc = Math.min((targetHalfH + tgtGap) / Math.max(1, Math.abs(dy)), 0.44);
        s = { x: from.x + dx * srcSc, y: from.y + dy * srcSc };
        t = { x: to.x - dx * tgtSc, y: to.y - dy * tgtSc };
      }
    }
  }

  const baseMid: Point = { x: (s.x + t.x) / 2, y: (s.y + t.y) / 2 };
  const activeOffset: Point | null =
    bendScreen && Math.hypot(bendScreen.x, bendScreen.y) > 0.5
      ? bendScreen
      : autoSpreadVec && Math.hypot(autoSpreadVec.x, autoSpreadVec.y) > 0.5
        ? autoSpreadVec
        : null;

  if (activeOffset) {
    const handlePt: Point = {
      x: baseMid.x + activeOffset.x,
      y: baseMid.y + activeOffset.y,
    };

    if (routing === "ortho") {
      const fn = SIDE_NORMALS[resolvedFrom];
      const tn = SIDE_NORMALS[resolvedTo];
      const stub = Math.max(6, 18 * scale);
      const offThresh = Math.max(10, 30 * scale);
      const s1: Point = { x: s.x + fn.x * stub, y: s.y + fn.y * stub };
      const t1: Point = { x: t.x + tn.x * stub, y: t.y + tn.y * stub };
      const bothHoriz = fn.x !== 0 && tn.x !== 0;
      const bothVert = fn.y !== 0 && tn.y !== 0;
      let pts: Point[];

      if (bothHoriz) {
        const yOff = Math.abs(handlePt.y - (s1.y + t1.y) / 2);
        if (yOff > Math.max(offThresh, Math.abs(s1.y - t1.y) * 0.6)) {
          pts = [s, s1, { x: s1.x, y: handlePt.y }, { x: t1.x, y: handlePt.y }, t1, t];
        } else {
          pts = [s, s1, { x: handlePt.x, y: s1.y }, { x: handlePt.x, y: t1.y }, t1, t];
        }
      } else if (bothVert) {
        const xOff = Math.abs(handlePt.x - (s1.x + t1.x) / 2);
        if (xOff > Math.max(offThresh, Math.abs(s1.x - t1.x) * 0.6)) {
          pts = [s, s1, { x: handlePt.x, y: s1.y }, { x: handlePt.x, y: t1.y }, t1, t];
        } else {
          pts = [s, s1, { x: s1.x, y: handlePt.y }, { x: t1.x, y: handlePt.y }, t1, t];
        }
      } else if (fn.x !== 0) {
        pts = [s, s1, { x: handlePt.x, y: s1.y }, handlePt, { x: t1.x, y: handlePt.y }, t1, t];
      } else {
        pts = [s, s1, { x: s1.x, y: handlePt.y }, handlePt, { x: handlePt.x, y: t1.y }, t1, t];
      }

      const built = buildRoundedPolylinePath(pts, Math.max(3, 9 * scale));
      const snappedMid = closestPointOnPolyline(simplifyOrthoPoints(pts), handlePt);
      return { path: built.path, mid: snappedMid, baseMid };
    }

    const ctrlX = 2 * handlePt.x - baseMid.x;
    const ctrlY = 2 * handlePt.y - baseMid.y;
    return {
      path: `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)}, ${t.x.toFixed(1)} ${t.y.toFixed(1)}`,
      mid: handlePt,
      baseMid,
    };
  }

  if (fromSide || toSide) {
    const fn = SIDE_NORMALS[resolvedFrom];
    const tn = SIDE_NORMALS[resolvedTo];
    const segDx = t.x - s.x;
    const segDy = t.y - s.y;

    const alignedHorizontal =
      Math.abs(segDy) < 4 &&
      ((resolvedFrom === "right" && resolvedTo === "left" && segDx > 6) ||
        (resolvedFrom === "left" && resolvedTo === "right" && segDx < -6));
    const alignedVertical =
      Math.abs(segDx) < 4 &&
      ((resolvedFrom === "bottom" && resolvedTo === "top" && segDy > 6) ||
        (resolvedFrom === "top" && resolvedTo === "bottom" && segDy < -6));

    if (alignedHorizontal || alignedVertical) {
      return {
        path: `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} L ${t.x.toFixed(1)} ${t.y.toFixed(1)}`,
        mid: baseMid,
        baseMid,
      };
    }

    const boxA: Rect = {
      left: from.x - sourceHalfW - 4,
      right: from.x + sourceHalfW + 4,
      top: from.y - sourceHalfH - 4,
      bottom: from.y + sourceHalfH + 4,
    };
    const boxB: Rect = {
      left: to.x - targetHalfW - 4,
      right: to.x + targetHalfW + 4,
      top: to.y - targetHalfH - 4,
      bottom: to.y + targetHalfH + 4,
    };

    if (routing === "ortho") {
      const pts = computeObstacleFreeOrthoWaypoints(s, t, resolvedFrom, resolvedTo, boxA, boxB);
      const built = buildRoundedPolylinePath(pts, 9);
      return { ...built, baseMid };
    }

    const span = Math.hypot(segDx, segDy);
    const handle = clamp(span * 0.45, 34, 140);
    const c1: Point = { x: s.x + fn.x * handle, y: s.y + fn.y * handle };
    const c2: Point = { x: t.x + tn.x * handle, y: t.y + tn.y * handle };

    const facingAwayOrLoop =
      segDx * fn.x + segDy * fn.y < 8 || -segDx * tn.x + -segDy * tn.y < 8;

    let collides = facingAwayOrLoop;
    if (!collides) {
      for (let i = 1; i <= 9; i++) {
        const pt = cubicBezierPoint(s, c1, c2, t, i / 10);
        if (pointInRect(pt, boxA) || pointInRect(pt, boxB)) {
          collides = true;
          break;
        }
      }
    }

    if (!collides) {
      const mid = cubicBezierPoint(s, c1, c2, t, 0.5);
      return {
        path: `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${t.x.toFixed(1)} ${t.y.toFixed(1)}`,
        mid,
        baseMid,
      };
    }

    const pts = computeObstacleFreeOrthoWaypoints(s, t, resolvedFrom, resolvedTo, boxA, boxB);
    const built = buildRoundedPolylinePath(pts, 26);
    return { ...built, baseMid };
  }

  const sx = s.x;
  const sy = s.y;
  const tx = t.x;
  const ty = t.y;
  const segDx = tx - sx;
  const segDy = ty - sy;
  if (Math.hypot(segDx, segDy) < 4) return null;

  if (Math.abs(segDy) < 4 || Math.abs(segDx) < 4) {
    return {
      path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      mid: baseMid,
      baseMid,
    };
  }

  if (routing === "ortho") {
    const r = Math.min(8, Math.abs(segDx) / 4, Math.abs(segDy) / 4);
    const signX = segDx >= 0 ? 1 : -1;
    const signY = segDy >= 0 ? 1 : -1;

    if (horizontalFlow) {
      const mx = (sx + tx) / 2;
      const p = [
        `M ${sx.toFixed(1)} ${sy.toFixed(1)}`,
        `L ${(mx - signX * r).toFixed(1)} ${sy.toFixed(1)}`,
        `Q ${mx.toFixed(1)} ${sy.toFixed(1)}, ${mx.toFixed(1)} ${(sy + signY * r).toFixed(1)}`,
        `L ${mx.toFixed(1)} ${(ty - signY * r).toFixed(1)}`,
        `Q ${mx.toFixed(1)} ${ty.toFixed(1)}, ${(mx + signX * r).toFixed(1)} ${ty.toFixed(1)}`,
        `L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      ].join(" ");
      return { path: p, mid: baseMid, baseMid };
    }

    const my = (sy + ty) / 2;
    const p = [
      `M ${sx.toFixed(1)} ${sy.toFixed(1)}`,
      `L ${sx.toFixed(1)} ${(my - signY * r).toFixed(1)}`,
      `Q ${sx.toFixed(1)} ${my.toFixed(1)}, ${(sx + signX * r).toFixed(1)} ${my.toFixed(1)}`,
      `L ${(tx - signX * r).toFixed(1)} ${my.toFixed(1)}`,
      `Q ${tx.toFixed(1)} ${my.toFixed(1)}, ${tx.toFixed(1)} ${(my + signY * r).toFixed(1)}`,
      `L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
    ].join(" ");
    return { path: p, mid: baseMid, baseMid };
  }

  if (horizontalFlow) {
    const c1x = sx + segDx * 0.5;
    const c2x = tx - segDx * 0.5;
    return {
      path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${sy.toFixed(1)}, ${c2x.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      mid: baseMid,
      baseMid,
    };
  }

  const c1y = sy + segDy * 0.5;
  const c2y = ty - segDy * 0.5;
  return {
    path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${c1y.toFixed(1)}, ${tx.toFixed(1)} ${c2y.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
    mid: baseMid,
    baseMid,
  };
}

/**
 * Compute world-space symmetric perpendicular spread vectors for edges sharing a corridor.
 */
export function computeParallelSpreadMap(
  layer: CanvasLayer,
  edgesOverride?: EdgeItem[],
  resolvedRects?: ReadonlyMap<string, NodeRect>
): Map<string, Point> {
  const result = new Map<string, Point>();
  const activeEdges = edgesOverride ?? layer.edges;
  if (activeEdges.length < 2) return result;

  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const corridors = new Map<string, EdgeItem[]>();
  const centerOf = (id: string): Point | null => {
    const r = resolvedRects?.get(id);
    if (r) return { x: r.cx, y: r.cy };
    const n = nodeMap.get(id);
    if (!n) return null;
    const s = estimateCardBox(n);
    return { x: n.x + s.w / 2, y: n.y + s.h / 2 };
  };

  const boxOf = (id: string): { cx: number; cy: number; hw: number; hh: number } | null => {
    const r = resolvedRects?.get(id);
    if (r) return { cx: r.cx, cy: r.cy, hw: r.w / 2, hh: r.h / 2 };
    const n = nodeMap.get(id);
    if (!n) return null;
    const s = estimateCardBox(n);
    return { cx: n.x + s.w / 2, cy: n.y + s.h / 2, hw: s.w / 2, hh: s.h / 2 };
  };

  for (const edge of activeEdges) {
    if (edge.bend) continue;
    const ba = boxOf(edge.from);
    const bb = boxOf(edge.to);
    if (!ba || !bb) continue;
    const { from: rFrom, to: rTo } = resolveAutoEdgePorts(
      bb.cx - ba.cx, bb.cy - ba.cy, ba.hw, ba.hh, bb.hw, bb.hh, edge.fromSide, edge.toSide, 1
    );
    const ep1 = `${edge.from}:${rFrom}`;
    const ep2 = `${edge.to}:${rTo}`;
    const key = ep1 < ep2 ? `${ep1}|${ep2}` : `${ep2}|${ep1}`;
    const group = corridors.get(key);
    if (group) group.push(edge);
    else corridors.set(key, [edge]);
  }

  for (const group of corridors.values()) {
    if (group.length < 2) continue;
    const first = group[0];
    const [id1, id2] = first.from < first.to ? [first.from, first.to] : [first.to, first.from];
    const c1 = centerOf(id1);
    const c2 = centerOf(id2);
    if (!c1 || !c2) continue;
    const dx = c2.x - c1.x;
    const dy = c2.y - c1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const step = 32;
    group.forEach((edge, idx) => {
      const dist = (idx - (group.length - 1) / 2) * step;
      if (Math.abs(dist) > 0.5) {
        result.set(edge.id, { x: nx * dist, y: ny * dist });
      }
    });
  }

  return result;
}
