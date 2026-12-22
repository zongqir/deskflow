import type {
  CardShape,
  EdgeRouting,
  FlowState,
  FrameTint,
  Weight,
} from "./types.js";
import {
  extractTitleFromMarkdown,
  markdownToCardHtml,
  validateLightMarkdownSubset,
} from "./lightMarkdown.js";

export { extractTitleFromMarkdown, markdownToCardHtml, validateLightMarkdownSubset };

export type AIPlanOrb = "none" | "core" | "recede" | "active" | "fuzzy" | "waiting" | "done";

export interface AIPlanPos {
  x: number;
  y: number;
}

export interface AIPlanRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AIPlanEdge {
  id?: string;
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  routing?: EdgeRouting;
}

export interface AIPlanPortal {
  boardId: string;
  nodeId?: string;
  fallbackTitle?: string;
}

export interface AIPlanStage {
  id?: string;
  title: string;
  tint?: FrameTint;
  parent?: string;
  collapsed?: boolean;
  nodes?: string[];
  rect?: AIPlanRect;
}

export interface AIPlanLayer {
  nodes: AIPlanNode[];
  edges?: AIPlanEdge[];
  stages?: AIPlanStage[];
}

export interface AIPlanNode {
  id: string;
  md: string;
  orb?: AIPlanOrb;
  shape?: CardShape;
  deadline?: string;
  collapsed?: boolean;
  pos?: AIPlanPos;
  portal?: AIPlanPortal;
  children?: AIPlanLayer;
}

export interface AIPlan extends AIPlanLayer {
  name: string;
}

export interface AIPlanIssue {
  severity: "error" | "warning";
  path: string;
  message: string;
}

export interface AIPlanValidationResult {
  valid: boolean;
  errors: AIPlanIssue[];
  warnings: AIPlanIssue[];
}

const NODE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_ORBS = new Set<string>([
  "none",
  "core",
  "recede",
  "active",
  "fuzzy",
  "waiting",
  "done",
  "clear", // legacy alias normalized to "none"
]);
const VALID_SHAPES = new Set<string>(["rect", "pill", "decision"]);
const VALID_ROUTINGS = new Set<string>(["curve", "ortho"]);
const VALID_TINTS = new Set<string>(["none", "sky", "mint", "amber", "lavender"]);
const MAX_LAYER_DEPTH = 32;

export function orbToNodeFlags(orb?: AIPlanOrb | "clear"): {
  weight: Weight;
  flow: FlowState;
  done: boolean;
} {
  switch (orb) {
    case "core":
      return { weight: 1, flow: "none", done: false };
    case "recede":
      return { weight: -1, flow: "none", done: false };
    case "active":
      return { weight: 0, flow: "active", done: false };
    case "fuzzy":
      return { weight: 0, flow: "fuzzy", done: false };
    case "waiting":
      return { weight: 0, flow: "waiting", done: false };
    case "done":
      return { weight: 0, flow: "none", done: true };
    case "clear":
    case "none":
    default:
      return { weight: 0, flow: "none", done: false };
  }
}

export function nodeFlagsToOrb(node: {
  weight: Weight;
  flow: FlowState;
  done: boolean;
}): AIPlanOrb {
  if (node.done) return "done";
  if (node.flow === "fuzzy") return "fuzzy";
  if (node.flow === "waiting") return "waiting";
  if (node.weight === 1) return "core";
  if (node.flow === "active") return "active";
  if (node.weight === -1) return "recede";
  return "none";
}

