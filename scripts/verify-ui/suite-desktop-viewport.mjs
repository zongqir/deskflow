import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";
import { runDesktopDragAndBackdropChecks } from "./suite-desktop-drag.mjs";

export async function runDesktopViewportSuite({ cdp, screenshotsDir, shots }) {
  const measureDesktopCenter = () =>
    cdp.eval(`(() => {
      const stage = document.querySelector('.df-stage');
      const hud = document.querySelector('[data-testid="canvas-viewport-hud"]');
      const sr = stage.getBoundingClientRect();
      const boxes = Array.from(document.querySelectorAll('[data-node-id], [data-testid="stage-frame"]')).map(el => el.getBoundingClientRect());
      const minL = Math.min(...boxes.map(b => b.left));
      const maxR = Math.max(...boxes.map(b => b.right));
      const minT = Math.min(...boxes.map(b => b.top));
      const maxB = Math.max(...boxes.map(b => b.bottom));
      const topBar = document.querySelector('.df-top-right')?.getBoundingClientRect();
      const dock = document.querySelector('.df-dock-wrap')?.getBoundingClientRect();
      const safeTop = (topBar ? topBar.bottom - sr.top : 50) + 24;
      const safeBottom = (dock ? sr.bottom - dock.top : 58) + 24;
      const expectedCx = sr.width / 2;
      const expectedCy = (safeTop + (sr.height - safeBottom)) / 2;
      return {
        drifted: hud?.getAttribute('data-drifted'),
        lost: hud?.getAttribute('data-lost'),
        resetBtnPresent: Boolean(document.querySelector('[data-testid="canvas-reset-view-btn"]')),
        dx: Math.round(Math.abs((minL + maxR) / 2 - expectedCx)),
        dy: Math.round(Math.abs((minT + maxB) / 2 - expectedCy)),
      };
    })()`);

  // Wait for prior suite's Ctrl+Z 320ms debounced save to flush before reloading, then verify clean auto-center
  await sleep(520);
  await cdp.eval(`sessionStorage.clear()`);
  await cdp.send("Page.reload");
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  await sleep(240);
  const freshBootCenter = await measureDesktopCenter();
  assert.ok(
    freshBootCenter.dx <= 14 && freshBootCenter.dy <= 14,
    `Fresh desktop reload must open dead-centered without clicking reset (${JSON.stringify(freshBootCenter)})`
  );
  assert.equal(freshBootCenter.drifted, "0", `Fresh boot must not flag drifted (${JSON.stringify(freshBootCenter)})`);
  assert.equal(freshBootCenter.lost, "0", `Fresh boot must not flag lost (${JSON.stringify(freshBootCenter)})`);
  assert.equal(freshBootCenter.resetBtnPresent, false, `Reset icon must stay hidden on centered fresh boot (${JSON.stringify(freshBootCenter)})`);

  // Stale sessionStorage entry (wrong stageW + offscreen pan) must be rejected & self-healed to center
  await cdp.eval(`(() => {
    const meta = JSON.parse(localStorage.getItem('deskflow-offline:meta') || '{}');
    const bid = meta.activeBoardId || (meta.boards && meta.boards[0] && meta.boards[0].id);
    if (!bid) throw new Error('Missing activeBoardId in offline meta');
    sessionStorage.setItem('deskflow-vp:' + bid + ':root', JSON.stringify({
      x: 1800,
      y: -900,
      scale: 1.6,
      stageW: 390,
      stageH: 844,
      bounds: { minX: 0, maxX: 100, minY: 0, maxY: 100 },
    }));
  })()`);
  await cdp.send("Page.reload");
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  await sleep(240);
  const staleHealedCenter = await measureDesktopCenter();
  assert.ok(
    staleHealedCenter.dx <= 14 && staleHealedCenter.dy <= 14,
    `Stale sessionStorage viewport must be discarded and centered on reload (${JSON.stringify(staleHealedCenter)})`
  );
  assert.equal(staleHealedCenter.drifted, "0", `Healed boot must clear drifted state (${JSON.stringify(staleHealedCenter)})`);

  // Verify wheel semantics & smooth rAF physics:
  // 1. Plain wheel pans vertically (scale stays invariant)
  // 2. Shift+wheel pans horizontally (scale stays invariant)
  // 3. Ctrl+wheel glides zoom smoothly across multiple frames with controlled ~15-22% single-notch gain
  const wheelGlide = await cdp.eval(`(async () => {
    const stage = document.querySelector('.df-stage');
    const world = document.querySelector('.df-nodes-world');
    const edgeSvg = document.querySelector('.df-edges-svg');
    const pctEl = document.querySelector('[data-testid="topbar-zoom-pct"]');
    const readTf = () => {
      const tf = world?.style.transform || '';
      const tm = tf.match(/translate(?:3d)?\\(([-\\d.]+)px,\\s*([-\\d.]+)px/);
      const sm = tf.match(/scale\\(([\\d.]+)\\)/);
      return {
        x: tm ? parseFloat(tm[1]) : 0,
        y: tm ? parseFloat(tm[2]) : 0,
        scale: sm ? parseFloat(sm[1]) : 1,
        raw: tf,
      };
    };
    const r = stage.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    // 1) Plain mouse wheel -> vertical pan (no zoom!)
    const p0 = readTf();
    stage.dispatchEvent(new WheelEvent('wheel', {
      deltaY: -120, deltaMode: 0, clientX: cx, clientY: cy, bubbles: true, cancelable: true,
    }));
    await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
    const pMid = readTf();
    await new Promise(res => setTimeout(res, 280));
    const pEnd = readTf();

    // 2) Shift + mouse wheel -> horizontal pan (no zoom!)
    stage.dispatchEvent(new WheelEvent('wheel', {
      deltaY: 120, deltaMode: 0, shiftKey: true, clientX: cx, clientY: cy, bubbles: true, cancelable: true,
    }));
    await new Promise(res => setTimeout(res, 280));
    const pShift = readTf();

    // 3) Ctrl + mouse wheel -> smooth cursor-anchored zoom glide (~1.19x, NOT 2.6x!)
    const z0 = readTf();
    stage.dispatchEvent(new WheelEvent('wheel', {
      deltaY: -120, deltaMode: 0, ctrlKey: true, clientX: cx, clientY: cy, bubbles: true, cancelable: true,
    }));
    await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
    const zMid = readTf();
    await new Promise(res => setTimeout(res, 460));
    const zEnd = readTf();

    const dpr = window.devicePixelRatio || 1;
    const devX = (r.width / 2 + zEnd.x) * dpr;
    const devY = (r.height / 2 + zEnd.y) * dpr;
    return {
      panDeltaY: Number((pEnd.y - p0.y).toFixed(1)),
      panMidY: Number((pMid.y - p0.y).toFixed(1)),
      panScaleDrift: Number(Math.abs(pEnd.scale - p0.scale).toFixed(4)),
      shiftDeltaX: Number((pShift.x - pEnd.x).toFixed(1)),
      shiftScaleDrift: Number(Math.abs(pShift.scale - pEnd.scale).toFixed(4)),
      s0: z0.scale,
      sMid: zMid.scale,
      sEnd: zEnd.scale,
      ratio: Number((zEnd.scale / z0.scale).toFixed(3)),
      zoomPctText: pctEl?.textContent || '',
      settledEdgeTransform: edgeSvg?.style.transform || '',
      settledMovingClass: stage.classList.contains('is-viewport-moving'),
      settledWillChange: getComputedStyle(world).willChange,
      settledUses3d: zEnd.raw.includes('translate3d'),
      settledSubpixelErrX: Number(Math.abs(devX - Math.round(devX)).toFixed(4)),
      settledSubpixelErrY: Number(Math.abs(devY - Math.round(devY)).toFixed(4)),
    };
  })()`);
  assert.ok(
    wheelGlide.panDeltaY > 100 && wheelGlide.panScaleDrift < 0.001,
    `Plain wheel must pan vertically without zooming (${JSON.stringify(wheelGlide)})`
  );
  assert.ok(
    wheelGlide.panMidY > 10 && wheelGlide.panMidY < wheelGlide.panDeltaY - 5,
    `Discrete wheel pan must glide across multiple frames (${JSON.stringify(wheelGlide)})`
  );
  assert.ok(
    wheelGlide.shiftDeltaX < -100 && wheelGlide.shiftScaleDrift < 0.001,
    `Shift+wheel must pan horizontally without zooming (${JSON.stringify(wheelGlide)})`
  );
  assert.ok(
    wheelGlide.sMid > wheelGlide.s0 + 0.005 && wheelGlide.sEnd > wheelGlide.sMid + 0.01,
    `Ctrl+wheel zoom must glide smoothly across multiple frames (${JSON.stringify(wheelGlide)})`
  );
  assert.ok(
    wheelGlide.ratio >= 1.12 && wheelGlide.ratio <= 1.24,
    `Ctrl+wheel single-notch gain must stay controlled (~1.14x-1.22x), got ${wheelGlide.ratio} (${JSON.stringify(wheelGlide)})`
  );
  assert.equal(
    wheelGlide.zoomPctText,
    `${Math.round(wheelGlide.sEnd * 100)}%`,
    `TopBar zoom pct must match settled live scale (${JSON.stringify(wheelGlide)})`
  );
  assert.equal(
    wheelGlide.settledEdgeTransform,
    "",
    `Edge SVG transient GPU transform must reset cleanly after settle (${JSON.stringify(wheelGlide)})`
  );
  assert.equal(
    wheelGlide.settledMovingClass,
    false,
    `Stage must drop .is-viewport-moving after settle (${JSON.stringify(wheelGlide)})`
  );
  assert.equal(
    wheelGlide.settledWillChange,
    "auto",
    `World layer must release will-change:transform at rest so text re-rasterizes crisply (${JSON.stringify(wheelGlide)})`
  );
  assert.equal(
    wheelGlide.settledUses3d,
    false,
    `World layer must settle to 2D translate() scale() for crisp text (${JSON.stringify(wheelGlide)})`
  );
  assert.ok(
    wheelGlide.settledSubpixelErrX < 0.01 && wheelGlide.settledSubpixelErrY < 0.01,
    `Settled viewport must snap to physical device pixels (${JSON.stringify(wheelGlide)})`
  );
  shots.desktopZoomedSharp = await cdp.screenshot(path.join(screenshotsDir, "desktop-08-zoomed-sharp.png"));

  // Verify bottom-right ViewportHud alignment, off-screen lost highlight, and smooth one-click reset & center
  const hudLayout = await cdp.eval(`(() => {
    const hud = document.querySelector('[data-testid="canvas-viewport-hud"]');
    const dock = document.querySelector('.df-orb-tray');
    const resetBtn = document.querySelector('[data-testid="canvas-reset-view-btn"]');
    if (!hud || !dock || !resetBtn) return null;
    const hr = hud.getBoundingClientRect();
    const dr = dock.getBoundingClientRect();
    return {
      hudRect: { left: Math.round(hr.left), right: Math.round(hr.right), top: Math.round(hr.top), bottom: Math.round(hr.bottom) },
      dockRect: { left: Math.round(dr.left), right: Math.round(dr.right), top: Math.round(dr.top), bottom: Math.round(dr.bottom) },
      resetText: resetBtn.textContent?.trim() || '',
      resetAria: resetBtn.getAttribute('aria-label') || '',
      drifted: hud.getAttribute('data-drifted'),
      overlapDock: hr.left < dr.right && hr.right > dr.left && hr.top < dr.bottom && hr.bottom > dr.top,
    };
  })()`);
  assert.ok(hudLayout, "Bottom-right ViewportHud must render on desktop canvas");
  assert.equal(hudLayout.overlapDock, false, `ViewportHud must not overlap OpticalDock (${JSON.stringify(hudLayout)})`);
  assert.ok(Math.abs(hudLayout.hudRect.bottom - hudLayout.dockRect.bottom) <= 2, `ViewportHud must align on OpticalDock baseline (${JSON.stringify(hudLayout)})`);
  assert.ok(hudLayout.hudRect.right <= 1440 && hudLayout.hudRect.bottom <= 900, "ViewportHud must stay inside viewport");
  assert.equal(hudLayout.resetText, "", `Quiet ViewportHud reset must be icon-only, got "${hudLayout.resetText}"`);
  assert.ok(
    /^(Fit & center|复位居中)$/.test(hudLayout.resetAria),
    `Reset icon must expose aria-label Fit & center / 复位居中, got "${hudLayout.resetAria}"`
  );

  // Click one-click reset -> smoothly glides back to centered, crisp <=100% view
  await cdp.eval(`document.querySelector('[data-testid="canvas-reset-view-btn"]')?.click()`);
  await sleep(320);
  const resetCentered = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const hud = document.querySelector('[data-testid="canvas-viewport-hud"]');
    const world = document.querySelector('.df-nodes-world');
    const m = new DOMMatrix(getComputedStyle(world).transform);
    const sr = stage.getBoundingClientRect();
    const boxes = Array.from(document.querySelectorAll('[data-node-id], [data-testid="stage-frame"]')).map(el => el.getBoundingClientRect());
    const minL = Math.min(...boxes.map(b => b.left));
    const maxR = Math.max(...boxes.map(b => b.right));
    const minT = Math.min(...boxes.map(b => b.top));
    const maxB = Math.max(...boxes.map(b => b.bottom));
    const topBar = document.querySelector('.df-top-right')?.getBoundingClientRect();
    const dock = document.querySelector('.df-dock-wrap')?.getBoundingClientRect();
    const safeTop = (topBar ? topBar.bottom - sr.top : 50) + 24;
    const safeBottom = (dock ? sr.bottom - dock.top : 58) + 24;
    const expectedCx = sr.width / 2;
    const expectedCy = (safeTop + (sr.height - safeBottom)) / 2;
    return {
      scale: Number(m.a.toFixed(3)),
      moving: stage.classList.contains('is-viewport-moving'),
      drifted: hud?.getAttribute('data-drifted'),
      lost: hud?.getAttribute('data-lost'),
      resetHiddenWhenSettled: !document.querySelector('[data-testid="canvas-reset-view-btn"]'),
      dx: Math.round(Math.abs((minL + maxR) / 2 - expectedCx)),
      dy: Math.round(Math.abs((minT + maxB) / 2 - expectedCy)),
      allInside: minL >= 12 && maxR <= sr.width - 12 && minT >= 50 && maxB <= sr.height - 54,
    };
  })()`);
  assert.equal(resetCentered.moving, false, "Reset glide must settle and release .is-viewport-moving");
  assert.ok(resetCentered.scale <= 1.001, `Reset scale must cap at crisp 100%, got ${resetCentered.scale}`);
  assert.equal(resetCentered.drifted, "0", `ViewportHud should clear drifted state after reset (${JSON.stringify(resetCentered)})`);
  assert.equal(resetCentered.lost, "0", `ViewportHud should clear lost state after reset (${JSON.stringify(resetCentered)})`);
  assert.equal(resetCentered.resetHiddenWhenSettled, true, "Quiet ViewportHud must hide reset icon when settled and centered");
  assert.equal(resetCentered.allInside, true, `All cards/frames must fit cleanly inside safe viewport after reset (${JSON.stringify(resetCentered)})`);
  assert.ok(
    resetCentered.dx <= 14 && resetCentered.dy <= 14,
    `Rendered canvas content must center cleanly in safe area (dx=${resetCentered.dx}px, dy=${resetCentered.dy}px)`
  );

  // Pan completely off-screen -> ViewportHud must flag data-lost="1", then one-click reset glides straight back to center
  for (let i = 0; i < 3; i++) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 60, y: 200, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1320, y: 200, buttons: 1 });
    await sleep(30);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1320, y: 200, button: "left", clickCount: 1 });
    await sleep(50);
  }
  const lostState = await cdp.eval(`({
    lost: document.querySelector('[data-testid="canvas-viewport-hud"]')?.getAttribute('data-lost'),
    drifted: document.querySelector('[data-testid="canvas-viewport-hud"]')?.getAttribute('data-drifted'),
  })`);
  assert.equal(lostState.lost, "1", `ViewportHud must detect off-screen lost state (${JSON.stringify(lostState)})`);
  assert.equal(lostState.drifted, "1", `ViewportHud must detect drifted state when off-screen (${JSON.stringify(lostState)})`);
  await cdp.eval(`document.querySelector('[data-testid="canvas-reset-view-btn"]')?.click()`);
  await sleep(320);
  const recoveredLost = await cdp.eval(`document.querySelector('[data-testid="canvas-viewport-hud"]')?.getAttribute('data-lost')`);
  assert.equal(recoveredLost, "0", "One-click reset must recover from off-screen lost state");

  // Verify Scheme A desktop pointer pan & Shift+drag marquee (left-drag empty pan, right-drag over card pan, Shift+left-drag marquee, single-click deselect)
  const readWorldTx = `(() => {
    const w = document.querySelector('.df-nodes-world');
    const m = new DOMMatrix(getComputedStyle(w).transform);
    return { x: Math.round(m.e), y: Math.round(m.f), scale: Number(m.a.toFixed(4)) };
  })()`;
  const panStageCursor = await cdp.eval(`getComputedStyle(document.querySelector('.df-stage')).cursor`);
  assert.equal(panStageCursor, "default", `Desktop stage default cursor must be clean default arrow, got ${panStageCursor}`);

  const emptyStart = { x: 80, y: 180 };
  const panBeforeLeft = await cdp.eval(readWorldTx);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: emptyStart.x, y: emptyStart.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: emptyStart.x + 90, y: emptyStart.y - 25, buttons: 1 });
  await sleep(40);
  const duringLeftPan = await cdp.eval(`({
    panning: document.querySelector('.df-stage')?.classList.contains('panning') ?? false,
    panningCursor: getComputedStyle(document.querySelector('.df-stage')).cursor,
    marqueeVisible: Boolean(document.querySelector('.df-marquee'))
  })`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: emptyStart.x + 180, y: emptyStart.y - 50, buttons: 1 });
  await sleep(40);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: emptyStart.x + 180, y: emptyStart.y - 50, button: "left", clickCount: 1 });
  await sleep(80);
  const panAfterLeft = await cdp.eval(readWorldTx);
  assert.equal(duringLeftPan.panning, true, "Left-drag on empty canvas must enter .panning state");
  assert.ok(
    duringLeftPan.panningCursor.startsWith('url("data:image/svg+xml,') &&
      duringLeftPan.panningCursor.endsWith("12 12, default"),
    `Active canvas pan cursor must be custom optical-puck SVG cursor, got ${duringLeftPan.panningCursor}`
  );
  assert.equal(duringLeftPan.marqueeVisible, false, "Plain left-drag on empty canvas must NOT open marquee");
  assert.ok(
    Math.abs((panAfterLeft.x - panBeforeLeft.x) - 180) <= 6 && Math.abs((panAfterLeft.y - panBeforeLeft.y) - (-50)) <= 6,
    `Left-drag on empty canvas must pan 1:1 (~+180,-50), before=${JSON.stringify(panBeforeLeft)} after=${JSON.stringify(panAfterLeft)}`
  );

  await runDesktopDragAndBackdropChecks({ cdp, readWorldTx, screenshotsDir, shots });

  // Verify single-card Causal Spotlight framing (safe-area centering with open ExecutionPanel + live aperture tracking)
  await cdp.eval(`document.querySelector('[data-testid="topbar-exec-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="execution-panel"]');
  await sleep(220);

  // Pick a connected card via clicking it and clicking causal spotlight button on NodeActionBar
  const spotlightTargetId = await cdp.eval(`(() => {
    const candidates = ['m-arch', 'm-hot', 't-p3', 't-root'];
    for (const id of candidates) {
      if (document.querySelector('[data-testid="canvas-node"][data-node-id="' + id + '"]')) return id;
    }
    return document.querySelector('[data-testid="canvas-node"]')?.getAttribute('data-node-id') || null;
  })()`);
  assert.ok(spotlightTargetId, "Desktop spotlight verification requires at least one canvas card");
  await cdp.eval(`(() => {
    const el = document.querySelector('[data-testid="canvas-node"][data-node-id="${spotlightTargetId}"]');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1, bubbles: true }));
  })()`);
  await cdp.waitForSelector('[data-testid="node-act-spotlight"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="node-act-spotlight"]')?.click()`);
  await sleep(540);

  const desktopSpotlight = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const ambient = document.querySelector('[data-testid="canvas-ambient"]');
    const panel = document.querySelector('[data-testid="execution-panel"]');
    const pill = document.querySelector('.df-spotlight-pill');
    const hud = document.querySelector('[data-testid="canvas-viewport-hud"]');
    const anchor = document.querySelector('.df-node.is-spotlight-anchor');
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    const sr = stage.getBoundingClientRect();
    const pr = panel?.getBoundingClientRect();
    const pillR = pill?.getBoundingClientRect();
    const ar = anchor?.getBoundingClientRect();
    const br = bar?.getBoundingClientRect();
    const litBoxes = Array.from(document.querySelectorAll('[data-testid="canvas-node"]:not(.dimmed)')).map(el => el.getBoundingClientRect());
    const minL = litBoxes.length ? Math.min(...litBoxes.map(b => b.left)) : 0;
    const maxR = litBoxes.length ? Math.max(...litBoxes.map(b => b.right)) : 0;
    const minT = litBoxes.length ? Math.min(...litBoxes.map(b => b.top)) : 0;
    const spotX = parseFloat(ambient?.style.getPropertyValue('--spotlight-x') || 'NaN');
    const spotY = parseFloat(ambient?.style.getPropertyValue('--spotlight-y') || 'NaN');
    const anchorCx = ar ? ar.left - sr.left + ar.width / 2 : NaN;
    const anchorCy = ar ? ar.top - sr.top + ar.height / 2 : NaN;
    const barDx = ar && br ? Math.round(Math.abs((br.left + br.width / 2) - (ar.left + ar.width / 2))) : 999;
    const barGapY = ar && br ? Math.round(Math.min(Math.abs(ar.top - br.bottom), Math.abs(br.top - ar.bottom))) : 999;
    const safeLeft = Math.round(Math.min(56, Math.max(28, sr.width * 0.04)));
    const safeRightEdge = pr ? pr.left - 24 : sr.width - safeLeft;
    const expectedSafeCx = (safeLeft + safeRightEdge) / 2;
    return {
      ambientMode: stage.getAttribute('data-ambient-mode'),
      drifted: hud?.getAttribute('data-drifted'),
      hasPill: Boolean(pill),
      pillBottom: pillR ? Math.round(pillR.bottom) : 0,
      panelLeft: pr ? Math.round(pr.left) : 0,
      litCount: litBoxes.length,
      minL: Math.round(minL),
      maxR: Math.round(maxR),
      minT: Math.round(minT),
      chainCenterDx: Math.round(Math.abs((minL + maxR) / 2 - expectedSafeCx)),
      anchorCx: Math.round(anchorCx),
      anchorCy: Math.round(anchorCy),
      barDx,
      barGapY,
      spotX: Math.round(spotX),
      spotY: Math.round(spotY),
      apertureErrX: Math.round(Math.abs(spotX - anchorCx)),
      apertureErrY: Math.round(Math.abs(spotY - anchorCy)),
    };
  })()`);
  assert.equal(desktopSpotlight.ambientMode, "spotlight", `Stage must enter spotlight ambient mode (${JSON.stringify(desktopSpotlight)})`);
  assert.equal(desktopSpotlight.hasPill, true, "Spotlight pill must render");
  assert.equal(desktopSpotlight.drifted, "0", `ViewportHud must report settled non-drifted state right after entering spotlight (${JSON.stringify(desktopSpotlight)})`);
  assert.ok(
    desktopSpotlight.barDx <= 4 && desktopSpotlight.barGapY <= 18,
    `NodeActionBar must stay anchored directly to spotlight card after glide, not dangling at stale pre-glide coords (${JSON.stringify(desktopSpotlight)})`
  );
  assert.ok(
    desktopSpotlight.maxR <= desktopSpotlight.panelLeft - 12,
    `Spotlight chain must stay unobstructed left of open ExecutionPanel (${JSON.stringify(desktopSpotlight)})`
  );
  assert.ok(
    desktopSpotlight.minT >= desktopSpotlight.pillBottom + 8,
    `Spotlight chain must clear top spotlight pill (${JSON.stringify(desktopSpotlight)})`
  );
  assert.ok(
    desktopSpotlight.chainCenterDx <= 20,
    `Fitting spotlight chain must center cleanly inside unobstructed safe zone (${JSON.stringify(desktopSpotlight)})`
  );
  assert.ok(
    desktopSpotlight.apertureErrX <= 4 && desktopSpotlight.apertureErrY <= 4,
    `Spotlight ambient aperture must lock onto focal anchor card center (${JSON.stringify(desktopSpotlight)})`
  );
  shots.desktopSpotlightPanel = await cdp.screenshot(path.join(screenshotsDir, "desktop-09-spotlight-panel.png"));

  // Manual pan while in spotlight -> aperture must track anchor card 1:1
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 90, y: 220, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 230, y: 150, buttons: 1 });
  await sleep(40);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 230, y: 150, button: "left", clickCount: 1 });
  await sleep(100);
  const spotlightAfterPan = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const ambient = document.querySelector('[data-testid="canvas-ambient"]');
    const anchor = document.querySelector('.df-node.is-spotlight-anchor');
    const sr = stage.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    const spotX = parseFloat(ambient.style.getPropertyValue('--spotlight-x'));
    const spotY = parseFloat(ambient.style.getPropertyValue('--spotlight-y'));
    const anchorCx = ar.left - sr.left + ar.width / 2;
    const anchorCy = ar.top - sr.top + ar.height / 2;
    return {
      spotX: Math.round(spotX),
      spotY: Math.round(spotY),
      errX: Math.round(Math.abs(spotX - anchorCx)),
      errY: Math.round(Math.abs(spotY - anchorCy)),
    };
  })()`);
  assert.ok(
    Math.abs((spotlightAfterPan.spotX - desktopSpotlight.spotX) - 140) <= 8 &&
      Math.abs((spotlightAfterPan.spotY - desktopSpotlight.spotY) - (-70)) <= 8,
    `Spotlight aperture must shift 1:1 with manual pan (${JSON.stringify({ before: desktopSpotlight, after: spotlightAfterPan })})`
  );
  assert.ok(
    spotlightAfterPan.errX <= 4 && spotlightAfterPan.errY <= 4,
    `Spotlight aperture must stay locked onto anchor after manual pan (${JSON.stringify(spotlightAfterPan)})`
  );

  // Exit spotlight & close ExecutionPanel cleanly
  await cdp.eval(`document.querySelector('.df-spotlight-pill-exit')?.click()`);
  await sleep(520);
  const afterSpotlightExit = await cdp.eval(`(() => {
    const sel = document.querySelector('[data-testid="canvas-node"][data-selected="true"]');
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    const sr = sel?.getBoundingClientRect();
    const br = bar?.getBoundingClientRect();
    return {
      ambientMode: document.querySelector('.df-stage')?.getAttribute('data-ambient-mode'),
      spotVar: document.querySelector('[data-testid="canvas-ambient"]')?.style.getPropertyValue('--spotlight-x') || '',
      exitBarDx: sr && br ? Math.round(Math.abs((br.left + br.width / 2) - (sr.left + sr.width / 2))) : 0,
    };
  })()`);
  assert.equal(afterSpotlightExit.ambientMode, "none", "Exiting spotlight must restore ambientMode=none");
  assert.equal(afterSpotlightExit.spotVar, "", "Exiting spotlight must clear inline --spotlight-x");
  assert.ok(afterSpotlightExit.exitBarDx <= 4, `NodeActionBar must stay aligned after exiting spotlight glide (${JSON.stringify(afterSpotlightExit)})`);
  await cdp.eval(`document.querySelector('[data-testid="execution-panel-close"]')?.click()`);
  await sleep(160);

  return { wheelGlide, desktopSpotlight };
}
