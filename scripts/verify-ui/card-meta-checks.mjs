import assert from "node:assert/strict";
import { sleep } from "./harness.mjs";

function futureIsoDate(daysAhead) {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function buildCardReaderFixtureBoard(id) {
  const now = new Date().toISOString();
  const longCoreHtml = [
    "<p><strong>Q4 空间作战台重构方案</strong></p>",
    "<p>背景：当单张卡片承载完整会议纪要、调研结论或多步骤清单时，直接铺满画布会挤压拓扑空间，而旧版 152px 截断又没有只读展开入口。</p>",
    "<p>原则：卡面保持 3–4 行紧上限与 CLS=0 零跳动，超长正文通过 Floating UI 原地阅读浮层展开，不推动邻卡，也不退化成后台弹窗表单。</p>",
    '<ul data-type="taskList">',
    '<li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked" /></label><div><p>收紧画布正文上限至 104px 并对齐盒估算</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>卡片底部按需露出极简「全文」微触发</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>桌面端 Floating UI 防碰撞阅读浮层与滚轮隔离</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>手机端列表与画布共享原生底抽屉阅读体验</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>阅读浮层内直接勾选隐藏清单项并实时同步</p></div></li>',
    "</ul>",
    "<p>收尾结论：底部这段文字在紧凑卡面上被温柔收敛，但在阅读浮层里可顺滑滚读、复制 Markdown 并一键转入编辑。</p>",
  ].join("");

  const longPlainHtml = [
    "<p><strong>边缘防碰撞长卡验证</strong></p>",
    "<p>第一段说明该卡片位于右侧区域，用于验证 @floating-ui/dom 在右侧空间不足时能够自动翻转至左侧或安全区，绝不截断在视口外。</p>",
    "<p>第二段补充键盘 V 快捷键呼出与 Escape 优先关闭阅读浮层而不丢失当前卡片选中态的行为契约。</p>",
    "<p>第三段记录夜间主题下的纸面对比度、阴影层次以及 Portal 挂载到 .df-app 作用域的防透明门禁。</p>",
    "<p>第四段末尾标记：READER_TAIL_MARKER_OK。</p>",
  ].join("");

  const shortChecklistHtml = [
    "<p><strong>短卡微清单（不截断）</strong></p>",
    '<ul data-type="taskList">',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>第一项短清单</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>第二项短清单</p></div></li>',
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>第三项短清单</p></div></li>',
    "</ul>",
  ].join("");

  return {
    id,
    name: "Verify Card Reader",
    archived: false,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: {
      nodes: [
        {
          id: "cr-short",
          title: "短卡微清单（不截断）",
          html: shortChecklistHtml,
          x: -340,
          y: -40,
          weight: 0,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "cr-long",
          title: "Q4 空间作战台重构方案",
          html: longCoreHtml,
          x: -10,
          y: -60,
          weight: 1,
          flow: "active",
          done: false,
          deadline: futureIsoDate(5),
          createdAt: now,
          children: { nodes: [], edges: [] },
        },
        {
          id: "cr-tagged",
          title: "行内标签与时间验证",
          html: "<p><strong>行内标签与时间验证</strong></p><p>#工作/体验 核对纯白卡呼吸感，忽略 #123 与 #f4f5f7。</p>",
          x: -340,
          y: 190,
          weight: 0,
          flow: "none",
          done: false,
          createdAt: now,
          children: { nodes: [], edges: [] },
        },
        {
          id: "cr-long-right",
          title: "边缘防碰撞长卡验证",
          html: longPlainHtml,
          x: 340,
          y: -50,
          weight: 0,
          flow: "fuzzy",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "e-cr-1", from: "cr-short", to: "cr-long" },
        { id: "e-cr-2", from: "cr-long", to: "cr-long-right" },
      ],
    },
  };
}

export async function verifyDesktopCardMetaAndTags(cdp) {
  // Default state: per-board showCardTime starts OFF (card face hides createdAt, while #tag stays active)
  const initialState = await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="topbar-card-time-btn"]');
    const tagged = document.querySelector('[data-node-id="cr-tagged"]');
    return {
      btnExists: Boolean(btn),
      pressed: btn?.getAttribute('aria-pressed'),
      taggedCreated: tagged?.querySelector('[data-testid="node-created-at"]')?.textContent?.trim() ?? null,
    };
  })()`);
  assert.equal(initialState.btnExists, true, "Desktop TopBar must render Clock toggle button");
  assert.equal(initialState.pressed, "false", `Card time must default to OFF per board: ${JSON.stringify(initialState)}`);
  assert.equal(initialState.taggedCreated, null, `createdAt must be hidden by default: ${JSON.stringify(initialState)}`);

  // Toggle ON for this board -> cr-tagged renders T1 createdAt, cr-long still yields to deadline, legacy stays hidden
  await cdp.eval(`document.querySelector('[data-testid="topbar-card-time-btn"]')?.click()`);
  await sleep(140);

  const metaAndTags = await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="topbar-card-time-btn"]');
    const tagged = document.querySelector('[data-node-id="cr-tagged"]');
    const longCard = document.querySelector('[data-node-id="cr-long"]');
    const legacy = document.querySelector('[data-node-id="cr-long-right"]');
    const tags = Array.from(tagged?.querySelectorAll('.df-inline-tag') ?? []).map((el) => ({
      text: el.textContent,
      attr: el.getAttribute('data-inline-tag'),
      bg: getComputedStyle(el).backgroundColor,
    }));
    return {
      pressed: btn?.getAttribute('aria-pressed'),
      taggedCreated: tagged?.querySelector('[data-testid="node-created-at"]')?.textContent?.trim() ?? null,
      longCreated: longCard?.querySelector('[data-testid="node-created-at"]')?.textContent?.trim() ?? null,
      longDue: longCard?.querySelector('.df-due')?.textContent?.trim() ?? null,
      legacyCreated: legacy?.querySelector('[data-testid="node-created-at"]')?.textContent?.trim() ?? null,
      tags,
    };
  })()`);

  assert.equal(metaAndTags.pressed, "true", "TopBar Clock button must reflect active pressed state");
  assert.ok(
    metaAndTags.taggedCreated && /^(今天|Today) \d{2}:\d{2}$/.test(metaAndTags.taggedCreated),
    `Expected T1 createdAt on cr-tagged after toggle ON: ${JSON.stringify(metaAndTags)}`
  );
  assert.equal(metaAndTags.longCreated, null, `T1 createdAt must yield when deadline exists: ${JSON.stringify(metaAndTags)}`);
  assert.ok(metaAndTags.longDue, "cr-long must still display its deadline");
  assert.equal(metaAndTags.legacyCreated, null, "Legacy card without createdAt must not render timestamp");
  assert.deepEqual(
    metaAndTags.tags.map((t) => t.attr),
    ["#工作/体验"],
    `Inline tag must match #工作/体验 and skip #123/#f4f5f7: ${JSON.stringify(metaAndTags.tags)}`
  );
  assert.notEqual(metaAndTags.tags[0].bg, "rgba(0, 0, 0, 0)", "Inline tag chip must have visible background tint");

  await cdp.eval(`document.querySelector('[data-node-id="cr-tagged"] .df-inline-tag')?.click()`);
  await cdp.waitForSelector('[data-testid="cmd-palette-input"]', 3000);
  await sleep(360);
  const tagSearchState = await cdp.eval(`(() => {
    const inp = document.querySelector('[data-testid="cmd-palette-input"]');
    const pal = document.querySelector('[data-testid="command-palette"]');
    return { value: inp ? inp.value : '', text: pal ? pal.textContent : '' };
  })()`);
  assert.equal(tagSearchState.value, "#工作/体验", `Clicking inline tag must prefill CommandPalette: ${JSON.stringify(tagSearchState)}`);
  assert.ok(
    tagSearchState.text.includes("行内标签与时间验证"),
    `Tag search must surface matching card: ${tagSearchState.text.slice(0, 200)}`
  );

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(180);
}

