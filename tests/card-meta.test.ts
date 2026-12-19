import { describe, expect, it } from "vitest";
import {
  findInlineTagSpans,
  formatCardCreatedAt,
  shouldShowCardCreatedAtFooter,
} from "../shared/cardMeta.js";
import type { Board, CardNode } from "../shared/types.js";
import { estimateCardBox } from "../src/domain/cardBox.js";
import { cloneSubgraphWithFreshIds } from "../src/domain/clipboardOps.js";
import { threeWayMergeBoard } from "../src/domain/boardMerge.js";
import { useBoardPrefsStore } from "../src/store/useBoardPrefsStore.js";

function makeNode(overrides: Partial<CardNode> = {}): CardNode {
  return {
    id: "n-1",
    html: "<p>示例卡片</p>",
    title: "示例卡片",
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...overrides,
  };
}

describe("findInlineTagSpans (flomo-style light-Markdown inline #tags)", () => {
  it("matches CJK, Latin, nested slash tags, and punctuation boundaries", () => {
    const text = "#产品/体验 重点核对（#架构，#P0-修复），以及 #Q1_目标！";
    const spans = findInlineTagSpans(text);
    expect(spans.map((s) => s.tag)).toEqual(["#产品/体验", "#架构", "#P0-修复", "#Q1_目标"]);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual([
      "#产品/体验",
      "#架构",
      "#P0-修复",
      "#Q1_目标",
    ]);
  });

  it("strips dangling trailing separators and skips double slashes", () => {
    expect(findInlineTagSpans("#工作/ #设计- #a//b").map((s) => s.tag)).toEqual([
      "#工作",
      "#设计",
    ]);
  });

  it("strictly avoids false positives on headings, URLs, hex colors, pure digits, and mid-word hashes", () => {
    const samples = [
      "# 这是标题不是标签",
      "看 https://desk.example.com/#section-1 说明",
      "背景色 #fff 和 #000 与 #f4f5f7 以及 #10b981 或 #aabbcc00",
      "问题 #123 与排位 #1 不算标签",
      "语言 C# 和 F# 以及 foo#bar 不算标签",
    ];
    for (const s of samples) {
      expect(findInlineTagSpans(s), `unexpected match in: ${s}`).toEqual([]);
    }
  });

  it("allows normal English words that happen to use hex letters without digits", () => {
    expect(findInlineTagSpans("#add #cafe #design").map((s) => s.tag)).toEqual([
      "#add",
      "#cafe",
      "#design",
    ]);
  });
});

