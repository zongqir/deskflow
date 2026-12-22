import type React from "react";
import type {
  BoardRelationsResponse,
  BoardSummary,
  CanvasLayer,
  CardNode,
  CardShape,
  EdgeItem,
  FrameTint,
  OrbKind,
  PortSide,
  ViewportState,
} from "../../shared/types.js";
import type { BranchSide } from "../domain/branchLayout.js";
import type { CardResizeMeta } from "../domain/cardBox.js";
import type { computeCurvedEdge, Point, SmoothPanToFn } from "../domain/geometry.js";
import type { ResolvedLayerGeometry } from "../domain/layerGeometry.js";
import type { CanvasLens, LayerTopologyAnalysis } from "../domain/topology.js";
import { getLocale, t, type Locale } from "../../shared/i18n/index.js";

export type CurvedEdgeGeometry = NonNullable<ReturnType<typeof computeCurvedEdge>>;

export interface CanvasRuntimeState {
  layer: CanvasLayer;
  resolved: ResolvedLayerGeometry;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>;
  parallelSpreadMap: ReadonlyMap<string, Point>;
  activeOrb: OrbKind | null;
}

export function getFrameTintOptions(locale: Locale = getLocale()): Array<{ id: FrameTint; label: string }> {
  return [
    { id: "none", label: t("tint.none", undefined, locale) },
    { id: "sky", label: t("tint.sky", undefined, locale) },
    { id: "mint", label: t("tint.mint", undefined, locale) },
    { id: "amber", label: t("tint.amber", undefined, locale) },
    { id: "lavender", label: t("tint.lavender", undefined, locale) },
  ];
}

export const FRAME_TINT_OPTIONS: Array<{ id: FrameTint; label: string }> = [
  { id: "none", label: "None" },
  { id: "sky", label: "Sky" },
  { id: "mint", label: "Mint" },
  { id: "amber", label: "Amber" },
  { id: "lavender", label: "Lavender" },
];

export interface LiveLinkState {
  fromId: string;
  side: PortSide;
  toScreen: Point;
  hoveredId: string | null;
  hoveredSide: PortSide | null;
  spawnReady: boolean;
}

export interface LiveSpawnGhost {
  x: number;
  y: number;
  hw: number;
  hh: number;
}

export type FrameResizeDir = "n" | "s" | "e" | "w" | "se";

export interface FrameMovePreview {
  frameId: string;
  x: number;
  y: number;
  carriedNodes: Map<string, Point>;
}

export interface FrameResizePreview {
  frameId: string;
  rect: { x: number; y: number; w: number; h: number };
}

export interface RenderedEdgeItem {
  edge: EdgeItem;
  geom: CurvedEdgeGeometry;
  done: boolean;
  dimmed: boolean;
}

export interface RenderedMacroEdgeItem {
  id: string;
  geom: CurvedEdgeGeometry;
  count: number;
  done: boolean;
  hasBlocked: boolean;
  dashed: boolean;
  dimmed?: boolean;
  label?: string;
}

export interface InfiniteCanvasUiState {
  layerAnim: "in" | "out" | "fade" | null;
  selectedIds: Set<string>;
  editingId: string | null;
  editOverrideText: string | null;
  newEditingId: string | null;
  focusOnly: boolean;
  canvasLens?: CanvasLens;
  layerTopology?: LayerTopologyAnalysis | null;
  spotlightNodeId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  activeOrb: OrbKind | null;
  attachedOrbs?: Set<OrbKind>;
  poppedId: string | null;
  poppedKind?: OrbKind | null;
  aiReviewAddedIds?: Set<string> | null;
  aiReviewUpdatedIds?: Set<string> | null;
  hasMasthead?: boolean;
  isMobile?: boolean;
  theme?: "day" | "night";
  disableViewportCulling?: boolean;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
}

export interface InfiniteCanvasViewOps {
  onViewportChange: (next: ViewportState) => void;
  onSelectIds: (ids: Set<string>) => void;
  onFitView?: () => void;
  onResetZoom100?: () => void;
  onToggleMobileZoom?: () => void;
  onSpaceHeldChange?: (held: boolean) => void;
}

export type ResizeNodeMeta = CardResizeMeta;

