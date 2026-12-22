import type {
  CanvasLayer,
  CardNode,
  EdgeItem,
  StageFrame,
  SweptItem,
} from "../../shared/types.js";
import { extractTitleFromHtml, htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";

export type ConflictSideChoice = "local" | "remote";

export interface MergeConflictItem {
  key: string;
  id: string;
  entity: "board" | "node" | "edge" | "frame";
  kind: "field" | "delete_edit" | "moved";
  title: string;
  fields?: string[];
  detail: string;
  localPreview?: string;
  remotePreview?: string;
}

export interface MergeContext {
  prefer: ConflictSideChoice;
  choices?: Readonly<Record<string, ConflictSideChoice>>;
  conflicts: MergeConflictItem[];
  remoteAppliedCount: number;
  localAppliedCount: number;
}

export function resolveConflictPref(ctx: MergeContext, key: string): ConflictSideChoice {
  return ctx.choices?.[key] ?? ctx.prefer;
}

export function summarizeNodePreview(node?: CardNode): string {
  if (!node) return t("common.deleted");
  const plain = htmlToPlainText(node.html).replace(/\s+/g, " ").trim();
  const base = plain || node.title || t("common.blankCard");
  const tags: string[] = [];
  if (node.weight === 1) tags.push(t("orb.core.short"));
  else if (node.weight === -1) tags.push(t("orb.recede.short"));
  if (node.done) tags.push(t("orb.done.short"));
  else if (node.flow === "active") tags.push(t("orb.active.short"));
  else if (node.flow === "fuzzy") tags.push(t("orb.fuzzy.short"));
  else if (node.flow === "waiting") tags.push(t("orb.waiting.short"));
  if (node.deadline) tags.push(node.deadline);
  const chars = [...base];
  const clipped = chars.length > 56 ? chars.slice(0, 56).join("") + "…" : base;
  return tags.length > 0 ? `${clipped} [${tags.join("·")}]` : clipped;
}

export interface NodeLocation {
  pathKey: string;
  node: CardNode;
}

export function cardLabel(node: CardNode): string {
  const raw = (node.title || extractTitleFromHtml(node.html, t("common.untitledCard"))).trim();
  const chars = [...raw];
  return chars.length > 36 ? chars.slice(0, 36).join("") + "…" : raw;
}

export function indexTreeNodes(
  layer: CanvasLayer,
  path: string[],
  out: Map<string, NodeLocation>
): void {
  const pk = path.join("/");
  for (const n of layer.nodes) {
    out.set(n.id, { pathKey: pk, node: n });
    if (n.children && n.children.nodes.length > 0) {
      indexTreeNodes(n.children, [...path, n.id], out);
    }
  }
}

export function posEqual(ax: number, ay: number, bx: number, by: number): boolean {
  return Math.abs(ax - bx) <= 1 && Math.abs(ay - by) <= 1;
}

function bendEqual(a?: { x: number; y: number }, b?: { x: number; y: number }): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return posEqual(a.x, a.y, b.x, b.y);
}

export function edgesEqual(a: EdgeItem, b: EdgeItem): boolean {
  return (
    a.from === b.from &&
    a.to === b.to &&
    (a.fromSide ?? "") === (b.fromSide ?? "") &&
    (a.toSide ?? "") === (b.toSide ?? "") &&
    bendEqual(a.bend, b.bend) &&
    (a.label ?? "") === (b.label ?? "") &&
    Boolean(a.dashed) === Boolean(b.dashed) &&
    (a.routing ?? "curve") === (b.routing ?? "curve")
  );
}

export function framesEqual(a: StageFrame, b: StageFrame): boolean {
  return (
    a.title === b.title &&
    posEqual(a.x, a.y, b.x, b.y) &&
    posEqual(a.w, a.h, b.w, b.h) &&
    (a.tint ?? "none") === (b.tint ?? "none") &&
    Boolean(a.pinned) === Boolean(b.pinned) &&
    (a.parentFrameId ?? "") === (b.parentFrameId ?? "") &&
    Boolean(a.collapsed) === Boolean(b.collapsed)
  );
}

export function portalsEqual(a?: CardNode["portal"], b?: CardNode["portal"]): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.boardId === b.boardId &&
    (a.nodeId ?? "") === (b.nodeId ?? "") &&
    (a.fallbackTitle ?? "") === (b.fallbackTitle ?? "")
  );
}

