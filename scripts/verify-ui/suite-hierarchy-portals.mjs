import assert from "node:assert/strict";
import path from "node:path";
import { ensureDesktopBoard, seedFixtureBoard, sleep } from "./harness.mjs";

function buildTargetBoard(id) {
  const now = new Date().toISOString();
  return {
    id,
    name: "Q4 增长子盘",
    archived: false,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: {
      nodes: [
        { id: "t1", html: "<p>核心渠道转化</p>", title: "核心渠道转化", x: 100, y: 100, weight: 1, flow: "active", done: false, children: { nodes: [], edges: [] } },
        { id: "t2", html: "<p>合规审核等待</p>", title: "合规审核等待", x: 380, y: 100, weight: 0, flow: "waiting", done: false, children: { nodes: [], edges: [] } },
        { id: "t3", html: "<p>埋点验收完毕</p>", title: "埋点验收完毕", x: 100, y: 240, weight: 0, flow: "none", done: true, children: { nodes: [], edges: [] } },
      ],
      edges: [{ id: "te1", from: "t1", to: "t2" }],
      frames: [],
    },
  };
}

function buildHierarchyBoard(id, targetBoardId) {
  const now = new Date().toISOString();
  return {
    id,
    name: "架构总控盘",
    archived: false,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: {
      nodes: [
        { id: "n1", html: "<p>网关鉴权改造</p>", title: "网关鉴权改造", x: 80, y: 140, frameId: "s1", weight: 1, flow: "active", done: false, children: { nodes: [], edges: [] } },
        { id: "n2", html: "<p>限流策略阻塞</p>", title: "限流策略阻塞", x: 80, y: 230, frameId: "s1", weight: 0, flow: "waiting", done: false, children: { nodes: [], edges: [] } },
        { id: "n3", html: "<p>灰度发布验收</p>", title: "灰度发布验收", x: 460, y: 140, frameId: "s2", weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
        { id: "n4", html: "<h3>压测脚本编写</h3><p>覆盖峰值 3x QPS 压测与慢查询采样</p><p>输出 P99 延迟基线并归档结论</p>", title: "压测脚本编写", x: 460, y: 220, w: 200, frameId: "s2", weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
        { id: "n5", html: "<p>外部协作对齐</p>", title: "外部协作对齐", x: 960, y: 140, frameId: "s3", weight: 0, flow: "none", done: true, children: { nodes: [], edges: [] } },
        { id: "free1", html: "<p>自由核心任务</p>", title: "自由核心任务", x: 960, y: 360, weight: 1, flow: "none", done: false, children: { nodes: [], edges: [] } },
        {
          id: "p1",
          html: "<p>Q4 增长子盘</p>",
          title: "Q4 增长子盘",
          x: 960,
          y: 470,
          weight: 0,
          flow: "none",
          done: false,
          portal: { boardId: targetBoardId, fallbackTitle: "Q4 增长子盘" },
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "e1", from: "n1", to: "n3" },
        { id: "e2", from: "n2", to: "n3" },
        { id: "e3", from: "n3", to: "n5" },
        { id: "e4", from: "p1", to: "free1" },
        { id: "e5", from: "n3", to: "n4" },
      ],
      frames: [
        { id: "z1", title: "研发交付域", x: 24, y: 36, w: 780, h: 380, tint: "sky" },
        { id: "s1", title: "阶段一 · 核心改造", x: 52, y: 92, w: 300, h: 250, tint: "lavender", parentFrameId: "z1" },
        { id: "s2", title: "阶段二 · 灰度验收", x: 432, y: 92, w: 320, h: 290, tint: "mint", parentFrameId: "z1" },
        { id: "s3", title: "独立阶段 · 已闭环", x: 930, y: 92, w: 280, h: 170, tint: "amber" },
      ],
    },
  };
}

export async function runHierarchyPortalsSuite({ cdp, baseUrl, screenshotsDir, shots }) {
  const targetBoard = await seedFixtureBoard(baseUrl, buildTargetBoard);
  const mainBoard = await seedFixtureBoard(baseUrl, (id) => buildHierarchyBoard(id, targetBoard.id));

  await ensureDesktopBoard(cdp, baseUrl, mainBoard.id);
  await sleep(360);

  // 1. Verify 2-layer nested StageFrames + live portal projection
  const initState = await cdp.eval(`(() => {
    const z1 = document.querySelector('[data-frame-id="z1"]');
    const s1 = document.querySelector('[data-frame-id="s1"]');
    const s2 = document.querySelector('[data-frame-id="s2"]');
    const portal = document.querySelector('[data-node-id="p1"]');
    return {
      z1Depth: z1?.getAttribute('data-depth'),
      z1Children: z1?.getAttribute('data-has-children'),
      s1Depth: s1?.getAttribute('data-depth'),
      s2Depth: s2?.getAttribute('data-depth'),
      portalAttr: portal?.getAttribute('data-portal'),
      portalStatus: portal?.getAttribute('data-portal-status'),
      portalText: portal?.textContent || '',
    };
  })()`);
  assert.equal(initState.z1Depth, "0", "Outer zone z1 must have depth 0");
  assert.equal(initState.z1Children, "true", "Outer zone z1 must expose data-has-children=true");
  assert.equal(initState.s1Depth, "1", "Inner stage s1 must have depth 1");
  assert.equal(initState.portalAttr, "true", "Portal card must expose data-portal=true");
  assert.equal(initState.portalStatus, "live", "Portal targeting live board must show status=live");
  assert.ok(initState.portalText.includes("Q4 增长子盘") && initState.portalText.includes("1/3"), `Portal must project live title & progress, got: ${initState.portalText}`);
  shots.desktopHierarchyDetail = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-detail.png"));

  // 2. Manual fold s1 (optical) and s2 (plain cards preview) and s3 (allDone compact) -> verify Scheme A1 & proxy edge ×2
  await cdp.eval(`(() => {
    document.querySelector('[data-frame-id="s1"] [data-testid="stage-frame-fold"]')?.click();
    document.querySelector('[data-frame-id="s2"] [data-testid="stage-frame-fold"]')?.click();
    document.querySelector('[data-frame-id="s3"] [data-testid="stage-frame-fold"]')?.click();
  })()`);
  await sleep(260);
  const foldedState = await cdp.eval(`(() => {
    const s1 = document.querySelector('[data-frame-id="s1"]');
    const s2 = document.querySelector('[data-frame-id="s2"]');
    const s3 = document.querySelector('[data-frame-id="s3"]');
    const badges = Array.from(document.querySelectorAll('[data-testid="macro-edge-badge"]')).map((el) => el.textContent?.trim());
    return {
      s1Folded: s1?.getAttribute('data-folded'),
      s1H: s1 ? parseFloat(s1.style.height) : 0,
      s1BodyText: s1?.querySelector('[data-testid="stage-frame-folded-body"]')?.textContent || '',
      s2Text: s2?.textContent || '',
      s3H: s3 ? parseFloat(s3.style.height) : 0,
      n1Visible: Boolean(document.querySelector('[data-node-id="n1"]')),
      macroEdges: document.querySelectorAll('.df-edge-macro').length,
      badges,
    };
  })()`);
  assert.equal(foldedState.s1Folded, "true", "s1 must fold after clicking fold chevron");
  assert.equal(foldedState.s1H, 66, `Optical folded stage must be 66px tall, got ${foldedState.s1H}`);
  assert.equal(
    /blocked|active|fuzzy|core|阻塞|在推|模糊|核心/i.test(foldedState.s1BodyText),
    false,
    `Folded optical body must use pure icons + numbers without redundant status words, got: ${foldedState.s1BodyText}`
  );
  assert.equal(foldedState.s3H, 40, `All-done folded stage must be compact 40px tall, got ${foldedState.s3H}`);
  assert.equal(foldedState.n1Visible, false, "Cards inside folded stage must be hidden");
  assert.ok(foldedState.s2Text.includes("灰度发布验收"), `Plain-card folded stage must show Scheme A1 title preview, got: ${foldedState.s2Text}`);
  assert.ok(foldedState.macroEdges >= 2, `Folded stages must render aggregated proxy edges, got ${foldedState.macroEdges}`);
  assert.ok(foldedState.badges.includes("×2"), `Aggregated 2 edges s1->s2 must display ×2 badge, got ${JSON.stringify(foldedState.badges)}`);
  shots.desktopHierarchyFolded = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-folded.png"));

  // Verify dragging folded StageFrame s1 live-updates proxy edge path & ×2 badge mid-drag (before mouseUp!)
  const liveProxyBefore = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-frame-id="s1"] [data-testid="stage-frame-bar"]')?.getBoundingClientRect();
    const edge = document.querySelector('path[data-macro-edge-id]');
    const badge = document.querySelector('[data-testid="macro-edge-badge"]');
    return {
      barPt: bar ? { x: Math.round(bar.left + 90), y: Math.round(bar.top + 20) } : null,
      d: edge?.getAttribute('d') || '',
      badgeTop: badge ? parseFloat(badge.style.top || '0') : 0,
    };
  })()`);
  assert.ok(liveProxyBefore.barPt && liveProxyBefore.d, "Folded s1 and proxy edge must exist before live-drag test");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: liveProxyBefore.barPt.x, y: liveProxyBefore.barPt.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: liveProxyBefore.barPt.x, y: liveProxyBefore.barPt.y + 46, button: "left", buttons: 1 });
  await sleep(90);
  const liveProxyMid = await cdp.eval(`(() => {
    const edge = document.querySelector('path[data-macro-edge-id]');
    const badge = document.querySelector('[data-testid="macro-edge-badge"]');
    return {
      d: edge?.getAttribute('d') || '',
      badgeTop: badge ? parseFloat(badge.style.top || '0') : 0,
    };
  })()`);
  // Drag back to original Y and release cleanly so subsequent layout coords remain intact
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: liveProxyBefore.barPt.x, y: liveProxyBefore.barPt.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: liveProxyBefore.barPt.x, y: liveProxyBefore.barPt.y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(100);
  assert.notEqual(liveProxyMid.d, liveProxyBefore.d, "Dragging a folded StageFrame must live-update macro proxy SVG path before pointer release");
  assert.ok(Math.abs(liveProxyMid.badgeTop - liveProxyBefore.badgeTop) >= 8, `Dragging folded StageFrame must live-move ×2 badge (${liveProxyBefore.badgeTop} -> ${liveProxyMid.badgeTop})`);

  // Unfold s1, s2, s3 cleanly back to expanded
  const zoomOutSteps = async (steps, deltaY = 300) => {
    for (let i = 0; i < steps; i++) {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 720,
        y: 450,
        deltaX: 0,
        deltaY,
        modifiers: 2,
      });
      await sleep(75);
    }
    await sleep(340);
  };

  // Verify mixed folded (s1) + expanded (s2, s3) frames in stage LOD: folded frame renders single-layer compact poster
  await cdp.eval(`(() => {
    document.querySelector('[data-frame-id="s2"] [data-testid="stage-frame-fold"]')?.click();
    document.querySelector('[data-frame-id="s3"] [data-testid="stage-frame-fold"]')?.click();
  })()`);
  await sleep(200);
  await zoomOutSteps(5, 175);
  const foldedStageState = await cdp.eval(`(() => {
    const s1 = document.querySelector('[data-frame-id="s1"]');
    const poster = s1?.querySelector('[data-testid="stage-frame-poster"]');
    const inner = poster?.querySelector('.df-frame-poster-inner');
    return {
      lod: document.querySelector('.df-stage')?.getAttribute('data-zoom-lod'),
      macroFrameScale: parseFloat(document.querySelector('.df-stage')?.style.getPropertyValue('--macro-frame-scale') || '0'),
      s1OuterBg: s1 ? getComputedStyle(s1).backgroundColor : null,
      s1PosterVis: poster ? getComputedStyle(poster).visibility : null,
      s1PosterCompact: poster?.classList.contains('is-compact') ?? false,
      s1InnerH: inner ? Math.round(inner.getBoundingClientRect().height) : 0,
    };
  })()`);
  assert.equal(foldedStageState.lod, "stage", `Mixed folded zoom-out must enter stage LOD, got ${foldedStageState.lod}`);
  assert.ok(foldedStageState.macroFrameScale >= 2.2, `Outer zone header must keep inverse scale compensation in stage LOD, got ${foldedStageState.macroFrameScale}`);
  assert.equal(foldedStageState.s1PosterVis, "visible", "Folded StageFrame must still render readable compact poster in stage LOD");
  assert.equal(foldedStageState.s1PosterCompact, true, "Folded StageFrame poster must use compact single-layer pill");
  assert.equal(foldedStageState.s1OuterBg, "rgba(0, 0, 0, 0)", "Folded StageFrame outer shell must be transparent in stage LOD to prevent double borders");
  assert.ok(foldedStageState.s1InnerH >= 15, `Folded compact poster pill must not be vertically clipped (height=${foldedStageState.s1InnerH})`);
  shots.desktopSemanticStageFolded = await cdp.screenshot(path.join(screenshotsDir, "desktop-semantic-stage-folded.png"));

  // Return to 100% and unfold s1 so all 7 cards are restored
  await cdp.eval(`document.querySelector('[data-testid="canvas-zoom-pct-btn"]')?.click()`);
  await sleep(380);
  await cdp.eval(`document.querySelector('[data-frame-id="s1"] [data-testid="stage-frame-fold"]')?.click()`);
  await sleep(260);
  const unfoldedCount = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"]').length`);
  assert.equal(unfoldedCount, 7, `Unfolding must restore all 7 cards, got ${unfoldedCount}`);

  // 3. Semantic Zoom out to `macro` (~50%), then `stage` (0.25..0.30), then `zone` (<=0.20) -> capture all -> click poster to glide back!
  await zoomOutSteps(3, 180);
  const macroCompactPill = await cdp.eval(`(() => {
    const n4 = document.querySelector('[data-node-id="n4"]');
    const pill = n4?.querySelector('[data-macro-pill]');
    const n4r = n4?.getBoundingClientRect();
    const pr = pill?.getBoundingClientRect();
    const e5 = document.querySelector('g[data-edge-id="e5"] .df-edge-vis');
    const d = e5?.getAttribute('d') || '';
    const pts = d.match(/[-\\d.]+/g)?.map(Number) || [];
    const endY = pts.length >= 2 ? pts[pts.length - 1] : -1;
    const stageTop = document.querySelector('.df-stage')?.getBoundingClientRect().top ?? 0;
    const pillTopRel = pr ? pr.top - stageTop : -1;
    return {
      lod: document.querySelector('.df-stage')?.getAttribute('data-zoom-lod'),
      compactAttr: n4?.getAttribute('data-macro-compact'),
      outerBg: n4 ? getComputedStyle(n4).backgroundColor : '',
      outerH: n4r ? Math.round(n4r.height) : 0,
      pillH: pr ? Math.round(pr.height) : 0,
      pillW: pr ? Math.round(pr.width) : 0,
      outerW: n4r ? Math.round(n4r.width) : 0,
      endY: Math.round(endY),
      pillTopRel: Math.round(pillTopRel),
      edgeGapPx: Math.round(Math.abs(pillTopRel - endY)),
    };
  })()`);
  assert.equal(macroCompactPill.lod, "macro", `Expected macro LOD, got ${JSON.stringify(macroCompactPill)}`);
  assert.equal(macroCompactPill.compactAttr, "true", `Tall multi-line card must enable data-macro-compact: ${JSON.stringify(macroCompactPill)}`);
  assert.equal(macroCompactPill.outerBg, "rgba(0, 0, 0, 0)", `Tall card outer box must go transparent in macro LOD: ${JSON.stringify(macroCompactPill)}`);
  assert.ok(macroCompactPill.pillH > 0 && macroCompactPill.pillH < macroCompactPill.outerH * 0.65, `Macro title pill must shrink tightly vs tall outer box: ${JSON.stringify(macroCompactPill)}`);
  assert.ok(macroCompactPill.pillW < macroCompactPill.outerW * 0.85, `Macro title pill must trim excess horizontal whitespace: ${JSON.stringify(macroCompactPill)}`);
  assert.ok(macroCompactPill.edgeGapPx <= 8, `Edge e5 arrowhead must attach flush to compact macro pill border, got gap=${macroCompactPill.edgeGapPx}px (${JSON.stringify(macroCompactPill)})`);
  shots.desktopHierarchyMacro = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-macro.png"));
  await zoomOutSteps(2, 165);
  const stageLod = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const lod = stage?.getAttribute('data-zoom-lod');
    const posters = Array.from(document.querySelectorAll('[data-testid="stage-frame-poster"]'))
      .filter((el) => getComputedStyle(el).visibility === 'visible' && parseFloat(getComputedStyle(el).opacity) > 0.5).length;
    const framedHidden = getComputedStyle(document.querySelector('[data-node-id="n1"]')).visibility === 'hidden';
    return { lod, posters, framedHidden };
  })()`);
  assert.equal(stageLod.lod, "stage", `Medium zoom-out must enter stage LOD, got ${stageLod.lod}`);
  assert.ok(stageLod.posters >= 2, `Stage LOD must reveal leaf stage posters, got ${stageLod.posters}`);
  assert.equal(stageLod.framedHidden, true, "Framed cards must hide with visibility:hidden (zero CLS) in stage LOD");
  shots.desktopSemanticStage = await cdp.screenshot(path.join(screenshotsDir, "desktop-semantic-stage.png"));

  // Zoom even further into `zone` LOD
  await zoomOutSteps(5, 280);
  const zoneLod = await cdp.eval(`document.querySelector('.df-stage')?.getAttribute('data-zoom-lod')`);
  assert.equal(zoneLod, "zone", `Zooming to min scale with nested frames must enter zone LOD, got ${zoneLod}`);
  shots.desktopSemanticZone = await cdp.screenshot(path.join(screenshotsDir, "desktop-semantic-zone.png"));

  // Click visible poster on z1 to glide camera back into detail/macro
  const posterPt = await cdp.eval(`(() => {
    const p = Array.from(document.querySelectorAll('[data-testid="stage-frame-poster"]'))
      .find((el) => getComputedStyle(el).visibility === 'visible' && parseFloat(getComputedStyle(el).opacity) > 0.5);
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(posterPt, "Visible poster must exist for click-dive");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: posterPt.x, y: posterPt.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: posterPt.x, y: posterPt.y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(500);
  const afterDiveLod = await cdp.eval(`document.querySelector('.df-stage')?.getAttribute('data-zoom-lod')`);
  assert.ok(afterDiveLod === "detail" || afterDiveLod === "macro", `Clicking stage poster must dive back into detail/macro, got ${afterDiveLod}`);

  // 4. Cross-board portal jump -> TopBar return pill + Backlinks badge/popover -> Return to source board
  await cdp.eval(`document.querySelector('[data-node-id="p1"] [data-testid="portal-card-jump"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-portal-return"]', 5000);
  await cdp.waitForSelector('[data-testid="topbar-backlinks-btn"]', 5000);
  await sleep(240);
  const targetJumpState = await cdp.eval(`(() => ({
    returnText: document.querySelector('[data-testid="topbar-portal-return"]')?.textContent?.trim(),
    backlinksCount: document.querySelector('[data-testid="topbar-backlinks-btn"]')?.textContent?.trim(),
  }))()`);
  assert.ok(targetJumpState.returnText?.includes("架构总控盘"), `Return pill must show source board name, got ${targetJumpState.returnText}`);
  assert.equal(targetJumpState.backlinksCount, "1", `Target board must show 1 backlink, got ${targetJumpState.backlinksCount}`);

  // Open backlinks popover
  await cdp.eval(`document.querySelector('[data-testid="topbar-backlinks-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-backlinks-popover"]', 3000);
  await sleep(160);
  shots.desktopPortalBacklinks = await cdp.screenshot(path.join(screenshotsDir, "desktop-portal-backlinks.png"));

  // Click return pill -> returns to source board
  await cdp.eval(`document.querySelector('[data-testid="topbar-portal-return"]')?.click()`);
  await cdp.waitForSelector('[data-node-id="p1"]', 5000);
  await sleep(300);

  // 5. Night theme screenshot of hierarchy + portal
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-theme-night"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-theme-night"]')?.click()`);
  await sleep(260);
  const isNight = await cdp.eval(`document.querySelector('.df-app')?.classList.contains('theme-night')`);
  assert.equal(isNight, true, "Theme must switch to night");
  // Close overflow menu before capturing crisp Night screenshot
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await sleep(160);
  shots.desktopHierarchyNight = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-night.png"));

  // Switch back to Day theme so subsequent suites keep clean default
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-theme-day"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-theme-day"]')?.click()`);
  await sleep(160);
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await sleep(160);

  // 6. Select portal with real mouse click -> Convert portal to plain card -> preserves edge e4!
  const portalPt = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="p1"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: Math.round(r.left + 28), y: Math.round(r.top + 24) };
  })()`);
  assert.ok(portalPt, "Portal card must be visible on screen");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: portalPt.x, y: portalPt.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: portalPt.x, y: portalPt.y, button: "left", buttons: 0, clickCount: 1 });
  await cdp.waitForSelector('[data-testid="portal-act-convert"]', 3000);
  const edgesBeforeConvert = await cdp.eval(`document.querySelectorAll('[data-edge-id="e4"]').length`);
  await cdp.eval(`document.querySelector('[data-testid="portal-act-convert"]')?.click()`);
  await sleep(200);
  const afterConvert = await cdp.eval(`(() => ({
    portalAttr: document.querySelector('[data-node-id="p1"]')?.getAttribute('data-portal'),
    edgeStillThere: document.querySelectorAll('[data-edge-id="e4"]').length,
  }))()`);
  assert.equal(edgesBeforeConvert, 1, "Edge e4 must exist before convert");
  assert.equal(afterConvert.portalAttr, null, "Converted portal must clear data-portal attribute");
  assert.equal(afterConvert.edgeStillThere, 1, "Converting portal to plain card must preserve incident edge e4");

  // 7. Clearing StageFrame title commits untitled mode (data-untitled="true", tighter top edge, first-card summary on fold)
  const s2BarPt = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-frame-id="s2"] [data-testid="stage-frame-bar"]');
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    return { x: Math.round(r.left + 64), y: Math.round(r.top + 18) };
  })()`);
  assert.ok(s2BarPt, "s2 frame bar must be visible for double-click rename");
  const s2TopBefore = await cdp.eval(`Math.round(document.querySelector('[data-frame-id="s2"]')?.getBoundingClientRect().top ?? 0)`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: s2BarPt.x, y: s2BarPt.y, button: "left", buttons: 1, clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: s2BarPt.x, y: s2BarPt.y, button: "left", buttons: 0, clickCount: 2 });
  await cdp.waitForSelector('[data-frame-id="s2"] [data-testid="stage-frame-title-input"]', 3000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(220);
  const untitledExpanded = await cdp.eval(`(() => {
    const s2 = document.querySelector('[data-frame-id="s2"]');
    return {
      untitled: s2?.getAttribute('data-untitled'),
      topAfter: s2 ? Math.round(s2.getBoundingClientRect().top) : 0,
      hasVisibleTitle: Boolean(s2?.querySelector('.df-frame-title')),
    };
  })()`);
  assert.equal(untitledExpanded.untitled, "true", "Clearing frame title and pressing Enter must save empty untitled frame");
  assert.equal(untitledExpanded.hasVisibleTitle, false, "Untitled expanded frame must not render placeholder text");
  assert.ok(untitledExpanded.topAfter > s2TopBefore, `Untitled frame top edge must tighten downward (${s2TopBefore} -> ${untitledExpanded.topAfter})`);
  shots.desktopHierarchyUntitled = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-untitled.png"));
  // Fold untitled plain-card frame s2 -> compact 40px single-row pill borrowing first-card summary
  await cdp.eval(`document.querySelector('[data-frame-id="s2"] [data-testid="stage-frame-fold"]')?.click()`);
  await sleep(200);
  const untitledFolded = await cdp.eval(`(() => {
    const s2 = document.querySelector('[data-frame-id="s2"]');
    return {
      h: s2 ? Math.round(s2.getBoundingClientRect().height) : 0,
      title: s2?.querySelector('.df-frame-title')?.textContent?.trim(),
      hasBody: Boolean(s2?.querySelector('[data-testid="stage-frame-folded-body"]')),
    };
  })()`);
  assert.equal(untitledFolded.h, 40, `Untitled plain folded frame must collapse to compact 40px, got ${untitledFolded.h}`);
  assert.ok(untitledFolded.title?.includes("灰度发布验收"), `Untitled folded frame must borrow first-card summary, got ${untitledFolded.title}`);
  assert.equal(untitledFolded.hasBody, false, "Untitled plain folded frame must not duplicate card summary in body");

  // 8. Select standalone root frame s3 directly via Shift+Click on its header bar + Shift+Click on free1
  // Must highlight BOTH s3 and free1 as selected, show MultiSelectBar count=2, and wrap s3 + free1 into a new outer zone!
  const nestPts = await cdp.eval(`(() => {
    const s3Bar = document.querySelector('[data-frame-id="s3"] [data-testid="stage-frame-bar"]')?.getBoundingClientRect();
    const f1 = document.querySelector('[data-node-id="free1"]')?.getBoundingClientRect();
    if (!s3Bar || !f1) return null;
    return {
      s3Bar: { x: Math.round(s3Bar.left + 64), y: Math.round(s3Bar.top + 18) },
      f1: { x: Math.round(f1.left + f1.width / 2), y: Math.round(f1.top + f1.height / 2) },
    };
  })()`);
  assert.ok(nestPts, "s3 header bar and free1 must be visible for direct frame multi-select test");
  // Click free1 first, then Shift+Click directly on s3's header bar (not its inner card!)
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: nestPts.f1.x, y: nestPts.f1.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: nestPts.f1.x, y: nestPts.f1.y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(100);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: nestPts.s3Bar.x, y: nestPts.s3Bar.y, button: "left", buttons: 1, clickCount: 1, modifiers: 8 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: nestPts.s3Bar.x, y: nestPts.s3Bar.y, button: "left", buttons: 0, clickCount: 1, modifiers: 8 });
  await cdp.waitForSelector('[data-testid="multi-act-frame"]', 3000);
  const hybridSelState = await cdp.eval(`(() => ({
    s3Selected: document.querySelector('[data-frame-id="s3"]')?.getAttribute('data-selected'),
    free1Selected: document.querySelector('[data-node-id="free1"]')?.getAttribute('data-selected'),
    multiCount: document.querySelector('.df-multi-count')?.textContent?.trim(),
  }))()`);
  assert.equal(hybridSelState.s3Selected, "true", "Shift+Clicking StageFrame header bar must mark frame as selected");
  assert.equal(hybridSelState.free1Selected, "true", "Previously selected card must stay selected when Shift+Clicking StageFrame");
  assert.equal(hybridSelState.multiCount, "2", `Hybrid multi-select count (1 frame + 1 card) must be 2, got ${hybridSelState.multiCount}`);
  shots.desktopHybridFrameSelect = await cdp.screenshot(path.join(screenshotsDir, "desktop-hybrid-frame-select.png"));

  await cdp.eval(`document.querySelector('[data-testid="multi-act-frame"]')?.click()`);
  await cdp.waitForSelector('[data-testid="stage-frame-title-input"]', 3000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(220);
  const afterWrap = await cdp.eval(`(() => {
    const s3 = document.querySelector('[data-frame-id="s3"]');
    const outerFrames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]'))
      .filter((el) => el.getAttribute('data-has-children') === 'true' && el.getAttribute('data-frame-id') !== 'z1');
    return {
      s3Depth: s3?.getAttribute('data-depth'),
      s3Empty: s3?.classList.contains('is-empty') ?? true,
      newOuterCount: outerFrames.length,
      newOuterUntitled: outerFrames[0]?.getAttribute('data-untitled') ?? null,
    };
  })()`);
  assert.equal(afterWrap.s3Depth, "1", `Original frame s3 must become depth-1 nested child, got ${afterWrap.s3Depth}`);
  assert.equal(afterWrap.s3Empty, false, "Original frame s3 must NOT be emptied when wrapped with an external card");
  assert.equal(afterWrap.newOuterCount, 1, `Wrapping s3 + free1 must create 1 new outer zone, got ${afterWrap.newOuterCount}`);
  assert.equal(afterWrap.newOuterUntitled, "true", "Newly created outer zone must stay untitled on Escape");
  shots.desktopHierarchyWrapNest = await cdp.screenshot(path.join(screenshotsDir, "desktop-hierarchy-wrap-nest.png"));
  // Verify re-expanding folded s2 restores both inner cards intact and preserves s3 depth-1 nesting
  await cdp.eval(`document.querySelector('[data-frame-id="s2"] [data-testid="stage-frame-fold"]')?.click()`);
  await sleep(180);
  const reexpanded = await cdp.eval(`(() => ({
    s2Folded: document.querySelector('[data-frame-id="s2"]')?.getAttribute('data-folded'),
    s3Depth: document.querySelector('[data-frame-id="s3"]')?.getAttribute('data-depth'),
    s2CardsVisible: Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).filter((n) => (n.textContent || '').includes('灰度发布验收') || (n.textContent || '').includes('压测脚本编写')).length,
  }))()`);
  assert.notEqual(reexpanded.s2Folded, "true", `Re-expanding s2 must clear folded flag: ${JSON.stringify(reexpanded)}`);
  assert.equal(reexpanded.s3Depth, "1", `s3 must remain nested depth-1 after sibling expand: ${JSON.stringify(reexpanded)}`);
  assert.equal(reexpanded.s2CardsVisible, 2, `Both s2 cards must reappear after re-expanding: ${JSON.stringify(reexpanded)}`);

  return { initState, foldedState, stageLod, zoneLod, afterDiveLod, targetJumpState, afterConvert, hybridSelState, afterWrap, reexpanded };
}
