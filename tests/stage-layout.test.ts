import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode, StageFrame } from "../shared/types.js";
import { autoLayoutLayer, estimateCardBox } from "../src/domain/autoLayout.js";

function mkCard(id: string, title: string, x = 0, y = 0): CardNode {
  return {
    id,
    html: `<p>${title}</p>`,
    title,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
  };
}

function assertZeroFrameOverlap(frames: StageFrame[]) {
  for (let i = 0; i < frames.length; i++) {
    const a = frames[i];
    for (let j = i + 1; j < frames.length; j++) {
      const b = frames[j];
      const ox = a.x < b.x + b.w && a.x + a.w > b.x;
      const oy = a.y < b.y + b.h && a.y + a.h > b.y;
      expect(ox && oy, `frames ${a.id} and ${b.id} overlap`).toBe(false);
    }
  }
}

function assertZeroCardOverlap(nodes: CardNode[]) {
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const sa = estimateCardBox(a);
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const sb = estimateCardBox(b);
      const ox = a.x < b.x + sb.w && a.x + sa.w > b.x;
      const oy = a.y < b.y + sb.h && a.y + sa.h > b.y;
      expect(ox && oy, `cards ${a.id} and ${b.id} overlap`).toBe(false);
    }
  }
}

function assertContainedInFrame(nodes: CardNode[], frame: StageFrame, memberIds: string[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const id of memberIds) {
    const n = byId.get(id)!;
    const s = estimateCardBox(n);
    expect(n.x).toBeGreaterThanOrEqual(frame.x);
    expect(n.x + s.w).toBeLessThanOrEqual(frame.x + frame.w);
    expect(n.y).toBeGreaterThanOrEqual(frame.y);
    expect(n.y + s.h).toBeLessThanOrEqual(frame.y + frame.h);
  }
}

describe("two-level macro/micro StageFrame autoLayout", () => {
  it("lays out 3-stage pipeline with cross-stage branching & zero frame/card overlaps from zero-coord AI plan", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("s1_a", "采集需求与痛点", 0, 10),
        mkCard("s1_b", "确认约束边界与预算", 0, 20),
        mkCard("s2_a", "方案 A：轻量原型验证", 0, 30),
        mkCard("s2_b", "方案 B：架构深度重构", 0, 40),
        mkCard("s2_c", "压测与风险复核", 0, 50),
        mkCard("s3_a", "灰度上线与监控看板", 0, 60),
      ],
      edges: [
        { id: "e1", from: "s1_a", to: "s1_b" },
        { id: "e2", from: "s1_b", to: "s2_a", label: "快验" },
        { id: "e3", from: "s1_b", to: "s2_b", label: "深改" },
        { id: "e4", from: "s2_a", to: "s2_c" },
        { id: "e5", from: "s2_b", to: "s2_c" },
        { id: "e6", from: "s2_c", to: "s3_a" },
      ],
      frames: [
        { id: "f1", title: "阶段一 · 调研", x: 0, y: 0, w: 180, h: 110, tint: "sky" },
        { id: "f2", title: "阶段二 · 落地", x: 0, y: 0, w: 180, h: 110, tint: "amber" },
        { id: "f3", title: "阶段三 · 验收", x: 0, y: 0, w: 180, h: 110, tint: "mint" },
      ],
    };

    const members = new Map<string, string[]>([
      ["f1", ["s1_a", "s1_b"]],
      ["f2", ["s2_a", "s2_b", "s2_c"]],
      ["f3", ["s3_a"]],
    ]);

    expect(await autoLayoutLayer(layer, undefined, undefined, members)).toBe(true);
    assertZeroFrameOverlap(layer.frames!);
    assertZeroCardOverlap(layer.nodes);

    // Stage flow progresses cleanly left-to-right: f1 -> f2 -> f3
    const [f1, f2, f3] = layer.frames!;
    expect(f1.x + f1.w).toBeLessThan(f2.x);
    expect(f2.x + f2.w).toBeLessThan(f3.x);

    assertContainedInFrame(layer.nodes, f1, ["s1_a", "s1_b"]);
    assertContainedInFrame(layer.nodes, f2, ["s2_a", "s2_b", "s2_c"]);
    assertContainedInFrame(layer.nodes, f3, ["s3_a"]);
  });

  it("handles cyclic edges across stages and unstaged loose nodes without any overlap", async () => {
    const layer: CanvasLayer = {
      nodes: [
        { ...mkCard("a1", "开发实现", 10, 10), frameId: "fa" },
        { ...mkCard("a2", "本地单测", 10, 80), frameId: "fa" },
        { ...mkCard("b1", "QA 回归验收", 400, 10), frameId: "fb" },
        { ...mkCard("b2", "缺陷回流修复", 400, 80), frameId: "fb" },
        mkCard("loose1", "独立风险备忘", 900, 200),
      ],
      edges: [
        { id: "e1", from: "a1", to: "a2" },
        { id: "e2", from: "a2", to: "b1" },
        { id: "e3", from: "b1", to: "b2" },
        { id: "e4", from: "b2", to: "a1", dashed: true, label: "打回" },
      ],
      frames: [
        { id: "fa", title: "研发", x: -40, y: -40, w: 200, h: 200 },
        { id: "fb", title: "测试", x: 350, y: -40, w: 200, h: 200 },
      ],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertZeroFrameOverlap(layer.frames!);
    assertZeroCardOverlap(layer.nodes);
    assertContainedInFrame(layer.nodes, layer.frames![0], ["a1", "a2"]);
    assertContainedInFrame(layer.nodes, layer.frames![1], ["b1", "b2"]);
  });

  it("stacks parallel cross-stage fan-out branches vertically so arrows never pierce sibling cards", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("v1", "采集火焰图基线", 0, 10),
        mkCard("v2", "是否缓存未设 TTL？", 0, 20),
        mkCard("v3", "补齐 TTL 随机抖动", 0, 30),
        mkCard("v4", "核对 Goroutine 数量", 0, 40),
      ],
      edges: [
        { id: "e1", from: "v1", to: "v2", label: "拿到证据" },
        { id: "e2", from: "v2", to: "v3", label: "是" },
        { id: "e3", from: "v2", to: "v4", label: "否", dashed: true },
      ],
      frames: [
        { id: "st-1", title: "阶段一 · 取证", x: 0, y: 0, w: 180, h: 110, tint: "sky" },
        { id: "st-2", title: "阶段二 · 落地", x: 0, y: 0, w: 180, h: 110, tint: "mint" },
      ],
    };
    const members = new Map<string, string[]>([
      ["st-1", ["v1", "v2"]],
      ["st-2", ["v3", "v4"]],
    ]);
    expect(await autoLayoutLayer(layer, undefined, undefined, members)).toBe(true);
    assertZeroFrameOverlap(layer.frames!);
    assertZeroCardOverlap(layer.nodes);

    const v3 = layer.nodes.find((n) => n.id === "v3")!;
    const v4 = layer.nodes.find((n) => n.id === "v4")!;
    expect(Math.abs(v3.x - v4.x)).toBeLessThanOrEqual(2);
    expect(v3.y + estimateCardBox(v3).h).toBeLessThan(v4.y);
  });
});
