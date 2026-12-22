import assert from "node:assert/strict";
import path from "node:path";
import { openBoardInDrawer, seedFixtureBoard, sleep } from "./harness.mjs";

export async function runMobileCanvasAndStressSuite({
  cdp,
  screenshotsDir,
  shots,
  stressBoard,
}) {
  // Switch to mobile canvas and check readable initial zoom + zoom toggle + P1 edge regression
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-canvas"]')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  await sleep(450);
  const mobileCanvasEdges = await cdp.eval(`(() => {
    const paths = Array.from(document.querySelectorAll('.df-edge-vis'));
    const spans = paths.map(p => {
      const r = p.getBoundingClientRect();
      return Math.hypot(r.width, r.height);
    });
    const zoomBtn = document.querySelector('[data-testid="mobile-canvas-zoom-btn"]');
    const zoomLabel = zoomBtn?.textContent?.trim() || '';
    const zoomPctText = document.querySelector('[data-testid="mobile-zoom-pct"]')?.textContent?.trim() || zoomLabel;
    const boxes = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map(el => ({
      id: el.getAttribute('data-node-id'),
      r: el.getBoundingClientRect(),
    }));
    let overlapPairs = 0;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r;
        const b = boxes[j].r;
        if (a.left < b.right - 2 && a.right > b.left + 2 && a.top < b.bottom - 2 && a.bottom > b.top + 2) {
          overlapPairs += 1;
        }
      }
    }
    return { edgeCount: paths.length, minSpan: spans.length ? Math.round(Math.min(...spans)) : 0, zoomLabel, zoomPctText, overlapPairs };
  })()`);
  const openZoomPct = parseInt(mobileCanvasEdges.zoomPctText, 10) || 0;
  assert.ok(
    mobileCanvasEdges.zoomLabel.includes("Fit") || mobileCanvasEdges.zoomLabel.includes("复位"),
    `Mobile reset pill must show clear Fit / 复位 label, got "${mobileCanvasEdges.zoomLabel}"`
  );
  assert.ok(openZoomPct >= 80, `Mobile canvas opened too small (${openZoomPct}%, expected >=80% readable scale)`);
  assert.equal(mobileCanvasEdges.overlapPairs, 0, `Mobile canvas cards overlapped (${mobileCanvasEdges.overlapPairs} pairs)`);
  assert.ok(mobileCanvasEdges.edgeCount >= 14, `Expected >=14 canvas edges, got ${mobileCanvasEdges.edgeCount}`);
  assert.ok(
    mobileCanvasEdges.minSpan > 16,
    `P1 regression: collapsed short arrow detected on mobile canvas (minSpan=${mobileCanvasEdges.minSpan}px)`
  );
  shots.mobileCanvasReadable = await cdp.screenshot(
    path.join(screenshotsDir, "mobile-08-canvas-readable.png")
  );

  // Toggle zoom pill -> overview -> readable
  await cdp.eval(`document.querySelector('[data-testid="mobile-canvas-zoom-btn"]')?.click()`);
  await sleep(320);
  const overviewZoomPct = await cdp.eval(
    `parseInt(document.querySelector('[data-testid="mobile-zoom-pct"]')?.textContent || '0', 10)`
  );
  assert.ok(
    overviewZoomPct < openZoomPct,
    `Zoom toggle pill did not switch to overview (open=${openZoomPct}%, overview=${overviewZoomPct}%)`
  );
  await cdp.eval(`document.querySelector('[data-testid="mobile-canvas-zoom-btn"]')?.click()`);
  await sleep(320);

  // Mobile Canvas bilateral child creation: select t-p3 ("杨帆"), verify left/right touch '+' ports, tap left '+', chain via edit bar '生子'
  const mobileTapTarget = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="t-p3"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
  assert.ok(mobileTapTarget, "t-p3 card must exist on mobile canvas");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: mobileTapTarget.cx, y: mobileTapTarget.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mobileTapTarget.cx, y: mobileTapTarget.cy, button: "left", clickCount: 1 });
  await sleep(220);

  const mobilePorts = await cdp.eval(`(() => {
    const left = document.querySelector('[data-node-id="t-p3"] [data-testid="node-port-left"]');
    const right = document.querySelector('[data-node-id="t-p3"] [data-testid="node-port-right"]');
    if (!left || !right) return null;
    const lr = left.getBoundingClientRect();
    const rr = right.getBoundingClientRect();
    return {
      left: { cx: lr.left + lr.width / 2, cy: lr.top + lr.height / 2, w: Math.round(lr.width) },
      right: { cx: rr.left + rr.width / 2, cy: rr.top + rr.height / 2, w: Math.round(rr.width) },
    };
  })()`);
  assert.ok(mobilePorts, "Mobile selected card must expose touch-friendly left and right '+' ports");
  const mobileCanvasTray = await cdp.eval(`(() => {
    const tray = document.querySelector('[data-testid="mobile-canvas-bar"]');
    const orbs = tray ? tray.querySelectorAll('[data-testid^="msel-orb-"]').length : 0;
    const hasReset = Boolean(document.querySelector('[data-testid="msel-orb-reset"], [data-testid="dock-orb-reset"]'));
    const separateDock = document.querySelectorAll('.df-dock-wrap').length;
    const tr = tray?.getBoundingClientRect();
    return {
      isUnifiedTray: Boolean(tray?.classList.contains('df-msel-tray')),
      orbs,
      hasReset,
      separateDock,
      withinViewport: Boolean(tr && tr.left >= 8 && tr.right <= 382),
      hasMoreBtn: Boolean(tray?.querySelector('[data-testid="mcanvas-more"]')),
      btnOverflow: Array.from(tray?.querySelectorAll('button') ?? []).some((b) => {
        const r = b.getBoundingClientRect();
        return r.left < 0 || r.right > 390;
      }),
    };
  })()`);
  assert.equal(mobileCanvasTray.isUnifiedTray, true, `Mobile canvas selection must use unified .df-msel-tray: ${JSON.stringify(mobileCanvasTray)}`);
  assert.equal(mobileCanvasTray.orbs, 6, `Mobile canvas tray must render pure 6 orbs: ${JSON.stringify(mobileCanvasTray)}`);
  assert.equal(mobileCanvasTray.hasReset, false, "Mobile canvas tray must not leak desktop reset eraser");
  assert.equal(mobileCanvasTray.separateDock, 0, "Mobile canvas must not mount duplicate OpticalDock");
  assert.equal(mobileCanvasTray.withinViewport, true, `Mobile canvas tray must fit cleanly inside 390px: ${JSON.stringify(mobileCanvasTray)}`);
  assert.equal(mobileCanvasTray.hasMoreBtn, true, "Mobile canvas tray must expose overflow more button");
  assert.equal(mobileCanvasTray.btnOverflow, false, "Mobile canvas tray buttons must fit cleanly inside 390px");
  await cdp.eval(`document.querySelector('[data-testid="mcanvas-more"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mcanvas-more-menu"]', 2500);
  const moreMenuCheck = await cdp.eval(`(() => {
    const menu = document.querySelector('[data-testid="mcanvas-more-menu"]');
    const r = menu?.getBoundingClientRect();
    return {
      hasTransfer: Boolean(menu?.querySelector('[data-testid="mcanvas-transfer"]')),
      hasDelete: Boolean(menu?.querySelector('[data-testid="mcanvas-delete"]')),
      withinViewport: Boolean(r && r.left >= 4 && r.right <= 386),
    };
  })()`);
  assert.equal(moreMenuCheck.hasTransfer && moreMenuCheck.hasDelete, true, `Mobile overflow menu must expose transfer & delete: ${JSON.stringify(moreMenuCheck)}`);
  assert.equal(moreMenuCheck.withinViewport, true, `Mobile overflow menu must fit inside 390px: ${JSON.stringify(moreMenuCheck)}`);
  await cdp.eval(`document.querySelector('[data-testid="mcanvas-more"]')?.click()`);
  await sleep(100);
  shots.mobileCanvasPorts = await cdp.screenshot(
    path.join(screenshotsDir, "mobile-09-canvas-ports.png")
  );

  // Tap left '+' port on mobile canvas -> spawns left child & pans cleanly into 390px viewport
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: mobilePorts.left.cx, y: mobilePorts.left.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mobilePorts.left.cx, y: mobilePorts.left.cy, button: "left", clickCount: 1 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(320);
  await cdp.send("Input.insertText", { text: "手机左子" });
  await sleep(100);
  const canvasGuard = await cdp.eval(`(() => {
    const fire = (el, type) => {
      if (!el) return null;
      const ev = new Event(type, { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const pm = document.querySelector('.ProseMirror');
    const stage = document.querySelector('.df-stage');
    const otherNode = document.querySelector('[data-node-id="t-p3"]');
    return {
      editorContextBlocked: fire(pm, 'contextmenu'),
      editorUserSelect: pm ? getComputedStyle(pm).userSelect : '',
      stageContextBlockedWhileEditing: fire(stage, 'contextmenu'),
      otherNodeContextBlockedWhileEditing: fire(otherNode, 'contextmenu'),
    };
  })()`);
  assert.equal(canvasGuard.editorContextBlocked, false, `Active ProseMirror editor must preserve native contextmenu: ${JSON.stringify(canvasGuard)}`);
  assert.equal(canvasGuard.editorUserSelect, "text", `Active ProseMirror editor must keep user-select: text: ${JSON.stringify(canvasGuard)}`);
  assert.equal(canvasGuard.stageContextBlockedWhileEditing, true, `Blank canvas stage must still block browser contextmenu while another card is editing: ${JSON.stringify(canvasGuard)}`);
  assert.equal(canvasGuard.otherNodeContextBlockedWhileEditing, true, `Non-editing canvas card must block browser contextmenu while another card is editing: ${JSON.stringify(canvasGuard)}`);
  const editBarBranch = await cdp.eval(`Boolean(document.querySelector('[data-testid="mobile-canvas-edit-branch"]'))`);
  assert.equal(editBarBranch, true, "Mobile canvas edit bar must provide continuous '生子' button");

  // Tap '生子' inside edit bar -> commits & chains grandchild further LEFT while keeping editor active
  await cdp.eval(`document.querySelector('[data-testid="mobile-canvas-edit-branch"]')?.click()`);
  await sleep(300);
  await cdp.send("Input.insertText", { text: "手机续左孙" });
  await sleep(100);
  // Tap '完成' button
  await cdp.eval(`document.querySelector('[data-testid="mobile-canvas-edit-bar"] .df-m-act.primary')?.click()`);
  await sleep(240);

  const mobileBilateral = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map(el => ({
      id: el.getAttribute('data-node-id'),
      text: (el.textContent || '').trim(),
      r: el.getBoundingClientRect(),
    }));
    const p3 = cards.find(c => c.id === 't-p3');
    const ml = cards.find(c => c.text.includes('手机左子'));
    const mlg = cards.find(c => c.text.includes('手机续左孙'));
    let overlapPairs = 0;
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i].r;
        const b = cards[j].r;
        if (a.left < b.right - 2 && a.right > b.left + 2 && a.top < b.bottom - 2 && a.bottom > b.top + 2) {
          overlapPairs += 1;
        }
      }
    }
    return {
      p3X: p3 ? Math.round(p3.r.left + p3.r.width / 2) : null,
      mlX: ml ? Math.round(ml.r.left + ml.r.width / 2) : null,
      mlgX: mlg ? Math.round(mlg.r.left + mlg.r.width / 2) : null,
      mlgInView: mlg ? mlg.r.left >= 0 && mlg.r.right <= 390 : false,
      overlapPairs,
    };
  })()`);
  assert.equal(mobileBilateral.overlapPairs, 0, `Mobile bilateral spawn must not overlap any existing card (${JSON.stringify(mobileBilateral)})`);
  assert.ok(mobileBilateral.mlX !== null && mobileBilateral.mlX < mobileBilateral.p3X, `Mobile left child must spawn LEFT of parent (${JSON.stringify(mobileBilateral)})`);
  assert.ok(mobileBilateral.mlgX !== null && mobileBilateral.mlgX < mobileBilateral.mlX, `Mobile edit-bar '生子' must continue further LEFT (${JSON.stringify(mobileBilateral)})`);
  assert.equal(mobileBilateral.mlgInView, true, `Mobile 2D keyboard pan must keep newly spawned left card inside 390px viewport (${JSON.stringify(mobileBilateral)})`);
  shots.mobileCanvasBilateral = await cdp.screenshot(
    path.join(screenshotsDir, "mobile-10-canvas-bilateral.png")
  );

  // Verify Mobile Canvas Causal Spotlight: on a wide overflowing chain, anchor card must center in 390px viewport & aperture must lock onto it
  await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="t-p3"]');
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1, bubbles: true }));
  })()`);
  await cdp.waitForSelector('[data-testid="mcanvas-spotlight"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="mcanvas-spotlight"]')?.click()`);
  await sleep(540);
  const mobileSpotlight = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const ambient = document.querySelector('[data-testid="canvas-ambient"]');
    const anchor = document.querySelector('.df-node.is-spotlight-anchor');
    const sr = stage.getBoundingClientRect();
    const ar = anchor?.getBoundingClientRect();
    const spotX = parseFloat(ambient?.style.getPropertyValue('--spotlight-x') || 'NaN');
    const spotY = parseFloat(ambient?.style.getPropertyValue('--spotlight-y') || 'NaN');
    const anchorCx = ar ? ar.left - sr.left + ar.width / 2 : NaN;
    const anchorCy = ar ? ar.top - sr.top + ar.height / 2 : NaN;
    return {
      ambientMode: stage.getAttribute('data-ambient-mode'),
      anchorId: anchor?.getAttribute('data-node-id') || null,
      anchorInView: Boolean(ar && ar.left >= 4 && ar.right <= sr.width - 4 && ar.top >= 48 && ar.bottom <= sr.height - 48),
      centerErrX: Math.round(Math.abs(anchorCx - sr.width / 2)),
      apertureErrX: Math.round(Math.abs(spotX - anchorCx)),
      apertureErrY: Math.round(Math.abs(spotY - anchorCy)),
    };
  })()`);
  assert.equal(mobileSpotlight.ambientMode, "spotlight", `Mobile spotlight must set ambientMode=spotlight (${JSON.stringify(mobileSpotlight)})`);
  assert.equal(mobileSpotlight.anchorId, "t-p3", `Mobile spotlight anchor must be t-p3 (${JSON.stringify(mobileSpotlight)})`);
  assert.equal(mobileSpotlight.anchorInView, true, `Mobile spotlight must keep clicked anchor fully inside 390px viewport (${JSON.stringify(mobileSpotlight)})`);
  assert.ok(mobileSpotlight.centerErrX <= 22, `Mobile spotlight on overflowing chain must center clicked anchor horizontally (${JSON.stringify(mobileSpotlight)})`);
  assert.ok(
    mobileSpotlight.apertureErrX <= 4 && mobileSpotlight.apertureErrY <= 4,
    `Mobile spotlight aperture must lock onto focal anchor card (${JSON.stringify(mobileSpotlight)})`
  );
  shots.mobileCanvasSpotlight = await cdp.screenshot(
    path.join(screenshotsDir, "mobile-11-canvas-spotlight.png")
  );
  await cdp.eval(`document.querySelector('.df-spotlight-pill-exit')?.click()`);
  await sleep(460);

  // ==================== SUITE E-1: 120-Node Mobile Stress Perf ====================
  await cdp.eval(`localStorage.setItem('deskflow-theme', 'day')`);
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-list"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await openBoardInDrawer(cdp, stressBoard.name);
  await cdp.waitForSelector('[data-mobile-card-id="s-0-root"]');
  await sleep(300);

  const stressMobile = await cdp.eval(`(async () => {
    let longTasks = 0;
    let maxTaskMs = 0;
    let cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          longTasks += 1;
          if (e.duration > maxTaskMs) maxTaskMs = e.duration;
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch {}
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!e.hadRecentInput) cls += e.value;
        }
      }).observe({ entryTypes: ['layout-shift'] });
    } catch {}

    const scroller = document.querySelector('[data-testid="mobile-list-view"]');
    const totalRendered = document.querySelectorAll('[data-testid="mobile-outline-item"]').length;
    const probeIds = ['s-0-b0', 's-0-b1', 's-0-b2', 's-0-b3', 's-0-b4'];
    const clickLatencies = [];
    let maxClickShift = 0;
    for (const id of probeIds) {
      const refEl = document.querySelector('[data-mobile-card-id="s-0-b6"]');
      const refBefore = refEl ? refEl.getBoundingClientRect().top + scroller.scrollTop : 0;
      const t0 = performance.now();
      document.querySelector('[data-mobile-card-id="' + id + '"] [data-testid="mobile-outline-row"]')?.click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      clickLatencies.push(Math.round((performance.now() - t0) * 10) / 10);
      const refAfter = refEl ? refEl.getBoundingClientRect().top + scroller.scrollTop : 0;
      maxClickShift = Math.max(maxClickShift, Math.round(Math.abs(refAfter - refBefore) * 10) / 10);
    }
    document.querySelector('[data-testid="msel-close"]')?.click();

    // Multi-frame scroll pass across 120 rows
    for (let i = 1; i <= 10; i++) {
      scroller.scrollTop = i * 260;
      await new Promise(r => requestAnimationFrame(r));
    }
    await new Promise(r => setTimeout(r, 120));
    clickLatencies.sort((a, b) => a - b);
    return {
      totalRendered,
      medianSelectMs: clickLatencies[Math.floor(clickLatencies.length / 2)],
      maxSelectMs: clickLatencies[clickLatencies.length - 1],
      maxClickShift,
      longTasks,
      maxTaskMs: Math.round(maxTaskMs),
      cls: Math.round(cls * 10000) / 10000,
    };
  })()`);

  assert.equal(stressMobile.totalRendered, 120, "120-node stress board must render all 120 rows");
  assert.equal(stressMobile.maxClickShift, 0, "Zero click layout shift on 120-node board");
  assert.ok(
    stressMobile.medianSelectMs < 150,
    `120-node mobile select latency too high: ${stressMobile.medianSelectMs}ms`
  );
  assert.ok(stressMobile.cls < 0.05, `Mobile CLS budget exceeded: ${stressMobile.cls}`);

  // Mobile Outline <-> Canvas scroll position memory check on 120-node board
  const scrollBeforeSwitch = await cdp.eval(`(() => {
    const s = document.querySelector('[data-testid="mobile-list-view"]');
    if (!s) return 0;
    s.scrollTop = 640;
    s.dispatchEvent(new Event('scroll'));
    return Math.round(s.scrollTop);
  })()`);
  assert.ok(scrollBeforeSwitch >= 500, `Expected 120-node list to scroll to >=500px, got ${scrollBeforeSwitch}`);
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-canvas"]')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  await sleep(220);
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-list"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await sleep(180);
  const scrollAfterSwitch = await cdp.eval(`Math.round(document.querySelector('[data-testid="mobile-list-view"]')?.scrollTop ?? 0)`);
  assert.ok(
    Math.abs(scrollAfterSwitch - scrollBeforeSwitch) <= 24,
    `Switching Canvas -> List must restore scrollTop (~${scrollBeforeSwitch}px), got ${scrollAfterSwitch}px`
  );

  return {
    mobileCanvasP1: { ...mobileCanvasEdges, openZoomPct, overviewZoomPct, mobileBilateral },
    stress120Mobile: stressMobile,
  };
}

export async function runMobileNestedPortalCheck({ cdp, baseUrl, screenshotsDir, shots, restoreBoardName }) {
  const target = await seedFixtureBoard(baseUrl, (id) => ({
    id,
    name: "移动子盘目标",
    archived: false,
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    root: {
      nodes: [
        { id: "mpt-1", title: "子盘任务一", html: "<p>子盘任务一</p>", x: 0, y: 0, weight: 1, flow: "active", done: false, children: { nodes: [], edges: [] } },
      ],
      edges: [],
    },
  }));
  const source = await seedFixtureBoard(baseUrl, (id) => ({
    id,
    name: "移动嵌套传送门盘",
    archived: false,
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    root: {
      frames: [
        { id: "mz1", title: "外层产品域", x: 0, y: 0, w: 500, h: 320, tint: "sky" },
        { id: "ms1", title: "内层执行阶段", parentFrameId: "mz1", x: 24, y: 56, w: 280, h: 180, tint: "mint" },
      ],
      nodes: [
        { id: "mp-n1", title: "域内直属卡", html: "<p>域内直属卡</p>", x: 40, y: 240, frameId: "mz1", weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
        { id: "mp-p1", title: "移动子盘目标", html: "<p>移动子盘目标</p>", x: 48, y: 100, frameId: "ms1", weight: 0, flow: "none", done: false, portal: { boardId: target.id, fallbackTitle: "移动子盘目标" }, children: { nodes: [], edges: [] } },
      ],
      edges: [],
    },
  }));
  try {
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${source.id}` });
    await cdp.waitForSelector('[data-testid="lens-tab-stage"]', 4000);
    await cdp.eval(`document.querySelector('[data-testid="lens-tab-stage"]')?.click()`);
    await sleep(240);
    const nested = await cdp.eval(`(() => ({
      subStageCount: document.querySelectorAll('[data-stage-depth="1"]').length,
      portalRowText: document.querySelector('[data-testid="mobile-portal-row"]')?.textContent?.trim() || '',
    }))()`);
    assert.ok(nested.subStageCount >= 1, `Mobile stage lens must render nested depth-1 stage group: ${JSON.stringify(nested)}`);
    assert.ok(nested.portalRowText.includes("移动子盘目标"), `Mobile portal row must show target board title: ${JSON.stringify(nested)}`);
    shots.mobileNestedPortal = await cdp.screenshot(path.join(screenshotsDir, "mobile-12-nested-portal.png"));
    await cdp.eval(`document.querySelector('[data-testid="mobile-portal-row"]')?.click()`);
    await cdp.waitForSelector('[data-mobile-card-id="mpt-1"]', 4000);
    await cdp.waitForSelector('[data-testid="mobile-portal-return"]', 4000);
    await sleep(160);
    await cdp.eval(`document.querySelector('[data-testid="mobile-portal-return"]')?.click()`);
    await cdp.waitForSelector('[data-mobile-card-id="mp-n1"]', 4000);
  } finally {
    await fetch(`${baseUrl}/api/boards/${source.id}`, { method: "DELETE" });
    await fetch(`${baseUrl}/api/boards/${target.id}`, { method: "DELETE" });
  }
  await cdp.send("Page.navigate", { url: `${baseUrl}/` });
  await cdp.waitForSelector('[data-testid="mobile-list-view"]');
  await openBoardInDrawer(cdp, restoreBoardName);
  await sleep(220);
}
