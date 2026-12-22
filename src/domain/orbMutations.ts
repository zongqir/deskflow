import type { CardNode, OrbKind, StageFrame } from "../../shared/types.js";
import { isNodeHiddenByCollapsedFrame } from "./frameTree.js";

/** Check whether a card currently has a given optical orb active */
export function nodeHasOrb(node: CardNode, kind: OrbKind): boolean {
  switch (kind) {
    case "core":
      return node.weight === 1 && !node.done;
    case "recede":
      return node.weight === -1 && !node.done;
    case "active":
      return node.flow === "active" && !node.done;
    case "fuzzy":
      return node.flow === "fuzzy" && !node.done;
    case "waiting":
      return node.flow === "waiting" && !node.done;
    case "done":
      return node.done;
    case "reset":
      return false;
  }
}

/**
 * Apply an optical orb to a card node (2×4 orthogonal weight × flow × done):
 * - Weight axis: core (1) | recede (-1)
 * - Flow axis: active | fuzzy | waiting | done (mutually exclusive)
 * - Invariant: recede (-1) and active cannot coexist (symmetric conflict resolution).
 */
export function applyOrbMutation(node: CardNode, kind: OrbKind): void {
  switch (kind) {
    case "core":
      node.weight = 1;
      node.done = false;
      break;
    case "recede":
      node.weight = -1;
      if (node.flow === "active") node.flow = "none";
      node.done = false;
      break;
    case "active":
      node.flow = "active";
      if (node.weight === -1) node.weight = 0;
      node.done = false;
      break;
    case "fuzzy":
      node.flow = "fuzzy";
      node.done = false;
      break;
    case "waiting":
      node.flow = "waiting";
      node.done = false;
      break;
    case "done":
      node.done = !node.done;
      break;
    case "reset":
      node.weight = 0;
      node.flow = "none";
      node.done = false;
      break;
  }
}

/**
 * Toggle an optical orb across one or more selected cards:
 * if ALL selected cards already have the orb active, remove it (return to neutral on that axis);
 * otherwise attach it to all selected cards.
 */
export function toggleOrbOnNodes(nodes: CardNode[], kind: OrbKind): void {
  if (nodes.length === 0) return;
  if (kind === "reset") {
    nodes.forEach((n) => applyOrbMutation(n, "reset"));
    return;
  }
  const allActive = nodes.every((n) => nodeHasOrb(n, kind));
  if (!allActive) {
    nodes.forEach((n) => {
      if (kind === "done") n.done = true;
      else applyOrbMutation(n, kind);
    });
    return;
  }
  nodes.forEach((n) => {
    if (kind === "core" || kind === "recede") n.weight = 0;
    else if (kind === "active" || kind === "fuzzy" || kind === "waiting") n.flow = "none";
    else if (kind === "done") n.done = false;
  });
}

export interface OrbPeekVisibilityContext {
  frameById?: ReadonlyMap<string, StageFrame>;
  foldedRootByHiddenId?: ReadonlyMap<string, string>;
}

/**
 * Resolve matched visible card IDs for desktop quiescent hover-peek on an optical orb:
 * - Only real optical states can peek (never utility action "reset").
 * - Matches inside a folded card branch attribute cleanly up to their visible folded root;
 *   matches hidden inside collapsed StageFrames are ignored.
 * - Guardrail: returns null when 0 visible cards match so hovering an empty orb never dims the canvas.
 */
export function resolveOrbPeekMatchIds(
  nodes: readonly CardNode[],
  orbPeekKind: OrbKind | null,
  visibility?: OrbPeekVisibilityContext
): Set<string> | null {
  if (!orbPeekKind || orbPeekKind === "reset") return null;
  const frameById = visibility?.frameById;
  const foldedRootByHiddenId = visibility?.foldedRootByHiddenId;
  const visibleIds = frameById || foldedRootByHiddenId ? new Set<string>() : null;
  if (visibleIds) {
    for (const n of nodes) {
      if (
        (!frameById || !isNodeHiddenByCollapsedFrame(n, frameById)) &&
        !foldedRootByHiddenId?.has(n.id)
      ) {
        visibleIds.add(n.id);
      }
    }
  }
  const matched = new Set<string>();
  for (const n of nodes) {
    if (!nodeHasOrb(n, orbPeekKind)) continue;
    if (frameById && isNodeHiddenByCollapsedFrame(n, frameById)) continue;
    const targetId = foldedRootByHiddenId?.get(n.id) ?? n.id;
    if (!visibleIds || visibleIds.has(targetId)) {
      matched.add(targetId);
    }
  }
  return matched.size > 0 ? matched : null;
}
