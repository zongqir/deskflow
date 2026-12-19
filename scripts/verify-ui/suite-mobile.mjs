import assert from "node:assert/strict";
import path from "node:path";
import { openBoardInDrawer, seedFixtureBoard, sleep } from "./harness.mjs";
import { runMobileCanvasAndStressSuite, runMobileNestedPortalCheck } from "./suite-mobile-canvas.mjs";

export async function runMobileSuite({ cdp, baseUrl, screenshotsDir, shots, boards }) {
  const { stressBoard, mixedBoard, treeBoard } = boards;
  // ==================== SUITE A & B: Mobile 390x844 @2x ====================
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/` });
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await openBoardInDrawer(cdp, treeBoard.name);
  await cdp.waitForSelector('[data-mobile-card-id="t-staff"]');
  await sleep(250);

  // Suite A: Topology & Anti-Todo assertions
  const suiteA = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('[data-testid="mobile-outline-item"]'));
    const order = items.map(el => ({ id: el.getAttribute('data-mobile-card-id'), depth: Number(el.getAttribute('data-depth')) }));
    const seg = document.querySelector('.df-mh-seg')?.getBoundingClientRect();
    const p0 = document.querySelector('[data-mobile-card-id="t-staff"] .df-ml-lead')?.getBoundingClientRect();
    const r1 = document.querySelector('[data-mobile-card-id="t-p1"] .df-ml-rail.current')?.getBoundingClientRect();
    const p1 = document.querySelector('[data-mobile-card-id="t-p1"] .df-ml-lead')?.getBoundingClientRect();
    const r2 = document.querySelector('[data-mobile-card-id="t-p1a"] .df-ml-rail.current')?.getBoundingClientRect();
    const inner1 = document.querySelector('[data-mobile-card-id="t-p1"] .df-ml-row-inner')?.getBoundingClientRect();
    const inner2 = document.querySelector('[data-mobile-card-id="t-p1a"] .df-ml-row-inner')?.getBoundingClientRect();
    const depth1Lefts = ['t-p1', 't-p2', 't-p3', 't-p4', 't-p5']
      .map(id => document.querySelector('[data-mobile-card-id="' + id + '"] .df-ml-prose-wrap')?.getBoundingClientRect().left)
      .filter(v => typeof v === 'number');
    return {
      totalItems: items.length,
      firstSix: order.slice(0, 6),
      legacyCheckboxes: document.querySelectorAll('.df-m-check').length,
      listTabSelected: document.querySelector('[data-testid="mobile-view-list"]')?.getAttribute('aria-selected'),
      canvasTabSelected: document.querySelector('[data-testid="mobile-view-canvas"]')?.getAttribute('aria-selected'),
      siblingYBefore: document.querySelector('[data-mobile-card-id="t-p4"]')?.getBoundingClientRect().top ?? null,
      segCenterDx: seg ? Math.abs(seg.left + seg.width / 2 - 195) : 999,
      savedDotCount: document.querySelectorAll('.df-mobile-header .df-save-dot.saved').length,
      railDriftPx: !p0 || !r1 || !p1 || !r2 ? 999 : Math.max(
        Math.abs(p0.left + p0.width / 2 - (r1.left + r1.width / 2)),
        Math.abs(p1.left + p1.width / 2 - (r2.left + r2.width / 2))
      ),
      railClearancePx: !r1 || !inner1 || !r2 || !inner2 ? -999 : Math.min(
        inner1.left - (r1.left + r1.width / 2),
        inner2.left - (r2.left + r2.width / 2)
      ),
      siblingProseDriftPx: depth1Lefts.length === 5
        ? Math.max(...depth1Lefts) - Math.min(...depth1Lefts)
        : 999,
      rootFontWeight: Number(getComputedStyle(document.querySelector('[data-mobile-card-id="t-staff"] [data-testid="mobile-outline-row"]')).fontWeight),
    };
  })()`);

  assert.equal(suiteA.totalItems, 16, "Tree board must render all 16 items");
  assert.equal(suiteA.legacyCheckboxes, 0, "Zero legacy todo circular checkboxes allowed");
  assert.equal(suiteA.listTabSelected, "true", "Active view tab must be list");
  assert.equal(suiteA.canvasTabSelected, "false", "Canvas tab must not be active in list view");
  assert.ok(suiteA.segCenterDx <= 2, `Mobile header switcher not centered (dx=${suiteA.segCenterDx}px)`);
  assert.equal(suiteA.savedDotCount, 0, "Saved state must not show idle green dot in mobile header");
  assert.ok(suiteA.railDriftPx <= 1, `Tree vertical rail misaligned from parent slot (${suiteA.railDriftPx}px)`);
  assert.ok(suiteA.railClearancePx >= 4, `Nested card surface must sit clear right of parent rail (${suiteA.railClearancePx}px)`);
  assert.ok(suiteA.siblingProseDriftPx <= 1, `Depth-1 sibling titles misaligned (${suiteA.siblingProseDriftPx}px)`);
  assert.ok(suiteA.rootFontWeight <= 520, `Tree root row weight must stay light (<=520), got ${suiteA.rootFontWeight}`);
  assert.deepEqual(
    suiteA.firstSix,
    [
      { id: "t-staff", depth: 0 },
      { id: "t-p1", depth: 1 },
      { id: "t-p1a", depth: 2 },
      { id: "t-p2", depth: 1 },
      { id: "t-p3", depth: 1 },
      { id: "t-p3a", depth: 2 },
    ],
    "Parent-before-child hierarchy must hold despite centered parent Y"
  );

  // PWA native touch guard: suppress browser long-press contextmenu/selectstart/dragstart on chrome & list rows while keeping inputs native
  const touchGuardList = await cdp.eval(`(() => {
    const fire = (el, type) => {
      if (!el) return null;
      const ev = new Event(type, { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const row = document.querySelector('[data-mobile-card-id="t-p1"] [data-testid="mobile-outline-row"]');
    const rowTextNode = row?.querySelector('.df-prose p')?.firstChild ?? row;
    const header = document.querySelector('.df-mobile-header');
    const quickInput = document.querySelector('.df-m-quick-input');
    return {
      rowContextBlocked: fire(row, 'contextmenu'),
      rowSelectBlocked: fire(rowTextNode, 'selectstart'),
      rowDragBlocked: fire(row, 'dragstart'),
      headerContextBlocked: fire(header, 'contextmenu'),
      rowUserSelect: row ? getComputedStyle(row).userSelect : '',
      inputContextBlocked: fire(quickInput, 'contextmenu'),
      inputSelectBlocked: fire(quickInput, 'selectstart'),
      inputUserSelect: quickInput ? getComputedStyle(quickInput).userSelect : '',
    };
  })()`);
  assert.equal(touchGuardList.rowContextBlocked, true, `Mobile outline row must suppress browser contextmenu: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.rowSelectBlocked, true, `Mobile outline row text must suppress accidental selectstart: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.rowDragBlocked, true, `Mobile outline row must suppress ghost dragstart: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.headerContextBlocked, true, `Mobile top header must suppress browser contextmenu: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.rowUserSelect, "none", `Mobile outline row must enforce user-select: none: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.inputContextBlocked, false, `Quick capture input must preserve native contextmenu: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.inputSelectBlocked, false, `Quick capture input must preserve native selectstart: ${JSON.stringify(touchGuardList)}`);
  assert.equal(touchGuardList.inputUserSelect, "text", `Quick capture input must keep user-select: text: ${JSON.stringify(touchGuardList)}`);

  shots.mobileOutlineDay = await cdp.screenshot(path.join(screenshotsDir, "mobile-01-outline-day.png"));

  // Suite B: Zero-CLS selection, Floating UI deadline popover & child branch growth
  await cdp.eval(`document.querySelector('[data-mobile-card-id="t-p3"] [data-testid="mobile-outline-row"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-selection-bar"]');
  await sleep(220);

  const suiteB = await cdp.eval(`(() => {
    const yAfter = document.querySelector('[data-mobile-card-id="t-p4"]')?.getBoundingClientRect().top ?? null;
    const selRect = document.querySelector('[data-mobile-card-id="t-p3"]')?.getBoundingClientRect();
    const trayRect = document.querySelector('[data-testid="mobile-selection-bar"]')?.getBoundingClientRect();
    return {
      yAfter,
      orbCount: document.querySelectorAll('[data-testid^="msel-orb-"]').length,
      hasResetOrb: Boolean(document.querySelector('[data-testid="msel-orb-reset"]')),
      hasActiveOrb: Boolean(document.querySelector('[data-testid="msel-orb-active"]')),
      hasWaitingOrb: Boolean(document.querySelector('[data-testid="msel-orb-waiting"]')),
      inlineActionBars: document.querySelectorAll('.df-m-card-acts').length,
      separateDockMounted: document.querySelectorAll('.df-dock-wrap').length,
      occluded: Boolean(selRect && trayRect && selRect.bottom > trayRect.top),
      trayBtnOverflow: Array.from(document.querySelectorAll('[data-testid="mobile-selection-bar"] button')).some((b) => {
        const r = b.getBoundingClientRect();
        return r.left < 0 || r.right > 390;
      }),
    };
  })()`);

  const layoutShiftPx = Math.abs((suiteB.yAfter ?? 0) - (suiteA.siblingYBefore ?? 0));
  assert.equal(layoutShiftPx, 0, `Selecting a row caused ${layoutShiftPx}px layout shift (must be 0)`);
  assert.equal(suiteB.orbCount, 6, "Unified bottom tray must render pure 6 optical orbs");
  assert.equal(suiteB.hasResetOrb, false, "Mobile bottom tray must omit reset orb");
  assert.equal(suiteB.hasActiveOrb, true, "Mobile bottom tray must include active orb");
  assert.equal(suiteB.hasWaitingOrb, true, "Mobile bottom tray must include waiting orb");
  assert.equal(suiteB.inlineActionBars, 0, "Zero inline card action bars allowed");
  assert.equal(suiteB.separateDockMounted, 0, "No duplicate floating OpticalDock in list mode");
  assert.equal(suiteB.occluded, false, "Selected row must not be occluded by bottom tray");
  assert.equal(suiteB.trayBtnOverflow, false, "Mobile selection bar buttons must fit cleanly within 390px viewport");
  shots.mobileSelectionTray = await cdp.screenshot(path.join(screenshotsDir, "mobile-02-selection-tray.png"));

  // Native mobile bottom-sheet deadline picker check
  await cdp.eval(`document.querySelector('[data-testid="msel-deadline"]')?.click()`);
  await cdp.waitForSelector('[data-testid="deadline-popover"]');
  await sleep(180);
  const popBounds = await cdp.eval(`(() => {
    const p = document.querySelector('[data-testid="deadline-popover"]');
    const r = p?.getBoundingClientRect();
    const dayH = document.querySelector('[data-testid="deadline-day-cell"]')?.getBoundingClientRect().height ?? 0;
    return {
      sheetMode: p?.getAttribute('data-sheet') || '',
      top: Math.round(r?.top ?? -1), bottom: Math.round(r?.bottom ?? 9999),
      left: Math.round(r?.left ?? -1), right: Math.round(r?.right ?? 9999),
      width: Math.round(r?.width ?? 0), dayH: Math.round(dayH),
      hasOpticalOrbs: Boolean(document.querySelector('.df-og-active') && document.querySelector('.df-og-fuzzy') && document.querySelector('.df-og-waiting')),
    };
  })()`);
  assert.equal(popBounds.sheetMode, "mobile", `Mobile deadline picker must render as native bottom sheet: ${JSON.stringify(popBounds)}`);
  assert.ok(popBounds.width >= 350 && popBounds.left >= 4 && popBounds.right <= 386 && popBounds.bottom <= 840 && popBounds.dayH >= 34,
    `Mobile deadline sheet geometry invalid: ${JSON.stringify(popBounds)}`);
  assert.equal(popBounds.hasOpticalOrbs, true, "Mobile tray must render unified optical flow marks");
  shots.mobileDeadlineFloating = await cdp.screenshot(path.join(screenshotsDir, "mobile-03-deadline-floating.png"));

  // Close popover, enter child-capture under 杨帆, add child & verify depth=2 nesting
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(100);
  await cdp.eval(`document.querySelector('[data-testid="msel-branch"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-capture-ctx"]');
  const childGrowth = await cdp.eval(`(async () => {
    const ctxText = document.querySelector('[data-testid="mobile-capture-ctx"]')?.textContent?.trim() || '';
    const input = document.querySelector('[data-testid="mobile-capture-input"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '自动验证子分支');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 80));
    document.querySelector('[data-testid="mobile-capture-submit"]')?.click();
    await new Promise(r => setTimeout(r, 260));
    const items = Array.from(document.querySelectorAll('[data-testid="mobile-outline-item"]'));
    const added = items.find(el => el.textContent && el.textContent.includes('自动验证子分支'));
    return {
      ctxText,
      addedFound: Boolean(added),
      addedDepth: added ? Number(added.getAttribute('data-depth')) : -1,
      totalAfter: items.length,
    };
  })()`);
  assert.ok(childGrowth.ctxText.includes("杨帆"), "Child capture context must show target parent");
  assert.equal(childGrowth.addedFound, true, "Newly captured child must appear in outline");
  assert.equal(childGrowth.addedDepth, 2, "Child added under depth-1 node must render at depth 2");
  assert.equal(childGrowth.totalAfter, 17);

  // Suite B-2: Android Chrome (resizes-content) + iOS Safari (vv.offsetTop > 0) soft-keyboard regression gate
  await cdp.eval(`document.querySelector('[data-testid="mobile-capture-input"]')?.focus()`);
  await sleep(100);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 460,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(240);
  const androidKb = await cdp.eval(`(() => {
    const app = document.querySelector('.df-app');
    const cap = document.querySelector('[data-testid="mobile-quick-capture"]')?.getBoundingClientRect();
    const hdr = document.querySelector('[data-testid="mobile-header"]')?.getBoundingClientRect();
    return {
      kbOpen: app?.classList.contains('kb-open') ?? false,
      capTop: Math.round(cap?.top ?? -1),
      capBottom: Math.round(cap?.bottom ?? 9999),
      hdrBottom: Math.round(hdr?.bottom ?? -1),
    };
  })()`);
  assert.equal(androidKb.kbOpen, true, "Android resizes-content keyboard must trigger kb-open state");
  assert.ok(
    androidKb.capTop >= androidKb.hdrBottom && androidKb.capBottom <= 460,
    `Android keyboard occluded capture bar: ${JSON.stringify(androidKb)}`
  );
  shots.mobileAndroidKeyboard = await cdp.screenshot(
    path.join(screenshotsDir, "mobile-07-android-keyboard.png")
  );

  // Restore 390x844 and verify iOS Safari visualViewport offsetTop > 0 (innerHeight stays 844, vv shrinks & scrolls)
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(200);
  const iosKb = await cdp.eval(`(async () => {
    const input = document.querySelector('[data-testid="mobile-capture-input"]');
    input?.focus();
    const vv = window.visualViewport;
    const origH = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height');
    const origTop = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'offsetTop');
    Object.defineProperty(vv, 'height', { configurable: true, get: () => 460 });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 260 });
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    await new Promise(r => setTimeout(r, 45));
    const appEl = document.querySelector('.df-app');
    const appRect = appEl?.getBoundingClientRect();
    const capRect = document.querySelector('[data-testid="mobile-quick-capture"]')?.getBoundingClientRect();
    const hdrRect = document.querySelector('[data-testid="mobile-header"]')?.getBoundingClientRect();
    const res = {
      kbOpen: appEl?.classList.contains('kb-open') ?? false,
      appTop: Math.round(appRect?.top ?? -1),
      appHeight: Math.round(appRect?.height ?? -1),
      hdrTop: Math.round(hdrRect?.top ?? -1),
      capTop: Math.round(capRect?.top ?? -1),
      capBottom: Math.round(capRect?.bottom ?? 9999),
    };
    if (origH) Object.defineProperty(vv, 'height', origH);
    else delete vv.height;
    if (origTop) Object.defineProperty(vv, 'offsetTop', origTop);
    else delete vv.offsetTop;
    input?.blur();
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    await new Promise(r => setTimeout(r, 45));
    return res;
  })()`);
  assert.equal(iosKb.kbOpen, true, "iOS visualViewport shrink must trigger kb-open state");
  assert.equal(iosKb.appTop, 260, `iOS .df-app must track vv.offsetTop=260, got ${iosKb.appTop}`);
  assert.equal(iosKb.appHeight, 460, `iOS .df-app must track vv.height=460, got ${iosKb.appHeight}`);
  assert.ok(
    iosKb.capTop >= 260 && iosKb.capBottom <= 720,
    `iOS keyboard occluded capture bar outside [260, 720]: ${JSON.stringify(iosKb)}`
  );
  await cdp.eval(`document.querySelector('[data-testid="mobile-capture-ctx-clear"]')?.click()`);
  await sleep(120);

  // Suite C: Mixed board (stage frames + night theme) & Mobile Canvas P1 edge regression
  await openBoardInDrawer(cdp, mixedBoard.name);
  await cdp.waitForSelector('[data-testid="lens-tab-stage"]');
  await sleep(250);
  const mixedStyles = await cdp.eval(`(() => {
    const tag = document.querySelector('[data-mobile-card-id="m-arch"] .df-ml-edge-tag');
    const coreRow = document.querySelector('[data-mobile-card-id="m-arch"] [data-testid="mobile-outline-row"]');
    return {
      edgeTagColor: tag ? getComputedStyle(tag).color : null,
      coreWeight: coreRow ? Number(getComputedStyle(coreRow).fontWeight) : -1,
    };
  })()`);
  assert.ok(mixedStyles.edgeTagColor && mixedStyles.edgeTagColor !== "rgb(37, 99, 235)", `Mobile edge tag must stay restrained neutral, got ${mixedStyles.edgeTagColor}`);
  assert.ok(mixedStyles.coreWeight > 0 && mixedStyles.coreWeight <= 540, `Core row weight must stay <=540, got ${mixedStyles.coreWeight}`);
  shots.mobileMixedDay = await cdp.screenshot(path.join(screenshotsDir, "mobile-04-mixed-day.png"));

  // Short 3-item checklist card (with title AND pure checklist-only core card) must NOT fade or inherit bold
  const checklistBoard = await seedFixtureBoard(baseUrl, (id) => ({
    id,
    name: "清单防误裁临时盘",
    archived: false,
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    root: {
      nodes: [
        {
          id: "chk-root",
          title: "改进建议：分级响应机制",
          html: '<p><strong>改进建议：分级响应机制</strong></p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>P0/P1 级：必须即时修复</p></div></li><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>P2 以下：次日首项处理</p></div></li><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>明确灰度回滚触发条件</p></div></li></ul>',
          x: 0,
          y: 0,
          weight: 1,
          flow: "fuzzy",
          done: false,
          children: { nodes: [], edges: [] },
        },
        {
          id: "chk-only",
          title: "纯微清单核心卡",
          html: '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>第一项纯清单</p></div></li><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /></label><div><p>第二项纯清单</p></div></li></ul>',
          x: 0,
          y: 160,
          weight: 1,
          flow: "none",
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [],
    },
  }));
  try {
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${checklistBoard.id}` });
    await cdp.waitForSelector('[data-mobile-card-id="chk-only"]');
    await sleep(180);
    const checklistState = await cdp.eval(`(() => {
      const inspect = (id) => {
        const prose = document.querySelector('[data-mobile-card-id="' + id + '"] .df-prose');
        const taskP = document.querySelector('[data-mobile-card-id="' + id + '"] ul[data-type="taskList"] p');
        return {
          clamped: prose?.classList.contains('clamped') ?? false,
          maskImage: prose ? getComputedStyle(prose).maskImage : '',
          webkitMask: prose ? getComputedStyle(prose).webkitMaskImage : '',
          bodyWeight: taskP ? Number(getComputedStyle(taskP).fontWeight) : -1,
        };
      };
      return { root: inspect('chk-root'), only: inspect('chk-only') };
    })()`);
    for (const [k, st] of Object.entries(checklistState)) {
      assert.equal(st.clamped, false, `${k} checklist must not be clamped: ${JSON.stringify(st)}`);
      assert.equal(st.maskImage, "none", `${k} checklist must not show fade mask: ${JSON.stringify(st)}`);
      assert.equal(st.webkitMask, "none", `${k} checklist must not show webkit fade mask: ${JSON.stringify(st)}`);
      assert.ok(st.bodyWeight > 0 && st.bodyWeight <= 450, `${k} checklist body text inside core card must stay regular weight, got ${st.bodyWeight}`);
    }
  } finally {
    await fetch(`${baseUrl}/api/boards/${checklistBoard.id}`, { method: "DELETE" });
  }
  await cdp.send("Page.navigate", { url: `${baseUrl}/` });
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await openBoardInDrawer(cdp, mixedBoard.name);
  await sleep(220);

  await cdp.eval(`localStorage.setItem('deskflow-theme', 'night')`);
  await cdp.send("Page.reload");
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  const bootNightCheck = await cdp.eval(`(() => ({
    theme: document.documentElement.dataset.theme || '',
    metaColors: Array.from(document.querySelectorAll('meta[name="theme-color"]')).map((m) => m.getAttribute('content')),
  }))()`);
  assert.equal(bootNightCheck.theme, "night", `Night boot must stamp data-theme=night: ${JSON.stringify(bootNightCheck)}`);
  assert.ok(
    bootNightCheck.metaColors.length >= 2 && bootNightCheck.metaColors.every((c) => c === "#111215"),
    `All theme-color metas must sync to #111215 in night mode: ${JSON.stringify(bootNightCheck)}`
  );

  // PWA system Back gesture sentinel: drawer -> history.back() closes drawer; card + deadline -> two backs dismiss step-by-step
  await cdp.eval(`document.querySelector('[data-testid="mobile-drawer-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="board-drawer"]');
  await sleep(140);
  const backArmedDrawer = await cdp.eval(`Boolean(window.history.state && window.history.state.__dfBackGuard)`);
  assert.equal(backArmedDrawer, true, "Opening mobile drawer must arm single Back history sentinel");
  await cdp.eval(`window.history.back()`);
  await sleep(220);
  const drawerAfterBack = await cdp.eval(`Boolean(document.querySelector('[data-testid="board-drawer"]'))`);
  assert.equal(drawerAfterBack, false, "System Back must close mobile drawer instead of exiting PWA");

  await openBoardInDrawer(cdp, mixedBoard.name);
  await sleep(250);
  shots.mobileMixedNight = await cdp.screenshot(path.join(screenshotsDir, "mobile-04b-mixed-night.png"));

  // PWA shortcut URL (?shortcut=focus) -> strips query param & activates focus lens
  await cdp.send("Page.navigate", { url: `${baseUrl}/?shortcut=focus` });
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await sleep(220);
  const shortcutFocus = await cdp.eval(`(() => ({
    search: window.location.search,
    lens: document.querySelector('[data-testid="mobile-list-view"]')?.getAttribute('data-lens') || '',
  }))()`);
  assert.equal(shortcutFocus.search, "", `Consumed ?shortcut=focus must be stripped from URL: ${JSON.stringify(shortcutFocus)}`);
  assert.equal(shortcutFocus.lens, "focus", `?shortcut=focus must activate mobile focus lens: ${JSON.stringify(shortcutFocus)}`);
  await cdp.eval(`document.querySelector('[data-testid="lens-tab-outline"]')?.click()`);
  await sleep(160);
  const lensAfterReset = await cdp.eval(`document.querySelector('[data-testid="mobile-list-view"]')?.getAttribute('data-lens') || ''`);
  assert.equal(lensAfterReset, "outline", `Clicking lens-tab-outline must return to outline lens, got ${lensAfterReset}`);

  await openBoardInDrawer(cdp, treeBoard.name);
  await sleep(250);
  shots.mobileOutlineNight = await cdp.screenshot(path.join(screenshotsDir, "mobile-05-outline-night.png"));

  await runMobileNestedPortalCheck({ cdp, baseUrl, screenshotsDir, shots, restoreBoardName: treeBoard.name });

  const canvasRes = await runMobileCanvasAndStressSuite({
    cdp,
    screenshotsDir,
    shots,
    stressBoard,
  });

  return {
    mobileTopology: { items: suiteA.totalItems, legacyCheckboxes: suiteA.legacyCheckboxes, layoutShiftPx },
    mobileSelection: { ...suiteB, floatingPopover: popBounds, childGrowth },
    mobileKeyboard: { androidKb, iosKb },
    ...canvasRes,
  };
}