function nodesScalarEqual(a: CardNode, b: CardNode): boolean {
  return (
    a.html === b.html &&
    a.title === b.title &&
    posEqual(a.x, a.y, b.x, b.y) &&
    Math.abs((a.w ?? 0) - (b.w ?? 0)) <= 1 &&
    Math.abs((a.h ?? 0) - (b.h ?? 0)) <= 1 &&
    (a.frameId ?? "") === (b.frameId ?? "") &&
    a.weight === b.weight &&
    a.flow === b.flow &&
    a.done === b.done &&
    (a.shape ?? "rect") === (b.shape ?? "rect") &&
    (a.deadline ?? "") === (b.deadline ?? "") &&
    portalsEqual(a.portal, b.portal) &&
    Boolean(a.collapsed) === Boolean(b.collapsed)
  );
}

export function layersDeepEqual(a?: CanvasLayer, b?: CanvasLayer): boolean {
  const la = a ?? { nodes: [], edges: [] };
  const lb = b ?? { nodes: [], edges: [] };
  if (la.nodes.length !== lb.nodes.length || la.edges.length !== lb.edges.length) return false;
  const fa = la.frames ?? [];
  const fb = lb.frames ?? [];
  if (fa.length !== fb.length) return false;

  const bmNodes = new Map(lb.nodes.map((n) => [n.id, n]));
  for (const na of la.nodes) {
    const nb = bmNodes.get(na.id);
    if (!nb || !nodesDeepEqual(na, nb)) return false;
  }
  const bmEdges = new Map(lb.edges.map((e) => [e.id, e]));
  for (const ea of la.edges) {
    const eb = bmEdges.get(ea.id);
    if (!eb || !edgesEqual(ea, eb)) return false;
  }
  const bmFrames = new Map(fb.map((f) => [f.id, f]));
  for (const f of fa) {
    const other = bmFrames.get(f.id);
    if (!other || !framesEqual(f, other)) return false;
  }
  return true;
}

export function nodesDeepEqual(a: CardNode, b: CardNode): boolean {
  return nodesScalarEqual(a, b) && layersDeepEqual(a.children, b.children);
}

export function mergeScalar<T>(
  base: T,
  local: T,
  remote: T,
  prefer: "local" | "remote",
  eq: (x: T, y: T) => boolean = (x, y) => x === y
): { value: T; conflict: boolean; fromRemote: boolean; fromLocal: boolean } {
  const localSameBase = eq(local, base);
  const remoteSameBase = eq(remote, base);
  if (localSameBase && remoteSameBase) {
    return { value: base, conflict: false, fromRemote: false, fromLocal: false };
  }
  if (localSameBase) return { value: remote, conflict: false, fromRemote: true, fromLocal: false };
  if (remoteSameBase) return { value: local, conflict: false, fromRemote: false, fromLocal: true };
  if (eq(local, remote)) return { value: local, conflict: false, fromRemote: false, fromLocal: true };
  return {
    value: prefer === "local" ? local : remote,
    conflict: true,
    fromRemote: prefer === "remote",
    fromLocal: prefer === "local",
  };
}

