import { describe, expect, it } from "vitest";
import type { Board, CanvasLayer, CardNode, StageFrame } from "../shared/types.js";
import {
  CARD_DEFAULT_MAX_W,
  CARD_MAX_H,
  CARD_MAX_W,
  CARD_MIN_H,
  CARD_MIN_W,
  CARD_PROSE_CLAMP_H,
  clampCardHeight,
  clampCardWidth,
  estimateCardBox,
  resolveCardBox,
  resolveGrowthCollisions,
} from "../src/domain/index.js";
import { threeWayMergeBoard } from "../src/domain/boardMerge.js";

function mkNode(id: string, overrides: Partial<CardNode> = {}): CardNode {
  return {
    id,
    html: `<p>${id}</p>`,
    title: id,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...overrides,
  };
}

function mkBoard(nodes: CardNode[], frames?: StageFrame[]): Board {
  return {
    id: "b-resize",
    name: "Resize Test",
    archived: false,
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
    schemaVersion: 2,
    root: {
      nodes,
      edges: [],
      ...(frames ? { frames } : {}),
    },
  };
}

function assertNoPairOverlap(layer: CanvasLayer, minGap = 0): void {
  for (let i = 0; i < layer.nodes.length; i += 1) {
    const a = layer.nodes[i];
    const ab = estimateCardBox(a);
    for (let j = i + 1; j < layer.nodes.length; j += 1) {
      const b = layer.nodes[j];
      const bb = estimateCardBox(b);
      const ox = a.x < b.x + bb.w + minGap && a.x + ab.w + minGap > b.x;
      const oy = a.y < b.y + bb.h + minGap && a.y + ab.h + minGap > b.y;
      expect(ox && oy, `Nodes ${a.id} and ${b.id} must not overlap`).toBe(false);
    }
  }
}

