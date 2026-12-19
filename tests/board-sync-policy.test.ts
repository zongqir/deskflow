import { describe, expect, it } from "vitest";
import { ORB_SHORTCUT_MAP, ORB_SPECS } from "../shared/orbSpecs.js";
import { ApiError } from "../src/api/client.js";
import {
  canUseKeepaliveForPayload,
  isDeterministicClientError,
} from "../src/hooks/useBoardSync.js";
import { clearBoardHistory, useBoardStore } from "../src/store/useBoardStore.js";
import { tryAutoMergeConflict } from "../src/hooks/conflictMergeHelper.js";
import { createStarterBoard } from "./fixtures/starterBoard.js";

describe("board sync policy helpers", () => {
  it("distinguishes deterministic 4xx client errors from transient/auth/conflict errors", () => {
    for (const status of [400, 403, 404, 413, 415, 422]) {
      expect(isDeterministicClientError(new ApiError(status, "bad"))).toBe(true);
    }
    for (const status of [401, 408, 409, 429, 500, 502, 503]) {
      expect(isDeterministicClientError(new ApiError(status, "retryable"))).toBe(false);
    }
    expect(isDeterministicClientError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isDeterministicClientError("plain error")).toBe(false);
  });

  it("gates keepalive saves to payloads <= 58 KiB and rejects unserializable inputs", () => {
    expect(canUseKeepaliveForPayload({ id: "b1", text: "small" })).toBe(true);
    expect(canUseKeepaliveForPayload({ id: "b2", blob: "x".repeat(60 * 1024) })).toBe(false);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(canUseKeepaliveForPayload(cyclic)).toBe(false);
  });

  it("exposes 1-6 and 0 optical orb keyboard shortcuts from single-source ORB_SPECS", () => {
    expect(ORB_SHORTCUT_MAP["1"]).toBe("core");
    expect(ORB_SHORTCUT_MAP["2"]).toBe("recede");
    expect(ORB_SHORTCUT_MAP["3"]).toBe("active");
    expect(ORB_SHORTCUT_MAP["4"]).toBe("fuzzy");
    expect(ORB_SHORTCUT_MAP["5"]).toBe("waiting");
    expect(ORB_SHORTCUT_MAP["6"]).toBe("done");
    expect(ORB_SHORTCUT_MAP["0"]).toBe("reset");
    expect(Object.keys(ORB_SHORTCUT_MAP)).toHaveLength(ORB_SPECS.length);
  });

  it("updates midnight dayKey in store without polluting Zundo undo history", () => {
    clearBoardHistory();
    useBoardStore.getState().setDayKey("2099-01-01");
    expect(useBoardStore.getState().dayKey).toBe("2099-01-01");
    expect(useBoardStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("converges tryAutoMergeConflict directly to remoteBoard when localAppliedCount is 0", async () => {
    const base = { ...createStarterBoard("merge-zero"), rev: 2 };
    const local = structuredClone(base);
    const remote = structuredClone(base);
    remote.rev = 3;
    remote.name = "远端已更新标题";

    const outcome = await tryAutoMergeConflict({
      baseBoard: base,
      localBoard: local,
      remoteBoard: remote,
      expectedRev: 2,
    });
    expect(outcome.status).toBe("merged");
    if (outcome.status === "merged") {
      expect(outcome.board.rev).toBe(3);
      expect(outcome.board.name).toBe("远端已更新标题");
      expect(outcome.summary.name).toBe("远端已更新标题");
    }
  });
});
