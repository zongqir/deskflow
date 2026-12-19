import type { Board } from "../../shared/types.js";
import type { AIStartJobRequest } from "../../shared/contracts.js";
import { htmlToPlainText } from "../../shared/markdown.js";
import { resolveLayerChain } from "../domain/index.js";
import type { AiComposeTarget } from "./useCanvasUiState.js";

export interface LastAiSubmission {
  req: AIStartJobRequest;
  targetPath: string[];
}

export function buildRetryComposeTarget(
  sub: LastAiSubmission,
  curBoard: Board | null,
  curPath: string[]
): AiComposeTarget {
  const curLayer = curBoard ? resolveLayerChain(curBoard, curPath).slice(-1)[0]?.layer : null;
  const canPatch = Boolean(
    curLayer && (curLayer.nodes.length > 0 || (curLayer.frames?.length ?? 0) > 0)
  );
  return {
    mode: sub.req.mode,
    canPatch,
    nodeId: sub.req.mode === "expand_node" ? sub.targetPath[sub.targetPath.length - 1] : undefined,
    nodeTitle: sub.req.parentNodeTitle,
    nodeText: sub.req.parentNodeText,
    initialDraft: sub.req.prompt,
  };
}

export async function buildExpandNodeRequest(
  board: Board,
  targetPath: string[],
  prompt: string
): Promise<AIStartJobRequest | null> {
  if (targetPath.length === 0) return null;
  const parentPath = targetPath.slice(0, -1);
  const nodeId = targetPath[targetPath.length - 1];
  const parentChain = resolveLayerChain(board, parentPath);
  const parentLayer = parentChain[parentChain.length - 1]?.layer;
  const parentNode = parentLayer?.nodes.find((n) => n.id === nodeId);
  if (!parentNode) return null;

  const siblings = (parentLayer?.nodes ?? [])
    .filter((n) => n.id !== nodeId)
    .map((n) => n.title.trim())
    .filter(Boolean)
    .slice(0, 10);

  const { collectBoardAllIds } = await import("../domain/aiLayout.js");
  return {
    mode: "expand_node",
    prompt: prompt.trim(),
    boardName: board.name,
    parentNodeTitle: parentNode.title,
    parentNodeText: htmlToPlainText(parentNode.html).trim(),
    siblings,
    existingIds: collectBoardAllIds(board.root),
  };
}

export async function buildPatchLayerRequest(
  board: Board,
  path: string[],
  selectedIds: Set<string>,
  prompt: string
): Promise<AIStartJobRequest> {
  const clean = prompt.trim();
  const chain = resolveLayerChain(board, path);
  const layer = chain[chain.length - 1]?.layer;
  if (!layer || layer.nodes.length === 0) {
    return { mode: "board", prompt: clean, boardName: board.name };
  }
  const [{ buildLayerContextForAi }, { collectBoardAllIds }] = await Promise.all([
    import("../domain/aiPatchApply.js"),
    import("../domain/aiLayout.js"),
  ]);
  return {
    mode: "patch_layer",
    prompt: clean,
    boardName: board.name,
    existingIds: collectBoardAllIds(board.root),
    layerContext: buildLayerContextForAi(layer, selectedIds),
  };
}
