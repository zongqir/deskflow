import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  extractTitleFromMarkdown,
  markdownToCardHtml,
  validateAIPlanStructure,
  validateLightMarkdownSubset,
  type AIPlan,
} from "../shared/aiPlan.js";
import { htmlToMarkdown } from "../shared/markdown.js";
import type { Board, CardNode } from "../shared/types.js";
import {
  buildBoardMap,
  captureSemanticSnapshot,
  computeSemanticDiff,
  exportLayerView,
  queryBoardNodes,
} from "../src/domain/aiExport.js";
import { layoutAIPlan, parseAndValidatePlanText } from "../cli/plan-parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../contracts/fixtures");

interface CasesFixture {
  mdToHtmlCases: Array<{
    name: string;
    md: string;
    expectedHtmlContains: string[];
    expectedTitle: string;
    expectedRoundtripContains: string[];
  }>;
  invalidMdCases: Array<{ name: string; md: string; expectedErrorSubstr: string }>;
  invalidPlanCases: Array<{ name: string; plan: AIPlan; expectedErrorSubstr: string }>;
}

function makeNode(
  id: string,
  title: string,
  opts: Partial<CardNode> = {}
): CardNode {
  return {
    id,
    html: opts.html ?? `<p>${title}</p>`,
    title,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    weight: opts.weight ?? 0,
    flow: opts.flow ?? "none",
    done: opts.done ?? false,
    shape: opts.shape,
    deadline: opts.deadline,
    frameId: opts.frameId,
    portal: opts.portal,
    children: opts.children ?? { nodes: [], edges: [] },
  };
}

describe("AIPlan cross-language contract & Markdown parity", () => {
  const validPlan = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "ai-plan-valid.json"), "utf8")
  ) as AIPlan;
  const cases = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "ai-plan-cases.json"), "utf8")
  ) as CasesFixture;

  it("accepts contracts/fixtures/ai-plan-valid.json cleanly with zero errors", () => {
    const res = validateAIPlanStructure(validPlan);
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("matches every light-Markdown HTML & roundtrip fixture case", () => {
    for (const tc of cases.mdToHtmlCases) {
      expect(validateLightMarkdownSubset(tc.md), tc.name).toBeNull();
      const html = markdownToCardHtml(tc.md);
      for (const frag of tc.expectedHtmlContains) {
        expect(html, `${tc.name} html`).toContain(frag);
      }
      expect(extractTitleFromMarkdown(tc.md), `${tc.name} title`).toBe(tc.expectedTitle);
      const rt = htmlToMarkdown(html);
      for (const frag of tc.expectedRoundtripContains) {
        expect(rt, `${tc.name} roundtrip`).toContain(frag);
      }
    }
  });

  it("rejects every forbidden Markdown and invalid plan fixture case", () => {
    for (const tc of cases.invalidMdCases) {
      const err = validateLightMarkdownSubset(tc.md);
      expect(err?.toLowerCase() ?? "", tc.name).toContain(tc.expectedErrorSubstr.toLowerCase());
    }
    for (const tc of cases.invalidPlanCases) {
      const res = validateAIPlanStructure(tc.plan);
      expect(res.valid, tc.name).toBe(false);
      const joined = res.errors.map((e) => e.message).join(" | ").toLowerCase();
      expect(joined, tc.name).toContain(tc.expectedErrorSubstr.toLowerCase());
    }
  });

  it("emits aesthetic quality warnings for dense layers, long cards, and single-branch decisions", () => {
    const noisyPlan: AIPlan = {
      name: "审美警告测试",
      nodes: [
        { id: "d1", md: "是否上线？", shape: "decision" },
        { id: "long1", md: "一\n二\n三\n四\n五\n六" },
        ...Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, md: `任务 ${i}` })),
      ],
      edges: [{ from: "d1", to: "long1" }],
    };
    const res = validateAIPlanStructure(noisyPlan);
    expect(res.valid).toBe(true);
    const msgs = res.warnings.map((w) => w.message).join("\n");
    expect(msgs).toContain("without stages");
    expect(msgs).toContain("decision node \"d1\"");
    expect(msgs).toContain("card \"long1\"");
  });
});

