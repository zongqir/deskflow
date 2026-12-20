import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "../shared/i18n/index.js";
import { createStarterBoard } from "../shared/starterBoard.js";
import { estimateCardBox } from "../src/domain/cardBox.js";
import {
  demoApi,
  enterDemoMode,
  exitDemoMode,
  isDemoMode,
  refreshDemoStarterForLocale,
  resetDemoSandbox,
} from "../src/api/demoSandbox.js";
import { isUntouchedDemoStarter, makeFreshDemoState } from "../src/api/demoStorage.js";

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("createStarterBoard", () => {
  it.each([
    ["en", "Quick Start"],
    ["zh-CN", "上手试试看"],
  ] as const)(
    "builds a zero-overlap %s onboarding tree showcasing key flow, orbs, and sub-canvas",
    (locale, expectedName) => {
      const board = createStarterBoard("starter-test", new Date("2026-12-19T12:00:00Z"), locale);
      expect(board.schemaVersion).toBe(2);
      expect(board.name).toBe(expectedName);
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
    }
  );
});

describe("demoSandbox runtime", () => {
  beforeEach(() => {
    setLocale("en");
    exitDemoMode({ updateUrl: false });
    resetDemoSandbox();
  });

  afterEach(() => {
    setLocale("en");
    exitDemoMode({ updateUrl: false });
  });

  it("toggles demo mode cleanly, syncs untouched starter across locales, and supports CRUD/search/triage/reset", async () => {
    expect(isDemoMode()).toBe(false);
    enterDemoMode({ updateUrl: false });
    expect(isDemoMode()).toBe(true);

    const boot = await demoApi.bootstrap();
    expect(boot.authenticated).toBe(true);
    expect(boot.user?.id).toBe("demo");
    expect(boot.board?.id).toBe("demo-starter");
    expect(boot.board?.name).toBe("Quick Start");
    expect(boot.aiStatus?.enabled).toBe(false);

    // Switching locale on an untouched starter board seamlessly translates it
    setLocale("zh-CN");
    const syncedZh = refreshDemoStarterForLocale("zh-CN");
    expect(syncedZh?.board.name).toBe("上手试试看");

    // Save mutation persists and bumps rev (and protects user edits from locale overwrite)
    const edited = await demoApi.saveBoard("demo-starter", { name: "我的草稿试玩" });
    expect(edited.board.name).toBe("我的草稿试玩");
    expect(edited.board.rev).toBe(2);
    expect(refreshDemoStarterForLocale("en")).toBeNull();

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

    // Reset restores clean starter board matching active locale
    const resetZh = resetDemoSandbox();
    expect(resetZh.board.name).toBe("上手试试看");
    expect(resetZh.board.rev).toBe(1);

    setLocale("en");
    const resetEn = resetDemoSandbox();
    expect(resetEn.board.name).toBe("Quick Start");
    expect(resetEn.board.rev).toBe(1);

    exitDemoMode({ updateUrl: false });
    expect(isDemoMode()).toBe(false);
  });

  it("includes two localized showcase boards in standalone demo mode", () => {
    const enState = makeFreshDemoState("en", true);
    expect(enState.order).toEqual(["demo-starter", "demo-launch", "demo-agent"]);
    expect(enState.activeBoardId).toBe("demo-starter");
    expect(enState.boards["demo-launch"].name).toBe("Product Launch · v1.0");
    expect(enState.boards["demo-agent"].name).toBe("AI Agent · Auth Refactor");
    expect(enState.boards["demo-launch"].root.nodes.length).toBeGreaterThanOrEqual(6);
    expect(enState.boards["demo-agent"].root.frames?.length).toBe(3);
    expect(isUntouchedDemoStarter(enState)).toBe(true);

    const zhState = makeFreshDemoState("zh-CN", true);
    expect(zhState.boards["demo-launch"].name).toBe("版本发布作战图");
    expect(zhState.boards["demo-agent"].name).toBe("AI 协同 · 鉴权改造");
    expect(isUntouchedDemoStarter(zhState)).toBe(true);

    for (const state of [enState, zhState]) {
      for (const id of ["demo-launch", "demo-agent"]) {
        const nodes = state.boards[id].root.nodes;
        const boxes = nodes.map((n) => ({ id: n.id, ...estimateCardBox(n) }));
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            expect(
              boxesOverlap(boxes[i], boxes[j]),
              `${id} overlap between ${boxes[i].id} and ${boxes[j].id}`
            ).toBe(false);
          }
        }
      }
    }
  });
});