export interface InfiniteCanvasNodeOps {
  onStartEdit: (nodeId: string) => void;
  onCommitEdit: (nodeId: string, html: string) => void;
  onCancelEdit: (nodeId: string) => void;
  onTabBranch: (nodeId: string, html: string, side?: BranchSide) => void;
  onToggleReadCheckbox: (nodeId: string, html: string) => void;
  onCreateCardAt: (wx: number, wy: number) => void;
  onSpawnFromPort: (fromNode: CardNode, side: PortSide, dropWorld?: Point) => void;
  onCommitMoveNodes: (
    positions: Map<string, Point>,
    frameAssignments?: Map<string, string | null>
  ) => void;
  onResizeNode?: (
    nodeId: string,
    nextSize: { w?: number | null; h?: number | null },
    meta?: ResizeNodeMeta
  ) => void;
  onPromoteHoverChange: (depth: number | null) => void;
  onPromoteNodesToAncestor: (targetDepth: number, ids: string[]) => void;
  onAbsorbNodesIntoCard: (targetCardId: string, ids: string[]) => void;
  onSetShape: (nodeId: string, shape: CardShape) => void;
  onCycleShape: (nodeId: string) => void;
  onCycleShapeBatch: (ids: string[]) => void;
  onAutoLayoutBatch: (ids: string[]) => void;
  onAlignNodesBatch: (ids: string[]) => void;
  onWrapNodesIntoParent: (ids: string[]) => void;
  onGroupIntoFrame: (tint?: FrameTint) => void;
  onToggleSpotlight: (nodeId: string) => void;
  onToggleNodeCollapsed?: (nodeId: string) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onDeleteNodes: (ids: string[]) => void;
  onTransferNodes?: (ids: string[]) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onSetDeadline: (nodeId: string, iso: string | undefined) => void;
  onOpenDeadlineBatch: (ids: string[], rect: DOMRect) => void;
  onStampNode: (nodeId: string) => void;
  onClickOrb?: (kind: OrbKind) => void;
  onClearStamp: () => void;
  onOpenPortal?: (node: CardNode) => void;
  onRebindPortal?: (nodeId: string) => void;
  onConvertPortalToCard?: (nodeId: string) => void;
  onRestorePortalTrash?: (trashId: string, nodeId: string) => void;
  onOpenPortalPickerForNode?: (nodeId: string) => void;
}

export interface InfiniteCanvasEdgeOps {
  onToggleEdge: (fromId: string, toId: string, fromSide?: PortSide, toSide?: PortSide) => void;
  onUpdateEdgeLabel: (edgeId: string, label: string) => void;
  onToggleEdgeRouting: (edgeId: string) => void;
  onToggleEdgeDashed: (edgeId: string) => void;
  onBendEdge: (edgeId: string, bend: { x: number; y: number }) => void;
  onResetEdgeBend: (edgeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
}

export interface InfiniteCanvasFrameOps {
  onMoveFrame: (
    frameId: string,
    rect: { x: number; y: number; w: number; h: number },
    carriedNodes: Map<string, Point>,
    carriedFrames?: Map<string, Point>
  ) => void;
  onResizeFrame: (frameId: string, rect: { x: number; y: number; w: number; h: number }) => void;
  onFitFrameToContent?: (frameId: string) => void;
  onRenameFrame: (frameId: string, title: string) => void;
  onSetFrameTint: (frameId: string, tint: FrameTint) => void;
  onToggleFramePinned?: (frameId: string) => void;
  onToggleFrameCollapsed?: (frameId: string) => void;
  onCreateEmptyFrame?: () => void;
  onDeleteFrame: (frameId: string) => void;
}

export interface InfiniteCanvasProps {
  layer: CanvasLayer;
  viewport: ViewportState;
  viewportRef: React.MutableRefObject<ViewportState>;
  zoomPctRef?: React.RefObject<HTMLSpanElement | null>;
  smoothPanToRef?: React.MutableRefObject<SmoothPanToFn | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  emptySlot?: React.ReactNode;
  ui: InfiniteCanvasUiState;
  viewOps: InfiniteCanvasViewOps;
  nodeOps: InfiniteCanvasNodeOps;
  edgeOps: InfiniteCanvasEdgeOps;
  frameOps: InfiniteCanvasFrameOps;
}
