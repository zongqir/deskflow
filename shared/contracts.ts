import type {
  Board,
  BoardBacklink,
  BoardRelationsResponse,
  BoardSummary,
  CanvasLayer,
  CardNode,
  CardPortalRef,
  CardShape,
  EdgeItem,
  EdgeRouting,
  FlowState,
  FrameTint,
  PortalTargetState,
  SearchHit,
  SweptItem,
  Weight,
} from "./types.js";
export type { BoardBacklink, BoardRelationsResponse, CardPortalRef, PortalTargetState };
import type { AIPlan, AIPlanNode, AIPlanOrb, AIPlanPos, AIPlanRect } from "./aiPlan.js";

// --- Shared API Request Types (JSON wire contract with Go backend & contracts/board.schema.json) ---

export interface LoginRequest {
  username: string;
  password: string;
}

export interface CreateBoardRequest {
  name?: string;
}

export interface SetActiveBoardRequest {
  id: string;
}

export interface QuickDoneRequest {
  path: string[];
  nodeId: string;
  done?: boolean;
  expectedRev?: number;
}

export interface SaveBoardRequest {
  id?: string;
  name?: string;
  archived?: boolean;
  createdAt?: string;
  updatedAt?: string;
  rev?: number;
  expectedRev?: number;
  expectedUpdatedAt?: string;
  sweptLog?: SweptItem[];
  root?: CanvasLayer;
}

// --- Shared API Response Types ---

export interface AuthUserInfo {
  id: string;
  label: string;
}

export interface HealthResponse {
  ok: true;
}

export interface AuthMeResponse {
  authEnabled: boolean;
  authenticated: boolean;
  user: AuthUserInfo | null;
}

export interface LoginResponse {
  ok: boolean;
  user: AuthUserInfo | null;
}

export interface OkResponse {
  ok: boolean;
}

export interface ListBoardsResponse {
  activeBoardId: string | null;
  boards: BoardSummary[];
}

export interface BoardMutationResponse {
  board: Board;
  summary: BoardSummary;
}

export interface QuickDoneResponse {
  board: Board;
  summary: BoardSummary;
  done: boolean;
}

export interface SearchResponse {
  query: string;
  hits: SearchHit[];
}

export type WorkspaceTriageBucket = "clarify" | "urgent" | "actionable" | "blocked";

export interface WorkspaceTriageItem {
  boardId: string;
  boardName: string;
  nodeId: string;
  path: string[];
  trail: string[];
  title: string;
  bucket: WorkspaceTriageBucket;
  weight: Weight;
  flow: FlowState;
  deadline?: string;
  deadlineDiffDays?: number;
  blockedDownstream: number;
  isBottleneck: boolean;
  blockerTitles: string[];
  blockedByAncestor: boolean;
  inDependencyFlow: boolean;
  activeSubCount: number;
}

export interface WorkspaceTriageResponse {
  clarify: WorkspaceTriageItem[];
  urgent: WorkspaceTriageItem[];
  actionable: WorkspaceTriageItem[];
  blocked: WorkspaceTriageItem[];
  boardCount: number;
  omittedLowSignalCount: number;
}

export interface ConflictPayload {
  conflict?: boolean;
  board?: Board;
  summary?: BoardSummary;
  error?: string;
}

// --- AI Plan & Surgical Patch API Contracts ---

export interface BoardMetaResponse {
  id: string;
  name: string;
  rev: number;
  updatedAt: string;
  archived: boolean;
}

export interface CreateFromPlanRequest {
  plan: AIPlan;
  activate?: boolean;
}

export interface CreateFromPlanResponse {
  board: Board;
  summary: BoardSummary;
  warnings?: Array<{ path: string; message: string }>;
}

export type BoardPatchOp =
  | {
      op: "update_node";
      path: string[];
      nodeId: string;
      md?: string;
      appendMd?: string;
      orb?: AIPlanOrb;
      shape?: CardShape;
      deadline?: string | null;
      frameId?: string;
      portal?: AIPlanNode["portal"] | null;
    }
  | {
      op: "add_node";
      path: string[];
      node: AIPlanNode;
      pos?: AIPlanPos;
    }
  | {
      op: "delete_node";
      path: string[];
      nodeId: string;
    }
  | {
      op: "upsert_edge";
      path: string[];
      edge: {
        id?: string;
        from: string;
        to: string;
        label?: string;
        dashed?: boolean;
        routing?: EdgeRouting;
      };
    }
  | {
      op: "delete_edge";
      path: string[];
      edgeId?: string;
      from?: string;
      to?: string;
    }
  | {
      op: "upsert_stage";
      path: string[];
      stage: {
        id?: string;
        title: string;
        tint?: FrameTint;
        pinned?: boolean;
        parentFrameId?: string;
        parent?: string;
        collapsed?: boolean;
        rect: AIPlanRect;
      };
    }
  | {
      op: "delete_stage";
      path: string[];
      stageId: string;
    }
  | {
      op: "set_archived";
      archived: boolean;
    };

export interface BoardPatchRequest {
  expectedRev?: number;
  ops: BoardPatchOp[];
}

export interface BoardPatchResponse {
  board: Board;
  summary: BoardSummary;
  applied: number;
}

export interface ApiTokenInfo {
  id: string;
  label: string;
  prefix: string;
  createdAt?: string;
  lastUsedAt?: string;
  source: "ui" | "env";
}

export interface ListTokensResponse {
  tokens: ApiTokenInfo[];
}

