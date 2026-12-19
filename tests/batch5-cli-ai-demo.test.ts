import { describe, expect, it, vi } from "vitest";
import { parseCliArgs, parseIntFlag, resolveCliLocale } from "../cli/args.js";
import { buildApiTargetUrl } from "../cli/client.js";
import { parseEdgeShorthand } from "../cli/plan-parser.js";
import { isSameOriginApiUrl } from "../cli/snapshot.js";
import { computeSpatialSummary } from "../src/domain/aiDiff.js";
import { applyAiPatchToLayer } from "../src/domain/aiPatchApply.js";
import { applyCompletedAiJob } from "../src/hooks/aiJobApply.js";
import type { Board, CanvasLayer } from "../shared/types.js";

describe("Batch 5 CLI, AI & demo hardening", () => {
  it("parses CLI args strictly with integer range checks and locale detection", () => {
    const parsed = parseCliArgs(["b-1", "--deadline", "", "--max-nodes", "40", "--json"]);
    expect(parsed.positional).toEqual(["b-1"]);
    expect(parsed.flags.deadline).toBe("");
    expect(parsed.flags["max-nodes"]).toBe("40");
    expect(parsed.flags.json).toBe(true);

    expect(() => parseCliArgs(["b-1", "--unknown-flag"])).toThrow();
    expect(parseIntFlag("12", "max-nodes", 25, 1, 500)).toBe(12);
    expect(() => parseIntFlag("0", "max-nodes", 25, 1, 500)).toThrow();
    expect(() => parseIntFlag("12abc", "max-nodes", 25, 1, 500)).toThrow();
    expect(resolveCliLocale({ DESKFLOW_LOCALE: "zh-CN" })).toBe("zh-CN");
    expect(resolveCliLocale({ LANG: "en_US.UTF-8" })).toBe("en");
  });

  it("preserves base URL subpath in CLI client and allows empty shorthand edge label", () => {
    expect(buildApiTargetUrl("https://host.example/deskflow", "/api/boards").toString()).toBe(
      "https://host.example/deskflow/api/boards"
    );
    expect(buildApiTargetUrl("http://127.0.0.1:4321/", "api/health").toString()).toBe(
      "http://127.0.0.1:4321/api/health"
    );
    expect(parseEdgeShorthand("a -> b :")).toEqual({ from: "a", to: "b" });
    expect(parseEdgeShorthand("a --> b：依赖")).toEqual({ from: "a", to: "b", label: "依赖" });
  });

  it("restricts snapshot Bearer header injection via exact URL origin parsing", () => {
    expect(isSameOriginApiUrl("/api/boards", "http://127.0.0.1:4321/?board=b1", "http://127.0.0.1:4321")).toBe(true);
    expect(
      isSameOriginApiUrl(
        "https://evil.example/?x=://127.0.0.1:4321/api/boards",
        "http://127.0.0.1:4321/?board=b1",
        "http://127.0.0.1:4321"
      )
    ).toBe(false);
    expect(isSameOriginApiUrl("http://127.0.0.1:4321/assets/index.js", "http://127.0.0.1:4321/", "http://127.0.0.1:4321")).toBe(false);
  });

  it("computes top-left spatial summary and skips collapsed-hidden cards", () => {
    const layer: CanvasLayer = {
      nodes: [
        {
          id: "n1",
          html: "<p>A</p>",
          title: "A",
          x: 100,
          y: 100,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n2",
          html: "<p>Hidden</p>",
          title: "Hidden",
          x: 100,
          y: 100,
          frameId: "f-collapsed",
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [],
      frames: [{ id: "f-collapsed", title: "Collapsed", x: 0, y: 0, w: 300, h: 200, collapsed: true }],
    };
    const summary = computeSpatialSummary(layer);
    expect(summary.overlaps).toBe(0);
  });

  it("does not expand collapsed frames or attach deep invalid parentFrameId on AI patch", async () => {
    const layer: CanvasLayer = {
      nodes: [
        {
          id: "n1",
          html: "<p>One</p>",
          title: "One",
          x: 40,
          y: 60,
          frameId: "f1",
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [],
      frames: [
        { id: "f1", title: "Outer", x: 0, y: 0, w: 220, h: 66, collapsed: true },
        { id: "f2", title: "Inner", x: 10, y: 10, w: 200, h: 120, parentFrameId: "f1" },
      ],
    };
    const res = await applyAiPatchToLayer(layer, {
      summary: "add stage",
      addNodes: [],
      updateNodes: [],
      addEdges: [],
      removeEdges: [],
      addStages: [{ id: "f3", title: "TooDeep", parentFrameId: "f2", nodes: ["n1"] }],
    });
    expect(res.nextLayer.frames?.find((f) => f.id === "f1")?.w).toBe(220);
    expect(res.nextLayer.frames?.find((f) => f.id === "f1")?.h).toBe(66);
    expect(res.nextLayer.frames?.find((f) => f.id === "f3")?.parentFrameId).toBeUndefined();
  });

  it("rejects applyCompletedAiJob cleanly when targetPath segment does not exist", async () => {
    const board: Board = {
      id: "b1",
      name: "Board",
      archived: false,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
      rev: 1,
      schemaVersion: 2,
      root: { nodes: [], edges: [] },
    };
    const outcome = await applyCompletedAiJob(
      {
        id: "j1",
        status: "done",
        mode: "expand_node",
        targetBoardId: "b1",
        targetPath: ["missing-node"],
        result: { name: "Sub", layer: { nodes: [], edges: [] }, model: "m" },
        createdAt: "",
        updatedAt: "",
        quotaLimit: 10,
        quotaRemaining: 9,
      },
      {
        isMobile: false,
        boardRef: { current: board },
        pathRef: { current: [] },
        stageRef: { current: null },
        unmountedRef: { current: false },
        mutateBoard: vi.fn(),
        onSelectIds: vi.fn(),
        onViewportChange: vi.fn(),
        showToast: vi.fn(),
      }
    );
    expect(outcome).toBe("invalid");
  });
});
