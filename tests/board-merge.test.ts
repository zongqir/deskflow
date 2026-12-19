import { describe, expect, it } from "vitest";
import type { Board, CardNode } from "../shared/types.js";
import { threeWayMergeBoard } from "../src/domain/boardMerge.js";
import { cloneBoard } from "../src/domain/layerTree.js";

function makeNode(id: string, title: string, extra: Partial<CardNode> = {}): CardNode {
  return {
    id,
    title,
    html: `<p>${title}</p>`,
    x: 100,
    y: 100,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

function makeBaseBoard(): Board {
  return {
    id: "b-merge",
    name: "协同盘面",
    archived: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    rev: 5,
    schemaVersion: 2,
    root: {
      nodes: [
        makeNode("n1", "卡片一", {
          x: 0,
          y: 0,
          children: {
            nodes: [makeNode("c1", "子卡一", { x: 10, y: 10 })],
            edges: [],
          },
        }),
        makeNode("n2", "卡片二", { x: 320, y: 0 }),
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      frames: [{ id: "f1", title: "阶段一", x: -20, y: -40, w: 600, h: 300 }],
    },
  };
}

describe("threeWayMergeBoard", () => {
  it("auto-merges disjoint card additions, field edits on the same card, and nested children without conflicts", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);

    // Local edits n1 text, adds local-only n3, and adds child c2 inside n1
    local.root.nodes[0].title = "卡片一（本端正文）";
    local.root.nodes[0].html = "<p>卡片一（本端正文）</p>";
    local.root.nodes[0].children.nodes.push(makeNode("c2", "本端新增子卡"));
    local.root.nodes.push(makeNode("n3", "本端新增卡", { x: 640, y: 0 }));

    // Remote moves n1, sets n1 deadline, marks n2 done, edits child c1, adds remote-only n4
    remote.rev = 6;
    remote.updatedAt = "2026-01-01T00:05:00.000Z";
    remote.root.nodes[0].x = 40;
    remote.root.nodes[0].y = 80;
    remote.root.nodes[0].deadline = "2026-12-31";
    remote.root.nodes[0].children.nodes[0].flow = "active";
    remote.root.nodes[1].done = true;
    remote.root.nodes.push(makeNode("n4", "远端新增卡", { x: 640, y: 200 }));

    const res = threeWayMergeBoard(base, local, remote);
    expect(res.conflicts).toHaveLength(0);
    expect(res.remoteAppliedCount).toBeGreaterThanOrEqual(3);
    expect(res.merged.rev).toBe(6);

    const n1 = res.merged.root.nodes.find((n) => n.id === "n1")!;
    expect(n1.title).toBe("卡片一（本端正文）");
    expect(n1.x).toBe(40);
    expect(n1.y).toBe(80);
    expect(n1.deadline).toBe("2026-12-31");
    expect(n1.children.nodes.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(n1.children.nodes[0].flow).toBe("active");

    expect(res.merged.root.nodes.find((n) => n.id === "n2")?.done).toBe(true);
    expect(res.merged.root.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n3", "n4"]);
  });

  it("reports true conflicts when both sides edit the same card content while still merging non-conflicting remote cards", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);

    local.root.nodes[0].title = "本端标题";
    local.root.nodes[0].html = "<p>本端标题</p>";
    remote.rev = 7;
    remote.root.nodes[0].title = "远端标题";
    remote.root.nodes[0].html = "<p>远端标题</p>";
    remote.root.nodes.push(makeNode("n-remote", "远端独立卡片"));

    const preferLocal = threeWayMergeBoard(base, local, remote, { prefer: "local" });
    expect(preferLocal.conflicts).toHaveLength(1);
    expect(preferLocal.conflicts[0].id).toBe("n1");
    expect(preferLocal.conflicts[0].fields).toEqual(["content"]);
    expect(preferLocal.remoteAppliedCount).toBe(1);
    expect(preferLocal.merged.root.nodes.find((n) => n.id === "n1")?.title).toBe("本端标题");
    expect(preferLocal.merged.root.nodes.some((n) => n.id === "n-remote")).toBe(true);

    const preferRemote = threeWayMergeBoard(base, local, remote, { prefer: "remote" });
    expect(preferRemote.merged.root.nodes.find((n) => n.id === "n1")?.title).toBe("远端标题");
  });

  it("handles clean deletion vs edit-delete conflict and strips dangling edges/frames", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);

    // Remote deletes untouched n2 and frame f1 -> clean delete + dangling edge e1 pruned
    remote.rev = 8;
    remote.root.nodes = remote.root.nodes.filter((n) => n.id !== "n2");
    remote.root.edges = [];
    remote.root.frames = [];
    local.root.nodes[0].frameId = "f1"; // local assigned frame that remote deleted

    const cleanRes = threeWayMergeBoard(base, local, remote);
    expect(cleanRes.conflicts).toHaveLength(0);
    expect(cleanRes.merged.root.nodes.map((n) => n.id)).toEqual(["n1"]);
    expect(cleanRes.merged.root.edges).toHaveLength(0);
    expect(cleanRes.merged.root.nodes[0].frameId).toBeUndefined();

    // Edit-vs-delete conflict when local edited n2 while remote deleted n2
    const localEdited = cloneBoard(base);
    localEdited.root.nodes[1].title = "本端改过的卡片二";
    localEdited.root.nodes[1].html = "<p>本端改过的卡片二</p>";
    const conflictRes = threeWayMergeBoard(base, localEdited, remote, { prefer: "local" });
    expect(conflictRes.conflicts.some((c) => c.id === "n2" && c.kind === "delete_edit")).toBe(true);
    expect(conflictRes.merged.root.nodes.some((n) => n.id === "n2")).toBe(true);
  });

  it("merges cross-layer card moves without ever duplicating node IDs", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);

    // Local promotes c1 from n1.children to root; remote doesn't touch c1
    const promoted = local.root.nodes[0].children.nodes.pop()!;
    local.root.nodes.push(promoted);
    remote.rev = 9;
    remote.root.nodes[1].weight = 1;

    const res = threeWayMergeBoard(base, local, remote);
    expect(res.conflicts).toHaveLength(0);
    expect(res.merged.root.nodes.some((n) => n.id === "c1")).toBe(true);
    expect(res.merged.root.nodes[0].children.nodes.some((n) => n.id === "c1")).toBe(false);
    expect(res.merged.root.nodes.find((n) => n.id === "n2")?.weight).toBe(1);

    // When remote also edited c1 while local promoted it -> conflict, still zero duplicate IDs
    const remoteEdited = cloneBoard(remote);
    remoteEdited.root.nodes[0].children.nodes[0].title = "远端改过的子卡";
    remoteEdited.root.nodes[0].children.nodes[0].html = "<p>远端改过的子卡</p>";
    const conflictRes = threeWayMergeBoard(base, local, remoteEdited, { prefer: "local" });
    expect(conflictRes.conflicts.some((c) => c.id === "c1" && c.kind === "moved")).toBe(true);
    const allIds: string[] = [];
    const walk = (layer: Board["root"]) => {
      for (const n of layer.nodes) {
        allIds.push(n.id);
        walk(n.children);
      }
    };
    walk(conflictRes.merged.root);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("unions and deduplicates sweptLog entries across both devices", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);
    local.sweptLog = [
      { title: "旧事项", path: [], sweptAt: "2026-01-01T10:00:00.000Z", weight: 0 },
      { title: "本端了结", path: [], sweptAt: "2026-01-02T10:00:00.000Z", weight: 1 },
    ];
    remote.sweptLog = [
      { title: "旧事项", path: [], sweptAt: "2026-01-01T10:00:00.000Z", weight: 0 },
      { title: "远端了结", path: ["A"], sweptAt: "2026-01-03T10:00:00.000Z", weight: 0 },
    ];
    const res = threeWayMergeBoard(base, local, remote);
    expect(res.conflicts).toHaveLength(0);
    expect(res.merged.sweptLog?.map((s) => s.title)).toEqual(["远端了结", "本端了结", "旧事项"]);
  });

  it("supports per-conflict local/remote cherry-picking and emits readable previews", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);

    // Conflict on node A and node B simultaneously
    local.root.nodes[0].title = "本端 A";
    local.root.nodes[0].html = "<p>本端 A 文案</p>";
    remote.root.nodes[0].title = "远端 A";
    remote.root.nodes[0].html = "<p>远端 A 文案</p>";

    local.root.nodes[1].title = "本端 B";
    local.root.nodes[1].html = "<p>本端 B 文案</p>";
    remote.root.nodes[1].title = "远端 B";
    remote.root.nodes[1].html = "<p>远端 B 文案</p>";

    const inspected = threeWayMergeBoard(base, local, remote, { prefer: "local" });
    expect(inspected.conflicts).toHaveLength(2);
    const ca = inspected.conflicts.find((c) => c.id === "n1")!;
    const cb = inspected.conflicts.find((c) => c.id === "n2")!;
    expect(ca.key).toBe("node:n1");
    expect(ca.localPreview).toContain("本端 A 文案");
    expect(ca.remotePreview).toContain("远端 A 文案");

    // Keep local for n1, pick remote for n2
    const picked = threeWayMergeBoard(base, local, remote, {
      prefer: "local",
      choices: { [ca.key]: "local", [cb.key]: "remote" },
    });
    expect(picked.merged.root.nodes.find((n) => n.id === "n1")?.title).toBe("本端 A");
    expect(picked.merged.root.nodes.find((n) => n.id === "n2")?.title).toBe("远端 B");
  });

  it("detects node height-only edit vs remote delete conflict", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);
    local.root.nodes[0].h = 180;
    remote.root.nodes = remote.root.nodes.filter((n) => n.id !== "n1");
    const res = threeWayMergeBoard(base, local, remote, { prefer: "local" });
    expect(res.conflicts.some((c) => c.id === "n1" && c.kind === "delete_edit")).toBe(true);
    expect(res.merged.root.nodes.find((n) => n.id === "n1")?.h).toBe(180);
  });

  it("sanitizes cyclic and over-depth stageFrame parentFrameId links produced by concurrent merges", () => {
    const base = makeBaseBoard();
    base.root.frames = [
      { id: "f1", title: "F1", x: 0, y: 0, w: 400, h: 300 },
      { id: "f2", title: "F2", x: 480, y: 0, w: 400, h: 300 },
      { id: "f3", title: "F3", x: 960, y: 0, w: 300, h: 200 },
    ];
    // Cyclic merge: local nests f1 -> f2, remote nests f2 -> f1
    const localCyc = cloneBoard(base);
    const remoteCyc = cloneBoard(base);
    localCyc.root.frames![0].parentFrameId = "f2";
    remoteCyc.root.frames![1].parentFrameId = "f1";
    const cycRes = threeWayMergeBoard(base, localCyc, remoteCyc);
    expect(cycRes.conflicts).toHaveLength(0);
    const f1 = cycRes.merged.root.frames!.find((f) => f.id === "f1")!;
    const f2 = cycRes.merged.root.frames!.find((f) => f.id === "f2")!;
    expect(Boolean(f1.parentFrameId && f2.parentFrameId)).toBe(false);

    // Over-depth merge: local nests f2 -> f1, remote nests f3 -> f2 (depth 3 > max 2)
    const localDeep = cloneBoard(base);
    const remoteDeep = cloneBoard(base);
    localDeep.root.frames![1].parentFrameId = "f1";
    remoteDeep.root.frames![2].parentFrameId = "f2";
    const deepRes = threeWayMergeBoard(base, localDeep, remoteDeep);
    const byId = new Map(deepRes.merged.root.frames!.map((f) => [f.id, f]));
    for (const f of deepRes.merged.root.frames!) {
      if (f.parentFrameId) {
        const parent = byId.get(f.parentFrameId);
        expect(parent).toBeTruthy();
        expect(parent!.parentFrameId).toBeUndefined();
      }
    }
  });

  it("merges disjoint edge attribute edits (label vs dashed) without false conflict", () => {
    const base = makeBaseBoard();
    const local = cloneBoard(base);
    const remote = cloneBoard(base);
    local.root.edges[0].label = "阻塞";
    remote.root.edges[0].dashed = true;
    const res = threeWayMergeBoard(base, local, remote);
    expect(res.conflicts).toHaveLength(0);
    expect(res.merged.root.edges[0].label).toBe("阻塞");
    expect(res.merged.root.edges[0].dashed).toBe(true);
  });

  it("emits distinct frame conflict previews when only frame flags differ", () => {
    const base = makeBaseBoard();
    base.root.frames = [{ id: "f1", title: "Phase 1", x: 0, y: 0, w: 300, h: 200 }];
    const local = cloneBoard(base);
    const remote = cloneBoard(base);
    local.root.frames![0].pinned = true;
    remote.root.frames![0].collapsed = true;
    const res = threeWayMergeBoard(base, local, remote);
    // Disjoint flags merge cleanly; same-flag conflict produces distinct previews
    expect(res.conflicts).toHaveLength(0);
    const local2 = cloneBoard(base);
    const remote2 = cloneBoard(base);
    local2.root.frames![0].tint = "sky";
    remote2.root.frames![0].tint = "mint";
    const res2 = threeWayMergeBoard(base, local2, remote2);
    expect(res2.conflicts).toHaveLength(1);
    expect(res2.conflicts[0].localPreview).not.toBe(res2.conflicts[0].remotePreview);
  });
});
