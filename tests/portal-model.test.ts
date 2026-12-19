import { describe, expect, it } from "vitest";
import type { Board, BoardRelationsResponse, BoardSummary, CardNode } from "../shared/types.js";
import {
  buildOfflineBoardRelations,
  parsePortalRefFromPastedUrl,
  portalTargetKey,
  pushPortalReturnStack,
  resolvePortalView,
} from "../src/domain/index.js";

function makeNode(id: string, title: string, opts: Partial<CardNode> = {}): CardNode {
  return {
    id,
    title,
    html: `<p>${title}</p>`,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...opts,
  };
}

function makeBoard(id: string, name: string, nodes: CardNode[], archived = false): Board {
  const now = "2026-12-19T10:00:00Z";
  return {
    id,
    name,
    archived,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: { nodes, edges: [] },
  };
}

describe("Cross-board live portal domain model", () => {
  const boards: BoardSummary[] = [
    {
      id: "b-target",
      name: "增长专题",
      archived: false,
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
      cardCount: 5,
      coreCount: 2,
      urgentCount: 0,
      doneCount: 2,
      activeCount: 1,
      waitingCount: 1,
    },
    {
      id: "b-arch",
      name: "Q3 复盘",
      archived: true,
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
      cardCount: 3,
      coreCount: 0,
      urgentCount: 0,
      doneCount: 3,
    },
  ];

  it("resolves live, archived, trashed, and missing portal target states accurately", () => {
    const relations: BoardRelationsResponse = {
      boardId: "b-src",
      backlinks: [],
      portalTargets: {
        [portalTargetKey({ boardId: "b-target" })]: {
          key: portalTargetKey({ boardId: "b-target" }),
          status: "live",
          boardId: "b-target",
          boardName: "增长专题",
          cardCount: 3,
          doneCount: 2,
          activeCount: 1,
          waitingCount: 1,
          fuzzyCount: 0,
          coreCount: 2,
        },
        [portalTargetKey({ boardId: "b-target", nodeId: "c-deep" })]: {
          key: portalTargetKey({ boardId: "b-target", nodeId: "c-deep" }),
          status: "live",
          boardId: "b-target",
          boardName: "增长专题",
          nodeId: "c-deep",
          cardTitle: "核心指标",
          cardPath: ["c-parent"],
          cardTrail: ["指标层"],
          cardWeight: 1,
          cardFlow: "active",
          cardDone: false,
        },
        [portalTargetKey({ boardId: "b-trashed" })]: {
          key: portalTargetKey({ boardId: "b-trashed" }),
          status: "trashed",
          boardId: "b-trashed",
          boardName: "已删盘",
          trashId: "tr-123",
        },
      },
    };

    const liveBoard = resolvePortalView({ boardId: "b-target" }, boards, relations);
    expect(liveBoard).toMatchObject({ kind: "board", status: "live", title: "增长专题", totalCount: 5, doneCount: 2, waitingCount: 1 });

    const liveCard = resolvePortalView({ boardId: "b-target", nodeId: "c-deep" }, boards, relations);
    expect(liveCard).toMatchObject({ kind: "card", status: "live", title: "核心指标", cardPath: ["c-parent"], cardWeight: 1, cardFlow: "active" });

    const archivedBoard = resolvePortalView({ boardId: "b-arch" }, boards, relations);
    expect(archivedBoard).toMatchObject({ kind: "board", status: "archived", title: "Q3 复盘", doneCount: 3 });

    const trashed = resolvePortalView({ boardId: "b-trashed", fallbackTitle: "备份名" }, boards, relations);
    expect(trashed).toMatchObject({ status: "trashed", trashId: "tr-123", title: "已删盘" });

    const missing = resolvePortalView({ boardId: "b-gone", fallbackTitle: "旧项目" }, boards, relations);
    expect(missing).toMatchObject({ status: "missing", title: "旧项目" });
  });

  it("derives offline backlinks and nested card paths accurately", () => {
    const deepChild = makeNode("c-sub", "落地页压测", { flow: "waiting", weight: 1 });
    const parent = makeNode("c-parent", "上线准备", { children: { nodes: [deepChild], edges: [] } });
    const target = makeBoard("b-target", "目标盘", [parent]);
    const source = makeBoard("b-src", "总控盘", [
      makeNode("p1", "传送门", { portal: { boardId: "b-target", nodeId: "c-sub", fallbackTitle: "旧名" } }),
    ]);

    const srcRel = buildOfflineBoardRelations(source, [source, target]);
    const resolvedTarget = srcRel.portalTargets[portalTargetKey({ boardId: "b-target", nodeId: "c-sub" })];
    expect(resolvedTarget).toMatchObject({
      status: "live",
      cardTitle: "落地页压测",
      cardPath: ["c-parent"],
      cardTrail: ["上线准备"],
      cardFlow: "waiting",
    });

    const tgtRel = buildOfflineBoardRelations(target, [source, target]);
    expect(tgtRel.backlinks).toHaveLength(1);
    expect(tgtRel.backlinks[0]).toMatchObject({
      fromBoardId: "b-src",
      fromBoardName: "总控盘",
      fromNodeId: "p1",
      targetNodeId: "c-sub",
    });
  });

  it("parses same-origin DeskFlow URLs into portal refs and rejects cross-origin or self-board URLs", () => {
    const origin = "https://desk.example.com";
    expect(parsePortalRefFromPastedUrl("https://desk.example.com/?board=b-2&node=n-9", origin, "b-1")).toEqual({
      boardId: "b-2",
      nodeId: "n-9",
    });
    expect(parsePortalRefFromPastedUrl("https://desk.example.com/?board=b-2", origin, "b-1")).toEqual({
      boardId: "b-2",
    });
    expect(parsePortalRefFromPastedUrl("https://desk.example.com/?board=b-1", origin, "b-1")).toBeNull();
    expect(parsePortalRefFromPastedUrl("https://example.com/?board=b-2", origin, "b-1")).toBeNull();
  });

  it("dedupes consecutive portal return entries and caps stack at 10", () => {
    let stack = pushPortalReturnStack([], { boardId: "b-1", boardName: "盘1", path: [] });
    stack = pushPortalReturnStack(stack, { boardId: "b-1", boardName: "盘1更新", path: [] });
    expect(stack).toHaveLength(1);
    expect(stack[0].boardName).toBe("盘1更新");
    for (let i = 2; i <= 14; i++) {
      stack = pushPortalReturnStack(stack, { boardId: `b-${i}`, boardName: `盘${i}`, path: [] });
    }
    expect(stack).toHaveLength(10);
    expect(stack[0].boardId).toBe("b-5");
    expect(stack[9].boardId).toBe("b-14");
  });
});