export function mergeSweptLogs(local?: SweptItem[], remote?: SweptItem[]): SweptItem[] | undefined {
  const all = [...(local ?? []), ...(remote ?? [])];
  if (all.length === 0) return undefined;
  const seen = new Set<string>();
  const deduped: SweptItem[] = [];
  for (const item of all) {
    const key = `${item.sweptAt}|${item.title}|${item.path.join("/")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  deduped.sort((a, b) => (b.sweptAt > a.sweptAt ? 1 : b.sweptAt < a.sweptAt ? -1 : 0));
  return deduped.slice(0, 200);
}

export function mergeLayerFrames(
  ctx: MergeContext,
  bFrames: StageFrame[] = [],
  lFrames: StageFrame[] = [],
  rFrames: StageFrame[] = []
): StageFrame[] | undefined {
  const bMap = new Map(bFrames.map((f) => [f.id, f]));
  const lMap = new Map(lFrames.map((f) => [f.id, f]));
  const rMap = new Map(rFrames.map((f) => [f.id, f]));
  const orderedIds = [...lFrames.map((f) => f.id)];
  for (const f of rFrames) {
    if (!lMap.has(f.id)) orderedIds.push(f.id);
  }
  const out: StageFrame[] = [];
  for (const id of orderedIds) {
    const bf = bMap.get(id);
    const lf = lMap.get(id);
    const rf = rMap.get(id);
    if (lf && rf) {
      const cKey = `frame:${id}`;
      const pref = resolveConflictPref(ctx, cKey);
      if (!bf) {
        if (!framesEqual(lf, rf)) {
          ctx.conflicts.push({
            key: cKey,
            id,
            entity: "frame",
            kind: "field",
            title: lf.title || rf.title || t("merge.stageFrame"),
            detail: t("merge.bothCreatedFrame"),
            localPreview: lf.title || t("merge.stageFrame"),
            remotePreview: rf.title || t("merge.stageFrame"),
          });
        }
        out.push(pref === "local" ? lf : rf);
      } else {
        const title = mergeScalar(bf.title, lf.title, rf.title, pref);
        const pos = mergeScalar({ x: bf.x, y: bf.y }, { x: lf.x, y: lf.y }, { x: rf.x, y: rf.y }, pref, (x, y) => posEqual(x.x, x.y, y.x, y.y));
        const size = mergeScalar({ w: bf.w, h: bf.h }, { w: lf.w, h: lf.h }, { w: rf.w, h: rf.h }, pref, (x, y) => posEqual(x.w, x.h, y.w, y.h));
        const tint = mergeScalar(bf.tint ?? "none", lf.tint ?? "none", rf.tint ?? "none", pref);
        const pinned = mergeScalar(Boolean(bf.pinned), Boolean(lf.pinned), Boolean(rf.pinned), pref);
        const parentFrameId = mergeScalar(bf.parentFrameId ?? "", lf.parentFrameId ?? "", rf.parentFrameId ?? "", pref);
        const collapsed = mergeScalar(Boolean(bf.collapsed), Boolean(lf.collapsed), Boolean(rf.collapsed), pref);
        if (title.conflict || pos.conflict || size.conflict || tint.conflict || pinned.conflict || parentFrameId.conflict || collapsed.conflict) {
          const summarizeFrame = (f: StageFrame) => {
            const flags: string[] = [];
            if (f.tint && f.tint !== "none") flags.push(f.tint);
            if (f.pinned) flags.push("pinned");
            if (f.collapsed) flags.push("collapsed");
            if (f.parentFrameId) flags.push(`parent:${f.parentFrameId}`);
            const base = f.title || t("merge.stageFrame");
            return flags.length > 0 ? `${base} [${flags.join("·")}]` : base;
          };
          ctx.conflicts.push({
            key: cKey,
            id,
            entity: "frame",
            kind: "field",
            title: title.value || t("merge.stageFrame"),
            detail: t("merge.bothEditedFrame"),
            localPreview: summarizeFrame(lf),
            remotePreview: summarizeFrame(rf),
          });
        } else {
          if (title.fromRemote || pos.fromRemote || size.fromRemote || tint.fromRemote || pinned.fromRemote || parentFrameId.fromRemote || collapsed.fromRemote) ctx.remoteAppliedCount += 1;
          if (title.fromLocal || pos.fromLocal || size.fromLocal || tint.fromLocal || pinned.fromLocal || parentFrameId.fromLocal || collapsed.fromLocal) ctx.localAppliedCount += 1;
        }
        out.push({
          id,
          title: title.value,
          x: pos.value.x,
          y: pos.value.y,
          w: size.value.w,
          h: size.value.h,
          ...(tint.value !== "none" ? { tint: tint.value } : {}),
          ...(pinned.value ? { pinned: true } : {}),
          ...(parentFrameId.value ? { parentFrameId: parentFrameId.value } : {}),
          ...(collapsed.value ? { collapsed: true } : {}),
        });
      }
    } else if (lf && !rf) {
      if (!bf) {
        ctx.localAppliedCount += 1;
        out.push(lf);
      } else if (framesEqual(bf, lf)) {
        ctx.remoteAppliedCount += 1;
      } else {
        const cKey = `frame:${id}`;
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "frame",
          kind: "delete_edit",
          title: lf.title || t("merge.stageFrame"),
          detail: t("merge.localFrameRemoteDel"),
          localPreview: lf.title || t("merge.stageFrame"),
          remotePreview: t("common.deleted"),
        });
        if (resolveConflictPref(ctx, cKey) === "local") out.push(lf);
      }
    } else if (!lf && rf) {
      if (!bf) {
        ctx.remoteAppliedCount += 1;
        out.push(rf);
      } else if (framesEqual(bf, rf)) {
        ctx.localAppliedCount += 1;
      } else {
        const cKey = `frame:${id}`;
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "frame",
          kind: "delete_edit",
          title: rf.title || t("merge.stageFrame"),
          detail: t("merge.remoteFrameLocalDel"),
          localPreview: t("common.deleted"),
          remotePreview: rf.title || t("merge.stageFrame"),
        });
        if (resolveConflictPref(ctx, cKey) === "remote") out.push(rf);
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

export function mergeLayerEdges(
  ctx: MergeContext,
  bEdges: EdgeItem[],
  lEdges: EdgeItem[],
  rEdges: EdgeItem[],
  validNodeIds: Set<string>
): EdgeItem[] {
  const bMap = new Map(bEdges.map((e) => [e.id, e]));
  const lMap = new Map(lEdges.map((e) => [e.id, e]));
  const rMap = new Map(rEdges.map((e) => [e.id, e]));
  const orderedIds = [...lEdges.map((e) => e.id)];
  for (const e of rEdges) {
    if (!lMap.has(e.id)) orderedIds.push(e.id);
  }
  const raw: EdgeItem[] = [];
  for (const id of orderedIds) {
    const be = bMap.get(id);
    const le = lMap.get(id);
    const re = rMap.get(id);
    const cKey = `edge:${id}`;
    const pref = resolveConflictPref(ctx, cKey);
    if (le && re) {
      if (!be) {
        raw.push(pref === "local" ? le : re);
      } else {
        const endpoints = mergeScalar(
          { from: be.from, to: be.to },
          { from: le.from, to: le.to },
          { from: re.from, to: re.to },
          pref,
          (x, y) => x.from === y.from && x.to === y.to
        );
        const fromSide = mergeScalar(be.fromSide ?? "", le.fromSide ?? "", re.fromSide ?? "", pref);
        const toSide = mergeScalar(be.toSide ?? "", le.toSide ?? "", re.toSide ?? "", pref);
        const bend = mergeScalar(be.bend, le.bend, re.bend, pref, bendEqual);
        const label = mergeScalar(be.label ?? "", le.label ?? "", re.label ?? "", pref);
        const dashed = mergeScalar(Boolean(be.dashed), Boolean(le.dashed), Boolean(re.dashed), pref);
        const routing = mergeScalar(be.routing ?? "curve", le.routing ?? "curve", re.routing ?? "curve", pref);
        const parts = [endpoints, fromSide, toSide, bend, label, dashed, routing];
        if (parts.some((p) => p.conflict)) {
          ctx.conflicts.push({
            key: cKey,
            id,
            entity: "edge",
            kind: "field",
            title: label.value || `${endpoints.value.from} → ${endpoints.value.to}`,
            detail: t("merge.bothEditedEdge"),
            localPreview: le.label || (le.dashed ? t("edge.dashed") : t("edge.solid")),
            remotePreview: re.label || (re.dashed ? t("edge.dashed") : t("edge.solid")),
          });
        } else {
          if (parts.some((p) => p.fromRemote)) ctx.remoteAppliedCount += 1;
          if (parts.some((p) => p.fromLocal)) ctx.localAppliedCount += 1;
        }
        raw.push({
          id,
          from: endpoints.value.from,
          to: endpoints.value.to,
          ...(fromSide.value ? { fromSide: fromSide.value as EdgeItem["fromSide"] } : {}),
          ...(toSide.value ? { toSide: toSide.value as EdgeItem["toSide"] } : {}),
          ...(bend.value ? { bend: bend.value } : {}),
          ...(label.value ? { label: label.value } : {}),
          ...(dashed.value ? { dashed: true } : {}),
          ...(routing.value !== "curve" ? { routing: routing.value } : {}),
        });
      }
    } else if (le && !re) {
      if (!be) {
        ctx.localAppliedCount += 1;
        raw.push(le);
      } else if (edgesEqual(be, le)) {
        ctx.remoteAppliedCount += 1;
      } else {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "edge",
          kind: "delete_edit",
          title: le.label || `${le.from} → ${le.to}`,
          detail: t("merge.localEdgeRemoteDel"),
          localPreview: le.label || t("merge.keepEdge"),
          remotePreview: t("common.deleted"),
        });
        if (pref === "local") raw.push(le);
      }
    } else if (!le && re) {
      if (!be) {
        ctx.remoteAppliedCount += 1;
        raw.push(re);
      } else if (edgesEqual(be, re)) {
        ctx.localAppliedCount += 1;
      } else {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "edge",
          kind: "delete_edit",
          title: re.label || `${re.from} → ${re.to}`,
          detail: t("merge.remoteEdgeLocalDel"),
          localPreview: t("common.deleted"),
          remotePreview: re.label || t("merge.keepEdge"),
        });
        if (pref === "remote") raw.push(re);
      }
    }
  }
  const seenPairs = new Set<string>();
  return raw.filter((e) => {
    if (!validNodeIds.has(e.from) || !validNodeIds.has(e.to) || e.from === e.to) return false;
    const pairKey = `${e.from}->${e.to}`;
    if (seenPairs.has(pairKey)) return false;
    seenPairs.add(pairKey);
    return true;
  });
}

export function dedupeBoardNodeIds(layer: CanvasLayer, seen: Set<string>): void {
  layer.nodes = layer.nodes.filter((n) => {
    if (seen.has(n.id)) return false;
    seen.add(n.id);
    if (n.children) dedupeBoardNodeIds(n.children, seen);
    return true;
  });
  const validIds = new Set(layer.nodes.map((n) => n.id));
  layer.edges = layer.edges.filter((e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to);
}