export async function verifyMobileCardMetaAndTags(cdp) {
  // Same board already toggled ON on desktop -> persisted in localStorage for this board
  const st = await cdp.eval(`({
    taggedCreated: document.querySelector('[data-mobile-card-id="cr-tagged"] [data-testid="mobile-created-at"]')?.textContent?.trim() ?? null,
    longCreated: document.querySelector('[data-mobile-card-id="cr-long"] [data-testid="mobile-created-at"]')?.textContent?.trim() ?? null,
    taggedChips: Array.from(document.querySelectorAll('[data-mobile-card-id="cr-tagged"] .df-inline-tag')).map((el) => el.getAttribute('data-inline-tag')),
  })`);
  assert.ok(
    st.taggedCreated && /^(今天|Today) \d{2}:\d{2}$/.test(st.taggedCreated),
    `Mobile outline must persist per-board T1 createdAt: ${JSON.stringify(st)}`
  );
  assert.equal(st.longCreated, null, "Mobile outline T1 createdAt must yield to deadline");
  assert.deepEqual(st.taggedChips, ["#工作/体验"], "Mobile outline must render inline #tags cleanly");

  // Toggle OFF from Mobile ··· overflow menu -> immediately hides createdAt cleanly
  await cdp.eval(`document.querySelector('[data-testid="mobile-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-card-time-btn"]', 2500);
  await cdp.eval(`document.querySelector('[data-testid="mobile-card-time-btn"]')?.click()`);
  await sleep(160);
  const afterToggleOff = await cdp.eval(
    `document.querySelector('[data-mobile-card-id="cr-tagged"] [data-testid="mobile-created-at"]')?.textContent?.trim() ?? null`
  );
  assert.equal(afterToggleOff, null, "Toggling card time OFF in mobile more menu must hide timestamp immediately");
}
