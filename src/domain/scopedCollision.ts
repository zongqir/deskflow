export interface SpatialBodyBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface CollidableBody {
  id: string;
  box: SpatialBodyBox;
  /** Optional multi-box footprint (e.g. connected cluster of cards + owned frames) for exact L-shaped clearance */
  boxes?: readonly SpatialBodyBox[];
  translate: (dx: number, dy: number) => void;
}

export interface FrontierSeparationOptions {
  gapX: number;
  gapY: number;
  /** Keep upper non-seed bodies anchored by yielding colliding seed bodies downward first (default true) */
  lockUpper?: boolean;
  /** Prefer pushing right when horizontally expanding (e.g. manual card width resize) */
  preferHorizontalPush?: boolean;
  prevRight?: number;
  /** Allow pushing bodies upward when a seed expanded upward */
  allowUp?: boolean;
  /** Strictly disallow upward displacement (for cluster cascades that only push left/right/down) */
  disableUpPush?: boolean;
  /** Extra body IDs that must remain stationary */
  lockedIds?: ReadonlySet<string>;
  /** Directed edge relationships (`"${fromBodyId}->${toBodyId}"`) that bias horizontal push direction */
  directedPairs?: ReadonlySet<string>;
}

export function makeBox(left: number, top: number, w: number, h: number): SpatialBodyBox {
  return { left, top, right: left + w, bottom: top + h, w, h, cx: left + w / 2, cy: top + h / 2 };
}

export function bodiesOverlap(a: SpatialBodyBox, b: SpatialBodyBox, gapX: number, gapY: number): boolean {
  return (
    a.left < b.right + gapX &&
    a.right + gapX > b.left &&
    a.top < b.bottom + gapY &&
    a.bottom + gapY > b.top
  );
}

function computeBodyClearance(
  src: CollidableBody,
  dst: CollidableBody,
  gapX: number,
  gapY: number
): { overlaps: boolean; needDown: number; needRight: number; needLeft: number; needUp: number } {
  const srcBoxes = src.boxes ?? [src.box];
  const dstBoxes = dst.boxes ?? [dst.box];
  let overlaps = false;
  let needDown = 0;
  let needRight = 0;
  let needLeft = 0;
  let needUp = 0;
  for (const a of srcBoxes) {
    for (const b of dstBoxes) {
      if (!bodiesOverlap(a, b, gapX, gapY)) continue;
      overlaps = true;
      const down = Math.ceil(a.bottom + gapY - b.top);
      if (down > needDown) needDown = down;
      const right = Math.ceil(a.right + gapX - b.left);
      if (right > needRight) needRight = right;
      const left = Math.ceil(b.right + gapX - a.left);
      if (left > needLeft) needLeft = left;
      const up = Math.ceil(b.bottom + gapY - a.top);
      if (up > needUp) needUp = up;
    }
  }
  return { overlaps, needDown, needRight, needLeft, needUp };
}

/**
 * Single generic deterministic frontier collision solver shared across all containment scopes
 * (unframed layer, root StageFrame + loose cards, intra-frame children, and multi-component clusters).
 * Guarantees finite termination via locked seeds + directional monotonicity (no push oscillation).
 */
