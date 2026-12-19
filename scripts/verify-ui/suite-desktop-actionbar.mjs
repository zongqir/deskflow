import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";

export async function runDesktopActionBarSuite({ cdp, screenshotsDir, shots }) {
  // Verify polished single-card screen-space NodeActionBar:
  // 0 hidden bars when unselected, unified 28x28 glass bar on select, Trash2 delete,
  // no orphan .df-due-add, direct 3-shape popover, fast tooltip, port clearance, zoom invariance & top-edge flip
  const unselectedBarCheck = await cdp.eval(`({
    bars: document.querySelectorAll('[data-testid="node-action-bar"]').length,
    orphans: document.querySelectorAll('.df-due-add').length,
    legacyTopActs: document.querySelectorAll('.df-top-acts').length,
  })`);
  assert.equal(unselectedBarCheck.bars, 0, "Unselected desktop board must mount 0 NodeActionBar instances");
  assert.equal(unselectedBarCheck.orphans, 0, "Bottom orphan .df-due-add must be completely removed");
  assert.equal(unselectedBarCheck.legacyTopActs, 0, "Legacy world-space .df-top-acts must be completely removed");

  const mHotClick = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="m-hot"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(mHotClick, "m-hot card rect must exist for NodeActionBar audit");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: mHotClick.x, y: mHotClick.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mHotClick.x, y: mHotClick.y, button: "left", clickCount: 1 });
  await sleep(180);

  const barAudit = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    const node = document.querySelector('[data-node-id="m-hot"]');
    if (!bar || !node) return null;
    const br = bar.getBoundingClientRect();
    const nr = node.getBoundingClientRect();
    const btns = Array.from(bar.querySelectorAll('.df-nab-btn'));
    const subBtn = bar.querySelector('[data-testid="node-act-subcanvas"]')?.getBoundingClientRect();
    const moreBtn = bar.querySelector('[data-testid="node-act-more"]')?.getBoundingClientRect();
    const delBtn = bar.querySelector('[data-testid="node-act-delete"]');
    const spotlightBtn = bar.querySelector('[data-testid="node-act-spotlight"]');
    const aiBtn = bar.querySelector('[data-testid="node-ai-expand"]');
    const topbarAi = document.querySelector('[data-testid="topbar-ai-compose"]');
    const pL = node.querySelector('[data-testid="node-port-left"]')?.getBoundingClientRect();
    const pR = node.querySelector('[data-testid="node-port-right"]')?.getBoundingClientRect();
    return {
      targetId: bar.getAttribute('data-target-node-id'),
      placement: bar.getAttribute('data-placement'),
      barH: Math.round(br.height),
      btnCount: btns.length,
      anyNativeTitle: btns.some((b) => b.hasAttribute('title')),
      allAriaLabeled: btns.every((b) => Boolean(b.getAttribute('aria-label'))),
      subBtnH: subBtn ? Math.round(subBtn.height) : 0,
      moreBtnW: moreBtn ? Math.round(moreBtn.width) : 0,
      moreBtnH: moreBtn ? Math.round(moreBtn.height) : 0,
      hasMoreInBar: Boolean(moreBtn),
      hasDeleteInBar: Boolean(delBtn),
      hasSpotlightOnIsolated: Boolean(spotlightBtn),
      hasAiInBar: Boolean(aiBtn),
      topbarAiIntentWithChildren: topbarAi?.getAttribute('data-ai-intent') || null,
      orphans: document.querySelectorAll('.df-due-add').length,
      gapAboveCard: Math.round(nr.top - br.bottom),
      leftPortClear: pL ? Math.round(nr.left - pL.right) : -99,
      rightPortClear: pR ? Math.round(pR.left - nr.right) : -99,
    };
  })()`);
  assert.ok(barAudit, "Selecting m-hot must mount single screen-space NodeActionBar");
  assert.equal(barAudit.targetId, "m-hot");
  assert.equal(barAudit.placement, "top");
  assert.equal(barAudit.btnCount, 2, `Isolated node bar must have exactly 2 icons (subcanvas, more), got ${barAudit.btnCount}`);
  assert.equal(barAudit.anyNativeTitle, false, "Action buttons must use custom tooltip instead of native title");
  assert.equal(barAudit.allAriaLabeled, true, "Every icon-only button must expose aria-label");
  assert.equal(barAudit.subBtnH, 28, `Action button height must be crisp 28px, got ${barAudit.subBtnH}`);
  assert.equal(barAudit.moreBtnW, 28, `More button must be 28x28 circle, got ${barAudit.moreBtnW}x${barAudit.moreBtnH}`);
  assert.equal(barAudit.moreBtnH, 28);
  assert.equal(barAudit.hasMoreInBar, true, "Overflow more button must exist in NodeActionBar");
  assert.equal(barAudit.hasDeleteInBar, false, "Delete must be tucked inside overflow menu, not first-layer bar");
  assert.equal(barAudit.hasSpotlightOnIsolated, false, "Isolated card with 0 edges must NOT show causal spotlight button");
  assert.equal(barAudit.hasAiInBar, false, "Card action bar must NOT contain AI button (moved to TopBar)");
  assert.equal(barAudit.topbarAiIntentWithChildren, "board", "Card with existing subcanvas must keep TopBar AI in board mode");
  assert.equal(barAudit.orphans, 0);
  assert.ok(barAudit.leftPortClear >= 4 && barAudit.rightPortClear >= 4, `Desktop link ports must clear 4px selection outline (left=${barAudit.leftPortClear}, right=${barAudit.rightPortClear})`);

  // Hover subcanvas button to verify fast custom tooltip + <kbd>
  const subCenter = await cdp.eval(`(() => {
    const r = document.querySelector('[data-testid="node-act-subcanvas"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: subCenter.x, y: subCenter.y });
  await sleep(280);
  const tipCheck = await cdp.eval(`(() => {
    const t = document.querySelector('[data-testid="node-action-tooltip"]');
    return t ? { text: t.textContent, hasKbd: Boolean(t.querySelector('kbd')) } : null;
  })()`);
  assert.ok(tipCheck?.hasKbd, `Hovering subcanvas button must show custom tooltip with kbd badge (${JSON.stringify(tipCheck)})`);
  shots.desktopActionBarDay = await cdp.screenshot(path.join(screenshotsDir, "desktop-06c-action-bar-day.png"));

  // Open unified overflow popover (deadline + 3-shape picker + delete), verify top clearance & delete item
  const moreCenter = await cdp.eval(`(() => {
    const r = document.querySelector('[data-testid="node-act-more"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: moreCenter.x, y: moreCenter.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: moreCenter.x, y: moreCenter.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: moreCenter.x, y: moreCenter.y, button: "left", clickCount: 1 });
  await cdp.waitForSelector('[data-testid="node-more-popover"]', 3000);
  await sleep(120);
  const morePopBounds = await cdp.eval(`(() => {
    const pop = document.querySelector('[data-testid="node-more-popover"]');
    const r = pop?.getBoundingClientRect();
    const delItem = pop?.querySelector('[data-testid="node-act-delete"]');
    const frameItem = pop?.querySelector('[data-testid="node-act-frame"]');
    return r ? {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
      hasDeleteItem: Boolean(delItem && delItem.querySelector('kbd')),
      hasFrameItem: Boolean(frameItem && frameItem.querySelector('kbd')),
    } : null;
  })()`);
  assert.ok(
    morePopBounds && morePopBounds.top >= 56 && morePopBounds.bottom <= 840 && morePopBounds.hasDeleteItem && morePopBounds.hasFrameItem,
    `Node overflow popover must clear TopBar/Dock and contain frame(G) & delete(Del) rows: ${JSON.stringify(morePopBounds)}`
  );
  shots.desktopShapePopover = await cdp.screenshot(path.join(screenshotsDir, "desktop-06d-shape-popover.png"));
  await cdp.eval(`document.querySelector('[data-testid="shape-opt-pill"]')?.click()`);
  await sleep(100);
  const switchedToPill = await cdp.eval(`document.querySelector('[data-node-id="m-hot"]')?.classList.contains('shape-pill')`);
  assert.equal(switchedToPill, true, "Clicking shape-opt-pill in overflow popover must switch card to pill");
  await cdp.eval(`document.querySelector('[data-testid="node-act-more"]')?.click()`);
  await cdp.waitForSelector('[data-testid="node-more-popover"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="shape-opt-rect"]')?.click()`);
  await sleep(100);

  // Drill into deadline subview IN-PLACE inside the same overflow popover (zero second popup!)
  await cdp.eval(`document.querySelector('[data-testid="node-act-more"]')?.click()`);
  await cdp.waitForSelector('[data-testid="node-act-deadline"]', 3000);
  const popLeftBefore = await cdp.eval(`Math.round(document.querySelector('[data-testid="node-more-popover"]')?.getBoundingClientRect().left ?? -1)`);
  await cdp.eval(`document.querySelector('[data-testid="node-act-deadline"]')?.click()`);
  await cdp.waitForSelector('[data-testid="deadline-popover"]', 3000);
  await cdp.waitForSelector('[data-testid="deadline-day-cell"]', 3000);
  await sleep(60);
  const inPlaceDueCheck = await cdp.eval(`(() => {
    const morePop = document.querySelector('[data-testid="node-more-popover"]');
    const due = document.querySelector('[data-testid="deadline-popover"]');
    const card = document.querySelector('[data-node-id="m-hot"]');
    const r = morePop?.getBoundingClientRect();
    const cr = card?.getBoundingClientRect();
    const overlapsCard = Boolean(
      r && cr && r.left < cr.right && r.right > cr.left && r.top < cr.bottom && r.bottom > cr.top
    );
    const nativeDateInputs = due ? due.querySelectorAll('input[type="date"]').length : -1;
    const dayCellCount = due ? due.querySelectorAll('[data-testid="deadline-day-cell"]').length : 0;
    const hBefore = r ? Math.round(r.height) : 0;
    // Wheel inside popover must NOT dismiss it
    due?.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true }));
    const stillOpenAfterWheel = Boolean(document.querySelector('[data-testid="deadline-popover"]'));
    // Switch month forward & back -> height must stay identical (CLS = 0)
    document.querySelector('[data-testid="deadline-next-month"]')?.click();
    return {
      sameCard: Boolean(morePop && due && morePop.contains(due)),
      standaloneCount: document.querySelectorAll('.df-deadline-pop').length,
      view: morePop?.getAttribute('data-more-view') || '',
      leftAfter: r ? Math.round(r.left) : -999,
      inBounds: Boolean(r && r.left >= 0 && r.top >= 56 && r.right <= window.innerWidth && r.bottom <= window.innerHeight),
      overlapsCard,
      nativeDateInputs,
      dayCellCount,
      hBefore,
      stillOpenAfterWheel,
    };
  })()`);
  await sleep(60);
  const calMonthSwitch = await cdp.eval(`(() => {
    const r = document.querySelector('[data-testid="node-more-popover"]')?.getBoundingClientRect();
    const nextLabel = document.querySelector('[data-testid="deadline-month-label"]')?.textContent?.trim() || '';
    document.querySelector('[data-testid="deadline-prev-month"]')?.click();
    return { hAfter: r ? Math.round(r.height) : 0, nextLabel };
  })()`);
  await sleep(60);
  assert.equal(inPlaceDueCheck.sameCard, true, `Deadline picker must drill down IN-PLACE inside node-more-popover: ${JSON.stringify(inPlaceDueCheck)}`);
  assert.equal(inPlaceDueCheck.standaloneCount, 0, "Drilling into deadline from ··· must NOT spawn a second standalone popover");
  assert.equal(inPlaceDueCheck.view, "deadline");
  assert.ok(Math.abs(inPlaceDueCheck.leftAfter - popLeftBefore) <= 2, `In-place subview must not jump horizontally (${popLeftBefore} vs ${inPlaceDueCheck.leftAfter})`);
  assert.equal(inPlaceDueCheck.inBounds, true, `In-place deadline subview must stay in bounds: ${JSON.stringify(inPlaceDueCheck)}`);
  assert.equal(inPlaceDueCheck.overlapsCard, false, `Side-anchored deadline popover must NOT cover selected card m-hot: ${JSON.stringify(inPlaceDueCheck)}`);
  assert.equal(inPlaceDueCheck.nativeDateInputs, 0, "Deadline picker must NOT use crude native <input type=date>");
  assert.equal(inPlaceDueCheck.dayCellCount, 42, `Inline mini-calendar must render 42 cells, got ${inPlaceDueCheck.dayCellCount}`);
  assert.equal(inPlaceDueCheck.stillOpenAfterWheel, true, "Scrolling wheel inside deadline popover must NOT dismiss it");
  assert.equal(calMonthSwitch.hAfter, inPlaceDueCheck.hBefore, `Month switch must cause 0px height jump (${inPlaceDueCheck.hBefore} vs ${calMonthSwitch.hAfter})`);
  shots.desktopMoreDeadline = await cdp.screenshot(path.join(screenshotsDir, "desktop-06e-more-deadline.png"));
  // Verify back button returns cleanly to main view inside same card
  await cdp.eval(`document.querySelector('[data-testid="deadline-back-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="shape-opt-rect"]', 3000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(100);

  // Verify connected card (m-arch has incoming edges) reveals causal spotlight button (4 icons total)
  const connectedCheck = await cdp.eval(`(async () => {
    const r = document.querySelector('[data-node-id="m-arch"]')?.getBoundingClientRect();
    if (!r) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(connectedCheck, "m-arch rect must exist");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: connectedCheck.x, y: connectedCheck.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: connectedCheck.x, y: connectedCheck.y, button: "left", clickCount: 1 });
  await sleep(160);
  const connectedBarCheck = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    return {
      targetId: bar?.getAttribute('data-target-node-id'),
      btnCount: bar?.querySelectorAll('.df-nab-btn').length ?? 0,
      hasSpotlight: Boolean(bar?.querySelector('[data-testid="node-act-spotlight"]')),
    };
  })()`);
  assert.equal(connectedBarCheck.targetId, "m-arch");
  assert.equal(connectedBarCheck.btnCount, 3, `Connected card bar must have 3 icons, got ${JSON.stringify(connectedBarCheck)}`);
  assert.equal(connectedBarCheck.hasSpotlight, true, "Connected card must show causal spotlight icon");
  // Re-select m-hot for the scale-invariance and top-edge auto-flip check below
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: mHotClick.x, y: mHotClick.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mHotClick.x, y: mHotClick.y, button: "left", clickCount: 1 });
  await sleep(140);

  // Verify scale-invariance (zoom in via Ctrl+wheel -> bar button stays exact 28px) and top-edge auto-flip
  const scaleAndFlip = await cdp.eval(`(async () => {
    const stage = document.querySelector('.df-stage');
    const node = document.querySelector('[data-node-id="m-hot"]');
    const nr0 = node.getBoundingClientRect();
    for (let i = 0; i < 3; i++) {
      stage.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120, deltaMode: 0, ctrlKey: true,
        clientX: nr0.left + nr0.width / 2, clientY: nr0.top + nr0.height / 2,
        bubbles: true, cancelable: true,
      }));
    }
    await new Promise((r) => setTimeout(r, 420));
    const zoomedBtnH = Math.round(document.querySelector('[data-testid="node-act-more"]')?.getBoundingClientRect().height || 0);
    // Pan card upward until its top is near TopBar so bar must flip below
    for (let i = 0; i < 12; i++) {
      const curTop = node.getBoundingClientRect().top;
      if (curTop < 85) break;
      stage.dispatchEvent(new WheelEvent('wheel', {
        deltaY: 90, deltaMode: 0, bubbles: true, cancelable: true,
      }));
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, 260));
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    const br = bar?.getBoundingClientRect();
    const nr1 = node.getBoundingClientRect();
    return {
      zoomedBtnH,
      nodeTop: Math.round(nr1.top),
      placement: bar?.getAttribute('data-placement'),
      barTop: br ? Math.round(br.top) : -1,
      barInBounds: br ? br.top >= 0 && br.bottom <= window.innerHeight : false,
    };
  })()`);
  assert.equal(scaleAndFlip.zoomedBtnH, 28, `Screen-space bar buttons must stay 28px after zooming (${JSON.stringify(scaleAndFlip)})`);
  assert.equal(scaleAndFlip.placement, "bottom", `Near TopBar (nodeTop=${scaleAndFlip.nodeTop}), bar must flip below (${JSON.stringify(scaleAndFlip)})`);
  assert.equal(scaleAndFlip.barInBounds, true, `Flipped bar must remain inside viewport (${JSON.stringify(scaleAndFlip)})`);

  // Reset zoom & clear selection before StageFrame interaction check
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "0", code: "Digit0", windowsVirtualKeyCode: 48, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "0", code: "Digit0", windowsVirtualKeyCode: 48, modifiers: 2 });
  await sleep(160);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 60, y: 800, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 60, y: 800, button: "left", clickCount: 1 });
  await sleep(120);

  // Verify StageFrame drag affordance (grab cursor), resize persistence (0px snap-back),
  // group drag move, and double-click corner fit-to-content
  const frameBefore = await cdp.eval(`(() => {
    const f = document.querySelector('[data-testid="stage-frame"][data-frame-id="f-1"]');
    const bar = f?.querySelector('[data-testid="stage-frame-bar"]');
    const title = f?.querySelector('.df-frame-title');
    const res = f?.querySelector('[data-testid="stage-frame-resize"]');
    const member = document.querySelector('[data-node-id="m-biz"]');
    if (!f || !bar || !title || !res || !member) return null;
    const fr = f.getBoundingClientRect();
    const br = bar.getBoundingClientRect();
    const rr = res.getBoundingClientRect();
    const mr = member.getBoundingClientRect();
    return {
      barCursor: getComputedStyle(bar).cursor,
      titleCursor: getComputedStyle(title).cursor,
      frame: { x: Math.round(fr.left), y: Math.round(fr.top), w: Math.round(fr.width), h: Math.round(fr.height) },
      barPt: { x: Math.round(br.left + br.width * 0.45), y: Math.round(br.top + br.height / 2) },
      resPt: { x: Math.round(rr.left + rr.width / 2), y: Math.round(rr.top + rr.height / 2) },
      memberPt: { x: Math.round(mr.left), y: Math.round(mr.top) },
    };
  })()`);
  assert.ok(frameBefore, "StageFrame f-1 and its controls must exist on mixed board");
  assert.equal(frameBefore.barCursor, "grab", `StageFrame header bar must advertise grab cursor, got ${frameBefore.barCursor}`);
  assert.equal(frameBefore.titleCursor, "grab", `StageFrame title must inherit grab cursor (not text), got ${frameBefore.titleCursor}`);

  // 1. Drag bottom-right resize handle +90x+60 and verify zero snap-back after release
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameBefore.resPt.x, y: frameBefore.resPt.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: frameBefore.resPt.x, y: frameBefore.resPt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameBefore.resPt.x + 45, y: frameBefore.resPt.y + 30, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameBefore.resPt.x + 90, y: frameBefore.resPt.y + 60, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: frameBefore.resPt.x + 90, y: frameBefore.resPt.y + 60, button: "left", clickCount: 1 });
  await sleep(160);
  const frameAfterResize = await cdp.eval(`(() => {
    const f = document.querySelector('[data-testid="stage-frame"][data-frame-id="f-1"]');
    const fr = f?.getBoundingClientRect();
    const br = f?.querySelector('[data-testid="stage-frame-bar"]')?.getBoundingClientRect();
    return fr && br ? {
      w: Math.round(fr.width),
      h: Math.round(fr.height),
      x: Math.round(fr.left),
      y: Math.round(fr.top),
      barPt: { x: Math.round(br.left + br.width * 0.45), y: Math.round(br.top + br.height / 2) },
    } : null;
  })()`);
  assert.ok(
    frameAfterResize && frameAfterResize.w >= frameBefore.frame.w + 70 && frameAfterResize.h >= frameBefore.frame.h + 45,
    `StageFrame resize must persist without snapping back (before=${JSON.stringify(frameBefore.frame)}, after=${JSON.stringify(frameAfterResize)})`
  );

  // 2. Drag StageFrame header bar by (+48, +32) and verify frame + member card move together
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameAfterResize.barPt.x, y: frameAfterResize.barPt.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: frameAfterResize.barPt.x, y: frameAfterResize.barPt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameAfterResize.barPt.x + 24, y: frameAfterResize.barPt.y + 16, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: frameAfterResize.barPt.x + 48, y: frameAfterResize.barPt.y + 32, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: frameAfterResize.barPt.x + 48, y: frameAfterResize.barPt.y + 32, button: "left", clickCount: 1 });
  await sleep(160);
  const frameAfterMove = await cdp.eval(`(() => {
    const f = document.querySelector('[data-testid="stage-frame"][data-frame-id="f-1"]');
    const fr = f?.getBoundingClientRect();
    const mr = document.querySelector('[data-node-id="m-biz"]')?.getBoundingClientRect();
    return fr && mr ? {
      x: Math.round(fr.left),
      y: Math.round(fr.top),
      w: Math.round(fr.width),
      h: Math.round(fr.height),
      memberX: Math.round(mr.left),
      memberY: Math.round(mr.top),
    } : null;
  })()`);
  assert.ok(
    frameAfterMove &&
      Math.abs(frameAfterMove.x - (frameAfterResize.x + 48)) <= 4 &&
      Math.abs(frameAfterMove.y - (frameAfterResize.y + 32)) <= 4 &&
      Math.abs(frameAfterMove.memberX - (frameBefore.memberPt.x + 48)) <= 4 &&
      Math.abs(frameAfterMove.memberY - (frameBefore.memberPt.y + 32)) <= 4 &&
      Math.abs(frameAfterMove.w - frameAfterResize.w) <= 2,
    `StageFrame header drag must move frame & member together while keeping resized width (after=${JSON.stringify(frameAfterMove)})`
  );

  // Undo twice (move + resize) so subsequent checks inspect the pristine mixed board
  for (let i = 0; i < 2; i++) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await sleep(100);
  }

  // 3. Verify rAF + translate3d zero-rerender card drag + live incident SVG edge tracking + clean transform release on drop
  const dragBefore = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="m-arch"]');
    const edgePath = document.querySelector('g[data-edge-id] .df-edge-vis');
    if (!el || !edgePath) return null;
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      left: el.style.left,
      top: el.style.top,
      edgeD: edgePath.getAttribute('d') || '',
    };
  })()`);
  assert.ok(dragBefore, "m-arch and incident edge must exist for rAF drag verification");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBefore.x, y: dragBefore.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragBefore.x, y: dragBefore.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBefore.x + 28, y: dragBefore.y + 18, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBefore.x + 64, y: dragBefore.y + 42, buttons: 1 });
  await sleep(60); // wait 2+ animation frames for rAF paint
  const midDrag = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="m-arch"]');
    const edgePaths = Array.from(document.querySelectorAll('g[data-edge-id] .df-edge-vis')).map(p => p.getAttribute('d') || '');
    return {
      isDragging: el?.classList.contains('is-dragging') ?? false,
      transform: el?.style.transform || '',
      left: el?.style.left || '',
      top: el?.style.top || '',
      edgePaths,
    };
  })()`);
  assert.equal(midDrag.isDragging, true, "Card must carry is-dragging class mid-drag");
  assert.ok(midDrag.transform.includes("translate3d("), `Card drag must use GPU translate3d mid-flight, got "${midDrag.transform}"`);
  assert.equal(midDrag.left, dragBefore.left, "Card left CSS must stay untouched mid-drag (zero layout reflow)");
  assert.equal(midDrag.top, dragBefore.top, "Card top CSS must stay untouched mid-drag (zero layout reflow)");
  assert.equal(midDrag.edgePaths.some((d) => d !== dragBefore.edgeD), true, "Incident SVG edge path must update live mid-drag");

  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragBefore.x + 64, y: dragBefore.y + 42, button: "left", clickCount: 1 });
  await sleep(120);
  const afterDrag = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="m-arch"]');
    return {
      isDragging: el?.classList.contains('is-dragging') ?? true,
      transform: el?.style.transform || '',
      left: el?.style.left || '',
      top: el?.style.top || '',
    };
  })()`);
  assert.equal(afterDrag.isDragging, false, "is-dragging must clear on drop");
  assert.equal(afterDrag.transform, "", `transform must clear cleanly on drop, got "${afterDrag.transform}"`);
  assert.notEqual(afterDrag.left, dragBefore.left, "Final left position must commit cleanly after drop");

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await sleep(100);

  return {};
}
