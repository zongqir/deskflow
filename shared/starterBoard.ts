import { formatIsoDate } from "./deadline.js";
import type { Board } from "./types.js";

function addDaysISO(base: Date, days: number): string {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return formatIsoDate(next);
}

/**
 * Single source of truth for the first-run / sandbox onboarding canvas.
 * Mirrors `backend/internal/storage/starter.go` with a 3-zone editorial layout:
 *   1. Left focal anchor + free spatial card (freedom beyond strict trees)
 *   2. Center 3-branch interactive spine (Tab/Enter flow, 2x4 optical orbs, sub-canvas)
 *   3. Right recessed StageFrame showcasing self-hosted full capabilities (AI, sync, Docker)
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
      frames: [
        {
          id: "f-selfhost",
          title: "自托管 · 解锁完整版",
          tint: "mist",
          x: 475,
          y: -210,
          w: 310,
          h: 416,
        },
      ],
      nodes: [
        {
          id: "n-root",
          html: "<p><strong>DeskFlow · 空间草稿台</strong></p><p>把脑子里的乱麻铺出来，理顺即开干</p>",
          title: "DeskFlow · 空间草稿台",
          x: -510,
          y: -16,
          weight: 1,
          flow: "active",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key",
          html: "<p>选中按 <code>Tab</code> 往右长枝</p>",
          title: "选中按 Tab 往右长枝",
          x: -145,
          y: -158,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-1",
          html: "<p>按 <code>Enter</code> 长出同级兄弟</p>",
          title: "按 Enter 长出同级兄弟",
          x: 170,
          y: -206,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-2",
          html: "<p>框选多卡自动整理或套框</p>",
          title: "框选多卡自动整理或套框",
          x: 170,
          y: -116,
          weight: 0,
          flow: "none",
          done: true,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-orb",
          html: "<p>拖底部<strong>光学球</strong>砸这张卡</p>",
          title: "拖底部光学球砸这张卡",
          x: -145,
          y: -14,
          weight: 0,
          flow: "fuzzy",
          done: false,
          deadline: addDaysISO(now, 1),
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-orb-1",
          html: "<p>拖四边连线 · <code>Ctrl+.</code> 看因果</p>",
          title: "拖四边连线 · Ctrl+. 看因果",
          x: 170,
          y: -4,
          weight: 0,
          flow: "waiting",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sub",
          html: "<p>按 <code>Space</code> 钻进子画布</p>",
          title: "按 Space 钻进子画布",
          x: -145,
          y: 132,
          weight: 0,
          flow: "none",
          done: false,
          children: {
            nodes: [
              {
                id: "n-sub-1",
                html: "<p>长细节沉到下层，外层始终清爽</p>",
                title: "长细节沉到下层，外层始终清爽",
                x: -195,
                y: -10,
                weight: 0,
                flow: "none",
                done: true,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-sub-2",
                html: "<p>子卡拖回顶部面包屑可直接提层</p>",
                title: "子卡拖回顶部面包屑可直接提层",
                x: 155,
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
          html: "<p>双击空白随手起卡，不锁死树形</p>",
          title: "双击空白随手起卡，不锁死树形",
          x: -510,
          y: 142,
          weight: -1,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sh-ai",
          html: "<p><strong>AI 画盘与人机协同</strong></p><p>一句话生图 · 砸光学球反向遥控 Agent</p>",
          title: "AI 画盘与人机协同",
          x: 497,
          y: -152,
          w: 266,
          weight: 0,
          flow: "active",
          done: false,
          frameId: "f-selfhost",
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sh-sync",
          html: "<p><strong>多端实时同步 &amp; .md 镜像</strong></p><p>电脑 ↔ 手机实时同步 · 自动快照留底</p>",
          title: "多端实时同步 & .md 镜像",
          x: 497,
          y: -26,
          w: 266,
          weight: 0,
          flow: "none",
          done: false,
          frameId: "f-selfhost",
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sh-deploy",
          html: "<p><strong>Docker 30 秒自托管</strong></p><p>开源免费 · <a href=\"https://github.com/zongqir/deskflow\" target=\"_blank\" rel=\"noopener noreferrer\">github.com/zongqir/deskflow</a></p>",
          title: "Docker 30 秒自托管",
          x: 497,
          y: 100,
          w: 266,
          weight: 0,
          flow: "none",
          done: false,
          frameId: "f-selfhost",
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "e-root-key", from: "n-root", to: "n-key" },
        { id: "e-root-orb", from: "n-root", to: "n-orb" },
        { id: "e-root-sub", from: "n-root", to: "n-sub" },
        { id: "e-key-1", from: "n-key", to: "n-key-1" },
        { id: "e-key-2", from: "n-key", to: "n-key-2" },
        { id: "e-orb-1", from: "n-orb", to: "n-orb-1", label: "阻塞" },
      ],
    },
  };
}
