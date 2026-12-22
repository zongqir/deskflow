export type Weight = -1 | 0 | 1;
export type FlowState = "none" | "active" | "fuzzy" | "waiting";
export type OrbKind = "core" | "recede" | "active" | "fuzzy" | "waiting" | "done" | "reset";
export type CardShape = "rect" | "pill" | "decision";
export type EdgeRouting = "curve" | "ortho";
export type FrameTint = "none" | "sky" | "mint" | "amber" | "lavender";
export type PortSide = "top" | "right" | "bottom" | "left";
export type BranchSide = "left" | "right";

export interface ViewportState {
  x: number;
  y: number;
  scale: number;
}

export interface EdgeItem {
  id: string;
  from: string;
  to: string;
  /** Optional explicit anchor sides when user drags from/to specific card ports */
  fromSide?: PortSide;
  toSide?: PortSide;
  /** Optional manual control-point offset (world px) relative to the edge's anchor midpoint */
  bend?: { x: number; y: number };
  label?: string;
  dashed?: boolean;
  routing?: EdgeRouting;
}

export interface StageFrame {
  id: string;
  title: string;
  /** World top-left X coordinate (px) */
  x: number;
  /** World top-left Y coordinate (px) */
  y: number;
  /** World width (px) */
  w: number;
  /** World height (px) */
  h: number;
  /** Subtle low-saturation translucent background tint (defaults to "none") */
  tint?: FrameTint;
  /** When true, full-layer autoLayout treats this StageFrame + its members as an immovable rigid body */
  pinned?: boolean;
  /** Optional parent StageFrame ID within the same layer (explicit tree nesting, max depth 2) */
  parentFrameId?: string;
  /** Manual fold state: collapses frame into compact stacked dossier card while preserving child states */
  collapsed?: boolean;
}

export interface CardPortalRef {
  /** Target board ID referenced by this read-only live portal card */
  boardId: string;
  /** Optional target card node ID within target board (resolved dynamically regardless of path moves) */
  nodeId?: string;
  /** Last known display title preserved for graceful broken/trashed state rendering */
  fallbackTitle?: string;
}

export interface BoardBacklinkGroup {
  boardId: string;
  boardName: string;
  count: number;
}

export interface BoardBacklink {
  fromBoardId: string;
  fromBoardName: string;
  fromPath: string[];
  fromNodeId: string;
  fromNodeTitle: string;
  targetNodeId?: string;
}

export type PortalTargetStatus = "live" | "archived" | "trashed" | "missing";

export interface PortalTargetState {
  key: string;
  boardId: string;
  nodeId?: string;
  status: PortalTargetStatus;
  boardName?: string;
  trashId?: string;
  /** Live board-level summary when nodeId is omitted */
  cardCount?: number;
  doneCount?: number;
  coreCount?: number;
  activeCount?: number;
  waitingCount?: number;
  fuzzyCount?: number;
  urgentCount?: number;
  /** Live card-level projection when nodeId is specified */
  cardTitle?: string;
  cardPath?: string[];
  cardTrail?: string[];
  cardWeight?: Weight;
  cardFlow?: FlowState;
  cardDone?: boolean;
  cardDeadline?: string;
}

export interface BoardRelationsResponse {
  boardId: string;
  backlinks: BoardBacklink[];
  portalTargets: Record<string, PortalTargetState>;
}

export interface CanvasLayer {
  nodes: CardNode[];
  edges: EdgeItem[];
  frames?: StageFrame[];
  viewport?: ViewportState;
}

export interface CardNode {
  id: string;
  /** Inline WYSIWYG HTML produced by Tiptap */
  html: string;
  /** Plain concise summary extracted from content for breadcrumbs/export */
  title: string;
  /** World top-left X coordinate (px) */
  x: number;
  /** World top-left Y coordinate (px) */
  y: number;
  /** Optional explicit world width (px, 120–640); omitted means auto-fit up to 280px */
  w?: number;
  /** Optional explicit prose window max-height (px, 22–560); omitted means auto compact up to 104px */
  h?: number;
  /** Explicit StageFrame membership ID within the same layer */
  frameId?: string;
  weight: Weight;
  flow: FlowState;
  done: boolean;
  /** Minimal flow card shape: default rounded rect, start/end pill, or chamfered decision hexagon */
  shape?: CardShape;
  /** Optional ISO date YYYY-MM-DD */
  deadline?: string;
  /** Optional ISO-8601 creation timestamp (legacy cards may omit it) */
  createdAt?: string;
  /** Optional read-only cross-board live portal reference */
  portal?: CardPortalRef;
  /** Manual branch fold state: collapses exclusive same-frame solid downstream children into this card */
  collapsed?: boolean;
  /** Recursive nested sub-canvas */
  children: CanvasLayer;
}

export interface SweptItem {
  title: string;
  path: string[];
  sweptAt: string;
  deadline?: string;
  weight: Weight;
}

export interface Board {
  id: string;
  name: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  /** Monotonic revision counter for optimistic concurrency control across devices */
  rev?: number;
  /** Coordinate/ownership schema version: 1/undefined = legacy center-anchored; 2 = top-left + explicit ownership */
  schemaVersion?: 1 | 2;
  /** Preserved audit trail of completed items cleared via "扫除已完成" for weekly review */
  sweptLog?: SweptItem[];
  root: CanvasLayer;
}

export interface SaveBoardPayload extends Partial<Board> {
  /** Optional expected server revision for optimistic lock check */
  expectedRev?: number;
  /** Optional fallback expected updatedAt timestamp when rev is absent */
  expectedUpdatedAt?: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  cardCount: number;
  doneCount?: number;
  coreCount: number;
  activeCount?: number;
  waitingCount?: number;
  fuzzyCount: number;
  urgentCount: number;
  backlinkCount?: number;
  referencedBy?: BoardBacklinkGroup[];
}

export interface SearchHit {
  boardId: string;
  boardName: string;
  archived: boolean;
  nodeId: string;
  /** Ancestor node IDs leading to the layer containing this node */
  path: string[];
  /** Human-readable ancestor titles */
  trail: string[];
  title: string;
  snippet: string;
  weight: Weight;
  flow: FlowState;
  done: boolean;
  deadline?: string;
  urgent: boolean;
  overdue: boolean;
}

export interface NestedRadar {
  total: number;
  active: number;
  core: number;
  inProgress: number;
  fuzzy: number;
  waiting: number;
  done: number;
  urgent: number;
}

export interface SelectionPaletteOps {
  selectedCount: number;
  selectedFramePinned?: boolean;
  onCycleShapeSelected?: () => void;
  onOpenDeadlineSelected?: () => void;
  onAutoLayoutSelected?: () => void;
  onGroupIntoFrameSelected?: () => void;
  onWrapIntoParentSelected?: () => void;
  onToggleFramePinnedSelected?: () => void;
}
