import { beforeEach, describe, expect, it } from "vitest";
import {
  clearEditDraft,
  loadEditDraftForBoard,
  persistEditDraft,
  setActiveEditDraftContext,
} from "../src/editor/editDraftStorage.js";

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      removeItem: (k: string) => map.delete(k),
      setItem: (k: string, v: string) => map.set(k, v),
    },
    configurable: true,
    writable: true,
  });
}

describe("editDraftStorage crash-safe card draft recovery", () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    setActiveEditDraftContext(null);
    clearEditDraft();
  });

  it("persists and reloads an uncommitted card edit draft for the matching board", () => {
    setActiveEditDraftContext({ boardId: "b-1", path: ["p1"], nodeId: "n-9" });
    persistEditDraft("<p>写到一半的长段要点内容</p>");

    expect(loadEditDraftForBoard("b-other")).toBeNull();
    const loaded = loadEditDraftForBoard("b-1");
    expect(loaded).not.toBeNull();
    expect(loaded?.nodeId).toBe("n-9");
    expect(loaded?.path).toEqual(["p1"]);
    expect(loaded?.html).toBe("<p>写到一半的长段要点内容</p>");

    clearEditDraft("n-different");
    expect(loadEditDraftForBoard("b-1")).not.toBeNull();

    clearEditDraft("n-9");
    expect(loadEditDraftForBoard("b-1")).toBeNull();
  });

  it("expires drafts older than 24 hours", () => {
    setActiveEditDraftContext({ boardId: "b-1", path: [], nodeId: "n-1" });
    persistEditDraft("<p>旧草稿</p>");
    const expired = loadEditDraftForBoard("b-1", Date.now() + 25 * 60 * 60 * 1000);
    expect(expired).toBeNull();
  });
});
