import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { shouldShowCardCreatedAtFooter } from "../../shared/cardMeta.js";
import { htmlToPlainText } from "../../shared/markdown.js";
import { sanitizeStageFrameHierarchy } from "./frameTree.js";

export interface CardBoxSize {
  w: number;
  h: number;
}

export interface CardResizeMeta {
  prevWidth?: number;
  prevHeight?: number;
  measuredWidth?: number;
  measuredHeight?: number;
}

/** Full world-space bounding geometry derived from a card's top-left (x, y) and dimensions */
export interface NodeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export const LAYOUT_COL_GAP = 96;
export const LAYOUT_ROW_GAP = 28;
export const LAYOUT_SUBTREE_EXTRA_GAP = 14;
export const LAYOUT_COMPONENT_GAP = 64;
export const LAYOUT_COMPONENT_GAP_X = 88;
export const STAGE_FRAME_PAD_X = 28;
export const STAGE_FRAME_PAD_TOP = 52;
export const STAGE_FRAME_UNTITLED_PAD_TOP = 24;
export const STAGE_FRAME_PAD_BOTTOM = 24;
export const STAGE_FRAME_SAFE_X = 8;
export const STAGE_FRAME_SAFE_TOP = 44;
export const STAGE_FRAME_UNTITLED_SAFE_TOP = 12;
export const STAGE_FRAME_SAFE_BOTTOM = 8;
export const STAGE_FRAME_MIN_W = 152;
export const STAGE_FRAME_MIN_H = 108;

export function isStageFrameUntitled(frame: { title?: string } | null | undefined): boolean {
  return !frame?.title?.trim();
}

export function getStageFramePadTop(frame: { title?: string } | null | undefined): number {
  return isStageFrameUntitled(frame) ? STAGE_FRAME_UNTITLED_PAD_TOP : STAGE_FRAME_PAD_TOP;
}

export function getStageFrameSafeTop(frame: { title?: string } | null | undefined): number {
  return isStageFrameUntitled(frame) ? STAGE_FRAME_UNTITLED_SAFE_TOP : STAGE_FRAME_SAFE_TOP;
}
export const DEFAULT_CARD_BOX: Readonly<CardBoxSize> = { w: 120, h: 48 };
export const EMPTY_EDIT_CARD_BOX: Readonly<CardBoxSize> = { w: 68, h: 46 };
export const CARD_MIN_W = 120;
export const CARD_MAX_W = 640;
export const CARD_DEFAULT_MAX_W = 280;
/** Prose window vertical bounds (world px) for 2D card resize; mirrors contracts & Go model */
export const CARD_MIN_H = 22;
export const CARD_MAX_H = 560;
/** Max visible prose height (world px) on read-mode canvas cards; mirrors --card-prose-max-h in prose.css */
export const CARD_PROSE_CLAMP_H = 104;
export const BOARD_SCHEMA_VERSION = 2 as const;

export function clampCardWidth(w: number): number {
  return Math.round(Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, w)));
}

export function clampCardHeight(h: number): number {
  return Math.round(Math.max(CARD_MIN_H, Math.min(CARD_MAX_H, h)));
}

function estimateLinePixelWidth(line: string, fontScale = 1): number {
  let px = 0;
  for (const ch of line) {
    px += ch.charCodeAt(0) > 0x7f ? 14.5 * fontScale : 8.4 * fontScale;
  }
  return px;
}

/** Deterministic world-space card bounding box estimator aligned with .df-node CSS (auto max-width: 280px, or explicit node.w) */
export function estimateCardBox(node: CardNode, opts?: { showCardTime?: boolean }): CardBoxSize {
  if (node.portal) {
    const hasExplicitW = typeof node.w === "number" && Number.isFinite(node.w);
    const w = hasExplicitW ? clampCardWidth(node.w!) : 204;
    return { w, h: node.portal.nodeId ? 58 : 66 };
  }
  const plain = htmlToPlainText(node.html).trim() || node.title || "";
  const rawLines = plain ? plain.split("\n") : [""];
  const isCore = node.weight === 1 && !node.done;
  const html = node.html || "";
  const hasTaskList = html.includes('data-type="taskList"') || html.includes("data-type='taskList'");
  const hasHeading = /<h[1-3]\b/i.test(html);
  const hasCode = /<code\b/i.test(html);

  const fontScale = isCore ? 14 / 13.5 : 1;
  const chromeX = (isCore ? 36 : 32) + (hasTaskList ? 18 : 0) + (hasCode ? 8 : 0);
  const hasExplicitW = typeof node.w === "number" && Number.isFinite(node.w);
  const explicitW = hasExplicitW ? clampCardWidth(node.w!) : null;
  const maxCardW = explicitW ?? CARD_DEFAULT_MAX_W;
  const maxInnerW = Math.max(40, maxCardW - chromeX);

  let longestPx = 28;
  let visualLines = 0;

  rawLines.forEach((line, idx) => {
    const headingBoost = idx === 0 && hasHeading ? 1.12 : 1;
    const px = estimateLinePixelWidth(line, fontScale * headingBoost);
    if (px > longestPx) longestPx = px;
    visualLines += Math.max(1, Math.ceil(px / maxInnerW));
  });

  const w =
    explicitW !== null
      ? explicitW
      : Math.max(58, Math.min(maxCardW, Math.round(Math.min(longestPx, maxInnerW) + chromeX)));
  const lineH = isCore ? 23 : 22;
  const hasExplicitH = typeof node.h === "number" && Number.isFinite(node.h);
  const clampH = hasExplicitH ? clampCardHeight(node.h!) : CARD_PROSE_CLAMP_H;
  const rawProseH = Math.max(1, visualLines) * lineH + (hasHeading ? 6 : 0);
  const isClamped = rawProseH > clampH + 2;
  const proseH = Math.min(rawProseH, clampH);
  let h = (isCore ? 30 : 26) + proseH;
  const hasFooter =
    Boolean(node.deadline) ||
    (Boolean(opts?.showCardTime) && shouldShowCardCreatedAtFooter(node)) ||
    Boolean(node.children && node.children.nodes.length > 0) ||
    isClamped;
  if (hasFooter) h += 18;
  if (node.shape === "decision") h += 8;
  return { w, h };
}

export function resolveCardBox(
  node: CardNode,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): CardBoxSize {
  const m = measuredSizes?.get(node.id);
  if (m && m.w > 0 && m.h > 0) {
    return {
      w: Math.max(44, Math.round(m.w)),
      h: Math.max(36, Math.round(m.h)),
    };
  }
  return estimateCardBox(node);
}

/** Single geometric source of truth: convert Top-Left (x, y) + size into full Rect + center */
export function getNodeRect(pos: { x: number; y: number }, box: CardBoxSize): NodeRect {
  return {
    left: pos.x,
    top: pos.y,
    right: pos.x + box.w,
    bottom: pos.y + box.h,
    w: box.w,
    h: box.h,
    cx: pos.x + box.w / 2,
    cy: pos.y + box.h / 2,
  };
}

/**
 * Ownership hygiene guard (mirrors Go model.SanitizeLayerOwnership):
 * clears dangling frameId references in-place.
 */
export function sanitizeLayerOwnership(layer: CanvasLayer): void {
  sanitizeStageFrameHierarchy(layer.frames);
  const frameIds = new Set((layer.frames ?? []).map((f) => f.id));
  for (const n of layer.nodes) {
    if (n.frameId && !frameIds.has(n.frameId)) {
      delete n.frameId;
    }
  }
}