/** Validate an AIPlan structurally (hard errors) and aesthetically (soft quality warnings). */
export function validateAIPlanStructure(plan: AIPlan): AIPlanValidationResult {
  const errors: AIPlanIssue[] = [];
  const warnings: AIPlanIssue[] = [];

  if (!plan || typeof plan !== "object") {
    errors.push({ severity: "error", path: "$", message: "plan must be a JSON/YAML object" });
    return { valid: false, errors, warnings };
  }
  const name = typeof plan.name === "string" ? plan.name.trim() : "";
  if (!name) {
    errors.push({ severity: "error", path: "name", message: "board name is required" });
  } else if ([...name].length > 160) {
    errors.push({ severity: "error", path: "name", message: "board name exceeds 160 characters" });
  }

  const globalIds = new Set<string>();

  const walkLayer = (layer: AIPlanLayer, layerPath: string, depth: number) => {
    if (depth > MAX_LAYER_DEPTH) {
      errors.push({
        severity: "error",
        path: layerPath,
        message: `nesting depth exceeds maximum (${MAX_LAYER_DEPTH})`,
      });
      return;
    }
    if (!Array.isArray(layer.nodes)) {
      errors.push({ severity: "error", path: `${layerPath}.nodes`, message: "nodes must be an array" });
      return;
    }

    if (layer.nodes.length > 12 && (!layer.stages || layer.stages.length === 0)) {
      warnings.push({
        severity: "warning",
        path: layerPath,
        message: `layer has ${layer.nodes.length} cards without stages; consider grouping or moving details into children sub-canvases`,
      });
    }

    const localIds = new Set<string>();
    const decisionIds: string[] = [];

    for (let i = 0; i < layer.nodes.length; i++) {
      const n = layer.nodes[i];
      const np = `${layerPath}.nodes[${i}]`;
      if (!n || typeof n !== "object") {
        errors.push({ severity: "error", path: np, message: "node must be an object" });
        continue;
      }
      if (typeof n.id !== "string" || !NODE_ID_RE.test(n.id)) {
        errors.push({
          severity: "error",
          path: `${np}.id`,
          message: `invalid node id "${String(n.id ?? "")}" (use 1-64 chars of a-zA-Z0-9_-)`,
        });
      } else {
        if (globalIds.has(n.id)) {
          errors.push({
            severity: "error",
            path: `${np}.id`,
            message: `duplicate node id "${n.id}" (node IDs must be unique across the whole board)`,
          });
        }
        globalIds.add(n.id);
        localIds.add(n.id);
      }

      const hasPortal = Boolean(n.portal && typeof n.portal === "object");
      if (hasPortal) {
        const p = n.portal!;
        if (typeof p.boardId !== "string" || !NODE_ID_RE.test(p.boardId)) {
          errors.push({ severity: "error", path: `${np}.portal.boardId`, message: "invalid portal boardId" });
        }
        if (p.nodeId !== undefined && p.nodeId !== "" && (typeof p.nodeId !== "string" || !NODE_ID_RE.test(p.nodeId))) {
          errors.push({ severity: "error", path: `${np}.portal.nodeId`, message: "invalid portal nodeId" });
        }
        if (p.fallbackTitle !== undefined && (typeof p.fallbackTitle !== "string" || [...p.fallbackTitle].length > 240)) {
          errors.push({ severity: "error", path: `${np}.portal.fallbackTitle`, message: "invalid portal fallbackTitle" });
        }
      }

      if (typeof n.md !== "string" || n.md.trim().length === 0) {
        if (!hasPortal) {
          errors.push({ severity: "error", path: `${np}.md`, message: "node md content is required" });
        }
      } else {
        const mdErr = validateLightMarkdownSubset(n.md);
        if (mdErr) {
          errors.push({ severity: "error", path: `${np}.md`, message: mdErr });
        }
        const trimmedMd = n.md.trim();
        const lineCount = trimmedMd.split(/\r?\n/).length;
        if ([...trimmedMd].length > 160 || lineCount > 5) {
          warnings.push({
            severity: "warning",
            path: `${np}.md`,
            message: `card "${n.id}" has ${[...trimmedMd].length} chars / ${lineCount} lines; keep cards crisp and move detail into children`,
          });
        }
      }

      if (n.orb !== undefined && !VALID_ORBS.has(n.orb)) {
        errors.push({ severity: "error", path: `${np}.orb`, message: `invalid orb "${String(n.orb)}"` });
      }
      if (n.shape !== undefined && !VALID_SHAPES.has(n.shape)) {
        errors.push({ severity: "error", path: `${np}.shape`, message: `invalid shape "${String(n.shape)}"` });
      }
      if (n.shape === "decision" && typeof n.id === "string") {
        decisionIds.push(n.id);
      }
      if (n.deadline !== undefined && n.deadline !== "" && !ISO_DATE_RE.test(n.deadline)) {
        errors.push({
          severity: "error",
          path: `${np}.deadline`,
          message: `invalid deadline "${n.deadline}" (must be ISO YYYY-MM-DD)`,
        });
      }
      if (n.collapsed !== undefined && typeof n.collapsed !== "boolean") {
        errors.push({
          severity: "error",
          path: `${np}.collapsed`,
          message: "collapsed must be a boolean",
        });
      }
      if (n.pos !== undefined) {
        if (
          typeof n.pos !== "object" ||
          !Number.isFinite(n.pos.x) ||
          !Number.isFinite(n.pos.y)
        ) {
          errors.push({ severity: "error", path: `${np}.pos`, message: "pos requires finite x and y" });
        }
      }
      if (n.children !== undefined) {
        walkLayer(n.children, `${np}.children`, depth + 1);
      }
    }

    const outEdgesByNode = new Map<string, AIPlanEdge[]>();
    const edges = layer.edges ?? [];
    if (!Array.isArray(edges)) {
      errors.push({ severity: "error", path: `${layerPath}.edges`, message: "edges must be an array" });
    } else {
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const ep = `${layerPath}.edges[${i}]`;
        if (!e || typeof e !== "object") {
          errors.push({ severity: "error", path: ep, message: "edge must be an object" });
          continue;
        }
        if (!localIds.has(e.from)) {
          errors.push({
            severity: "error",
            path: `${ep}.from`,
            message: `unknown edge source "${String(e.from ?? "")}" in layer ${layerPath}`,
          });
        }
        if (!localIds.has(e.to)) {
          errors.push({
            severity: "error",
            path: `${ep}.to`,
            message: `unknown edge target "${String(e.to ?? "")}" in layer ${layerPath}`,
          });
        }
        if (e.from && e.from === e.to) {
          errors.push({ severity: "error", path: ep, message: `self-loop edge on "${e.from}" is not allowed` });
        }
        if (e.routing !== undefined && !VALID_ROUTINGS.has(e.routing)) {
          errors.push({ severity: "error", path: `${ep}.routing`, message: `invalid routing "${String(e.routing)}"` });
        }
        if (e.label && [...e.label].length > 240) {
          errors.push({ severity: "error", path: `${ep}.label`, message: "edge label exceeds 240 chars" });
        }
        if (e.from) {
          const list = outEdgesByNode.get(e.from) ?? [];
          list.push(e);
          outEdgesByNode.set(e.from, list);
        }
      }
    }

    for (const decId of decisionIds) {
      const outs = outEdgesByNode.get(decId) ?? [];
      if (outs.length < 2) {
        warnings.push({
          severity: "warning",
          path: layerPath,
          message: `decision node "${decId}" has ${outs.length} outgoing edge(s); expected >= 2 labeled branches`,
        });
      } else if (outs.some((e) => !e.label || !e.label.trim())) {
        warnings.push({
          severity: "warning",
          path: layerPath,
          message: `decision node "${decId}" has unlabeled branch edge(s); short branch labels improve readability`,
        });
      }
    }

    const stages = layer.stages ?? [];
    if (!Array.isArray(stages)) {
      errors.push({ severity: "error", path: `${layerPath}.stages`, message: "stages must be an array" });
    } else {
      const stageParentById = new Map<string, string | undefined>();
      const childStageCount = new Map<string, number>();
      for (const st of stages) {
        if (st && typeof st === "object" && typeof st.id === "string" && st.id.trim()) {
          stageParentById.set(st.id.trim(), typeof st.parent === "string" && st.parent.trim() ? st.parent.trim() : undefined);
        }
        if (st && typeof st === "object" && typeof st.parent === "string" && st.parent.trim()) {
          const pid = st.parent.trim();
          childStageCount.set(pid, (childStageCount.get(pid) ?? 0) + 1);
        }
      }
      const claimed = new Set<string>();
      for (let i = 0; i < stages.length; i++) {
        const st = stages[i];
        const sp = `${layerPath}.stages[${i}]`;
        if (!st || typeof st !== "object") {
          errors.push({ severity: "error", path: sp, message: "stage must be an object" });
          continue;
        }
        if (typeof st.title !== "string" || [...st.title].length > 240) {
          errors.push({ severity: "error", path: `${sp}.title`, message: "invalid stage title" });
        }
        if (st.tint !== undefined && !VALID_TINTS.has(st.tint)) {
          errors.push({ severity: "error", path: `${sp}.tint`, message: `invalid stage tint "${String(st.tint)}"` });
        }
        if (st.parent !== undefined && st.parent !== "") {
          const pid = typeof st.parent === "string" ? st.parent.trim() : "";
          if (!pid || !stageParentById.has(pid)) {
            errors.push({ severity: "error", path: `${sp}.parent`, message: `unknown parent stage "${String(st.parent)}"` });
          } else if (st.id && pid === st.id.trim()) {
            errors.push({ severity: "error", path: `${sp}.parent`, message: `stage "${st.id}" cannot parent itself` });
          } else if (stageParentById.get(pid)) {
            errors.push({ severity: "error", path: `${sp}.parent`, message: `stage nesting exceeds max depth 2 (parent "${pid}" already nested)` });
          }
        }
        const stNodes = st.nodes ?? [];
        const hasChildStage = Boolean(st.id && (childStageCount.get(st.id.trim()) ?? 0) > 0);
        if (!Array.isArray(stNodes) || (stNodes.length === 0 && !hasChildStage)) {
          errors.push({ severity: "error", path: `${sp}.nodes`, message: "stage requires at least one node id" });
          continue;
        }
        for (const nid of stNodes) {
          if (!localIds.has(nid)) {
            errors.push({
              severity: "error",
              path: `${sp}.nodes`,
              message: `unknown stage node "${String(nid)}" in stage "${st.title}"`,
            });
          } else if (claimed.has(nid)) {
            errors.push({
              severity: "error",
              path: `${sp}.nodes`,
              message: `node "${nid}" is assigned to multiple stages`,
            });
          } else {
            claimed.add(nid);
          }
        }
      }
    }
  };

  walkLayer(plan, "root", 0);
  return { valid: errors.length === 0, errors, warnings };
}