describe("progressive sub-canvas export, full-tree diff, map & query", () => {
  function makeSampleBoard(): Board {
    return {
      id: "board-ai-1",
      name: "系统稳定性治理",
      archived: false,
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T01:00:00.000Z",
      rev: 3,
      root: {
        nodes: [
          makeNode("n0", "历史已完成项", { x: 0, y: 0, done: true }),
          makeNode("n1", "采集火焰图", { x: 0, y: 120, weight: 1 }),
          makeNode("n2", "缓存过期排查", {
            x: 320,
            y: 120,
            flow: "active",
            children: {
              nodes: [
                makeNode("n2a", "扫无 TTL 前缀", {
                  x: 0,
                  y: 0,
                  weight: 1,
                  children: {
                    nodes: [
                      makeNode("n2a1", "确认随机抖动策略", { x: 0, y: 0, flow: "active" }),
                      makeNode("n2a2", "核对热点 key 列表", { x: 0, y: 120 }),
                      makeNode("n2a3", "检查慢日志", { x: 0, y: 240 }),
                      makeNode("n2a4", "对比内存水位", { x: 0, y: 360 }),
                    ],
                    edges: [],
                  },
                }),
                makeNode("n2b", "核对进程 LRU", { x: 0, y: 120 }),
                makeNode("n2c", "记录淘汰指标", { x: 0, y: 240 }),
                makeNode("n2d", "整理监控链接", { x: 0, y: 360 }),
              ],
              edges: [{ id: "e-sub", from: "n2a", to: "n2b" }],
            },
          }),
          makeNode("n5", "待归类排查项", { x: 700, y: 400 }),
          makeNode("n6", "独立散卡二", { x: 740, y: 490 }),
        ],
        edges: [{ id: "e1", from: "n1", to: "n2", label: "拿到证据" }],
      },
    };
  }

  it("tracks cross-layer moves, deep fuzzy edits, dirty ancestors, breadcrumbs & node budget", () => {
    const before = makeSampleBoard();
    const snap = captureSemanticSnapshot(before);

    // Human modifies deep node n2a1 -> fuzzy, absorbs n5 into n2.children, and deletes n2d
    const after = structuredClone(before);
    after.rev = 7;
    const n2After = after.root.nodes.find((n) => n.id === "n2")!;
    const n5Moved = after.root.nodes.splice(
      after.root.nodes.findIndex((n) => n.id === "n5"),
      1
    )[0];
    n2After.children.nodes.push(n5Moved);
    n2After.children.nodes = n2After.children.nodes.filter((n) => n.id !== "n2d");
    n2After.children.nodes[0].children.nodes[0].flow = "fuzzy";

    // Full-tree diff catches deep edit & move (NOT delete+add)
    const diff = computeSemanticDiff(snap, after);
    expect(diff.hasChanges).toBe(true);
    expect(diff.entries.some((e) => e.kind === "moved" && e.nodeId === "n5")).toBe(true);
    expect(diff.entries.some((e) => e.kind === "deleted" && e.nodeId === "n2d")).toBe(true);
    expect(diff.entries.some((e) => e.kind === "edited" && e.nodeId === "n2a1" && e.detail.includes("fuzzy"))).toBe(true);
    expect(diff.dirtyAncestorIds).toContain("n2");
    expect(diff.dirtyAncestorIds).toContain("n2a");

    // Root export folds n2 (10+ descendants), marks dirty: true, folds done n0, and surfaces full-tree diff
    const rootView = exportLayerView(after, { prevSnapshot: snap, autoInline: false });
    expect(rootView.scope).toBe("root");
    expect(rootView.done_folded?.some((x) => x.startsWith("n0:"))).toBe(true);
    expect(rootView.diff_since_last_ai?.hasChanges).toBe(true);
    const n2View = rootView.nodes.find((n) => n.id === "n2")!;
    expect(n2View.sub?.dirty).toBe(true);
    expect(n2View.sub?.fuzzy).toBe(1);
    expect(n2View.sub_preview?.length).toBeGreaterThan(0);

    // Drill into n2/n2a attaches full ancestor breadcrumb + parent relations
    const deepView = exportLayerView(after, { path: ["n2", "n2a"], prevSnapshot: snap });
    expect(deepView.scope).toBe("n2/n2a");
    expect(deepView.breadcrumb?.length).toBe(3);
    expect(deepView.breadcrumb?.[1]).toContain("Upstream: n1 ->");
    expect(deepView.nodes.find((n) => n.id === "n2a1")?.orb).toBe("fuzzy");

    // Enforce strict maxNodes budget prioritizing fuzzy/core/changed nodes
    const tightView = exportLayerView(after, { path: ["n2", "n2a"], maxNodes: 2, prevSnapshot: snap });
    expect(tightView.nodes.length).toBe(2);
    expect(tightView.nodes.some((n) => n.id === "n2a1")).toBe(true);
    expect(tightView.truncated_count).toBe(2);

    // Full-board map & cross-layer fuzzy query (4 root + 4 under n2 + 4 under n2a = 12)
    const map = buildBoardMap(after);
    expect(map.totalNodes).toBe(12);
    const fuzzyHits = queryBoardNodes(after, { orbs: ["fuzzy"] });
    expect(fuzzyHits.length).toBe(1);
    expect(fuzzyHits[0].id).toBe("n2a1");
    expect(fuzzyHits[0].path).toBe("n2/n2a");
  });

  it("parses YAML plan with shorthand edges and lays out multi-stage coordinates cleanly", async () => {
    const yamlText = `
name: YAML 简写测试盘
stages:
  - title: 阶段一 · 探索
    tint: sky
    nodes: [s1, s2]
  - title: 阶段二 · 收尾
    tint: mint
    nodes: [s3]
nodes:
  - id: s1
    orb: core
    shape: pill
    md: |
      ### 第一步
      - [ ] 核对指标
  - id: s2
    orb: fuzzy
    shape: decision
    md: 是否走主链路？
  - id: s3
    orb: clear
    md: 灰度上线
edges:
  - s1 -> s2 : 拿到基线
  - s2 -> s3 : 是
  - s2 -.-> s1 : 否，重试
`;
    const parsed = parseAndValidatePlanText(yamlText);
    expect(parsed.validation.valid).toBe(true);
    expect(parsed.plan.edges?.length).toBe(3);
    expect(parsed.plan.edges?.[2].dashed).toBe(true);
    expect(parsed.plan.edges?.[2].label).toBe("否，重试");

    const laid = await layoutAIPlan(parsed.plan);
    expect(laid.totalNodes).toBe(3);
    expect(laid.rootSpatial.overlaps).toBe(0);
    expect(laid.plan.stages?.[0].rect?.w).toBeGreaterThanOrEqual(180);
    expect(laid.plan.stages?.[1].rect?.x).toBeGreaterThan(
      (laid.plan.stages?.[0].rect?.x ?? 0) + (laid.plan.stages?.[0].rect?.w ?? 0)
    );
  });

  it("parses, validates, lays out, and exports 2-layer nested/collapsed stages and portal cards", async () => {
    const yamlText = `
name: 嵌套折叠与传送门盘
stages:
  - id: z1
    title: 外层域
    tint: mint
  - id: s1
    title: 折叠子阶段
    tint: sky
    parent: z1
    collapsed: true
    nodes: [n1]
  - id: s2
    title: 展开子阶段
    tint: amber
    parent: z1
    nodes: [n2]
nodes:
  - id: n1
    md: 折叠卡
  - id: n2
    portal:
      boardId: board-target-1
      fallbackTitle: 目标子盘
edges:
  - n1 -> n2
`;
    const parsed = parseAndValidatePlanText(yamlText);
    expect(parsed.validation.valid).toBe(true);
    expect(parsed.plan.nodes[1].portal?.boardId).toBe("board-target-1");

    const laid = await layoutAIPlan(parsed.plan);
    expect(laid.stageCount).toBe(3);
    expect(laid.plan.stages?.[1].parent).toBe("z1");
    expect(laid.plan.stages?.[1].collapsed).toBe(true);

    // Depth-3 stage nesting fails validation
    const badYaml = `
name: 越界三层
stages:
  - id: z1
    title: 一层
  - id: s1
    title: 二层
    parent: z1
  - id: s2
    title: 三层
    parent: s1
    nodes: [n1]
nodes:
  - id: n1
    md: 卡
`;
    const bad = parseAndValidatePlanText(badYaml);
    expect(bad.validation.valid).toBe(false);
    expect(bad.validation.errors.some((e) => e.message.includes("depth 2"))).toBe(true);

    // Export preserves parent, collapsed, and portal fields
    const board: Board = {
      id: "b-exp",
      name: "导出测试",
      archived: false,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      rev: 1,
      root: {
        nodes: [
          makeNode("n1", "折叠卡", { frameId: "s1" }),
          makeNode("n2", "目标子盘", {
            frameId: "s2",
            portal: { boardId: "board-target-1", fallbackTitle: "目标子盘" },
          }),
        ],
        edges: [{ id: "e1", from: "n1", to: "n2" }],
        frames: [
          { id: "z1", title: "外层域", x: 0, y: 0, w: 500, h: 300, tint: "mint" },
          { id: "s1", title: "折叠子阶段", parentFrameId: "z1", collapsed: true, x: 20, y: 50, w: 200, h: 120, tint: "sky" },
          { id: "s2", title: "展开子阶段", parentFrameId: "z1", x: 260, y: 50, w: 200, h: 120, tint: "amber" },
        ],
      },
    };
    const exported = exportLayerView(board);
    expect(exported.stages?.find((s) => s.id === "z1")?.nodes).toEqual([]);
    expect(exported.stages?.find((s) => s.id === "s1")).toMatchObject({ parent: "z1", collapsed: true, nodes: ["n1"] });
    expect(exported.nodes.find((n) => n.id === "n2")?.portal?.boardId).toBe("board-target-1");
    expect(buildBoardMap(board).nodes.find((n) => n.id === "n2")?.portal?.boardId).toBe("board-target-1");
  });
});
