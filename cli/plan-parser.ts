import { parseDocument } from "yaml";
import {
  extractTitleFromMarkdown,
  markdownToCardHtml,
  orbToNodeFlags,
  validateAIPlanStructure,
  type AIPlan,
  type AIPlanEdge,
  type AIPlanLayer,
  type AIPlanNode,
  type AIPlanStage,
  type AIPlanValidationResult,
} from "../shared/aiPlan.js";
import type { CanvasLayer, CardNode, EdgeItem, StageFrame } from "../shared/types.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import { computeSpatialSummary, type SpatialSummary } from "../src/domain/aiDiff.js";

const SHORTHAND_EDGE_RE =
  /^\s*([a-zA-Z0-9_-]{1,64})\s*(->|-->|-\.->|-\.-\.>)\s*([a-zA-Z0-9_-]{1,64})(?:\s*[:：]\s*(.*))?\s*$/;

export interface ParsedPlanResult {
  plan: AIPlan;
  validation: AIPlanValidationResult;
}

export interface LayoutPlanSummary {
  plan: AIPlan;
  totalNodes: number;
  rootSpatial: SpatialSummary;
  stageCount: number;
}

export function parseEdgeShorthand(raw: string): AIPlanEdge | null {
  const m = raw.match(SHORTHAND_EDGE_RE);
  if (!m) return null;
  const from = m[1];
  const arrow = m[2];
  const to = m[3];
  const label = m[4]?.trim();
  const dashed = arrow.includes(".");
  return {
    from,
    to,
    ...(label ? { label } : {}),
    ...(dashed ? { dashed: true } : {}),
  };
}

function normalizeLayer(raw: unknown, layerPath: string, parseErrors: string[]): AIPlanLayer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    parseErrors.push(`${layerPath}: must be an object`);
    return { nodes: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  if (!Array.isArray(obj.nodes)) {
    parseErrors.push(`${layerPath}.nodes: must be an array`);
  }

  const nodes: AIPlanNode[] = rawNodes.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      parseErrors.push(`${layerPath}.nodes[${idx}]: must be an object`);
      return { id: "", md: "" };
    }
    const nObj = item as Record<string, unknown>;
    const node: AIPlanNode = {
      id: typeof nObj.id === "string" ? nObj.id.trim() : String(nObj.id ?? ""),
      md: typeof nObj.md === "string" ? nObj.md : "",
    };
    if (nObj.orb !== undefined) node.orb = nObj.orb as AIPlanNode["orb"];
    if (nObj.shape !== undefined) node.shape = nObj.shape as AIPlanNode["shape"];
    if (nObj.deadline !== undefined && nObj.deadline !== null && nObj.deadline !== "") {
      node.deadline = String(nObj.deadline).trim();
    }
    if (typeof nObj.collapsed === "boolean" && nObj.collapsed) {
      node.collapsed = true;
    }
    if (nObj.pos !== undefined) node.pos = nObj.pos as AIPlanNode["pos"];
    if (nObj.portal && typeof nObj.portal === "object" && !Array.isArray(nObj.portal)) {
      const pObj = nObj.portal as Record<string, unknown>;
      node.portal = {
        boardId: typeof pObj.boardId === "string" ? pObj.boardId.trim() : "",
        ...(typeof pObj.nodeId === "string" && pObj.nodeId.trim() ? { nodeId: pObj.nodeId.trim() } : {}),
        ...(typeof pObj.fallbackTitle === "string" && pObj.fallbackTitle.trim()
          ? { fallbackTitle: pObj.fallbackTitle.trim() }
          : {}),
      };
      if (!node.md.trim()) {
        node.md = node.portal.fallbackTitle || node.portal.boardId;
      }
    }
    if (nObj.children !== undefined && nObj.children !== null) {
      node.children = normalizeLayer(nObj.children, `${layerPath}.nodes[${idx}].children`, parseErrors);
    }
    return node;
  });

  const edges: AIPlanEdge[] = [];
  if (obj.edges !== undefined && obj.edges !== null) {
    if (!Array.isArray(obj.edges)) {
      parseErrors.push(`${layerPath}.edges: must be an array`);
    } else {
      for (let i = 0; i < obj.edges.length; i++) {
        const entry = obj.edges[i];
        if (typeof entry === "string") {
          const parsed = parseEdgeShorthand(entry);
          if (!parsed) {
            parseErrors.push(
              `${layerPath}.edges[${i}]: invalid edge shorthand ${JSON.stringify(entry)} (expected "a -> b : label" or "a -.-> b : label")`
            );
          } else {
            edges.push(parsed);
          }
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const objEntry = entry as Record<string, unknown>;
          const keys = Object.keys(objEntry);
          if (keys.length === 1 && keys[0] !== "from" && keys[0] !== "to") {
            const reconstructed = `${keys[0]} : ${String(objEntry[keys[0]] ?? "")}`;
            const parsed = parseEdgeShorthand(reconstructed);
            if (parsed) {
              edges.push(parsed);
              continue;
            }
          }
          edges.push(entry as AIPlanEdge);
        } else {
          parseErrors.push(`${layerPath}.edges[${i}]: must be a shorthand string or edge object`);
        }
      }
    }
  }

  const stages: AIPlanStage[] = [];
  if (obj.stages !== undefined && obj.stages !== null) {
    if (!Array.isArray(obj.stages)) {
      parseErrors.push(`${layerPath}.stages: must be an array`);
    } else {
      for (let i = 0; i < obj.stages.length; i++) {
        const st = obj.stages[i];
        if (!st || typeof st !== "object" || Array.isArray(st)) {
          parseErrors.push(`${layerPath}.stages[${i}]: must be an object`);
          continue;
        }
        stages.push(st as AIPlanStage);
      }
    }
  }

  return {
    nodes,
    ...(edges.length > 0 ? { edges } : {}),
    ...(stages.length > 0 ? { stages } : {}),
  };
}

