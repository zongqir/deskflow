import type { PortSide } from "../../shared/types.js";
import { clamp, type Point, type Rect } from "./coordinates.js";

export const SIDE_NORMALS: Record<PortSide, Point> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

export function pointInRect(p: Point, r: Rect): boolean {
  return p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom;
}

/** Axis-aligned segment vs open rectangle intersection */
function orthoSegHitsRect(a: Point, b: Point, r: Rect): boolean {
  const eps = 0.5;
  if (Math.abs(a.x - b.x) < eps) {
    const x = a.x;
    if (x <= r.left + eps || x >= r.right - eps) return false;
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return maxY > r.top + eps && minY < r.bottom - eps;
  }
  if (Math.abs(a.y - b.y) < eps) {
    const y = a.y;
    if (y <= r.top + eps || y >= r.bottom - eps) return false;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    return maxX > r.left + eps && minX < r.right - eps;
  }
  return false;
}

export function simplifyOrthoPoints(pts: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of pts) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.8) {
      dedup.push(p);
    }
  }
  const clean: Point[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const p = dedup[i];
    if (clean.length >= 1 && i < dedup.length - 1) {
      const a = clean[clean.length - 1];
      const c = dedup[i + 1];
      const sameX = Math.abs(a.x - p.x) < 0.8 && Math.abs(p.x - c.x) < 0.8;
      const sameY = Math.abs(a.y - p.y) < 0.8 && Math.abs(p.y - c.y) < 0.8;
      if (sameX || sameY) continue;
    }
    clean.push(p);
  }
  return clean;
}

function polylineLength(pts: Point[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return total;
}

function polylineMidpoint(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  const half = polylineLength(pts) / 2;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (acc + seg >= half && seg > 0.001) {
      const t = (half - acc) / seg;
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
      };
    }
    acc += seg;
  }
  return pts[Math.floor(pts.length / 2)];
}