export function resolveBodyFrontierCollisions(
  bodies: readonly CollidableBody[],
  seedIds: ReadonlySet<string>,
  options: FrontierSeparationOptions
): boolean {
  if (seedIds.size === 0 || bodies.length < 2) return false;
  const {
    gapX,
    gapY,
    lockUpper = true,
    preferHorizontalPush = false,
    prevRight,
    allowUp = false,
    disableUpPush = false,
    lockedIds,
    directedPairs,
  } = options;

  const byId = new Map<string, CollidableBody>();
  for (const b of bodies) byId.set(b.id, b);

  const seeds: CollidableBody[] = [];
  for (const sid of seedIds) {
    const b = byId.get(sid);
    if (b) seeds.push(b);
  }
  if (seeds.length === 0) return false;

  let movedAny = false;
  const locked = new Set<string>(seedIds);
  if (lockedIds) {
    for (const lid of lockedIds) locked.add(lid);
  }

  if (lockUpper) {
    for (const seed of seeds) {
      let pushSeedDown = 0;
      for (const ext of bodies) {
        if (seedIds.has(ext.id)) continue;
        const isVerticallyAbove =
          ext.box.cy < seed.box.cy - 20 &&
          ext.box.left < seed.box.right &&
          ext.box.right > seed.box.left &&
          Math.abs(ext.box.cx - seed.box.cx) <= Math.max(ext.box.w, seed.box.w) * 0.75;
        if (!isVerticallyAbove) continue;
        const clr = computeBodyClearance(ext, seed, gapX, gapY);
        if (clr.overlaps) {
          locked.add(ext.id);
          if (clr.needDown > pushSeedDown) pushSeedDown = clr.needDown;
        }
      }
      if (pushSeedDown > 0) {
        seed.translate(0, pushSeedDown);
        movedAny = true;
      }
    }
  }

  const frontier: CollidableBody[] = [...seeds];
  const inFrontier = new Set<string>(seeds.map((s) => s.id));
  const pushedRight = new Set<string>();
  const pushedLeft = new Set<string>();
  const pushedDown = new Set<string>();
  const pushedUp = new Set<string>();
  let guard = bodies.length * bodies.length + 16;

  while (frontier.length > 0 && guard-- > 0) {
    frontier.sort((a, b) =>
      a.box.top !== b.box.top ? a.box.top - b.box.top : a.box.left - b.box.left
    );
    const src = frontier.shift()!;
    inFrontier.delete(src.id);
    const a = src.box;

    for (const dst of bodies) {
      if (dst.id === src.id || locked.has(dst.id)) continue;
      const b = dst.box;
      const clr = computeBodyClearance(src, dst, gapX, gapY);
      if (!clr.overlaps) continue;
      const { needRight, needLeft, needDown, needUp } = clr;

      const hasOutEdge = Boolean(directedPairs?.has(`${src.id}->${dst.id}`));
      const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const yBandTol = Math.max(a.h, b.h) * 0.55;
      const sameRowBand = yOverlap > -gapY * 0.4 || Math.abs(b.cy - a.cy) <= yBandTol;
      const extendsRight = b.right > a.right + 12 && b.left >= a.left + Math.min(36, a.w * 0.35);
      const extendsLeft = b.left < a.left - 12 && b.right <= a.right - Math.min(36, a.w * 0.35);
      const preferRight =
        !pushedLeft.has(src.id) && ((hasOutEdge && b.cx > a.cx) || (sameRowBand && extendsRight));
      const preferLeft =
        !pushedRight.has(src.id) && ((hasOutEdge && b.cx < a.cx) || (sameRowBand && extendsLeft));

      const forceRight =
        !pushedLeft.has(src.id) &&
        ((preferHorizontalPush &&
          seedIds.has(src.id) &&
          prevRight !== undefined &&
          (b.left >= prevRight - 16 || (sameRowBand && b.cx > a.left + (prevRight - a.left) * 0.5))) ||
          (pushedRight.has(src.id) && sameRowBand && b.left >= a.left - 12));
      const forceLeft =
        !pushedRight.has(src.id) &&
        pushedLeft.has(src.id) &&
        sameRowBand &&
        b.right <= a.right + 12 &&
        b.cx < a.cx;

      const wouldHitLocked = (candDx: number, candDy: number): boolean => {
        const dstBoxes = dst.boxes ?? [b];
        for (const lid of locked) {
          if (lid === src.id || lid === dst.id) continue;
          const lb = byId.get(lid);
          if (!lb) continue;
          const lockedBoxes = lb.boxes ?? [lb.box];
          for (const db of dstBoxes) {
            const shifted = makeBox(db.left + candDx, db.top + candDy, db.w, db.h);
            for (const lBox of lockedBoxes) {
              if (bodiesOverlap(shifted, lBox, gapX, gapY)) return true;
            }
          }
        }
        return false;
      };

      let dx = 0;
      let dy = 0;
      if (forceRight && needRight > 0 && !wouldHitLocked(needRight, 0)) dx = needRight;
      else if (forceLeft && needLeft > 0 && !wouldHitLocked(-needLeft, 0)) dx = -needLeft;
      else if (preferRight && needRight > 0 && needRight <= needDown * 1.6 && !wouldHitLocked(needRight, 0)) dx = needRight;
      else if (preferLeft && needLeft > 0 && needLeft <= needDown * 1.6 && !wouldHitLocked(-needLeft, 0)) dx = -needLeft;
      else if (
        !disableUpPush &&
        !pushedDown.has(src.id) &&
        b.cy < a.cy - 10 &&
        needUp > 0 &&
        (allowUp || pushedUp.has(src.id) || b.bottom <= a.top + a.h * 0.5) &&
        !wouldHitLocked(0, -needUp)
      ) {
        dy = -needUp;
      } else if (needDown > 0) {
        dy = needDown;
      } else {
        continue;
      }

      dst.translate(dx, dy);
      movedAny = true;
      if (dx > 0) pushedRight.add(dst.id);
      if (dx < 0) pushedLeft.add(dst.id);
      if (dy > 0) pushedDown.add(dst.id);
      if (dy < 0) pushedUp.add(dst.id);

      if (!inFrontier.has(dst.id)) {
        frontier.push(dst);
        inFrontier.add(dst.id);
      }
    }
  }

  return movedAny;
}
