import { describe, expect, it } from "vitest";
import {
  boardToMarkdownMirror,
  extractTitleFromHtml,
  htmlToMarkdown,
} from "../shared/markdown.js";
import { isSafeUrl, replaceCardHeadlineHtml } from "../shared/sanitize.js";
import {
  absorbNodesIntoCard,
  alignNodesCleanly,
  applyOrbMutation,
  cloneSubgraphWithFreshIds,
  collectCausalChain,
  computeNestedRadar,
  countDescendantCards,
  HistoryStack,
  moveNodesToAncestorLayer,
  nodeHasOrb,
  parsePastedLinesToTitles,
  resolveLayerChain,
  resolveOrbPeekMatchIds,
  toggleOrbOnNodes,
  updateLayerAtPath,
  wrapNodesIntoNewParentCard,
} from "../src/domain/index.js";
import { parseStoredTheme, resolveInitialTheme } from "../src/hooks/themeDefs.js";
import { createStarterBoard } from "./fixtures/starterBoard.js";
import {
  clearBoardHistory,
  performBoardRedo,
  performBoardUndo,
  setBoardSilent,
  useBoardStore,
} from "../src/store/useBoardStore.js";

describe("board store, nested radar, undo & markdown export", () => {
  it("applies orthogonal orbs and preserves core+fuzzy combination", () => {
    const board = createStarterBoard("test-1");
    const next = updateLayerAtPath(board, [], (layer) => {
      const card = layer.nodes.find((n) => n.id === "n-cr")!;
      applyOrbMutation(card, "core");
      applyOrbMutation(card, "fuzzy");
    });
    const card = next.root.nodes.find((n) => n.id === "n-cr")!;
    expect(card.weight).toBe(1);
    expect(card.flow).toBe("fuzzy");
    expect(card.done).toBe(false);

    const toggledDone = updateLayerAtPath(next, [], (layer) => {
      applyOrbMutation(layer.nodes.find((n) => n.id === "n-cr")!, "done");
    });
    expect(toggledDone.root.nodes.find((n) => n.id === "n-cr")!.done).toBe(true);
  });

  it("toggles optical orbs cleanly ON and back OFF on repeated click and enforces recede<->active exclusion", () => {
    const board = createStarterBoard("test-toggle");
    const card = board.root.nodes.find((n) => n.id === "n-cr")!;
    expect(nodeHasOrb(card, "core")).toBe(false);

    toggleOrbOnNodes([card], "core");
    expect(card.weight).toBe(1);
    expect(nodeHasOrb(card, "core")).toBe(true);

    // Clicking core a second time reverts back to neutral
    toggleOrbOnNodes([card], "core");
    expect(card.weight).toBe(0);
    expect(nodeHasOrb(card, "core")).toBe(false);

    // Orthogonal toggle: fuzzy on -> core on -> fuzzy off keeps core intact
    toggleOrbOnNodes([card], "fuzzy");
    toggleOrbOnNodes([card], "core");
    expect(card.weight).toBe(1);
    expect(card.flow).toBe("fuzzy");
    toggleOrbOnNodes([card], "fuzzy");
    expect(card.weight).toBe(1);
    expect(card.flow).toBe("none");

    // Symmetric conflict invariant: active -> recede clears active; recede -> active lifts weight to 0
    applyOrbMutation(card, "active");
    expect(card.flow).toBe("active");
    applyOrbMutation(card, "recede");
    expect(card.weight).toBe(-1);
    expect(card.flow).toBe("none");
    applyOrbMutation(card, "active");
    expect(card.weight).toBe(0);
    expect(card.flow).toBe("active");

    // Recede + waiting is allowed to coexist
    applyOrbMutation(card, "recede");
    applyOrbMutation(card, "waiting");
    expect(card.weight).toBe(-1);
    expect(card.flow).toBe("waiting");
  });

  it("resolves optical orb hover-peek matches with empty-state and reset guardrails", () => {
    const board = createStarterBoard("orb-peek-test");
    const nodes = board.root.nodes;
    // Empty match (no waiting card on starter root) must return null to avoid blacking out canvas
    expect(resolveOrbPeekMatchIds(nodes, "waiting")).toBeNull();
    // Utility action "reset" and null must never peek
    expect(resolveOrbPeekMatchIds(nodes, "reset")).toBeNull();
    expect(resolveOrbPeekMatchIds(nodes, null)).toBeNull();
    // Core & fuzzy match exact cards
    const coreIds = resolveOrbPeekMatchIds(nodes, "core");
    expect(coreIds).not.toBeNull();
    expect(coreIds!.size).toBeGreaterThan(0);
    for (const n of nodes) {
      expect(coreIds!.has(n.id)).toBe(nodeHasOrb(n, "core"));
    }
    const fuzzyIds = resolveOrbPeekMatchIds(nodes, "fuzzy");
    expect(fuzzyIds).not.toBeNull();
    for (const n of nodes) {
      expect(fuzzyIds!.has(n.id)).toBe(nodeHasOrb(n, "fuzzy"));
    }
  });

  it("computes nested X-ray radar and resolves breadcrumb chains", () => {
    const board = createStarterBoard("test-2");
    const arch = board.root.nodes.find((n) => n.id === "n-arch")!;
    const radar = computeNestedRadar(arch.children);
    expect(radar.total).toBe(4);
    expect(radar.core).toBe(2);
    expect(radar.fuzzy).toBe(2);

    const chain = resolveLayerChain(board, ["n-arch"]);
    expect(chain).toHaveLength(2);
    expect(chain[1].title).toBe("下周架构方案评审");
  });

  it("promotes cards up to ancestor layer and absorbs cards into target sub-canvas preserving internal edges", () => {
    const board = createStarterBoard("cross-layer");
    // Promote 2 connected cards from n-arch sub-canvas up to root (depth 0)
    const promoted = moveNodesToAncestorLayer(board, ["n-arch"], 0, ["n-arch-1", "n-arch-2"]);
    expect(promoted.root.nodes.some((n) => n.id === "n-arch-1")).toBe(true);
    expect(promoted.root.nodes.some((n) => n.id === "n-arch-2")).toBe(true);
    expect(promoted.root.edges.some((e) => e.from === "n-arch-1" && e.to === "n-arch-2")).toBe(true);
    const archAfter = promoted.root.nodes.find((n) => n.id === "n-arch")!;
    expect(archAfter.children.nodes.some((n) => n.id === "n-arch-1")).toBe(false);

    // Absorb 2 root cards into n-cr sub-canvas
    const absorbed = absorbNodesIntoCard(promoted, [], "n-cr", ["n-alert", "n-report"]);
    expect(absorbed.root.nodes.some((n) => n.id === "n-alert")).toBe(false);
    const cr = absorbed.root.nodes.find((n) => n.id === "n-cr")!;
    expect(cr.children.nodes.map((n) => n.id).sort()).toEqual(["n-alert", "n-report"]);
  });

  it("collects directed upstream+downstream causal chain cleanly and safely handles cycles", () => {
    const mk = (id: string) => ({
      id,
      html: `<p>${id}</p>`,
      title: id,
      x: 0,
      y: 0,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });
    const layer = {
      nodes: [mk("a"), mk("b"), mk("c"), mk("side"), mk("other")],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
        { id: "e3", from: "a", to: "side" }, // sibling branch off 'a', NOT in b's causal chain
        { id: "e4", from: "c", to: "a" },    // intentional cycle to prove termination
      ],
    };
    const chain = collectCausalChain(layer, "b");
    expect(chain.nodeIds.has("a")).toBe(true);
    expect(chain.nodeIds.has("b")).toBe(true);
    expect(chain.nodeIds.has("c")).toBe(true);
    expect(chain.nodeIds.has("other")).toBe(false);
    expect(chain.edgeIds.has("e1")).toBe(true);
    expect(chain.edgeIds.has("e2")).toBe(true);
  });

  it("resolves initial Day/Night theme from OS preference and migrates all legacy theme IDs", () => {
    expect(resolveInitialTheme(null, false)).toBe("day");
    expect(resolveInitialTheme(null, true)).toBe("night");
    expect(resolveInitialTheme("unknown-legacy", true)).toBe("night");
    expect(parseStoredTheme(null)).toBeNull();
    expect(parseStoredTheme("invalid")).toBeNull();

    for (const legacyDay of ["day", "light", "paper", "sage", "sand", "prism"]) {
      expect(parseStoredTheme(legacyDay)).toBe("day");
      expect(resolveInitialTheme(legacyDay, true)).toBe("day");
    }
    for (const legacyNight of ["night", "dark", "graphite", "midnight"]) {
      expect(parseStoredTheme(legacyNight)).toBe("night");
      expect(resolveInitialTheme(legacyNight, false)).toBe("night");
    }
  });

  it("supports zustand + zundo board undo/redo without polluting history on silent rev syncs", () => {
    const base = createStarterBoard("zundo-1");
    setBoardSilent(base);
    clearBoardHistory();
    expect(useBoardStore.temporal.getState().pastStates).toHaveLength(0);

    const edited1 = { ...base, name: "第一版编辑" };
    useBoardStore.getState().setBoard(edited1);
    expect(useBoardStore.temporal.getState().pastStates).toHaveLength(1);

    // Server rev sync must NOT push an extra undo step
    setBoardSilent({ ...edited1, rev: 2 });
    expect(useBoardStore.temporal.getState().pastStates).toHaveLength(1);

    const undone = performBoardUndo();
    expect(undone?.name).toBe("本周作战桌");
    const redone = performBoardRedo();
    expect(redone?.name).toBe("第一版编辑");

    clearBoardHistory();
    setBoardSilent(null);
  });

  it("supports undo and redo history stack", () => {
    const stack = new HistoryStack<number>(10);
    stack.push(1);
    stack.push(2);
    expect(stack.undo(3)).toBe(2);
    expect(stack.undo(2)).toBe(1);
    expect(stack.redo(1)).toBe(2);
    expect(stack.redo(2)).toBe(3);
  });

  it("converts inline HTML and headings to Markdown and exports full board Markdown mirror", () => {
    const html = '<p><strong>核心任务</strong> 处理 <code>p99</code> <mark>重点</mark></p>';
    expect(extractTitleFromHtml(html)).toBe("核心任务 处理 p99 重点");
    expect(htmlToMarkdown(html)).toBe("**核心任务** 处理 `p99` ==重点==");

    const headingHtml = "<h1>架构评审</h1><p>补齐降级方案</p>";
    expect(extractTitleFromHtml(headingHtml)).toBe("架构评审");
    expect(htmlToMarkdown(headingHtml)).toBe("# 架构评审\n补齐降级方案");

    const board = createStarterBoard("test-md");
    const mirror = boardToMarkdownMirror(board);
    expect(mirror).toContain("# 本周作战桌");
    expect(mirror).toContain("下周架构方案评审");
    expect(mirror).toContain("线上报警根因排查");
    expect(mirror).toContain("确认连接池瓶颈");
    expect(mirror).toContain("关联关系:");
  });

  it("validates URL protocols and preserves body when renaming focal headline", () => {
    expect(isSafeUrl("https://docs.example.com")).toBe(true);
    expect(isSafeUrl("mailto:test@example.com")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("&#106;avascript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>alert(1)</script>")).toBe(false);

    // Renaming focal headline must keep subsequent paragraphs and task checklists intact
    const richCard =
      '<h1>旧母题</h1><p>保留的正文详情</p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>保留子项</p></li></ul>';
    const renamed = replaceCardHeadlineHtml(richCard, "新母题");
    expect(renamed).toContain("<h1>新母题</h1>");
    expect(renamed).toContain("保留的正文详情");
    expect(renamed).toContain("保留子项");
  });

  it("supports paste-to-cards parsing, subgraph cloning, auto-alignment, parent wrapping, and swept log markdown export", () => {
    const pasted = parsePastedLinesToTitles("- [ ] 对齐预算\n1. 压测复盘\n• 补监控告警\n\n纯文本行");
    expect(pasted).toEqual(["对齐预算", "压测复盘", "补监控告警", "纯文本行"]);

    const board = createStarterBoard("prod-utils");
    const arch = board.root.nodes.find((n) => n.id === "n-arch")!;
    expect(countDescendantCards(arch)).toBe(4);

    // Clone subgraph generates completely disjoint fresh IDs while preserving edges & nested children
    let seq = 0;
    const cloned = cloneSubgraphWithFreshIds(
      [board.root.nodes.find((n) => n.id === "n-biz")!, arch],
      board.root.edges,
      (p) => `${p}-copy-${++seq}`
    );
    expect(cloned.nodes).toHaveLength(2);
    expect(cloned.edges).toHaveLength(1);
    expect(cloned.nodes[0].id).not.toBe("n-biz");
    expect(cloned.nodes[1].id).not.toBe("n-arch");
    expect(cloned.edges[0].from).toBe(cloned.nodes[0].id);
    expect(cloned.edges[0].to).toBe(cloned.nodes[1].id);
    expect(cloned.nodes[1].children.nodes).toHaveLength(4);
    expect(cloned.nodes[1].children.nodes[0].id).not.toBe("n-arch-1");

    // Auto-align detects horizontal vs vertical spread
    const hLayer = {
      nodes: [
        { ...arch, id: "a", x: 0, y: 10, children: { nodes: [], edges: [] } },
        { ...arch, id: "b", x: 300, y: 24, children: { nodes: [], edges: [] } },
      ],
      edges: [],
    };
    expect(alignNodesCleanly(hLayer, ["a", "b"])).toBe("horizontal");
    expect(hLayer.nodes[0].y).toBe(hLayer.nodes[1].y);

    // Wrap selected cards into a new parent card preserving internal edge
    const wrapped = wrapNodesIntoNewParentCard(board, [], ["n-biz", "n-arch"], "n-parent-wrap");
    const newParent = wrapped.root.nodes.find((n) => n.id === "n-parent-wrap")!;
    expect(newParent).toBeDefined();
    expect(newParent.children.nodes.map((n) => n.id).sort()).toEqual(["n-arch", "n-biz"]);
    expect(newParent.children.edges).toHaveLength(1);

    // Markdown mirror includes stage frame tag and swept completion log
    wrapped.root.frames = [{ id: "f1", title: "本周推进", x: -400, y: -300, w: 900, h: 600 }];
    wrapped.sweptLog = [
      { title: "完成线上压测", path: ["架构评审"], sweptAt: "2026-12-17T08:00:00.000Z", weight: 1 },
    ];
    const md = boardToMarkdownMirror(wrapped);
    expect(md).toContain("阶段:本周推进");
    expect(md).toContain("## 已完成归档日志");
    expect(md).toContain("★ [架构评审] 完成线上压测");
  });

  it("shares untouched card and sub-canvas references across updateLayerAtPath", () => {
    const board = createStarterBoard("structural-share");
    const origCr = board.root.nodes.find((n) => n.id === "n-cr")!;
    const origArch = board.root.nodes.find((n) => n.id === "n-arch")!;
    const origArchChild = origArch.children.nodes[0];

    // Editing one root card leaves untouched sibling cards and nested sub-canvases === identical
    const updated = updateLayerAtPath(board, [], (layer) => {
      const target = layer.nodes.find((n) => n.id === "n-cr")!;
      target.title = "Updated CR";
      target.html = "<p>Updated CR</p>";
    });
    expect(origCr.title).not.toBe("Updated CR");
    expect(updated.root.nodes.find((n) => n.id === "n-cr")).not.toBe(origCr);
    expect(updated.root.nodes.find((n) => n.id === "n-arch")).toBe(origArch);
    expect(updated.root.nodes.find((n) => n.id === "n-arch")!.children).toBe(origArch.children);

    // Editing a nested card shares untouched root cards and untouched nested siblings
    const nested = updateLayerAtPath(updated, ["n-arch"], (layer) => {
      layer.nodes[0].title = "Updated Child";
    });
    expect(nested.root.nodes.find((n) => n.id === "n-cr")).toBe(updated.root.nodes.find((n) => n.id === "n-cr"));
    expect(nested.root.nodes.find((n) => n.id === "n-arch")!.children.nodes[0]).not.toBe(origArchChild);
    expect(origArchChild.title).not.toBe("Updated Child");
    if (origArch.children.nodes.length > 1) {
      expect(nested.root.nodes.find((n) => n.id === "n-arch")!.children.nodes[1]).toBe(origArch.children.nodes[1]);
    }

    // Missing/partial path falls back to the deepest matched layer without throwing
    const nextW = origArchChild.weight === 1 ? 0 : 1;
    const partial = updateLayerAtPath(board, ["n-arch", "missing-id"], (layer) => {
      layer.nodes[0].weight = nextW;
    });
    expect(partial.root.nodes.find((n) => n.id === "n-arch")!.children.nodes[0].weight).toBe(nextW);
    expect(origArchChild.weight).not.toBe(nextW);
    expect(partial.root.nodes.find((n) => n.id === "n-cr")).toBe(origCr);
  });
});