export function buildRoundedPolylinePath(
  rawPts: Point[],
  maxRadius: number
): { path: string; mid: Point } {
  const pts = simplifyOrthoPoints(rawPts);
  if (pts.length < 2) {
    const p = pts[0] ?? { x: 0, y: 0 };
    return { path: `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`, mid: p };
  }
  if (pts.length === 2) {
    return {
      path: `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`,
      mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
    };
  }

  const cmds: string[] = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(maxRadius, d1 * 0.45, d2 * 0.45);
    if (r < 0.8) {
      cmds.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
      continue;
    }
    const pIn = {
      x: curr.x - ((curr.x - prev.x) / d1) * r,
      y: curr.y - ((curr.y - prev.y) / d1) * r,
    };
    const pOut = {
      x: curr.x + ((next.x - curr.x) / d2) * r,
      y: curr.y + ((next.y - curr.y) / d2) * r,
    };
    cmds.push(`L ${pIn.x.toFixed(1)} ${pIn.y.toFixed(1)}`);
    cmds.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}, ${pOut.x.toFixed(1)} ${pOut.y.toFixed(1)}`);
  }
  const last = pts[pts.length - 1];
  cmds.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);

  return { path: cmds.join(" "), mid: polylineMidpoint(pts) };
}

/** Build the shortest collision-free orthogonal route honoring explicit exit/entry port normals */
export function computeObstacleFreeOrthoWaypoints(
  s: Point,
  t: Point,
  fromSide: PortSide,
  toSide: PortSide,
  boxA: Rect,
  boxB: Rect
): Point[] {
  const fn = SIDE_NORMALS[fromSide];
  const tn = SIDE_NORMALS[toSide];

  let sStub = 22;
  let tStub = 22;
  const rawS1 = { x: s.x + fn.x * sStub, y: s.y + fn.y * sStub };
  if (pointInRect(rawS1, boxB)) {
    const gapDist =
      fromSide === "top"
        ? s.y - boxB.bottom
        : fromSide === "bottom"
          ? boxB.top - s.y
          : fromSide === "left"
            ? s.x - boxB.right
            : boxB.left - s.x;
    sStub = gapDist > 0 ? Math.max(4, Math.min(22, gapDist * 0.5)) : 8;
  }
  const rawT1 = { x: t.x + tn.x * tStub, y: t.y + tn.y * tStub };
  if (pointInRect(rawT1, boxA)) {
    const gapDist =
      toSide === "top"
        ? t.y - boxA.bottom
        : toSide === "bottom"
          ? boxA.top - t.y
          : toSide === "left"
            ? t.x - boxA.right
            : boxA.left - t.x;
    tStub = gapDist > 0 ? Math.max(4, Math.min(22, gapDist * 0.5)) : 8;
  }

  const s1: Point = { x: s.x + fn.x * sStub, y: s.y + fn.y * sStub };
  const t1: Point = { x: t.x + tn.x * tStub, y: t.y + tn.y * tStub };

  const outerLeft = Math.min(boxA.left, boxB.left, s1.x, t1.x) - 18;
  const outerRight = Math.max(boxA.right, boxB.right, s1.x, t1.x) + 18;
  const outerTop = Math.min(boxA.top, boxB.top, s1.y, t1.y) - 18;
  const outerBottom = Math.max(boxA.bottom, boxB.bottom, s1.y, t1.y) + 18;

  const midX = (s1.x + t1.x) / 2;
  const midY = (s1.y + t1.y) / 2;

  const candidates: Point[][] = [
    [s, s1, { x: t1.x, y: s1.y }, t1, t],
    [s, s1, { x: s1.x, y: t1.y }, t1, t],
    [s, s1, { x: midX, y: s1.y }, { x: midX, y: t1.y }, t1, t],
    [s, s1, { x: s1.x, y: midY }, { x: t1.x, y: midY }, t1, t],
    [s, s1, { x: outerRight, y: s1.y }, { x: outerRight, y: t1.y }, t1, t],
    [s, s1, { x: outerLeft, y: s1.y }, { x: outerLeft, y: t1.y }, t1, t],
    [s, s1, { x: s1.x, y: outerTop }, { x: t1.x, y: outerTop }, t1, t],
    [s, s1, { x: s1.x, y: outerBottom }, { x: t1.x, y: outerBottom }, t1, t],
    [s, s1, { x: outerRight, y: s1.y }, { x: outerRight, y: outerTop }, { x: t1.x, y: outerTop }, t1, t],
    [s, s1, { x: outerLeft, y: s1.y }, { x: outerLeft, y: outerTop }, { x: t1.x, y: outerTop }, t1, t],
    [s, s1, { x: outerRight, y: s1.y }, { x: outerRight, y: outerBottom }, { x: t1.x, y: outerBottom }, t1, t],
    [s, s1, { x: outerLeft, y: s1.y }, { x: outerLeft, y: outerBottom }, { x: t1.x, y: outerBottom }, t1, t],
  ];

  const isClean = (pts: Point[]): boolean => {
    const clean = simplifyOrthoPoints(pts);
    for (let i = 1; i < clean.length; i++) {
      if (i > 1 && orthoSegHitsRect(clean[i - 1], clean[i], boxA)) return false;
      if (i < clean.length - 1 && orthoSegHitsRect(clean[i - 1], clean[i], boxB)) return false;
    }
    for (let i = 1; i < pts.length - 1; i++) {
      if (i > 1 && orthoSegHitsRect(pts[i], pts[i + 1], boxA)) return false;
      if (i < pts.length - 2 && orthoSegHitsRect(pts[i], pts[i + 1], boxB)) return false;
    }
    return true;
  };

  let bestPts: Point[] | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    if (!isClean(cand)) continue;
    const simp = simplifyOrthoPoints(cand);
    const score = polylineLength(simp) + simp.length * 10;
    if (score < bestScore) {
      bestScore = score;
      bestPts = simp;
    }
  }

  return bestPts ?? simplifyOrthoPoints(candidates[4]);
}

export function closestPointOnPolyline(pts: Point[], target: Point): Point {
  if (pts.length === 0) return target;
  if (pts.length === 1) return pts[0];
  let best = pts[0];
  let bestDistSq = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-6 ? clamp(((target.x - a.x) * vx + (target.y - a.y) * vy) / lenSq, 0, 1) : 0;
    const px = a.x + vx * t;
    const py = a.y + vy * t;
    const dSq = (px - target.x) ** 2 + (py - target.y) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = { x: px, y: py };
    }
  }
  return best;
}
