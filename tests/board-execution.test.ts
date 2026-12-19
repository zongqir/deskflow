import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Board, CardNode, EdgeItem } from "../shared/types.js";
import {
  buildBoardExecutionPlan,
  buildWorkspaceExecutionPlan,
} from "../src/domain/boardExecution.js";
import { resolveZoomLod } from "../src/domain/wheelPhysics.js";

function makeCard(id: string, overrides: Partial<CardNode> = {}): CardNode {
  return {
    id,
    title: overrides.title ?? id,
    html: overrides.html ?? `<p>${overrides.title ?? id}</p>`,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    ...overrides,
  };
}

function makeEdge(from: string, to: string, dashed = false): EdgeItem {
  return { id: `e-${from}-${to}`, from, to, dashed };
}

function makeBoard(nodes: CardNode[], edges: EdgeItem[] = []): Board {
  return {
    id: "b-exec",
    schemaVersion: 2,
    name: "Execution Test",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    root: { nodes, edges },
  };
}

const FIXED_NOW = new Date(2026, 3, 18, 10, 0, 0); // 2026-04-18

describe("buildBoardExecutionPlan", () => {
  it("penetrates sub-canvases with leaf anti-duplication and keeps urgent/fuzzy parents", () => {
    const normalParent = makeCard("p-normal", {
      title: "常规研发任务",
      children: {
        nodes: [
          makeCard("c-done", { title: "已完结子项", done: true }),
          makeCard("c-leaf", { title: "补齐单测", weight: 1 }),
        ],
        edges: [],
      },
    });

    const urgentParent = makeCard("p-urgent", {
      title: "线上报警根因排查",
      deadline: "2026-04-19", // tomorrow => urgent
      children: {
        nodes: [
          makeCard("u-leaf", { title: "确认连接池瓶颈", flow: "fuzzy", weight: 1 }),
        ],
        edges: [],
      },
    });

    const allDoneParent = makeCard("p-all-done", {
      title: "验收后收尾",
      children: {
        nodes: [makeCard("d-1", { title: "子项完成", done: true })],
        edges: [],
      },
    });

    const plan = buildBoardExecutionPlan(
      makeBoard([normalParent, urgentParent, allDoneParent]),
      FIXED_NOW
    );

    // Normal parent with active child must NOT duplicate into actionable
    expect(plan.actionable.map((i) => i.nodeId)).toEqual(["c-leaf", "p-all-done"]);
    expect(plan.actionable[0].nested).toBe(true);
    expect(plan.actionable[0].path).toEqual(["p-normal"]);
    expect(plan.actionable[0].trail).toEqual(["常规研发任务"]);

    // Parent whose sub-canvas is 100% done surfaces as an actionable leaf to close
    expect(plan.actionable[1].nested).toBe(false);
    expect(plan.actionable[1].activeSubCount).toBe(0);

    // Urgent parent stays visible in urgent (with activeSubCount=1), while fuzzy child lands in clarify
    expect(plan.urgent.map((i) => i.nodeId)).toEqual(["p-urgent"]);
    expect(plan.urgent[0].activeSubCount).toBe(1);
    expect(plan.clarify.map((i) => i.nodeId)).toEqual(["u-leaf"]);
    expect(plan.clarify[0].trail).toEqual(["线上报警根因排查"]);
    expect(plan.nestedCount).toBe(2);
  });

  it("propagates ancestorBlocked into nested children and unlocks them live when upstream completes", () => {
    const upstream = makeCard("up", { title: "前置审批", weight: 1 });
    const blockedParent = makeCard("mid", {
      title: "发布准备",
      children: {
        nodes: [
          makeCard("sub-act", { title: "执行灰度脚本" }),
          makeCard("sub-fuzzy", { title: "核对回滚阈值", flow: "fuzzy" }),
        ],
        edges: [],
      },
    });

    const boardBefore = makeBoard([upstream, blockedParent], [makeEdge("up", "mid")]);
    const before = buildBoardExecutionPlan(boardBefore, FIXED_NOW);

    // `up` is actionable; `sub-act` inherits ancestorBlocked -> blocked; `sub-fuzzy` stays surfaced in clarify
    expect(before.actionable.map((i) => i.nodeId)).toEqual(["up"]);
    expect(before.blocked.map((i) => i.nodeId)).toEqual(["sub-act"]);
    expect(before.blocked[0].blockedByAncestor).toBe(true);
    expect(before.blocked[0].blockerTitles).toEqual(["前置审批"]);
    expect(before.clarify.map((i) => i.nodeId)).toEqual(["sub-fuzzy"]);

    // Completing upstream unlocks `sub-act` live without duplicating `mid`
    upstream.done = true;
    const after = buildBoardExecutionPlan(boardBefore, FIXED_NOW);
    expect(after.actionable.map((i) => i.nodeId)).toEqual(["sub-act"]);
    expect(after.blocked).toEqual([]);
  });

  it("excludes done/recede parent subtrees and Plan 2B pure category containers", () => {
    const recededParent = makeCard("rec", {
      title: "已放弃方案",
      weight: -1,
      children: {
        nodes: [makeCard("ghost-1", { title: "不该泄漏的子任务", weight: 1, deadline: "2026-04-18" })],
        edges: [],
      },
    });
    const doneParent = makeCard("fin", {
      title: "已完成大项",
      done: true,
      children: {
        nodes: [makeCard("ghost-2", { title: "已归档子任务", flow: "fuzzy" })],
        edges: [],
      },
    });
    const containerRoot = makeCard("cat", { title: "本周工作分类" });
    const branchA = makeCard("a", { title: "后端接口" });
    const branchB = makeCard("b", { title: "前端页面" });
    const branchC = makeCard("c", { title: "联调上线" });

    const plan = buildBoardExecutionPlan(
      makeBoard(
        [recededParent, doneParent, containerRoot, branchA, branchB, branchC],
        [makeEdge("cat", "a"), makeEdge("cat", "b"), makeEdge("a", "c")]
      ),
      FIXED_NOW
    );

    const allIds = [...plan.clarify, ...plan.urgent, ...plan.actionable, ...plan.blocked].map((i) => i.nodeId);
    expect(allIds).not.toContain("ghost-1");
    expect(allIds).not.toContain("ghost-2");
    expect(allIds).not.toContain("cat");
    expect(plan.actionable.map((i) => i.nodeId)).toEqual(["a", "b"]);
    expect(plan.blocked.map((i) => i.nodeId)).toEqual(["c"]);
  });

  it("enforces single-bucket priority (clarify > urgent > actionable > blocked) and bottleneck-first ordering", () => {
    const fuzzyAndUrgent = makeCard("fu", {
      title: "双标卡口",
      flow: "fuzzy",
      deadline: "2026-04-18",
    });
    // `flow: "active"` distinguishes a real executable bottleneck root from a Plan 2B unmarked category header
    const bottleneckAction = makeCard("bn", { title: "关键主干", flow: "active" });
    const regularAction = makeCard("reg", { title: "普通核心", weight: 1 });
    const down1 = makeCard("d1", { title: "下游 1" });
    const down2 = makeCard("d2", { title: "下游 2" });

    const plan = buildBoardExecutionPlan(
      makeBoard(
        [fuzzyAndUrgent, bottleneckAction, regularAction, down1, down2],
        [makeEdge("bn", "d1"), makeEdge("bn", "d2")]
      ),
      FIXED_NOW
    );

    // `fu` appears ONLY in clarify (never duplicated in urgent) while keeping deadline metadata
    expect(plan.clarify.map((i) => i.nodeId)).toEqual(["fu"]);
    expect(plan.clarify[0].deadlineText).toBe("Today");
    expect(plan.urgent).toEqual([]);

    // Bottleneck (`bn` blocking 2 downstream) sorts ahead of standalone core card
    expect(plan.actionable.map((i) => i.nodeId)).toEqual(["bn", "reg"]);
    expect(plan.actionable[0].isBottleneck).toBe(true);
    expect(plan.actionable[0].blockedDownstream).toBe(2);
  });

  it("matches Go RunWorkspaceTriage on shared cross-language triage fixture (Plan 3-A + Valve 3-V1)", () => {
    const fixturePath = path.resolve(process.cwd(), "contracts/fixtures/triage-cases.json");
    const fx = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      now: string;
      boards: Board[];
      expected: {
        boardCount: number;
        clarifyIds: string[];
        urgentIds: string[];
        actionableIds: string[];
        blockedIds: string[];
        omittedLowSignalCount: number;
      };
    };
    const [y, m, d] = fx.now.split("-").map(Number);
    const plan = buildWorkspaceExecutionPlan(fx.boards, new Date(y, m - 1, d, 10, 0, 0));

    expect(plan.boardCount).toBe(fx.expected.boardCount);
    expect(plan.clarify.map((i) => i.nodeId)).toEqual(fx.expected.clarifyIds);
    expect(plan.urgent.map((i) => i.nodeId)).toEqual(fx.expected.urgentIds);
    expect(plan.actionable.map((i) => i.nodeId)).toEqual(fx.expected.actionableIds);
    expect(plan.blocked.map((i) => i.nodeId)).toEqual(fx.expected.blockedIds);
    expect(plan.omittedLowSignalCount).toBe(fx.expected.omittedLowSignalCount);
  });
});

describe("resolveZoomLod", () => {
  it("applies hysteresis thresholds so zooming near 0.56-0.62 never flickers", () => {
    expect(resolveZoomLod(1.0, "detail")).toBe("detail");
    expect(resolveZoomLod(0.58, "detail")).toBe("detail");
    expect(resolveZoomLod(0.56, "detail")).toBe("macro");
    expect(resolveZoomLod(0.35, "detail")).toBe("macro");
    // Stay in macro across hysteresis band [0.56, 0.62)
    expect(resolveZoomLod(0.59, "macro")).toBe("macro");
    expect(resolveZoomLod(0.619, "macro")).toBe("macro");
    // Return to detail at >= 0.62
    expect(resolveZoomLod(0.62, "macro")).toBe("detail");
    expect(resolveZoomLod(1.0, "macro")).toBe("detail");
  });
});
