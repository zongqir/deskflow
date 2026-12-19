import assert from "node:assert/strict";
import path from "node:path";
import { openBoardInDrawer, sleep } from "./harness.mjs";

export async function runDesktopStressSuite({ cdp, screenshotsDir, shots, stressBoard }) {
  // 120-Node Desktop Canvas render, Semantic Zoom LOD (0px box shift) & multi-notch Ctrl+wheel stress check
  await openBoardInDrawer(cdp, stressBoard.name);
  await sleep(500);
  const macroBeforeZoom = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const card = document.querySelector('[data-testid="canvas-node"]');
    const body = card?.querySelector('.df-node-body');
    const macro = card?.querySelector('.df-node-macro');
    const frame = document.querySelector('[data-testid="stage-frame"]');
    const frameTitle = frame?.querySelector('.df-frame-title');
    const fr = frame?.getBoundingClientRect();
    const tr = frameTitle?.getBoundingClientRect();
    return {
      lod: stage?.getAttribute('data-zoom-lod') || '',
      macroFrameScale: parseFloat(stage?.style.getPropertyValue('--macro-frame-scale') || '0'),
      frameTitleScreenH: tr ? Number(tr.height.toFixed(1)) : 0,
      frameTitleWithinFrame: Boolean(fr && tr && tr.right <= fr.right + 2),
      bodyOpacity: body ? parseFloat(getComputedStyle(body).opacity) : -1,
      macroOpacity: macro ? parseFloat(getComputedStyle(macro).opacity) : -1,
      cardW: card ? card.offsetWidth : 0,
      cardH: card ? card.offsetHeight : 0,
    };
  })()`);
  assert.equal(macroBeforeZoom.lod, "macro", `120-node overview (0.35x) must enter macro LOD: ${JSON.stringify(macroBeforeZoom)}`);
  assert.ok(
    macroBeforeZoom.macroFrameScale >= 2.5,
    `Macro LOD at 0.35x must inverse-scale StageFrame headers for readability: ${JSON.stringify(macroBeforeZoom)}`
  );
  assert.ok(
    macroBeforeZoom.frameTitleScreenH >= 11,
    `Inverse-scaled StageFrame header must stay readable (>=11px) at 0.35x: ${JSON.stringify(macroBeforeZoom)}`
  );
  assert.equal(
    macroBeforeZoom.frameTitleWithinFrame,
    true,
    `Inverse-scaled StageFrame header must not overflow its frame boundary: ${JSON.stringify(macroBeforeZoom)}`
  );
  assert.equal(macroBeforeZoom.bodyOpacity, 0, "Macro LOD must fade micro prose body to opacity 0");
  assert.equal(macroBeforeZoom.macroOpacity, 1, "Macro LOD must display crisp macro title overlay");
  shots.desktopMacroLod = await cdp.screenshot(path.join(screenshotsDir, "desktop-08b-macro-lod.png"));

  const stressDesktop = await cdp.eval(`(async () => {
    const nodes = document.querySelectorAll('[data-testid="canvas-node"]').length;
    const edges = document.querySelectorAll('.df-edge-vis').length;
    const stage = document.querySelector('.df-stage');
    const world = document.querySelector('.df-nodes-world');
    const readScale = () => {
      const m = (world?.style.transform || '').match(/scale\\(([\\d.]+)\\)/);
      return m ? parseFloat(m[1]) : 1;
    };
    const s0 = readScale();
    const r = stage.getBoundingClientRect();
    const t0 = performance.now();
    for (let i = 0; i < 3; i++) {
      stage.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120, deltaMode: 0, ctrlKey: true,
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
        bubbles: true, cancelable: true,
      }));
      await new Promise(res => setTimeout(res, 36));
    }
    const dispatchCostMs = Math.round(performance.now() - t0);
    await new Promise(res => setTimeout(res, 480));
    const settleDeadline = performance.now() + 1200;
    while (performance.now() < settleDeadline && (document.querySelector('.df-edges-svg')?.style.transform || '') !== '') {
      await new Promise(res => setTimeout(res, 50));
    }
    const sEnd = readScale();
    const edgeTransform = document.querySelector('.df-edges-svg')?.style.transform || '';
    const lodAfterMidZoom = stage?.getAttribute('data-zoom-lod') || '';
    return { nodes, edges, s0, sEnd, ratio: Number((sEnd / s0).toFixed(3)), dispatchCostMs, edgeTransform, lodAfterMidZoom };
  })()`);
  assert.equal(stressDesktop.nodes, 120, "Desktop canvas must render all 120 stress nodes");
  assert.equal(stressDesktop.edges, 116, "Desktop canvas must render all 116 stress edges");
  assert.ok(
    stressDesktop.ratio >= 1.45 && stressDesktop.ratio <= 1.85,
    `120-node 3-notch Ctrl+wheel zoom ratio out of range: ${JSON.stringify(stressDesktop)}`
  );
  assert.equal(
    stressDesktop.edgeTransform,
    "",
    `120-node settled edge transform must reset cleanly: ${JSON.stringify(stressDesktop)}`
  );
  assert.equal(
    stressDesktop.lodAfterMidZoom,
    "macro",
    `Hysteresis band (0.59 < 0.62) must hold macro LOD without flicker: ${JSON.stringify(stressDesktop)}`
  );

  // Jump to 100% zoom -> returns cleanly to detail LOD with 0px card box geometry change
  await cdp.eval(`document.querySelector('[data-testid="canvas-zoom-pct-btn"]')?.click()`);
  await sleep(450);
  const detailAt100 = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const card = document.querySelector('[data-testid="canvas-node"]');
    const body = card?.querySelector('.df-node-body');
    const macro = card?.querySelector('.df-node-macro');
    return {
      lod: stage?.getAttribute('data-zoom-lod') || '',
      macroFrameScaleProp: stage?.style.getPropertyValue('--macro-frame-scale') || '',
      bodyOpacity: body ? parseFloat(getComputedStyle(body).opacity) : -1,
      macroOpacity: macro ? parseFloat(getComputedStyle(macro).opacity) : -1,
      cardW: card ? card.offsetWidth : 0,
      cardH: card ? card.offsetHeight : 0,
    };
  })()`);
  assert.equal(detailAt100.lod, "detail", `100% zoom must exit macro LOD to detail: ${JSON.stringify(detailAt100)}`);
  assert.equal(detailAt100.macroFrameScaleProp, "", "Detail LOD must clear --macro-frame-scale property");
  assert.equal(detailAt100.bodyOpacity, 1, "Detail LOD must restore prose body opacity 1");
  assert.equal(detailAt100.macroOpacity, 0, "Detail LOD must hide macro title overlay");
  assert.equal(detailAt100.cardW, macroBeforeZoom.cardW, "Semantic Zoom LOD must cause 0px card width mutation");
  assert.equal(detailAt100.cardH, macroBeforeZoom.cardH, "Semantic Zoom LOD must cause 0px card height mutation");

  const panPerf = await cdp.eval(`(async () => {
    let longTasks = 0;
    let maxTaskMs = 0;
    let observer = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.duration >= 50) {
            longTasks += 1;
            if (e.duration > maxTaskMs) maxTaskMs = e.duration;
          }
        }
      });
      observer.observe({ type: 'longtask', buffered: false });
    } catch {
      // ignore if unsupported
    }
    const stage = document.querySelector('.df-stage');
    const r = stage.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const frameDeltas = [];
    let lastTs = performance.now();
    let active = true;
    const tick = (ts) => {
      if (!active) return;
      frameDeltas.push(ts - lastTs);
      lastTs = ts;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    for (let i = 0; i < 6; i++) {
      stage.dispatchEvent(new WheelEvent('wheel', {
        deltaX: i % 2 === 0 ? 180 : -180,
        deltaY: 90,
        deltaMode: 0,
        clientX: cx,
        clientY: cy,
        bubbles: true,
        cancelable: true,
      }));
      await new Promise((res) => setTimeout(res, 45));
    }
    await new Promise((res) => setTimeout(res, 220));
    active = false;
    observer?.disconnect();
    const valid = frameDeltas.slice(1);
    const avgMs = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
    return {
      longTasks,
      maxTaskMs: Math.round(maxTaskMs),
      panFrames: valid.length,
      panAvgFrameMs: Number(avgMs.toFixed(1)),
    };
  })()`);
  assert.ok(panPerf.maxTaskMs < 250, `120-node desktop pan hit excessive long task: ${JSON.stringify(panPerf)}`);

  return { ...stressDesktop, ...panPerf };
}

