import type { Board } from "../../shared/types.js";

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function createStarterBoard(id: string): Board {
  const now = new Date().toISOString();
  return {
    id,
    name: "本周作战桌",
    archived: false,
    createdAt: now,
    updatedAt: now,
    rev: 1,
    root: {
      viewport: { x: 0, y: 0, scale: 1 },
      nodes: [
        {
          id: "n-inc",
          html: "<p><strong>线上报警根因排查</strong></p>",
          title: "线上报警根因排查",
          x: 240,
          y: -115,
          weight: 1,
          flow: "active",
          done: false,
          deadline: addDaysIso(1),
          children: {
            nodes: [
              {
                id: "n-inc-1",
                html: "<p>抓近 2 小时慢查询日志</p>",
                title: "抓近 2 小时慢查询日志",
                x: -160,
                y: -20,
                weight: 1,
                flow: "none",
                done: true,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-inc-2",
                html: "<p>确认连接池瓶颈并准备回滚开关</p>",
                title: "确认连接池瓶颈并准备回滚开关",
                x: 165,
                y: 10,
                weight: 1,
                flow: "fuzzy",
                done: false,
                children: { nodes: [], edges: [] },
              },
            ],
            edges: [{ id: "e-inc-1", from: "n-inc-1", to: "n-inc-2" }],
          },
        },
        {
          id: "n-biz",
          html: "<p>找业务方对齐 <mark>Q1 排期边界</mark></p>",
          title: "找业务方对齐 Q1 排期边界",
          x: -230,
          y: -105,
          weight: 0,
          flow: "fuzzy",
          done: false,
          deadline: addDaysIso(2),
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-arch",
          html: "<p>下周架构方案评审</p>",
          title: "下周架构方案评审",
          x: -190,
          y: 80,
          weight: 1,
          flow: "fuzzy",
          done: false,
          deadline: addDaysIso(5),
          children: {
            nodes: [
              {
                id: "n-arch-1",
                html: "<p>砍掉二期非核心模块</p>",
                title: "砍掉二期非核心模块",
                x: -200,
                y: -60,
                weight: 1,
                flow: "active",
                done: false,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-arch-2",
                html: "<p>补齐降级容灾两版方案对比</p>",
                title: "补齐降级容灾两版方案对比",
                x: 160,
                y: -50,
                weight: 1,
                flow: "fuzzy",
                done: false,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-arch-3",
                html: "<p>压测基线数据还没跑</p>",
                title: "压测基线数据还没跑",
                x: -180,
                y: 95,
                weight: 0,
                flow: "fuzzy",
                done: false,
                children: { nodes: [], edges: [] },
              },
              {
                id: "n-arch-4",
                html: "<p>约架构组提前 15 分钟预审</p>",
                title: "约架构组提前 15 分钟预审",
                x: 170,
                y: 95,
                weight: 0,
                flow: "none",
                done: false,
                children: { nodes: [], edges: [] },
              },
            ],
            edges: [
              { id: "e-arch-1", from: "n-arch-1", to: "n-arch-2", label: "前置" },
              { id: "e-arch-2", from: "n-arch-3", to: "n-arch-2", label: "卡点" },
            ],
          },
        },
        {
          id: "n-cr",
          html: "<p>新人代码评审要不要介入</p>",
          title: "新人代码评审要不要介入",
          x: 170,
          y: 40,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-alert",
          html: "<p>把监控 <code>p99</code> 告警阈值调一下</p>",
          title: "把监控 p99 告警阈值调一下",
          x: 265,
          y: 135,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "n-report",
          html: "<p>补上周工时填报</p>",
          title: "补上周工时填报",
          x: 265,
          y: 220,
          weight: -1,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [{ id: "e-root-1", from: "n-biz", to: "n-arch", label: "阻塞" }],
    },
  };
}
