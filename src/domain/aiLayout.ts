import type { CanvasLayer } from "../../shared/types.js";
import { autoLayoutLayer } from "./autoLayout.js";

/**
 * Recursively runs deterministic auto-layout (including ELK compound StageFrames)
 * across an AI-generated CanvasLayer tree using explicit stage membership mappings.
 */
export async function layoutGeneratedTree(
  input: CanvasLayer,
  stageMembers?: Record<string, string[]>
): Promise<CanvasLayer> {
  const cloned = structuredClone(input);

  const walk = async (layer: CanvasLayer): Promise<void> => {
    for (const node of layer.nodes) {
      if (node.children && (node.children.nodes.length > 0 || (node.children.frames?.length ?? 0) > 0)) {
        await walk(node.children);
      }
    }
    if (layer.nodes.length === 0) return;

    let membersMap: Map<string, string[]> | undefined;
    if (stageMembers && layer.frames && layer.frames.length > 0) {
      const m = new Map<string, string[]>();
      for (const f of layer.frames) {
        const list = stageMembers[f.id];
        if (list && list.length > 0) {
          m.set(f.id, [...list]);
        }
      }
      if (m.size > 0) membersMap = m;
    }

    await autoLayoutLayer(layer, undefined, undefined, membersMap);
  };

  await walk(cloned);
  return cloned;
}

/** Collects every node ID and stage frame ID across a board's full nested tree for collision-free AI expansion */
export function collectBoardAllIds(root: CanvasLayer): string[] {
  const ids: string[] = [];
  const walk = (layer: CanvasLayer) => {
    for (const f of layer.frames ?? []) {
      ids.push(f.id);
    }
    for (const n of layer.nodes) {
      ids.push(n.id);
      if (n.children && (n.children.nodes.length > 0 || (n.children.frames?.length ?? 0) > 0)) {
        walk(n.children);
      }
    }
  };
  walk(root);
  return ids;
}

/** Returns true when a board still carries a default placeholder title and can safely be auto-named by AI */
export function isUntitledBoardName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return /^(未命名盘面|新盘面|空白盘面|工作盘面|草稿|Untitled(?: board)?|New board|Blank board|Draft|Local board)(\s*\d+)?$/i.test(
    trimmed
  );
}