describe("card width estimation & anti-conflict resize invariants", () => {
  it("clamps explicit width within [120, 640] and adjusts wrapped height while keeping omitted w auto-fit <= 280", () => {
    const longText = "这是一段用于验证卡片自由调宽与自动折行高度变化的较长工作推演说明文案，用来测试宽度展开后行数减少、缩窄后行数增加的真实几何表现。";
    const autoNode = mkNode("auto", { html: `<p>${longText}</p>`, title: "自动宽" });
    const wideNode = mkNode("wide", { html: `<p>${longText}</p>`, title: "宽卡", w: 520 });
    const narrowNode = mkNode("narrow", { html: `<p>${longText}</p>`, title: "窄卡", w: 150 });
    const overNode = mkNode("over", { html: `<p>${longText}</p>`, title: "超宽", w: 999 });
    const underNode = mkNode("under", { html: `<p>${longText}</p>`, title: "超窄", w: 40 });

    const autoBox = estimateCardBox(autoNode);
    const wideBox = estimateCardBox(wideNode);
    const narrowBox = estimateCardBox(narrowNode);

    expect(autoBox.w).toBeLessThanOrEqual(CARD_DEFAULT_MAX_W);
    expect(wideBox.w).toBe(520);
    expect(wideBox.h).toBeLessThan(autoBox.h);
    expect(narrowBox.w).toBe(150);
    expect(narrowBox.h).toBeGreaterThan(autoBox.h);
    expect(estimateCardBox(overNode).w).toBe(CARD_MAX_W);
    expect(estimateCardBox(underNode).w).toBe(CARD_MIN_W);
    expect(clampCardWidth(342.6)).toBe(343);
  });

  it("widening a card cascades rightward across 3 columns without dumping right neighbors downward", () => {
    const a = mkNode("a", { x: 0, y: 0, w: 460 });
    const b = mkNode("b", { x: 260, y: 0, w: 180 });
    const c = mkNode("c", { x: 480, y: 0, w: 180 });
    const below = mkNode("below", { x: 0, y: 120, w: 180 });
    const layer: CanvasLayer = {
      nodes: [a, b, c, below],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
      ],
    };

    const moved = resolveGrowthCollisions(layer, "a", (n) => resolveCardBox(n), {
      preferHorizontalPush: true,
      prevRight: 200,
    });

    expect(moved).toBe(true);
    expect(b.y).toBe(0);
    expect(c.y).toBe(0);
    expect(b.x).toBeGreaterThanOrEqual(a.x + 460 + 28);
    expect(c.x).toBeGreaterThanOrEqual(b.x + 180 + 28);
    expect(below.x).toBe(0);
    expect(below.y).toBe(120);
    assertNoPairOverlap(layer, 20);
  });

  it("widening a card inside a StageFrame expands its right edge while preserving left/top/bottom padding and pushing external frames", () => {
    const a = mkNode("a", { x: 40, y: 80, w: 440, frameId: "f1" });
    const ext = mkNode("ext", { x: 340, y: 80, w: 160, frameId: "f2" });
    const layer: CanvasLayer = {
      nodes: [a, ext],
      edges: [],
      frames: [
        { id: "f1", title: "阶段一", x: 0, y: 20, w: 280, h: 200 },
        { id: "f2", title: "阶段二", x: 310, y: 20, w: 220, h: 200 },
      ],
    };

    resolveGrowthCollisions(layer, "a", (n) => resolveCardBox(n), {
      preferHorizontalPush: true,
      prevRight: 220,
    });

    const f1 = layer.frames![0];
    const f2 = layer.frames![1];
    expect(f1.x).toBe(0);
    expect(f1.y).toBe(20);
    expect(f1.x + f1.w).toBeGreaterThanOrEqual(a.x + 440 + 8);
    expect(ext.x).toBeGreaterThanOrEqual(a.x + 440 + 28);
    expect(f2.x + f2.w).toBeGreaterThanOrEqual(ext.x + 160 + 8);
    assertNoPairOverlap(layer, 20);
  });

  it("narrowing a card whose wrapped height grows pushes lower neighbor downward cleanly", () => {
    const text = "这是一段很长的中文任务说明，当卡片被缩窄到 130px 后会自动折成多行并向下撑高，必须推开下方相邻卡片避免重叠。";
    const a = mkNode("a", { x: 0, y: 0, html: `<p>${text}</p>`, title: "缩窄卡", w: 130 });
    const below = mkNode("below", { x: 0, y: 80, w: 180 });
    const layer: CanvasLayer = { nodes: [a, below], edges: [] };

    const moved = resolveGrowthCollisions(layer, "a", (n) => resolveCardBox(n));
    const aBox = estimateCardBox(a);

    expect(moved).toBe(true);
    expect(below.x).toBe(0);
    expect(below.y).toBeGreaterThanOrEqual(a.y + aBox.h + 28);
    assertNoPairOverlap(layer, 20);
  });

  it("widening a left-branch child protects its right-side parent by shifting left without overlap", () => {
    const parent = mkNode("p", { x: 360, y: 0, w: 180 });
    const leftChild = mkNode("lc", { x: 140, y: 0, w: 320 });
    const furtherLeft = mkNode("fl", { x: -120, y: 0, w: 180 });
    const layer: CanvasLayer = {
      nodes: [parent, leftChild, furtherLeft],
      edges: [
        { id: "e1", from: "p", to: "lc" },
        { id: "e2", from: "lc", to: "fl" },
      ],
    };

    resolveGrowthCollisions(layer, "lc", (n) => resolveCardBox(n), {
      preferHorizontalPush: true,
      prevRight: 300,
    });

    expect(parent.x).toBe(360);
    expect(leftChild.x + 320).toBeLessThanOrEqual(parent.x - 28);
    expect(furtherLeft.x + 180).toBeLessThanOrEqual(leftChild.x - 28);
    expect(furtherLeft.y).toBe(0);
    assertNoPairOverlap(layer, 20);
  });

  it("merges CardNode.w cleanly in threeWayMergeBoard and flags width conflict only when both sides diverge", () => {
    const base = mkBoard([mkNode("n1", { x: 0, y: 0 })]);
    const localW = mkBoard([mkNode("n1", { x: 0, y: 0, w: 420 })]);
    const remoteText = mkBoard([mkNode("n1", { x: 0, y: 0, html: "<p>远端更新</p>", title: "远端更新" })]);

    const autoMerged = threeWayMergeBoard(base, localW, remoteText);
    expect(autoMerged.conflicts).toHaveLength(0);
    expect(autoMerged.merged.root.nodes[0].w).toBe(420);
    expect(autoMerged.merged.root.nodes[0].title).toBe("远端更新");

    const remoteW = mkBoard([mkNode("n1", { x: 0, y: 0, w: 510 })]);
    const conflicted = threeWayMergeBoard(base, localW, remoteW, { prefer: "local" });
    expect(conflicted.conflicts).toHaveLength(1);
    expect(conflicted.conflicts[0].fields).toContain("width");
    expect(conflicted.merged.root.nodes[0].w).toBe(420);
  });

  it("caps estimated card height at CARD_PROSE_CLAMP_H + chrome/footer for very long prose and unclamps when widened", () => {
    const longHtml = [
      "<p><strong>架构评审全景说明</strong></p>",
      "<p>第一段详细背景说明，覆盖多节点协同、弱网离线回放、乐观锁版本合并以及移动端低能耗渲染策略。</p>",
      "<p>第二段补充风控边界与数据迁移验证方案，确保历史盘面零破坏升级且不引发跨端布局跳动。</p>",
      "<p>第三段列出压测目标与可观测性指标，覆盖 120 节点桌面与手机双视口帧率及点击延迟。</p>",
      "<p>第四段汇总交付窗口、灰度回滚门禁与后续迭代路线图。</p>",
    ].join("");
    const shortCard = mkNode("short", { html: "<p>短句任务</p>", title: "短句任务" });
    const longDefault = mkNode("long-def", { html: longHtml, title: "架构评审全景说明" });
    const longCore = mkNode("long-core", { html: longHtml, title: "架构评审全景说明", weight: 1 });
    const mediumCard = mkNode("med", {
      html: "<p>中等长度说明卡片，在默认 280px 宽度下大约需要六行左右，但拉宽到 600px 后可以完整展开在三行以内不再截断。</p>",
      title: "中等长度",
    });
    const mediumWide = mkNode("med-wide", { ...mediumCard, id: "med-wide", w: 600 });

    const shortBox = estimateCardBox(shortCard);
    const longBox = estimateCardBox(longDefault);
    const coreBox = estimateCardBox(longCore);
    const medBox = estimateCardBox(mediumCard);
    const medWideBox = estimateCardBox(mediumWide);

    expect(longBox.h).toBe(26 + CARD_PROSE_CLAMP_H + 18);
    expect(coreBox.h).toBe(30 + CARD_PROSE_CLAMP_H + 18);
    expect(shortBox.h).toBeLessThan(longBox.h);
    expect(medWideBox.h).toBeLessThan(medBox.h);
  });

  it("supports explicit prose window height CardNode.h (compress to 1 line, expand long card, push neighbors & 3-way merge)", () => {
    const longHtml = [
      "<p><strong>第一行标题</strong></p>",
      "<p>第二段用于测试把卡片压到单行 22px 或者拉高到 260px 展示更多行。</p>",
      "<p>第三段补充足够文本以便在默认 104px 下被截断，但在显式 260px 下完整展现。</p>",
      "<p>第四段补充正文内容确认估算高度随显式 h 增长而同步增长。</p>",
    ].join("");
    expect(clampCardHeight(8)).toBe(CARD_MIN_H);
    expect(clampCardHeight(999)).toBe(CARD_MAX_H);
    expect(clampCardHeight(44.4)).toBe(44);

    const compactNode = mkNode("c1", { html: longHtml, title: "第一行标题", h: CARD_MIN_H });
    const defaultNode = mkNode("c2", { html: longHtml, title: "第一行标题" });
    const tallNode = mkNode("c3", { html: longHtml, title: "第一行标题", h: 320 });

    const compactBox = estimateCardBox(compactNode);
    const defaultBox = estimateCardBox(defaultNode);
    const tallBox = estimateCardBox(tallNode);
    expect(compactBox.h).toBe(26 + CARD_MIN_H + 18);
    expect(compactBox.h).toBeLessThan(defaultBox.h);
    expect(tallBox.h).toBeGreaterThan(defaultBox.h);

    // Expanding height downward pushes a card directly underneath cleanly without overlap
    const below = mkNode("below", { x: 0, y: defaultBox.h + 24, w: 220 });
    const layer: CanvasLayer = { nodes: [{ ...tallNode, x: 0, y: 0 }, below], edges: [] };
    resolveGrowthCollisions(layer, tallNode.id, (n) => resolveCardBox(n));
    expect(below.y).toBeGreaterThanOrEqual(tallBox.h + 28);
    assertNoPairOverlap(layer, 20);

    // Three-way merge handles CardNode.h cleanly and flags "高度" only on divergent edits
    const base = mkBoard([mkNode("m1", { x: 0, y: 0 })]);
    const localH = mkBoard([mkNode("m1", { x: 0, y: 0, h: 24 })]);
    const remoteW = mkBoard([mkNode("m1", { x: 0, y: 0, w: 420 })]);
    const mergedClean = threeWayMergeBoard(base, localH, remoteW);
    expect(mergedClean.conflicts).toHaveLength(0);
    expect(mergedClean.merged.root.nodes[0].h).toBe(24);
    expect(mergedClean.merged.root.nodes[0].w).toBe(420);

    const remoteH = mkBoard([mkNode("m1", { x: 0, y: 0, h: 260 })]);
    const conflicted = threeWayMergeBoard(base, localH, remoteH, { prefer: "local" });
    expect(conflicted.conflicts).toHaveLength(1);
    expect(conflicted.conflicts[0].fields).toContain("height");
    expect(conflicted.merged.root.nodes[0].h).toBe(24);
  });
});
