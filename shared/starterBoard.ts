import { formatIsoDate } from "./deadline.js";
import { getLocale, isZhLocale, type Locale } from "./i18n/index.js";
import type { Board } from "./types.js";

function addDaysISO(base: Date, days: number): string {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return formatIsoDate(next);
}

interface StarterCopy {
  boardName: string;
  frameTitle: string;
  rootHtml: string;
  rootTitle: string;
  keyHtml: string;
  keyTitle: string;
  key1Html: string;
  key1Title: string;
  key2Html: string;
  key2Title: string;
  orbHtml: string;
  orbTitle: string;
  orb1Html: string;
  orb1Title: string;
  orbEdgeLabel: string;
  subHtml: string;
  subTitle: string;
  sub1Html: string;
  sub1Title: string;
  sub2Html: string;
  sub2Title: string;
  freeHtml: string;
  freeTitle: string;
  shAiHtml: string;
  shAiTitle: string;
  shSyncHtml: string;
  shSyncTitle: string;
  shDeployHtml: string;
  shDeployTitle: string;
}

const STARTER_COPY: Record<Locale, StarterCopy> = {
  "zh-CN": {
    boardName: "上手试试看",
    frameTitle: "自托管 · 解锁完整版",
    rootHtml: "<p><strong>DeskFlow · 空间草稿台</strong></p><p>把脑子里的乱麻铺出来，理顺即开干</p>",
    rootTitle: "DeskFlow · 空间草稿台",
    keyHtml: "<p>选中按 <code>Tab</code> 往右长枝</p>",
    keyTitle: "选中按 Tab 往右长枝",
    key1Html: "<p>按 <code>Enter</code> 长出同级兄弟</p>",
    key1Title: "按 Enter 长出同级兄弟",
    key2Html: "<p>框选多卡自动整理或套框</p>",
    key2Title: "框选多卡自动整理或套框",
    orbHtml: "<p>拖底部<strong>光学球</strong>砸这张卡</p>",
    orbTitle: "拖底部光学球砸这张卡",
    orb1Html: "<p>拖四边连线 · <code>Ctrl+.</code> 看因果</p>",
    orb1Title: "拖四边连线 · Ctrl+. 看因果",
    orbEdgeLabel: "阻塞",
    subHtml: "<p>按 <code>Space</code> 钻进子画布</p>",
    subTitle: "按 Space 钻进子画布",
    sub1Html: "<p>长细节沉到下层，外层始终清爽</p>",
    sub1Title: "长细节沉到下层，外层始终清爽",
    sub2Html: "<p>子卡拖回顶部面包屑可直接提层</p>",
    sub2Title: "子卡拖回顶部面包屑可直接提层",
    freeHtml: "<p>双击空白随手起卡，不锁死树形</p>",
    freeTitle: "双击空白随手起卡，不锁死树形",
    shAiHtml: "<p><strong>AI 画盘与人机协同</strong></p><p>一句话生图 · 砸光学球反向遥控 Agent</p>",
    shAiTitle: "AI 画盘与人机协同",
    shSyncHtml: "<p><strong>多端实时同步 &amp; .md 镜像</strong></p><p>电脑 ↔ 手机实时同步 · 自动快照留底</p>",
    shSyncTitle: "多端实时同步 & .md 镜像",
    shDeployHtml:
      "<p><strong>Docker 30 秒自托管</strong></p><p>开源免费 · <a href=\"https://github.com/zongqir/deskflow\" target=\"_blank\" rel=\"noopener noreferrer\">github.com/zongqir/deskflow</a></p>",
    shDeployTitle: "Docker 30 秒自托管",
  },
  en: {
    boardName: "Quick Start",
    frameTitle: "Self-host · Unlock Full Edition",
    rootHtml: "<p><strong>DeskFlow · Spatial Scratchpad</strong></p><p>Lay out the mess in your head, then ship</p>",
    rootTitle: "DeskFlow · Spatial Scratchpad",
    keyHtml: "<p>Press <code>Tab</code> to branch right</p>",
    keyTitle: "Press Tab to branch right",
    key1Html: "<p>Press <code>Enter</code> for a sibling</p>",
    key1Title: "Press Enter for a sibling",
    key2Html: "<p>Select cards to arrange or frame</p>",
    key2Title: "Select cards to arrange or frame",
    orbHtml: "<p>Drop bottom <strong>orbs</strong> onto cards</p>",
    orbTitle: "Drop bottom orbs onto cards",
    orb1Html: "<p>Drag edges · <code>Ctrl+.</code> for flow</p>",
    orb1Title: "Drag edges · Ctrl+. for flow",
    orbEdgeLabel: "blocks",
    subHtml: "<p>Press <code>Space</code> for sub-canvas</p>",
    subTitle: "Press Space for sub-canvas",
    sub1Html: "<p>Keep deep details tucked inside</p>",
    sub1Title: "Keep deep details tucked inside",
    sub2Html: "<p>Drag cards to breadcrumbs to lift up</p>",
    sub2Title: "Drag cards to breadcrumbs to lift up",
    freeHtml: "<p>Double-click anywhere—never locked to a tree</p>",
    freeTitle: "Double-click anywhere—never locked to a tree",
    shAiHtml: "<p><strong>AI Canvas &amp; Agent Sync</strong></p><p>Prompt to canvas · steer agents with orbs</p>",
    shAiTitle: "AI Canvas & Agent Sync",
    shSyncHtml: "<p><strong>Live Sync &amp; .md Mirror</strong></p><p>Desktop ↔ mobile live sync · auto snapshots</p>",
    shSyncTitle: "Live Sync & .md Mirror",
    shDeployHtml:
      "<p><strong>30-sec Docker Self-host</strong></p><p>Open source · <a href=\"https://github.com/zongqir/deskflow\" target=\"_blank\" rel=\"noopener noreferrer\">github.com/zongqir/deskflow</a></p>",
    shDeployTitle: "30-sec Docker Self-host",
  },
};