export interface CreateTokenResponse {
  token: ApiTokenInfo;
  secret: string;
}

// --- Web UI Async AI Generation & Source Traceability Contracts ---

export const AI_MAX_PROMPT_CHARS = 20000;
export const AI_MAX_EXPAND_CHARS = 12000;

export type AIJobMode = "board" | "expand_node" | "patch_layer";

export interface AILayerNodeSummary {
  id: string;
  title: string;
  text?: string;
  orb?: string;
  shape?: string;
  frameId?: string;
}

export interface AILayerEdgeSummary {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface AILayerFrameSummary {
  id: string;
  title: string;
  tint?: string;
}

export interface AILayerContext {
  nodes: AILayerNodeSummary[];
  edges?: AILayerEdgeSummary[];
  frames?: AILayerFrameSummary[];
  selectedIds?: string[];
}

export interface AICompiledPatchAddNode {
  node: CardNode;
  stageId?: string;
  afterNodeId?: string;
}

export interface AICompiledPatchUpdateNode {
  id: string;
  html?: string;
  title?: string;
  appendHtml?: string;
  weight?: Weight;
  flow?: FlowState;
  done?: boolean;
  shape?: CardShape | "";
  deadline?: string;
}

export interface AICompiledPatchAddStage {
  id: string;
  title: string;
  tint?: FrameTint;
  parentFrameId?: string;
  collapsed?: boolean;
  nodes: string[];
}

export interface AIPatchResult {
  summary: string;
  addNodes: AICompiledPatchAddNode[];
  updateNodes: AICompiledPatchUpdateNode[];
  addEdges: EdgeItem[];
  removeEdges: Array<{ from: string; to: string }>;
  addStages: AICompiledPatchAddStage[];
}

export interface AIStatusResponse {
  enabled: boolean;
  model?: string;
  dailyLimit: number;
  remaining: number;
  pendingJobs?: AIJobSnapshot[];
}

export interface AIStartJobRequest {
  mode: AIJobMode;
  prompt: string;
  boardName?: string;
  targetBoardId?: string;
  targetPath?: string[];
  parentNodeTitle?: string;
  parentNodeText?: string;
  siblings?: string[];
  existingIds?: string[];
  layerContext?: AILayerContext;
}

export interface AIGeneratedResult {
  name: string;
  layer: CanvasLayer;
  stageMembers?: Record<string, string[]>;
  patch?: AIPatchResult;
  model: string;
  warnings?: Array<{ severity: string; path: string; message: string }>;
}

export interface AIJobSnapshot {
  id: string;
  status: "pending" | "running" | "done" | "error" | "canceled";
  stage?: string;
  mode: AIJobMode;
  targetBoardId?: string;
  targetPath?: string[];
  promptPreview?: string;
  sourcePrompt?: string;
  claimed?: boolean;
  model?: string;
  error?: string;
  result?: AIGeneratedResult;
  createdAt: string;
  updatedAt: string;
  quotaLimit: number;
  quotaRemaining: number;
}

export interface AIJobResponse {
  job: AIJobSnapshot;
}

export interface BoardSourceRecord {
  id: string;
  mode: AIJobMode | "note";
  title: string;
  content: string;
  summary?: string;
  model?: string;
  createdAt: string;
}

export interface CreateBoardSourceRequest {
  mode: AIJobMode | "note";
  title: string;
  content: string;
  summary?: string;
  model?: string;
}

export interface BoardSourcesResponse {
  sources: BoardSourceRecord[];
}

export interface AddBoardSourceResponse {
  source: BoardSourceRecord;
  sources: BoardSourceRecord[];
}

export interface BoardSnapshotMeta {
  id: string;
  boardId: string;
  rev: number;
  name: string;
  cardCount: number;
  reason: string;
  createdAt: string;
}

export interface ListBoardSnapshotsResponse {
  snapshots: BoardSnapshotMeta[];
}

export interface TrashBoardItem {
  trashId: string;
  boardId: string;
  name: string;
  cardCount: number;
  deletedAt: string;
}

export interface ListTrashResponse {
  items: TrashBoardItem[];
}

export interface ReorderBoardsResponse {
  ok: boolean;
  boards: BoardSummary[];
}

export interface TransferCardsRequest {
  path: string[];
  nodeIds: string[];
  targetBoardId: string;
  sourceExpectedRev?: number;
}

export interface TransferCardsResponse {
  sourceBoard: Board;
  targetBoard?: Board;
  sourceSummary: BoardSummary;
  targetSummary: BoardSummary;
  movedCount: number;
}

export interface ImportWorkspaceZipResponse {
  importedCount: number;
  activeBoard: Board;
  activeSummary: BoardSummary;
  boards: BoardSummary[];
}

export interface DiagnosticsResponse {
  buildTag: string;
  uptimeSec: number;
  goVersion: string;
  goroutines: number;
  heapAllocMB: number;
  heapInuseMB: number;
  sysMB: number;
  numGC: number;
  sseClients: number;
  storagePools: number;
  cachedBoards: number;
  aiEnabled: boolean;
}

export interface BootstrapResponse {
  authEnabled: boolean;
  authenticated: boolean;
  user: AuthUserInfo | null;
  activeBoardId?: string | null;
  boards?: BoardSummary[];
  boardId?: string | null;
  board?: Board | null;
  boardUnchanged?: boolean;
  sources?: BoardSourceRecord[];
  aiStatus?: AIStatusResponse;
}
