import type { Board, CanvasLayer, CardNode, FlowState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import type {
  WorkspaceTriageBucket,
  WorkspaceTriageItem,
  WorkspaceTriageResponse,
} from "../../shared/contracts.js";
import {
  describeDeadline,
  isDeadlineUrgent,
  type DeadlineUrgency,
} from "../../shared/deadline.js";
import { analyzeLayerTopology } from "./topology.js";

export type ExecutionBucket = WorkspaceTriageBucket;
export type ExecutionScope = "board" | "workspace";

/** High-signal horizon (days) for Valve 3-V1 in cross-board workspace triage */
export const WORKSPACE_HIGH_SIGNAL_HORIZON_DAYS = 7;

export interface ExecutionItem {
  /** Stable unique key across boards and nested sub-canvases */
  key: string;
  boardId: string;
  boardName: string;
  nodeId: string;
  /** Path of ancestor card IDs from board root to the layer containing this card */
  path: string[];
  /** Human-readable ancestor card titles (empty for root-layer cards) */
  trail: string[];
  nested: boolean;
  title: string;
  bucket: ExecutionBucket;
  weight: -1 | 0 | 1;
  flow: FlowState;
  deadline?: string;
  deadlineText?: string;
  deadlineUrgency?: DeadlineUrgency;
  deadlineDiffDays?: number;
  blockedDownstream: number;
  isBottleneck: boolean;
  /** Direct active upstream blocker titles (same layer or blocking ancestor) */
  blockerTitles: string[];
  blockedByAncestor: boolean;
  /** True when node participates in real dependency flow on its layer */
  inDependencyFlow: boolean;
  /** Number of active execution descendants beneath this card (0 for leaf) */
  activeSubCount: number;
}

export interface BoardExecutionPlan {
  clarify: ExecutionItem[];
  urgent: ExecutionItem[];
  actionable: ExecutionItem[];
  blocked: ExecutionItem[];
  totalActive: number;
  nestedCount: number;
  hasDependencyFlow: boolean;
  /** Number of active boards aggregated (1 for single-board view, >=0 for workspace view) */
  boardCount?: number;
  /** Number of low-signal ordinary leaves omitted by Valve 3-V1 in workspace view */
  omittedLowSignalCount?: number;
}

function cardLabel(node: CardNode): string {
  const txt = node.title.trim();
  return txt.length > 0 ? txt : t("common.untitledCard");
}

function compareOptionalDiffDays(a?: number, b?: number): number {
  const hasA = typeof a === "number";
  const hasB = typeof b === "number";
  if (hasA && hasB) return a - b;
  if (hasA) return -1;
  if (hasB) return 1;
  return 0;
}

export function isHighSignalWorkspaceItem(item: Pick<
  ExecutionItem,
  "weight" | "flow" | "isBottleneck" | "deadlineDiffDays"
>): boolean {
  if (item.weight === 1 || item.isBottleneck || item.flow === "active" || item.flow === "waiting") {
    return true;
  }
  if (
    typeof item.deadlineDiffDays === "number" &&
    item.deadlineDiffDays <= WORKSPACE_HIGH_SIGNAL_HORIZON_DAYS
  ) {
    return true;
  }
  return false;
}

function sortExecutionBuckets(
  clarify: ExecutionItem[],
  urgent: ExecutionItem[],
  actionable: ExecutionItem[],
  blocked: ExecutionItem[]
): void {
  clarify.sort((a, b) => {
    if (a.blockedDownstream !== b.blockedDownstream) {
      return b.blockedDownstream - a.blockedDownstream;
    }
    const d = compareOptionalDiffDays(a.deadlineDiffDays, b.deadlineDiffDays);
    if (d !== 0) return d;
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.path.length - b.path.length;
  });

  urgent.sort((a, b) => {
    const d = compareOptionalDiffDays(a.deadlineDiffDays, b.deadlineDiffDays);
    if (d !== 0) return d;
    if (a.blockedDownstream !== b.blockedDownstream) {
      return b.blockedDownstream - a.blockedDownstream;
    }
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.path.length - b.path.length;
  });

  actionable.sort((a, b) => {
    if (a.blockedDownstream !== b.blockedDownstream) {
      return b.blockedDownstream - a.blockedDownstream;
    }
    if (a.weight !== b.weight) return b.weight - a.weight;
    const d = compareOptionalDiffDays(a.deadlineDiffDays, b.deadlineDiffDays);
    if (d !== 0) return d;
    const ca = a.flow === "active" ? 1 : 0;
    const cb = b.flow === "active" ? 1 : 0;
    if (ca !== cb) return cb - ca;
    const fa = a.inDependencyFlow ? 1 : 0;
    const fb = b.inDependencyFlow ? 1 : 0;
    if (fa !== fb) return fb - fa;
    return a.path.length - b.path.length;
  });

  blocked.sort((a, b) => {
    if (a.weight !== b.weight) return b.weight - a.weight;
    if (a.blockedDownstream !== b.blockedDownstream) {
      return b.blockedDownstream - a.blockedDownstream;
    }
    const d = compareOptionalDiffDays(a.deadlineDiffDays, b.deadlineDiffDays);
    if (d !== 0) return d;
    return a.path.length - b.path.length;
  });
}

function collectBoardExecutionItems(
  board: Board,
  now: Date
): { items: ExecutionItem[]; hasDependencyFlow: boolean } {
  const items: ExecutionItem[] = [];
  let hasDependencyFlow = false;

  const walkLayer = (
    layer: CanvasLayer,
    path: string[],
    trail: string[],
    ancestorBlocked: boolean,
    ancestorBlockerTitle: string | null
  ): number => {
    const topo = analyzeLayerTopology(layer);
    if (topo.hasDependencyFlow) hasDependencyFlow = true;
    const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
    let emittedInLayer = 0;

    for (const node of layer.nodes) {
      if (node.done || node.weight === -1) continue;

      const info = topo.byId.get(node.id);
      const isContainer = info?.role === "container";
      const ownBlockerIds = info?.blockerIds ?? [];
      const ownBlockerTitles = ownBlockerIds
        .map((id) => nodeById.get(id))
        .filter((n): n is CardNode => Boolean(n))
        .map(cardLabel);
      const isOwnBlocked = ownBlockerIds.length > 0;
      const effectiveBlocked = ancestorBlocked || isOwnBlocked;
      const nextAncestorBlocker = isOwnBlocked
        ? ownBlockerTitles[0] ?? cardLabel(node)
        : ancestorBlockerTitle;

      let activeSubCount = 0;
      if (node.children && node.children.nodes.length > 0) {
        activeSubCount = walkLayer(
          node.children,
          [...path, node.id],
          [...trail, cardLabel(node)],
          effectiveBlocked,
          nextAncestorBlocker
        );
      }

      if (isContainer) {
        emittedInLayer += activeSubCount;
        continue;
      }

      const deadlineInfo = node.deadline ? describeDeadline(node.deadline, now) : null;
      const isUrgent = isDeadlineUrgent(node.deadline, now);
      const isFuzzy = node.flow === "fuzzy";
      const isWaiting = node.flow === "waiting";

      if (activeSubCount > 0 && !isFuzzy && !isUrgent && !isWaiting) {
        emittedInLayer += activeSubCount;
        continue;
      }

      let bucket: ExecutionBucket;
      if (isFuzzy) bucket = "clarify";
      else if (isUrgent) bucket = "urgent";
      else if (effectiveBlocked || isWaiting) bucket = "blocked";
      else bucket = "actionable";

      const blockerTitles =
        ownBlockerTitles.length > 0
          ? ownBlockerTitles
          : ancestorBlocked && ancestorBlockerTitle
            ? [ancestorBlockerTitle]
            : isWaiting
              ? [t("common.externalBlocker")]
              : [];

      items.push({
        key: `${board.id}:${path.join("/")}:${node.id}`,
        boardId: board.id,
        boardName: board.name,
        nodeId: node.id,
        path: [...path],
        trail: [...trail],
        nested: path.length > 0,
        title: cardLabel(node),
        bucket,
        weight: node.weight,
        flow: node.flow,
        deadline: node.deadline,
        deadlineText: deadlineInfo?.text,
        deadlineUrgency: deadlineInfo?.urgency,
        deadlineDiffDays: deadlineInfo?.diffDays,
        blockedDownstream: info?.blockedDownstream ?? 0,
        isBottleneck: info?.isBottleneck ?? false,
        blockerTitles,
        blockedByAncestor: !isOwnBlocked && ancestorBlocked,
        inDependencyFlow: info?.role === "actionable",
        activeSubCount,
      });
      emittedInLayer += activeSubCount + 1;
    }

    return emittedInLayer;
  };

  walkLayer(board.root, [], [], false, null);
  return { items, hasDependencyFlow };
}

/**
 * Recursively project a single board (root + all active nested sub-canvases) into an actionable
 * execution slice without duplicating parent containers and their concrete leaves.
 */
export function buildBoardExecutionPlan(
  board: Board,
  now = new Date()
): BoardExecutionPlan {
  const { items, hasDependencyFlow } = collectBoardExecutionItems(board, now);
  const clarify: ExecutionItem[] = [];
  const urgent: ExecutionItem[] = [];
  const actionable: ExecutionItem[] = [];
  const blocked: ExecutionItem[] = [];
  let nestedCount = 0;

  for (const item of items) {
    if (item.nested) nestedCount += 1;
    if (item.bucket === "clarify") clarify.push(item);
    else if (item.bucket === "urgent") urgent.push(item);
    else if (item.bucket === "actionable") actionable.push(item);
    else blocked.push(item);
  }

  sortExecutionBuckets(clarify, urgent, actionable, blocked);

  return {
    clarify,
    urgent,
    actionable,
    blocked,
    totalActive: clarify.length + urgent.length + actionable.length + blocked.length,
    nestedCount,
    hasDependencyFlow,
    boardCount: 1,
    omittedLowSignalCount: 0,
  };
}

/**
 * Cross-board workspace triage (Plan 3-A + Valve 3-V1):
 * - Mirrors Go `storage.RunWorkspaceTriage` for offline mode & cross-language contract parity.
 * - Excludes archived boards.
 * - Keeps all `clarify` and `urgent` items across active boards.
 * - Filters `actionable` and `blocked` through Valve 3-V1 (high-signal: core, bottleneck, or due <= 7d).
 */
export function buildWorkspaceExecutionPlan(
  boards: Board[],
  now = new Date()
): BoardExecutionPlan {
  const clarify: ExecutionItem[] = [];
  const urgent: ExecutionItem[] = [];
  const actionable: ExecutionItem[] = [];
  const blocked: ExecutionItem[] = [];
  let boardCount = 0;
  let omittedLowSignalCount = 0;
  let nestedCount = 0;
  let hasDependencyFlow = false;

  for (const board of boards) {
    if (board.archived) continue;
    boardCount += 1;
    const collected = collectBoardExecutionItems(board, now);
    if (collected.hasDependencyFlow) hasDependencyFlow = true;
    for (const item of collected.items) {
      if (item.bucket === "clarify") {
        if (item.nested) nestedCount += 1;
        clarify.push(item);
      } else if (item.bucket === "urgent") {
        if (item.nested) nestedCount += 1;
        urgent.push(item);
      } else if (item.bucket === "actionable") {
        if (isHighSignalWorkspaceItem(item)) {
          if (item.nested) nestedCount += 1;
          actionable.push(item);
        } else {
          omittedLowSignalCount += 1;
        }
      } else {
        if (isHighSignalWorkspaceItem(item)) {
          if (item.nested) nestedCount += 1;
          blocked.push(item);
        } else {
          omittedLowSignalCount += 1;
        }
      }
    }
  }

  sortExecutionBuckets(clarify, urgent, actionable, blocked);

  return {
    clarify,
    urgent,
    actionable,
    blocked,
    totalActive: clarify.length + urgent.length + actionable.length + blocked.length,
    nestedCount,
    hasDependencyFlow,
    boardCount,
    omittedLowSignalCount,
  };
}

function hydrateTriageItem(raw: WorkspaceTriageItem, now: Date): ExecutionItem {
  const deadlineInfo = raw.deadline ? describeDeadline(raw.deadline, now) : null;
  return {
    key: `${raw.boardId}:${raw.path.join("/")}:${raw.nodeId}`,
    boardId: raw.boardId,
    boardName: raw.boardName,
    nodeId: raw.nodeId,
    path: raw.path ?? [],
    trail: raw.trail ?? [],
    nested: (raw.path?.length ?? 0) > 0,
    title: raw.title,
    bucket: raw.bucket,
    weight: raw.weight,
    flow: raw.flow,
    deadline: raw.deadline,
    deadlineText: deadlineInfo?.text,
    deadlineUrgency: deadlineInfo?.urgency,
    deadlineDiffDays: raw.deadlineDiffDays ?? deadlineInfo?.diffDays,
    blockedDownstream: raw.blockedDownstream ?? 0,
    isBottleneck: Boolean(raw.isBottleneck),
    blockerTitles: raw.blockerTitles ?? [],
    blockedByAncestor: Boolean(raw.blockedByAncestor),
    inDependencyFlow: Boolean(raw.inDependencyFlow),
    activeSubCount: raw.activeSubCount ?? 0,
  };
}

/** Convert server `GET /api/triage` payload into UI-ready `BoardExecutionPlan` using canonical deadline labels */
export function hydrateWorkspaceTriage(
  res: WorkspaceTriageResponse,
  now = new Date()
): BoardExecutionPlan {
  const clarify = (res.clarify ?? []).map((i) => hydrateTriageItem(i, now));
  const urgent = (res.urgent ?? []).map((i) => hydrateTriageItem(i, now));
  const actionable = (res.actionable ?? []).map((i) => hydrateTriageItem(i, now));
  const blocked = (res.blocked ?? []).map((i) => hydrateTriageItem(i, now));
  const all = [...clarify, ...urgent, ...actionable, ...blocked];
  return {
    clarify,
    urgent,
    actionable,
    blocked,
    totalActive: all.length,
    nestedCount: all.filter((i) => i.nested).length,
    hasDependencyFlow: all.some((i) => i.inDependencyFlow || i.isBottleneck || i.bucket === "blocked"),
    boardCount: res.boardCount ?? 0,
    omittedLowSignalCount: res.omittedLowSignalCount ?? 0,
  };
}
