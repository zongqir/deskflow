import type {
  CanvasLayer,
  CardNode,
  CardShape,
  EdgeItem,
  FlowState,
  FrameTint,
  Weight,
} from "./types.js";
import type { AuthUserInfo } from "./contracts.js";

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
  collapsed?: boolean;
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
  collapsed?: boolean;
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

export type BootstrapUser = AuthUserInfo | null;
