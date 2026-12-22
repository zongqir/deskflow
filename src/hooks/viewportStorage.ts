import type { CanvasLayer, ViewportState } from "../../shared/types.js";
import {
  clamp,
  computeFitViewport,
  isStoredViewportValidForLayer,
  MAX_SCALE,
  MIN_SCALE,
  MOBILE_VIEWPORT_MAX_W,
  resolveNodeFoldState,
  type CardBoxSize,
  type FitViewportInsets,
  type StoredViewportRecord,
  type WorldBounds,
} from "../domain/index.js";

export const DEFAULT_VIEWPORT: ViewportState = { x: 0, y: 0, scale: 1 };
const VIEWPORT_KEY_PREFIX = "deskflow-vp:";

export function viewportStorageKey(boardId: string, path: string[]): string {
  return `${VIEWPORT_KEY_PREFIX}${boardId}:${path.length > 0 ? path.join("/") : "root"}`;
}

export function clearSessionViewports(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(VIEWPORT_KEY_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // ignore storage errors
  }
}

export function loadValidSessionViewport(
  boardId: string,
  path: string[],
  layer: CanvasLayer,
  stageW: number,
  stageH: number,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): ViewportState | null {
  try {
    const raw = sessionStorage.getItem(viewportStorageKey(boardId, path));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredViewportRecord>;
    if (
      typeof parsed.x !== "number" ||
      !Number.isFinite(parsed.x) ||
      typeof parsed.y !== "number" ||
      !Number.isFinite(parsed.y) ||
      typeof parsed.scale !== "number" ||
      !Number.isFinite(parsed.scale)
    ) {
      return null;
    }
    const candidate: StoredViewportRecord = {
      x: parsed.x,
      y: parsed.y,
      scale: clamp(parsed.scale, MIN_SCALE, MAX_SCALE),
      stageW: parsed.stageW,
      stageH: parsed.stageH,
      bounds: parsed.bounds,
    };
    const hiddenNodeIds = resolveNodeFoldState(layer).hiddenNodeIds;
    if (
      !isStoredViewportValidForLayer(
        candidate,
        layer.nodes,
        layer.frames ?? [],
        stageW,
        stageH,
        measuredSizes,
        hiddenNodeIds
      )
    ) {
      return null;
    }
    return { x: candidate.x, y: candidate.y, scale: candidate.scale };
  } catch {
    return null;
  }
}

export function resolveInitialLayerViewport(params: {
  boardId: string;
  path: string[];
  layer: CanvasLayer;
  stageW: number;
  stageH: number;
  hasMasthead: boolean;
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  insets?: Partial<FitViewportInsets>;
}): { viewport: ViewportState; autoFitted: boolean } {
  const { boardId, path, layer, stageW, stageH, hasMasthead, measuredSizes, insets } = params;
  const saved = loadValidSessionViewport(boardId, path, layer, stageW, stageH, measuredSizes);
  if (saved) return { viewport: saved, autoFitted: false };
  const mode = stageW <= MOBILE_VIEWPORT_MAX_W ? "readable" : "fit";
  const hiddenNodeIds = resolveNodeFoldState(layer).hiddenNodeIds;
  return {
    viewport: computeFitViewport(layer.nodes, stageW, stageH, hasMasthead, layer.frames ?? [], mode, {
      measuredSizes,
      insets,
      hiddenNodeIds,
    }),
    autoFitted: true,
  };
}

export function persistLocalViewport(
  boardId: string,
  path: string[],
  vp: ViewportState,
  meta?: { stageW: number; stageH: number; bounds?: WorldBounds | null }
): void {
  try {
    const record: StoredViewportRecord = {
      x: vp.x,
      y: vp.y,
      scale: vp.scale,
      ...(meta ? { stageW: Math.round(meta.stageW), stageH: Math.round(meta.stageH) } : {}),
      ...(meta?.bounds ? { bounds: meta.bounds } : {}),
    };
    sessionStorage.setItem(viewportStorageKey(boardId, path), JSON.stringify(record));
  } catch {
    // ignore quota / privacy errors
  }
}