export const STARTER_BOARD_NAMES = new Set<string>([
  STARTER_COPY["zh-CN"].boardName,
  STARTER_COPY.en.boardName,
]);

/**
 * Single source of truth for the first-run / sandbox onboarding canvas.
 * Mirrors `backend/internal/storage/starter.go` with a 3-zone editorial layout:
 *   1. Left focal anchor + free spatial card (freedom beyond strict trees)
 *   2. Center 3-branch interactive spine (Tab/Enter flow, 2x4 optical orbs, sub-canvas)
 *   3. Right recessed StageFrame showcasing self-hosted full capabilities (AI, sync, Docker)
 */
export function createStarterBoard(
  id: string,
  now = new Date(),
  locale: Locale = getLocale()
): Board {
  const c = isZhLocale(locale) ? STARTER_COPY["zh-CN"] : STARTER_COPY.en;
  const nowISO = now.toISOString();
  return {
    id,
    name: c.boardName,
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
          title: c.frameTitle,
          tint: "none",
          x: 475,
          y: -210,
          w: 310,
          h: 416,
        },
      ],
      nodes: [
        {
          id: "n-root",
          html: c.rootHtml,
          title: c.rootTitle,
          x: -510,
          y: -16,
          weight: 1,
          flow: "active",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key",
          html: c.keyHtml,
          title: c.keyTitle,
          x: -145,
          y: -158,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-1",
          html: c.key1Html,
          title: c.key1Title,
          x: 170,
          y: -206,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-key-2",
          html: c.key2Html,
          title: c.key2Title,
          x: 170,
          y: -116,
          weight: 0,
          flow: "none",
          done: true,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-orb",
          html: c.orbHtml,
          title: c.orbTitle,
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
          html: c.orb1Html,
          title: c.orb1Title,
          x: 170,
          y: -4,
          weight: 0,
          flow: "waiting",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sub",
          html: c.subHtml,
          title: c.subTitle,
          x: -145,
          y: 132,
          weight: 0,
          flow: "none",
          done: false,
          children: {
            nodes: [
              {
                id: "n-sub-1",
                html: c.sub1Html,
                title: c.sub1Title,
                x: -195,
                y: -10,
                weight: 0,
                flow: "none",
                done: true,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-sub-2",
                html: c.sub2Html,
                title: c.sub2Title,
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
          html: c.freeHtml,
          title: c.freeTitle,
          x: -510,
          y: 142,
          weight: -1,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-sh-ai",
          html: c.shAiHtml,
          title: c.shAiTitle,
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
          html: c.shSyncHtml,
          title: c.shSyncTitle,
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
          html: c.shDeployHtml,
          title: c.shDeployTitle,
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
        { id: "e-orb-1", from: "n-orb", to: "n-orb-1", label: c.orbEdgeLabel },
      ],
    },
  };
}
