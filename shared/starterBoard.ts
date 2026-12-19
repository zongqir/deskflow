import { formatIsoDate } from "./deadline.js";
import type { Board } from "./types.js";

function addDaysISO(base: Date, days: number): string {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return formatIsoDate(next);
}

/**
 * Single source of truth for the first-run / sandbox starter board.
 * Mirrors `backend/internal/storage/starter.go` so authenticated fresh workspaces
 * and the zero-login demo sandbox showcase the exact same 10-second onboarding canvas:
 *   - Spatial left-to-right branching spine (Tab / Enter mind-map keyboard flow)
 *   - 2x4 optical orb materiality (core+active, fuzzy+deadline, blocked, done, recede)
 *   - Nested sub-canvas (Space / breadcrumb promotion) + free non-tree spatial card
 */
export function createStarterBoard(id: string, now = new Date()): Board {
  const nowISO = now.toISOString();
  return {
    id,
    name: "上手试试看",
    archived: false,
    createdAt: nowISO,
    updatedAt: nowISO,
    rev: 1,
    schemaVersion: 2,
    root: {
      viewport: { x: 0, y: 0, scale: 1 },
      nodes: [
        {
          id: "n-root",
          html: "<p><strong>把脑子里的乱麻铺出来</strong></p>",
          title: "把脑子里的乱麻铺出来",
          x: -360,
          y: 10,
          weight: 1,
          flow: "active",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key",
          html: "<p>选中按 <code>Tab</code> 往右长枝</p>",
          title: "选中按 Tab 往右长枝",
          x: -30,
          y: -130,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-1",
          html: "<p>按 <code>Enter</code> 长出同级兄弟</p>",
          title: "按 Enter 长出同级兄弟",
          x: 300,
          y: -175,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-2",
          html: "<p>双击空白起新思路</p>",
          title: "双击空白起新思路",
          x: 300,
          y: -85,
          weight: 0,
          flow: "none",
          done: true,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-orb",
          html: "<p>拖底部<strong>光学球</strong>砸这张卡</p>",
          title: "拖底部光学球砸这张卡",
          x: -30,
          y: 0,
          weight: 0,
          flow: "fuzzy",
          done: false,
          deadline: addDaysISO(now, 1),
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-orb-1",
          html: "<p>拖卡片四边自由连线</p>",
          title: "拖卡片四边自由连线",
          x: 300,
          y: 10,
          weight: 0,
          flow: "waiting",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sub",
          html: "<p>按 <code>Space</code> 钻进子画布</p>",
          title: "按 Space 钻进子画布",
          x: -30,
          y: 150,
          weight: 0,
          flow: "none",
          done: false,
          children: {
            nodes: [
              {
                id: "n-sub-1",
                html: "<p>长细节沉到下层，外层保持干净</p>",
                title: "长细节沉到下层，外层保持干净",
                x: -180,
                y: -10,
                weight: 0,
                flow: "none",
                done: true,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-sub-2",
                html: "<p>子卡可拖回顶部面包屑提层</p>",
                title: "子卡可拖回顶部面包屑提层",
                x: 150,
                y: -10,
                weight: 1,
                flow: "fuzzy",
                done: false,
                children: { nodes: [], edges: [] },
              },
            ],
            edges: [{ id: "e-sub-1", from: "n-sub-1", to: "n-sub-2" }],
          },
        },
        {
          id: "n-free",
          html: "<p>自由摆位，不锁死树形</p>",
          title: "自由摆位，不锁死树形",
          x: -360,
          y: 150,
          weight: -1,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "e-root-key", from: "n-root", to: "n-key" },
        { id: "e-root-orb", from: "n-root", to: "n-orb" },
        { id: "e-root-sub", from: "n-root", to: "n-sub" },
        { id: "e-key-1", from: "n-key", to: "n-key-1" },
        { id: "e-key-2", from: "n-key", to: "n-key-2" },
        { id: "e-orb-1", from: "n-orb", to: "n-orb-1", label: "卡点" },
      ],
    },
  };
}
