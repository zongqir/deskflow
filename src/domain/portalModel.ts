import type {
  Board,
  BoardBacklink,
  BoardRelationsResponse,
  BoardSummary,
  CanvasLayer,
  CardNode,
  CardPortalRef,
  FlowState,
  PortalTargetState,
  PortalTargetStatus,
  ViewportState,
  Weight,
} from "../../shared/types.js";
import { parseCardDeepLink } from "../../shared/deepLink.js";
import { t } from "../../shared/i18n/index.js";
import { htmlToPlainText } from "../../shared/markdown.js";

export interface ResolvedPortalView {
  key: string;
  boardId: string;
  nodeId?: string;
  kind: "board" | "card";
  status: PortalTargetStatus;
  title: string;
  boardName?: string;
  trashId?: string;
  /** Board-level counts (total = active cardCount + doneCount) */
  totalCount: number;
  doneCount: number;
  coreCount: number;
  activeCount: number;
  waitingCount: number;
  fuzzyCount: number;
  urgentCount: number;
  /** Card-level live projection */
  cardPath?: string[];
  cardTrail?: string[];
  cardWeight?: Weight;
  cardFlow?: FlowState;
  cardDone?: boolean;
  cardDeadline?: string;
}

export interface PortalReturnEntry {
  boardId: string;
  boardName: string;
  path: string[];
  nodeId?: string;
  viewport?: ViewportState;
}

export const MAX_PORTAL_RETURN_STACK = 10;

export function portalTargetKey(ref: Pick<CardPortalRef, "boardId" | "nodeId">): string {
  return ref.nodeId ? `${ref.boardId}:${ref.nodeId}` : ref.boardId;
}

