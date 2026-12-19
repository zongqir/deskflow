import { describe, expect, it } from "vitest";
import { buildCardDeepLink, parseCardDeepLink } from "../shared/deepLink.js";

describe("shared deepLink helpers", () => {
  const origin = "https://desk.example.com";

  it("round-trips nested and root card deep links on the same origin", () => {
    const nested = buildCardDeepLink(origin, {
      boardId: "board-abc123",
      path: ["p1", "p2"],
      nodeId: "n-42",
    });
    expect(parseCardDeepLink(nested, origin)).toEqual({
      boardId: "board-abc123",
      path: ["p1", "p2"],
      nodeId: "n-42",
    });

    const root = buildCardDeepLink(origin, {
      boardId: "board-root",
      path: [],
      nodeId: "n-1",
    });
    expect(root.includes("path=")).toBe(false);
    expect(parseCardDeepLink(root, origin)).toEqual({
      boardId: "board-root",
      path: [],
      nodeId: "n-1",
    });
    expect(parseCardDeepLink("/?board=board-root&node=n-1", origin)).toEqual({
      boardId: "board-root",
      path: [],
      nodeId: "n-1",
    });
  });

  it("rejects cross-origin links, invalid board IDs, missing nodeId, and excessive depth", () => {
    expect(parseCardDeepLink("https://evil.example/?board=b1&node=n1", origin)).toBeNull();
    expect(parseCardDeepLink("https://desk.example.com/?board=../etc&node=n1", origin)).toBeNull();
    expect(parseCardDeepLink("https://desk.example.com/?board=b1", origin)).toBeNull();
    const tooDeep = Array.from({ length: 33 }, (_, i) => `p${i}`).join("/");
    expect(parseCardDeepLink(`/?board=b1&path=${tooDeep}&node=n1`, origin)).toBeNull();
  });
});