export async function verifyBilateralStageFrameClearance({
  cdp,
  screenshotsDir,
  shots,
  readBilateralSnapshot,
  assertBilateralBounds,
}) {
  const wrapTargets = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]'));
    const pick = (text) => {
      const el = cards.find((n) => (n.textContent || '').includes(text));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { id: el.getAttribute('data-node-id'), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
    };
    return { a: pick('左侧支线一'), b: pick('继续向左深挖') };
  })()`);
  assert.ok(wrapTargets.a && wrapTargets.b, `Expected bilateral left cards for StageFrame clearance check: ${JSON.stringify(wrapTargets)}`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: wrapTargets.a.cx, y: wrapTargets.a.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: wrapTargets.a.cx, y: wrapTargets.a.cy, button: "left", clickCount: 1 });
  await sleep(80);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: wrapTargets.b.cx, y: wrapTargets.b.cy, button: "left", clickCount: 1, modifiers: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: wrapTargets.b.cx, y: wrapTargets.b.cy, button: "left", clickCount: 1, modifiers: 2 });
  await sleep(120);
  await cdp.waitForSelector('[data-testid="multi-act-frame"]', 2500);
  await cdp.eval(`document.querySelector('[data-testid="multi-act-frame"]')?.click()`);
  await cdp.waitForSelector('[data-testid="stage-frame-title-input"]', 2500);
  const newFrameMeta = await cdp.eval(`(() => {
    const input = document.querySelector('[data-testid="stage-frame-title-input"]');
    const frame = input?.closest('[data-testid="stage-frame"]');
    return {
      focused: document.activeElement === input,
      value: input?.value || '',
      isAutoTinted: Boolean(frame && !frame.classList.contains('tint-none')),
    };
  })()`);
  assert.equal(newFrameMeta.focused, true, `Newly created StageFrame must auto-focus title input (${JSON.stringify(newFrameMeta)})`);
  assert.equal(newFrameMeta.isAutoTinted, true, `Newly created StageFrame must default to low-saturation tint rotation, not gray (${JSON.stringify(newFrameMeta)})`);
  assert.ok(!newFrameMeta.value.startsWith("阶段"), `Fallback title must be neutral rather than rigid '阶段', got ${newFrameMeta.value}`);
  // Confirm default fallback title with Enter (must exit edit cleanly without adding extra undo step)
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  const inspectStageClearance = () =>
    cdp.eval(`(() => {
      const frames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]')).map((el) => ({
        id: el.getAttribute('data-frame-id'),
        r: el.getBoundingClientRect(),
      }));
      const cards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map((el) => ({
        id: el.getAttribute('data-node-id'),
        text: (el.textContent || '').trim(),
        r: el.getBoundingClientRect(),
      }));
      const memberIds = new Set(['${wrapTargets.a.id}', '${wrapTargets.b.id}']);
      const newFrame = frames.find((f) => f.id !== 'f-1' && f.id !== 'f-2');
      if (!newFrame) return { ok: false, reason: 'missing newly wrapped frame' };
      const violations = [];
      let minVertGapAbove = Infinity;
      for (const c of cards) {
        if (memberIds.has(c.id)) continue;
        const cr = c.r;
        const fr = newFrame.r;
        const horizOverlap = cr.left < fr.right + 10 && cr.right + 10 > fr.left;
        const vertOverlap = cr.top < fr.bottom + 10 && cr.bottom + 10 > fr.top;
        if (horizOverlap && vertOverlap) {
          violations.push({ card: c.text, cardBottom: Math.round(cr.bottom), frameTop: Math.round(fr.top) });
        }
        if (cr.left < fr.right && cr.right > fr.left && cr.bottom <= fr.top + 4) {
          minVertGapAbove = Math.min(minVertGapAbove, Math.round(fr.top - cr.bottom));
        }
      }
      const f1 = frames.find((f) => f.id === 'f-1');
      const f2 = frames.find((f) => f.id === 'f-2');
      const inside = (cardId, fr) => {
        const c = cards.find((x) => x.id === cardId);
        if (!c || !fr) return false;
        const cx = (c.r.left + c.r.right) / 2;
        const cy = (c.r.top + c.r.bottom) / 2;
        return cx >= fr.r.left && cx <= fr.r.right && cy >= fr.r.top && cy <= fr.r.bottom;
      };
      const existingFramesIntact =
        inside('m-biz', f1) && inside('m-arch', f1) && inside('m-data', f1) &&
        inside('m-cr', f2) && inside('m-low', f2);
      return { ok: true, frameCount: frames.length, violations, minVertGapAbove, existingFramesIntact };
    })()`);

  const wrapClearance = await inspectStageClearance();
  assert.equal(wrapClearance.ok, true, `Wrap clearance probe failed: ${JSON.stringify(wrapClearance)}`);
  assert.deepEqual(wrapClearance.violations, [], `Wrapped StageFrame must not overlap or kiss external cards: ${JSON.stringify(wrapClearance)}`);
  assert.equal(wrapClearance.existingFramesIntact, true, `Wrapping new StageFrame must preserve existing f-1/f-2 members: ${JSON.stringify(wrapClearance)}`);

  await cdp.eval(`document.querySelector('[data-testid="topbar-layout-btn"]')?.click()`);
  await sleep(360);
  const layoutClearance = await inspectStageClearance();
  assert.equal(layoutClearance.ok, true, `Post-layout clearance probe failed: ${JSON.stringify(layoutClearance)}`);
  assert.deepEqual(layoutClearance.violations, [], `Auto-layout must keep full StageFrame breathing room above/around external cards: ${JSON.stringify(layoutClearance)}`);
  assert.equal(layoutClearance.existingFramesIntact, true, `Auto-layout after wrapping must keep existing f-1/f-2 members enclosed: ${JSON.stringify(layoutClearance)}`);
  const postFrameBilateral = await readBilateralSnapshot();
  assertBilateralBounds(postFrameBilateral, "bilateral with StageFrame", 7);
  if (screenshotsDir && shots) {
    shots.desktopBilateralStageFrame = await cdp.screenshot(path.join(screenshotsDir, "desktop-07b-bilateral-frame-clearance.png"));
  }
  for (let u = 0; u < 2; u++) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await sleep(140);
  }
}