describe("formatCardCreatedAt & T1 footer visibility", () => {
  const now = new Date(2026, 11, 19, 22, 15, 0); // 2026-12-19 22:15 local

  it("formats today, yesterday, same-year, and cross-year timestamps concisely", () => {
    const todayIso = new Date(2026, 11, 19, 9, 5, 0).toISOString();
    expect(formatCardCreatedAt(todayIso, now, "en")).toEqual({
      shortText: "Today 09:05",
      fullText: "2026-12-19 09:05",
    });
    expect(formatCardCreatedAt(todayIso, now, "zh-CN")).toEqual({
      shortText: "今天 09:05",
      fullText: "2026-12-19 09:05",
    });

    const yesterdayIso = new Date(2026, 11, 18, 18, 30, 0).toISOString();
    expect(formatCardCreatedAt(yesterdayIso, now, "en")?.shortText).toBe("Yesterday");
    expect(formatCardCreatedAt(yesterdayIso, now, "zh-CN")?.shortText).toBe("昨天");

    const sameYearIso = new Date(2026, 11, 5, 14, 0, 0).toISOString();
    expect(formatCardCreatedAt(sameYearIso, now)?.shortText).toBe("12/05");

    const lastYearIso = new Date(2025, 10, 3, 8, 0, 0).toISOString();
    expect(formatCardCreatedAt(lastYearIso, now)?.shortText).toBe("2025/11/03");
  });

  it("returns null for missing or invalid timestamps (legacy card compatibility)", () => {
    expect(formatCardCreatedAt(undefined, now)).toBeNull();
    expect(formatCardCreatedAt("", now)).toBeNull();
    expect(formatCardCreatedAt("not-a-date", now)).toBeNull();
  });

  it("enforces T1 footer rules: yields to deadline and hides on portals/receded/non-rect shapes", () => {
    const createdAt = "2026-12-19T12:00:00.000Z";
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt }))).toBe(true);
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt, weight: 1 }))).toBe(true);
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt, deadline: "2026-12-20" }))).toBe(false);
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt, weight: -1 }))).toBe(false);
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt, shape: "pill" }))).toBe(false);
    expect(shouldShowCardCreatedAtFooter(makeNode({ createdAt, shape: "decision" }))).toBe(false);
    expect(
      shouldShowCardCreatedAtFooter(makeNode({ createdAt, portal: { boardId: "b2" } }))
    ).toBe(false);
    expect(
      shouldShowCardCreatedAtFooter(makeNode({ createdAt, title: "", html: "<p></p>" }))
    ).toBe(false);
    expect(shouldShowCardCreatedAtFooter(makeNode())).toBe(false);
  });

  it("accounts for T1 createdAt footer in estimateCardBox only when showCardTime is enabled", () => {
    const legacy = estimateCardBox(makeNode());
    const withCreatedHidden = estimateCardBox(makeNode({ createdAt: "2026-12-19T12:00:00.000Z" }));
    const withCreatedShown = estimateCardBox(
      makeNode({ createdAt: "2026-12-19T12:00:00.000Z" }),
      { showCardTime: true }
    );
    const withBoth = estimateCardBox(
      makeNode({ createdAt: "2026-12-19T12:00:00.000Z", deadline: "2026-12-22" }),
      { showCardTime: true }
    );
    expect(withCreatedHidden.h).toBe(legacy.h);
    expect(withCreatedShown.h).toBe(legacy.h + 18);
    expect(withBoth.h).toBe(withCreatedShown.h);
  });

  it("isolates per-board showCardTime toggle in useBoardPrefsStore with default off", () => {
    const store = useBoardPrefsStore.getState();
    store.setBoardShowCardTime("b-flow", false);
    store.setBoardShowCardTime("b-inbox", false);
    expect(Boolean(useBoardPrefsStore.getState().showCardTimeByBoard["b-flow"])).toBe(false);
    expect(Boolean(useBoardPrefsStore.getState().showCardTimeByBoard["b-inbox"])).toBe(false);

    expect(useBoardPrefsStore.getState().toggleBoardShowCardTime("b-inbox")).toBe(true);
    expect(Boolean(useBoardPrefsStore.getState().showCardTimeByBoard["b-inbox"])).toBe(true);
    expect(Boolean(useBoardPrefsStore.getState().showCardTimeByBoard["b-flow"])).toBe(false);

    expect(useBoardPrefsStore.getState().toggleBoardShowCardTime("b-inbox")).toBe(false);
    expect(Boolean(useBoardPrefsStore.getState().showCardTimeByBoard["b-inbox"])).toBe(false);
  });
});

describe("createdAt preservation across clipboard clone and 3-way merge", () => {
  it("stamps fresh createdAt when cloning cards via clipboard", () => {
    const oldTs = "2025-01-01T00:00:00.000Z";
    let seq = 0;
    const cloned = cloneSubgraphWithFreshIds(
      [makeNode({ id: "n1", createdAt: oldTs })],
      [],
      (p) => `${p}-${++seq}`
    );
    expect(cloned.nodes[0].createdAt).toBeTruthy();
    expect(cloned.nodes[0].createdAt).not.toBe(oldTs);
  });

  it("preserves createdAt during three-way conflict merge", () => {
    const createdAt = "2026-12-18T10:00:00.000Z";
    const mkBoard = (html: string, title: string): Board => ({
      id: "b1",
      name: "合并测试",
      archived: false,
      createdAt: "2026-12-18T09:00:00.000Z",
      updatedAt: "2026-12-18T10:00:00.000Z",
      root: {
        nodes: [makeNode({ id: "n1", html, title, createdAt })],
        edges: [],
      },
    });
    const base = mkBoard("<p>初始</p>", "初始");
    const local = mkBoard("<p>本地修改 #架构</p>", "本地修改 #架构");
    const remote = mkBoard("<p>初始</p>", "初始");
    remote.root.nodes[0].flow = "active";

    const merged = threeWayMergeBoard(base, local, remote);
    expect(merged.merged.root.nodes[0].createdAt).toBe(createdAt);
    expect(merged.merged.root.nodes[0].flow).toBe("active");
    expect(merged.merged.root.nodes[0].title).toBe("本地修改 #架构");
  });
});