/** Parse YAML or JSON AI plan text, expanding shorthand edges and validating structure + quality. */
export function parseAndValidatePlanText(rawText: string): ParsedPlanResult {
  const doc = parseDocument(rawText, { prettyErrors: true });
  if (doc.errors.length > 0) {
    const errors = doc.errors.map((e) => ({
      severity: "error" as const,
      path: e.linePos?.[0] ? `line ${e.linePos[0].line}:${e.linePos[0].col}` : "syntax",
      message: e.message.split("\n")[0] || e.message,
    }));
    return {
      plan: { name: "", nodes: [] },
      validation: { valid: false, errors, warnings: [] },
    };
  }

  const jsVal = doc.toJS();
  if (!jsVal || typeof jsVal !== "object" || Array.isArray(jsVal)) {
    return {
      plan: { name: "", nodes: [] },
      validation: {
        valid: false,
        errors: [{ severity: "error", path: "$", message: "top-level document must be a mapping/object" }],
        warnings: [],
      },
    };
  }

  const rootObj = jsVal as Record<string, unknown>;
  const parseErrors: string[] = [];
  const layer = normalizeLayer(rootObj, "root", parseErrors);
  const plan: AIPlan = {
    name: typeof rootObj.name === "string" ? rootObj.name.trim() : "",
    ...layer,
  };

  const validation = validateAIPlanStructure(plan);
  if (parseErrors.length > 0) {
    const extra = parseErrors.map((msg) => ({
      severity: "error" as const,
      path: "parse",
      message: msg,
    }));
    return {
      plan,
      validation: {
        valid: false,
        errors: [...extra, ...validation.errors],
        warnings: validation.warnings,
      },
    };
  }
  return { plan, validation };
}