function findNodeInBoardTree(
  board: Board,
  targetNodeId: string
): { node: CardNode; path: string[]; trail: string[] } | null {
  const walk = (
    layer: CanvasLayer,
    curPath: string[],
    curTrail: string[]
  ): { node: CardNode; path: string[]; trail: string[] } | null => {
    for (const n of layer.nodes) {
      if (n.id === targetNodeId) return { node: n, path: [...curPath], trail: [...curTrail] };
      if (n.children.nodes.length > 0) {
        const label = n.title || htmlToPlainText(n.html).split("\n")[0]?.trim() || t("common.card");
        const found = walk(n.children, [...curPath, n.id], [...curTrail, label]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(board.root, [], []);
}

function summarizeOfflineBoard(board: Board) {
  let cardCount = 0;
  let doneCount = 0;
  let coreCount = 0;
  let activeCount = 0;
  let waitingCount = 0;
  let fuzzyCount = 0;
  const walk = (layer: CanvasLayer) => {
    for (const n of layer.nodes) {
      if (n.done) {
        doneCount += 1;
      } else {
        cardCount += 1;
        if (!n.portal) {
          if (n.weight === 1) coreCount += 1;
          if (n.flow === "active") activeCount += 1;
          if (n.flow === "waiting") waitingCount += 1;
          if (n.flow === "fuzzy") fuzzyCount += 1;
        }
      }
      if (n.children.nodes.length > 0) walk(n.children);
    }
  };
  walk(board.root);
  return { cardCount, doneCount, coreCount, activeCount, waitingCount, fuzzyCount };
}

/** Build BoardRelationsResponse purely from cached offline boards (mirrors Go buildBoardRelations). */
export function buildOfflineBoardRelations(
  activeBoard: Board,
  allBoards: readonly Board[]
): BoardRelationsResponse {
  const byId = new Map<string, Board>();
  for (const b of allBoards) byId.set(b.id, b);
  byId.set(activeBoard.id, activeBoard);

  const backlinks: BoardBacklink[] = [];
  const collectPortals = (
    layer: CanvasLayer,
    path: string[],
    out: Array<{ ref: CardPortalRef; path: string[]; nodeId: string; title: string }>
  ) => {
    for (const n of layer.nodes) {
      if (n.portal?.boardId) {
        out.push({
          ref: n.portal,
          path: [...path],
          nodeId: n.id,
          title: n.title || n.portal.fallbackTitle || t("common.portal"),
        });
      }
      if (n.children.nodes.length > 0) collectPortals(n.children, [...path, n.id], out);
    }
  };

  for (const b of byId.values()) {
    if (b.id === activeBoard.id) continue;
    const refs: Array<{ ref: CardPortalRef; path: string[]; nodeId: string; title: string }> = [];
    collectPortals(b.root, [], refs);
    for (const r of refs) {
      if (r.ref.boardId !== activeBoard.id) continue;
      backlinks.push({
        fromBoardId: b.id,
        fromBoardName: b.name,
        fromPath: r.path,
        fromNodeId: r.nodeId,
        fromNodeTitle: r.title,
        ...(r.ref.nodeId ? { targetNodeId: r.ref.nodeId } : {}),
      });
    }
  }

  const portalTargets: Record<string, PortalTargetState> = {};
  const outgoing: Array<{ ref: CardPortalRef; path: string[]; nodeId: string; title: string }> = [];
  collectPortals(activeBoard.root, [], outgoing);
  for (const item of outgoing) {
    const key = portalTargetKey(item.ref);
    if (portalTargets[key]) continue;
    const dst = byId.get(item.ref.boardId);
    if (!dst) {
      portalTargets[key] = {
        key,
        boardId: item.ref.boardId,
        ...(item.ref.nodeId ? { nodeId: item.ref.nodeId } : {}),
        status: "missing",
      };
      continue;
    }
    const baseStatus: PortalTargetStatus = dst.archived ? "archived" : "live";
    if (!item.ref.nodeId) {
      const st = summarizeOfflineBoard(dst);
      portalTargets[key] = {
        key,
        boardId: dst.id,
        status: baseStatus,
        boardName: dst.name,
        ...st,
      };
      continue;
    }
    const found = findNodeInBoardTree(dst, item.ref.nodeId);
    if (!found) {
      portalTargets[key] = {
        key,
        boardId: dst.id,
        nodeId: item.ref.nodeId,
        status: "missing",
        boardName: dst.name,
      };
      continue;
    }
    portalTargets[key] = {
      key,
      boardId: dst.id,
      nodeId: found.node.id,
      status: baseStatus,
      boardName: dst.name,
      cardTitle: found.node.title || htmlToPlainText(found.node.html).split("\n")[0]?.trim() || t("common.blankCard"),
      cardPath: found.path,
      cardTrail: found.trail,
      cardWeight: found.node.weight,
      cardFlow: found.node.flow,
      cardDone: found.node.done,
      ...(found.node.deadline ? { cardDeadline: found.node.deadline } : {}),
    };
  }

  return { boardId: activeBoard.id, backlinks, portalTargets };
}

/** Resolve live display state for a portal card from relations + boards summary list (instant, zero flicker). */
export function resolvePortalView(
  ref: CardPortalRef,
  boards: readonly BoardSummary[],
  relations: BoardRelationsResponse | null
): ResolvedPortalView {
  const key = portalTargetKey(ref);
  const kind: "board" | "card" = ref.nodeId ? "card" : "board";
  const rel = relations?.portalTargets?.[key];
  const boardSummary = boards.find((b) => b.id === ref.boardId);

  if (rel) {
    const active = rel.cardCount ?? boardSummary?.cardCount ?? 0;
    const done = rel.doneCount ?? boardSummary?.doneCount ?? 0;
    const title =
      kind === "card"
        ? rel.cardTitle || ref.fallbackTitle || t("portal.removedCard")
        : rel.boardName || boardSummary?.name || ref.fallbackTitle || t("portal.removedBoard");
    return {
      key,
      boardId: ref.boardId,
      ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
      kind,
      status: rel.status,
      title,
      boardName: rel.boardName ?? boardSummary?.name,
      trashId: rel.trashId,
      totalCount: active + done,
      doneCount: done,
      coreCount: rel.coreCount ?? boardSummary?.coreCount ?? 0,
      activeCount: rel.activeCount ?? boardSummary?.activeCount ?? 0,
      waitingCount: rel.waitingCount ?? boardSummary?.waitingCount ?? 0,
      fuzzyCount: rel.fuzzyCount ?? boardSummary?.fuzzyCount ?? 0,
      urgentCount: rel.urgentCount ?? boardSummary?.urgentCount ?? 0,
      cardPath: rel.cardPath,
      cardTrail: rel.cardTrail,
      cardWeight: rel.cardWeight,
      cardFlow: rel.cardFlow,
      cardDone: rel.cardDone,
      cardDeadline: rel.cardDeadline,
    };
  }

  if (boardSummary) {
    const active = boardSummary.cardCount ?? 0;
    const done = boardSummary.doneCount ?? 0;
    return {
      key,
      boardId: ref.boardId,
      ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
      kind,
      status: boardSummary.archived ? "archived" : "live",
      title: kind === "card" ? ref.fallbackTitle || boardSummary.name : boardSummary.name,
      boardName: boardSummary.name,
      totalCount: active + done,
      doneCount: done,
      coreCount: boardSummary.coreCount ?? 0,
      activeCount: boardSummary.activeCount ?? 0,
      waitingCount: boardSummary.waitingCount ?? 0,
      fuzzyCount: boardSummary.fuzzyCount ?? 0,
      urgentCount: boardSummary.urgentCount ?? 0,
    };
  }

  return {
    key,
    boardId: ref.boardId,
    ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
    kind,
    status: "missing",
    title: ref.fallbackTitle || (kind === "card" ? t("portal.removedCard") : t("portal.removedBoard")),
    totalCount: 0,
    doneCount: 0,
    coreCount: 0,
    activeCount: 0,
    waitingCount: 0,
    fuzzyCount: 0,
    urgentCount: 0,
  };
}

/** Parse a pasted DeskFlow same-origin card or board URL into a CardPortalRef (rejects whole-board self-reference). */
export function parsePortalRefFromPastedUrl(
  rawText: string,
  currentOrigin: string,
  activeBoardId: string | null
): CardPortalRef | null {
  const trimmed = rawText.trim();
  if (!trimmed || !currentOrigin) return null;
  const cardLink = parseCardDeepLink(trimmed, currentOrigin);
  if (cardLink) {
    return { boardId: cardLink.boardId, nodeId: cardLink.nodeId };
  }
  try {
    const parsed = new URL(trimmed, currentOrigin);
    if (parsed.origin !== currentOrigin) return null;
    const boardId = parsed.searchParams.get("board")?.trim() ?? "";
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(boardId)) return null;
    if (activeBoardId && boardId === activeBoardId) return null;
    return { boardId };
  } catch {
    return null;
  }
}

/** Push a return breadcrumb entry onto the bounded, loop-free cross-board travel stack. */
export function pushPortalReturnStack(
  stack: readonly PortalReturnEntry[],
  entry: PortalReturnEntry
): PortalReturnEntry[] {
  const filtered = stack.filter((s) => s.boardId !== entry.boardId);
  const next = [...filtered, entry];
  return next.length > MAX_PORTAL_RETURN_STACK
    ? next.slice(next.length - MAX_PORTAL_RETURN_STACK)
    : next;
}
