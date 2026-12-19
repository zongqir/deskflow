import { beforeEach, describe, expect, it } from "vitest";
import type { Board } from "../shared/types.js";
import {
  clearAllOfflineData,
  resetOfflineMemoryMirrorForTest,
  saveOfflineBoard,
  saveOfflineSession,
} from "../src/domain/offlineCache.js";
import {
  extractAnchoredSnippet,
  searchOfflineBoards,
  tokenizeSearchQuery,
} from "../src/domain/offlineSearch.js";

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  const storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
}

describe("offlineSearch multi-word AND & anchored snippet", () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    resetOfflineMemoryMirrorForTest();
    clearAllOfflineData();
  });

  it("tokenizes queries cleanly and matches multi-word AND across board, title, and body", () => {
    expect(tokenizeSearchQuery("  支付   限流  ")).toEqual(["支付", "限流"]);

    const board: Board = {
      id: "b-pay",
      name: "Q4 支付稳定性",
      archived: false,
      createdAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T00:00:00Z",
      rev: 1,
      schemaVersion: 2,
      root: {
        nodes: [
          {
            id: "n-1",
            title: "支付架构评审",
            html: "<p>支付架构评审</p><p>第一段仅用于拉长正文铺垫</p><p>网关层接入滑动窗口限流与熔断策略</p>",
            x: 0,
            y: 0,
            weight: 1,
            flow: "active",
            done: false,
          },
          {
            id: "n-2",
            title: "支付监控面板",
            html: "<p>支付监控面板</p><p>看延迟指标</p>",
            x: 200,
            y: 0,
            weight: 0,
            flow: "none",
            done: false,
          },
        ],
        edges: [],
      },
    };
    saveOfflineSession({
      authEnabled: false,
      user: null,
      activeBoardId: board.id,
      boards: [],
    });
    saveOfflineBoard(board);

    const hits = searchOfflineBoards("支付 限流");
    expect(hits).toHaveLength(1);
    expect(hits[0].nodeId).toBe("n-1");
    expect(hits[0].snippet).toContain("限流");

    const crossHits = searchOfflineBoards("Q4 熔断");
    expect(crossHits).toHaveLength(1);
    expect(crossHits[0].nodeId).toBe("n-1");

    expect(searchOfflineBoards("支付 不存在词")).toHaveLength(0);
  });

  it("windows long lines around the matched token with ellipsis", () => {
    const longLine = `${"前置铺垫内容".repeat(20)}核心限流策略在这里出现${"后续说明".repeat(20)}`;
    const snippet = extractAnchoredSnippet(`标题\n${longLine}`, "标题", ["限流"], 48);
    expect(snippet).toContain("限流");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });
});
