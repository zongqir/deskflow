/**
 * Deterministic canonical board fixtures for `npm run verify:ui`:
 * 1. Tree Outline Board (centered parents + multi-level branches)
 * 2. Mixed Tactical Board (core/fuzzy/recede + stage frames + sub-canvas + multi-parent DAG)
 * 3. 120-Node Stress Board (4 deep trees x 30 nodes + 116 edges + 2 stage frames)
 */

function node(id, title, x, y, extra = {}) {
  return {
    id,
    html: extra.html ?? `<p>${title}</p>`,
    title,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

export function buildTreeFixtureBoard(id) {
  const now = new Date().toISOString();
  return {
    id,
    name: "团队编排与事项树",
    archived: false,
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    root: {
      nodes: [
        node("t-staff", "人员编排分析", -25, -346),
        node("t-p1", "吴学明", 140, -486),
        node("t-p1a", "暂时没时间", 299, -486),
        node("t-p2", "杨乐", 133, -416),
        node("t-p3", "杨帆", 133, -346),
        node("t-p3a", "IDT暂停了", 296, -346),
        node("t-p4", "延顺", 133, -241),
        node("t-p4a", "测试", 278, -276),
        node("t-p4b", "可以", 278, -206),
        node("t-p5", "傅立", 133, -171),
        node("t-work", "工作事项分析", -25, 67),
        node("t-w1", "S1接口对齐", 155, -73),
        node("t-w2", "Asset自动化效能提升", 184, -3),
        node("t-w3", "资产发现", 147, 67),
        node("t-w4", "高亮信息", 147, 137),
        node("t-w5", "OOM问题", 151, 207),
      ],
      edges: [
        { id: "e-1", from: "t-staff", to: "t-p1" },
        { id: "e-2", from: "t-staff", to: "t-p2" },
        { id: "e-3", from: "t-staff", to: "t-p3" },
        { id: "e-4", from: "t-staff", to: "t-p4" },
        { id: "e-5", from: "t-staff", to: "t-p5" },
        { id: "e-6", from: "t-p1", to: "t-p1a" },
        { id: "e-7", from: "t-p3", to: "t-p3a" },
        { id: "e-8", from: "t-p4", to: "t-p4a" },
        { id: "e-9", from: "t-p4", to: "t-p4b" },
        { id: "e-10", from: "t-work", to: "t-w1" },
        { id: "e-11", from: "t-work", to: "t-w2" },
        { id: "e-12", from: "t-work", to: "t-w3" },
        { id: "e-13", from: "t-work", to: "t-w4" },
        { id: "e-14", from: "t-work", to: "t-w5" },
      ],
    },
  };
}

export function buildMixedFixtureBoard(id) {
  const now = new Date();
  const isoDay = (offset) => {
    const d = new Date(now.getTime() + offset * 86400000);
    return d.toISOString().slice(0, 10);
  };
  return {
    id,
    name: "混合分诊与阶段盘",
    archived: false,
    schemaVersion: 2,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    root: {
      nodes: [
        node("m-hot", "线上报警根因排查", 40, -140, {
          html: "<p><strong>线上报警根因排查</strong></p>",
          weight: 1,
          flow: "active",
          deadline: isoDay(1),
          children: {
            nodes: [
              node("m-hot-1", "抓慢查询日志", -120, 0, { done: true }),
              node("m-hot-2", "确认连接池瓶颈", 140, 0, { weight: 1, flow: "fuzzy" }),
            ],
            edges: [{ id: "e-sub-1", from: "m-hot-1", to: "m-hot-2" }],
          },
        }),
        node("m-biz", "找业务方对齐 Q1 排期边界", -240, 40, {
          html: "<p>找业务方对齐 <mark>Q1 排期边界</mark></p>",
          frameId: "f-1",
          flow: "fuzzy",
          deadline: isoDay(2),
        }),
        node("m-arch", "下周架构方案评审", 80, 40, {
          frameId: "f-1",
          weight: 1,
          flow: "fuzzy",
          deadline: isoDay(5),
        }),
        node("m-data", "压测基线数据确认", -240, 150, { frameId: "f-1", flow: "waiting" }),
        node("m-cr", "新人代码评审跟进", 340, 40, { frameId: "f-2", deadline: isoDay(-2) }),
        node("m-low", "补上周工时填报", 340, 140, { frameId: "f-2", weight: -1 }),
        node("m-done", "完成旧服务下线", 340, 240, { done: true, deadline: isoDay(-3) }),
      ],
      edges: [
        { id: "e-m1", from: "m-biz", to: "m-arch", label: "阻塞" },
        { id: "e-m2", from: "m-data", to: "m-arch", label: "卡点", dashed: true },
      ],
      frames: [
        { id: "f-1", title: "需求与评审", x: -340, y: -30, w: 540, h: 250, tint: "sky" },
        { id: "f-2", title: "日常推进", x: 240, y: -30, w: 240, h: 250, tint: "mint" },
      ],
    },
  };
}

export function buildStress120Board(id) {
  const now = new Date().toISOString();
  const nodes = [];
  const edges = [];
  const frames = [];

  // 4 trees x 30 nodes = 120 active nodes, 116 edges
  const treeCount = 4;
  for (let t = 0; t < treeCount; t++) {
    const baseY = t * 620 - 900;
    const rootId = `s-${t}-root`;
    nodes.push(
      node(rootId, `专题树 #${t + 1}（压测根）`, -280, baseY + 220, {
        frameId: `sf-${t}`,
        weight: t === 0 ? 1 : 0,
      })
    );
    frames.push({
      id: `sf-${t}`,
      title: `阶段块 ${t + 1}`,
      x: -360,
      y: baseY - 40,
      w: 980,
      h: 560,
      tint: (["sky", "mint", "amber", "lavender"])[t % 4],
    });

    // 7 mid branches + 22 leaves = 29 descendants per tree
    let leafRemaining = 22;
    for (let b = 0; b < 7; b++) {
      const bId = `s-${t}-b${b}`;
      const bY = baseY + b * 74;
      nodes.push(
        node(bId, `分支 ${t + 1}.${b + 1} · 关键模块推进`, 0, bY, {
          frameId: `sf-${t}`,
          flow: b % 4 === 0 ? "fuzzy" : b % 4 === 1 ? "active" : b % 4 === 2 ? "waiting" : "none",
          weight: b === 0 && t === 0 ? 1 : 0,
        })
      );
      edges.push({ id: `se-${t}-rb${b}`, from: rootId, to: bId });

      const leavesHere = b < 6 ? 3 : leafRemaining;
      leafRemaining -= leavesHere;
      for (let l = 0; l < leavesHere; l++) {
        const lId = `s-${t}-b${b}-l${l}`;
        nodes.push(
          node(lId, `子项 ${t + 1}.${b + 1}.${l + 1} 核对`, 320, bY + (l - 1) * 24, {
            frameId: `sf-${t}`,
            weight: l === 2 ? -1 : 0,
          })
        );
        edges.push({ id: `se-${t}-bl-${b}-${l}`, from: bId, to: lId });
      }
    }
  }

  return {
    id,
    name: "120 节点性能压测盘",
    archived: false,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: { nodes, edges, frames },
  };
}
