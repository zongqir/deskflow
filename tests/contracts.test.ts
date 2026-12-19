import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { boardToMarkdownMirror } from "../shared/markdown.js";
import { isSafeUrl } from "../shared/sanitize.js";
import type { Board } from "../shared/types.js";
import {
  BOARD_SCHEMA_VERSION,
  estimateCardBox,
  sanitizeLayerOwnership,
} from "../src/domain/cardBox.js";
import { migrateBoardToV2 } from "../src/domain/layerGeometry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_DIR = path.resolve(__dirname, "../contracts/fixtures");

interface MarkdownGoldenFixture {
  expectedContains: string[];
}

interface XSSCasesFixture {
  urlCases: Array<{ url: string; safe: boolean }>;
}

describe("cross-language contract fixtures (TS <-> Go parity)", () => {
  it("produces Markdown mirror matching shared contracts/fixtures/markdown-golden.json", () => {
    const board = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, "board-roundtrip.json"), "utf8")
    ) as Board;
    const golden = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, "markdown-golden.json"), "utf8")
    ) as MarkdownGoldenFixture;

    const md = boardToMarkdownMirror(board);
    for (const fragment of golden.expectedContains) {
      expect(md).toContain(fragment);
    }

    const nestedBoard: Board = {
      id: "b-nested-md",
      name: "嵌套与传送门镜像",
      archived: false,
      createdAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T00:00:00Z",
      schemaVersion: 2,
      root: {
        frames: [
          { id: "z1", title: "研发交付域", x: 0, y: 0, w: 500, h: 300 },
          { id: "s1", title: "阶段一", parentFrameId: "z1", x: 20, y: 50, w: 220, h: 140 },
        ],
        nodes: [
          { id: "n1", title: "接口改造", html: "<p>接口改造</p>", x: 40, y: 80, frameId: "s1", weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
          { id: "p1", title: "Q4 增长子盘", html: "<p>Q4 增长子盘</p>", x: 40, y: 140, frameId: "s1", weight: 0, flow: "none", done: false, portal: { boardId: "board-q4", nodeId: "t1" }, children: { nodes: [], edges: [] } },
        ],
        edges: [],
      },
    };
    const nestedMd = boardToMarkdownMirror(nestedBoard);
    expect(nestedMd).toContain("阶段:研发交付域 / 阶段一");
    expect(nestedMd).toContain("传送门:board-q4#t1");
  });

  it("matches every URL safety decision in contracts/fixtures/xss-cases.json", () => {
    const xss = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, "xss-cases.json"), "utf8")
    ) as XSSCasesFixture;

    for (const tc of xss.urlCases) {
      expect(isSafeUrl(tc.url), `isSafeUrl(${JSON.stringify(tc.url)})`).toBe(tc.safe);
    }
  });

  it("migrates legacy v1 center-anchored boards to v2 top-left + explicit frameId idempotently", () => {
    const v1 = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, "board-roundtrip.json"), "utf8")
    ) as Board;
    expect(v1.schemaVersion).toBeUndefined();
    const startBefore = v1.root.nodes.find((n) => n.id === "n-start")!;
    const startBox = estimateCardBox(startBefore);

    const v2 = migrateBoardToV2(v1);
    expect(v2.schemaVersion).toBe(BOARD_SCHEMA_VERSION);
    const startAfter = v2.root.nodes.find((n) => n.id === "n-start")!;
    expect(startAfter.x).toBe(Math.round(startBefore.x - startBox.w / 2));
    expect(startAfter.y).toBe(Math.round(startBefore.y - startBox.h / 2));
    expect(startAfter.frameId).toBe("f-stage-1");

    // Idempotent second pass does not double-shift coordinates
    const v2Again = migrateBoardToV2(v2);
    expect(v2Again).toBe(v2);
  });

  it("sanitizeLayerOwnership strips orphan frameId and migrateBoardToV2 losslessly flattens legacy parentId caches", () => {
    const legacyBoard = {
      id: "legacy-cache",
      name: "旧缓存盘",
      archived: false,
      createdAt: "2026-12-17T00:00:00Z",
      updatedAt: "2026-12-17T00:00:00Z",
      schemaVersion: 2 as const,
      root: {
        nodes: [
          {
            id: "a",
            html: "<p>A</p>",
            title: "A",
            x: 0,
            y: 0,
            frameId: "deleted-frame",
            weight: 0 as const,
            flow: "none" as const,
            done: false,
            children: { nodes: [], edges: [] },
          },
          {
            id: "b",
            html: "<p>B</p>",
            title: "B",
            x: 180,
            y: 0,
            parentId: "a",
            branchSide: "right",
            order: 0,
            branchEdge: { label: "依赖" },
            weight: 0 as const,
            flow: "none" as const,
            done: false,
            children: { nodes: [], edges: [] },
          } as unknown as Board["root"]["nodes"][number],
        ],
        edges: [],
      },
    };
    const migrated = migrateBoardToV2(legacyBoard);
    expect(migrated.root.nodes[0].frameId).toBeUndefined();
    expect("parentId" in migrated.root.nodes[1]).toBe(false);
    expect(migrated.root.edges).toHaveLength(1);
    expect(migrated.root.edges[0].from).toBe("a");
    expect(migrated.root.edges[0].to).toBe("b");
    expect(migrated.root.edges[0].label).toBe("依赖");

    sanitizeLayerOwnership(migrated.root);
    expect(migrated.root.nodes[0].frameId).toBeUndefined();
  });
});
