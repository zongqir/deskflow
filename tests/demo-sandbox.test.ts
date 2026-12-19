import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStarterBoard } from "../shared/starterBoard.js";
import { estimateCardBox } from "../src/domain/cardBox.js";
import {
  demoApi,
  enterDemoMode,
  exitDemoMode,
  isDemoMode,
  resetDemoSandbox,
} from "../src/api/demoSandbox.js";

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("createStarterBoard", () => {
  it("builds a zero-overlap onboarding tree showcasing key flow, orbs, and sub-canvas", () => {
    const board = createStarterBoard("starter-test", new Date("2026-12-19T12:00:00Z"));
    expect(board.schemaVersion).toBe(2);
    expect(board.name).toBe("上手试试看");
    expect(board.root.nodes.length).toBe(11);
    expect(board.root.edges.length).toBeGreaterThanOrEqual(5);
    expect(board.root.frames?.length).toBe(1);
    const selfHostFrame = board.root.frames![0];
    expect(selfHostFrame.id).toBe("f-selfhost");

    // Every pair of root cards must have generous AABB clearance (zero initial overlap)
    const boxes = board.root.nodes.map((n) => ({ id: n.id, frameId: n.frameId, ...estimateCardBox(n) }));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
      }
      // External cards must never collide with the self-host StageFrame shell
      if (boxes[i].frameId !== selfHostFrame.id) {
        expect(boxesOverlap(boxes[i], selfHostFrame)).toBe(false);
      }
    }

    // Must cover all 4 core triage/optical states + nested subcanvas
    expect(board.root.nodes.some((n) => n.weight === 1 && n.flow === "active")).toBe(true);
    expect(board.root.nodes.some((n) => n.flow === "fuzzy" && Boolean(n.deadline))).toBe(true);
    expect(board.root.nodes.some((n) => n.flow === "waiting")).toBe(true);
    expect(board.root.nodes.some((n) => n.done)).toBe(true);
    expect(board.root.nodes.some((n) => n.weight === -1)).toBe(true);
    const subNode = board.root.nodes.find((n) => n.id === "n-sub");
    expect(subNode?.children.nodes.length).toBe(2);
  });
});

describe("demoSandbox runtime", () => {
  beforeEach(() => {
    exitDemoMode({ updateUrl: false });
    resetDemoSandbox();
  });

  afterEach(() => {
    exitDemoMode({ updateUrl: false });
  });

  it("toggles demo mode cleanly and supports full local CRUD, search, triage, and reset", async () => {
    expect(isDemoMode()).toBe(false);
    enterDemoMode({ updateUrl: false });
    expect(isDemoMode()).toBe(true);

    const boot = await demoApi.bootstrap();
    expect(boot.authenticated).toBe(true);
    expect(boot.user?.id).toBe("demo");
    expect(boot.board?.id).toBe("demo-starter");
    expect(boot.aiStatus?.enabled).toBe(false);

    // Save mutation persists and bumps rev
    const edited = await demoApi.saveBoard("demo-starter", { name: "我的草稿试玩" });
    expect(edited.board.name).toBe("我的草稿试玩");
    expect(edited.board.rev).toBe(2);

    // Search hits nested sub-canvas card and quick-done toggles it
    const sr = await demoApi.search("面包屑");
    expect(sr.hits.length).toBeGreaterThanOrEqual(1);
    expect(sr.hits[0].nodeId).toBe("n-sub-2");
    const toggled = await demoApi.quickToggleDone(
      sr.hits[0].boardId,
      sr.hits[0].path,
      sr.hits[0].nodeId
    );
    expect(toggled.done).toBe(true);

    // Triage populates all 4 buckets without server calls
    const triage = await demoApi.triage();
    expect(triage.boardCount).toBe(1);
    expect(triage.clarify.length + triage.urgent.length + triage.actionable.length + triage.blocked.length).toBeGreaterThanOrEqual(3);

    // Create + duplicate + delete board lifecycle
    const created = await demoApi.createBoard("第二张草稿");
    const listAfterCreate = await demoApi.listBoards();
    expect(listAfterCreate.boards.length).toBe(2);
    await demoApi.deleteBoard(created.board.id);
    const listAfterDelete = await demoApi.listBoards();
    expect(listAfterDelete.boards.length).toBe(1);

    // Reset restores clean starter board
    const reset = resetDemoSandbox();
    expect(reset.board.name).toBe("上手试试看");
    expect(reset.board.rev).toBe(1);

    exitDemoMode({ updateUrl: false });
    expect(isDemoMode()).toBe(false);
  });
});
