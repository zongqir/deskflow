import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspaceUiStore } from "../src/store/useWorkspaceUiStore.js";

describe("useWorkspaceUiStore atomic selection & lifecycle invariants", () => {
  beforeEach(() => {
    useWorkspaceUiStore.getState().resetForBoardSwitch();
    useWorkspaceUiStore.getState().clearSelection();
    useWorkspaceUiStore.getState().dismissToast();
  });

  it("enforces exclusive atomic card vs frame selection transitions", () => {
    const store = useWorkspaceUiStore.getState();

    store.selectSingleNode("n1");
    expect(Array.from(useWorkspaceUiStore.getState().selectedIds)).toEqual(["n1"]);
    expect(useWorkspaceUiStore.getState().selectedFrameIds.size).toBe(0);

    // Selecting a single frame atomically clears card selection
    store.selectSingleFrame("f1");
    expect(useWorkspaceUiStore.getState().selectedIds.size).toBe(0);
    expect(Array.from(useWorkspaceUiStore.getState().selectedFrameIds)).toEqual(["f1"]);

    // Selecting a single node atomically clears frame selection
    store.selectSingleNode("n2");
    expect(Array.from(useWorkspaceUiStore.getState().selectedIds)).toEqual(["n2"]);
    expect(useWorkspaceUiStore.getState().selectedFrameIds.size).toBe(0);

    // Hybrid selection keeps both sets simultaneously
    store.selectHybrid(["n1", "n2"], ["f1"]);
    expect(Array.from(useWorkspaceUiStore.getState().selectedIds)).toEqual(["n1", "n2"]);
    expect(Array.from(useWorkspaceUiStore.getState().selectedFrameIds)).toEqual(["f1"]);

    // Toggle adds/removes frame without touching cards
    store.toggleSelectedFrameId("f2");
    expect(Array.from(useWorkspaceUiStore.getState().selectedIds)).toEqual(["n1", "n2"]);
    expect(Array.from(useWorkspaceUiStore.getState().selectedFrameIds)).toEqual(["f1", "f2"]);
  });

  it("avoids allocating new Set references on no-op selection updates", () => {
    const store = useWorkspaceUiStore.getState();
    store.selectHybrid(["n1"], ["f1"]);
    const s1 = useWorkspaceUiStore.getState();
    store.selectHybrid(["n1"], ["f1"]);
    const s2 = useWorkspaceUiStore.getState();
    expect(s2.selectedIds).toBe(s1.selectedIds);
    expect(s2.selectedFrameIds).toBe(s1.selectedFrameIds);

    store.clearSelection();
    const s3 = useWorkspaceUiStore.getState();
    store.clearSelection();
    const s4 = useWorkspaceUiStore.getState();
    expect(s4.selectedIds).toBe(s3.selectedIds);
    expect(s4.selectedFrameIds).toBe(s3.selectedFrameIds);
  });

  it("clears selection, editing, spotlight, and deadline pop atomically on jump/switch resets", () => {
    const store = useWorkspaceUiStore.getState();
    store.selectHybrid(["n1"], ["f1"]);
    store.beginNewCardEdit("n1");
    store.setSpotlightNodeId("n1");
    store.setDeadlinePop({
      nodeIds: ["n1"],
      current: "2026-12-31",
      anchor: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    });

    store.resetForLayerJump();
    const after = useWorkspaceUiStore.getState();
    expect(after.selectedIds.size).toBe(0);
    expect(after.selectedFrameIds.size).toBe(0);
    expect(after.editingId).toBeNull();
    expect(after.newEditingId).toBeNull();
    expect(after.spotlightNodeId).toBeNull();
    expect(after.deadlinePop).toBeNull();
  });
});