function buildTempLayerForLayout(layer: AIPlanLayer): {
  canvas: CanvasLayer;
  stageMembers: Map<string, string[]>;
} {
  const nodes: CardNode[] = layer.nodes.map((n, idx) => {
    const flags = orbToNodeFlags(n.orb);
    const html = markdownToCardHtml(n.md);
    const title = extractTitleFromMarkdown(n.md);
    const subNodes = n.children?.nodes ?? [];
    return {
      id: n.id,
      html,
      title,
      // Deterministic reading-order seed so sibling & root order follows authored order
      x: n.pos?.x ?? 0,
      y: n.pos?.y ?? idx * 10,
      weight: flags.weight,
      flow: flags.flow,
      done: flags.done,
      shape: n.shape,
      deadline: n.deadline,
      ...(n.portal ? { portal: { ...n.portal } } : {}),
      children: {
        nodes: subNodes.map((c) => ({
          id: c.id,
          html: "<p></p>",
          title: c.id,
          x: 0,
          y: 0,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        })),
        edges: [],
      },
    };
  });

  const edges: EdgeItem[] = (layer.edges ?? []).map((e, idx) => ({
    id: e.id || `e-${e.from}-${e.to}-${idx + 1}`,
    from: e.from,
    to: e.to,
    label: e.label,
    dashed: e.dashed,
    routing: e.routing,
  }));

  const stageMembers = new Map<string, string[]>();
  const nodeFrameMap = new Map<string, string>();
  const frames: StageFrame[] = (layer.stages ?? []).map((st, idx) => {
    const id = st.id || `st-${idx + 1}`;
    const stNodes = st.nodes ?? [];
    if (stNodes.length > 0) stageMembers.set(id, [...stNodes]);
    for (const nid of stNodes) nodeFrameMap.set(nid, id);
    return {
      id,
      title: st.title,
      tint: st.tint,
      ...(st.parent ? { parentFrameId: st.parent } : {}),
      ...(st.collapsed ? { collapsed: true } : {}),
      x: st.rect?.x ?? 0,
      y: st.rect?.y ?? 0,
      w: st.rect?.w ?? 180,
      h: st.rect?.h ?? 110,
    };
  });
  for (const node of nodes) {
    const fid = nodeFrameMap.get(node.id);
    if (fid) node.frameId = fid;
  }

  return {
    canvas: {
      nodes,
      edges,
      ...(frames.length > 0 ? { frames } : {}),
    },
    stageMembers,
  };
}

/** Recursively compute zero-overlap coordinates and fitted stage rects for every layer of an AIPlan. */
export async function layoutAIPlan(input: AIPlan): Promise<LayoutPlanSummary> {
  const plan: AIPlan = structuredClone(input);
  let totalNodes = 0;

  const layoutRecursive = async (layer: AIPlanLayer): Promise<CanvasLayer> => {
    totalNodes += layer.nodes.length;
    for (const n of layer.nodes) {
      if (n.children && n.children.nodes.length > 0) {
        await layoutRecursive(n.children);
      }
    }

    const { canvas, stageMembers } = buildTempLayerForLayout(layer);
    const hasStages = stageMembers.size > 0;
    if (canvas.nodes.length >= 2 || (hasStages && canvas.nodes.length === 1)) {
      await autoLayoutLayer(canvas, undefined, undefined, hasStages ? stageMembers : undefined);
    } else if (canvas.nodes.length === 1) {
      canvas.nodes[0].x = 0;
      canvas.nodes[0].y = 0;
    }

    const posById = new Map(canvas.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const collapsedIds = new Set<string>();
    for (const n of layer.nodes) {
      const p = posById.get(n.id);
      if (p) n.pos = { x: Math.round(p.x), y: Math.round(p.y) };
      if (n.collapsed) collapsedIds.add(n.id);
    }
    // Apply persisted node.collapsed AFTER full tree layout so hidden descendants still get valid
    // non-overlapping coordinates for later unfolding, while rootSpatial reflects visible folded state.
    if (collapsedIds.size > 0) {
      for (const cn of canvas.nodes) {
        if (collapsedIds.has(cn.id)) cn.collapsed = true;
      }
    }
    const frameById = new Map((canvas.frames ?? []).map((f) => [f.id, f]));
    for (let i = 0; i < (layer.stages ?? []).length; i++) {
      const st = layer.stages![i];
      const fid = st.id || `st-${i + 1}`;
      st.id = fid;
      const f = frameById.get(fid);
      if (f) st.rect = { x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h) };
    }
    return canvas;
  };

  const rootCanvas = await layoutRecursive(plan);
  return {
    plan,
    totalNodes,
    rootSpatial: computeSpatialSummary(rootCanvas),
    stageCount: plan.stages?.length ?? 0,
  };
}
