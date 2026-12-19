import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";

export async function runDesktopDragAndBackdropChecks({ cdp, readWorldTx, screenshotsDir, shots }) {
  // Right-drag starting directly ON TOP OF a card must pan canvas without moving the card and suppress contextmenu
  const cardOverPan = await cdp.eval(`(() => {
    const n = document.querySelector('[data-node-id="m-hot"]');
    const r = n.getBoundingClientRect();
    return { cx: Math.round((r.left + r.right) / 2), cy: Math.round((r.top + r.bottom) / 2), leftStyle: n.style.left, topStyle: n.style.top };
  })()`);
  const panBeforeRight = await cdp.eval(readWorldTx);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cardOverPan.cx, y: cardOverPan.cy, button: "right", buttons: 2, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cardOverPan.cx - 80, y: cardOverPan.cy + 20, buttons: 2 });
  await sleep(40);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cardOverPan.cx - 160, y: cardOverPan.cy + 40, buttons: 2 });
  await sleep(40);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cardOverPan.cx - 160, y: cardOverPan.cy + 40, button: "right", clickCount: 1 });
  await sleep(80);
  const afterRightCheck = await cdp.eval(`(() => {
    const w = document.querySelector('.df-nodes-world');
    const m = new DOMMatrix(getComputedStyle(w).transform);
    const n = document.querySelector('[data-node-id="m-hot"]');
    const ctxEv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    n.dispatchEvent(ctxEv);
    return {
      x: Math.round(m.e),
      y: Math.round(m.f),
      leftStyle: n.style.left,
      topStyle: n.style.top,
      selected: n.getAttribute('data-selected'),
      contextMenuPrevented: ctxEv.defaultPrevented,
    };
  })()`);
  assert.ok(
    Math.abs((afterRightCheck.x - panBeforeRight.x) - (-160)) <= 6 && Math.abs((afterRightCheck.y - panBeforeRight.y) - 40) <= 6,
    `Right-drag over card must pan canvas (~-160,+40), before=${JSON.stringify(panBeforeRight)} after=${JSON.stringify(afterRightCheck)}`
  );
  assert.equal(afterRightCheck.leftStyle, cardOverPan.leftStyle, "Right-drag over card must NOT move card X");
  assert.equal(afterRightCheck.topStyle, cardOverPan.topStyle, "Right-drag over card must NOT move card Y");
  assert.equal(afterRightCheck.contextMenuPrevented, true, "Stage contextmenu must be suppressed outside editing");

  // Reset viewport, then Shift+Left-drag on empty canvas must draw marquee and select multiple cards
  await cdp.eval(`document.querySelector('[data-testid="canvas-reset-view-btn"]')?.click()`);
  await sleep(320);
  const marqueeBounds = await cdp.eval(`(() => {
    const boxes = Array.from(document.querySelectorAll('[data-node-id]')).map(el => el.getBoundingClientRect());
    const minX = Math.max(24, Math.floor(Math.min(...boxes.map(b => b.left)) - 24));
    const minY = Math.max(80, Math.floor(Math.min(...boxes.map(b => b.top)) - 20));
    const maxX = Math.min(1410, Math.ceil(Math.max(...boxes.map(b => b.right)) + 24));
    const maxY = Math.min(820, Math.ceil(Math.max(...boxes.map(b => b.bottom)) + 20));
    return { minX, minY, maxX, maxY };
  })()`);
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Shift", code: "ShiftLeft", modifiers: 8 });
  await sleep(30);
  const marqueeCursor = await cdp.eval(`getComputedStyle(document.querySelector('.df-stage')).cursor`);
  assert.equal(marqueeCursor, "crosshair", `Holding Shift must switch stage cursor to crosshair, got ${marqueeCursor}`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: marqueeBounds.minX, y: marqueeBounds.minY, button: "left", buttons: 1, modifiers: 8, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: marqueeBounds.maxX, y: marqueeBounds.maxY, buttons: 1, modifiers: 8 });
  await sleep(60);
  const duringMarquee = await cdp.eval(`({
    marqueeVisible: Boolean(document.querySelector('.df-marquee')),
    selectedCount: document.querySelectorAll('[data-node-id][data-selected="true"]').length,
  })`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: marqueeBounds.maxX, y: marqueeBounds.maxY, button: "left", modifiers: 8, clickCount: 1 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", modifiers: 0 });
  await sleep(60);
  assert.equal(duringMarquee.marqueeVisible, true, "Shift+left-drag must show .df-marquee box");
  assert.ok(duringMarquee.selectedCount >= 2, `Shift+left-drag marquee must select multiple cards, got ${duringMarquee.selectedCount}`);

  // Plain single left-click on empty canvas must clear selection
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 60, y: 160, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 60, y: 160, button: "left", clickCount: 1 });
  await sleep(60);
  const clearedSelCount = await cdp.eval(`document.querySelectorAll('[data-node-id][data-selected="true"]').length`);
  assert.equal(clearedSelCount, 0, `Single left-click on empty canvas must clear selection, got ${clearedSelCount}`);

  // Verify Ctrl+Click additive/subtractive multi-select & Ctrl+A select-all on desktop canvas
  const ctrlTargets = await cdp.eval(`(() => {
    const els = Array.from(document.querySelectorAll('[data-node-id]'));
    return {
      total: els.length,
      picks: els.slice(0, 2).map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.nodeId, cx: Math.round((r.left + r.right) / 2), cy: Math.round((r.top + r.bottom) / 2) };
      }),
    };
  })()`);
  assert.ok(ctrlTargets.picks.length >= 2, `Need at least 2 cards for Ctrl multi-select check, got ${ctrlTargets.picks.length}`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: ctrlTargets.picks[0].cx, y: ctrlTargets.picks[0].cy, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: ctrlTargets.picks[0].cx, y: ctrlTargets.picks[0].cy, button: "left", clickCount: 1 });
  await sleep(50);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: ctrlTargets.picks[1].cx, y: ctrlTargets.picks[1].cy, button: "left", buttons: 1, modifiers: 2, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: ctrlTargets.picks[1].cx, y: ctrlTargets.picks[1].cy, button: "left", modifiers: 2, clickCount: 1 });
  await sleep(60);
  const afterCtrlAdd = await cdp.eval(`({
    selectedIds: Array.from(document.querySelectorAll('[data-node-id][data-selected="true"]')).map((el) => el.dataset.nodeId).sort(),
    multiBarVisible: Boolean(document.querySelector('.df-multi-bar')),
  })`);
  assert.deepEqual(
    afterCtrlAdd.selectedIds,
    [ctrlTargets.picks[0].id, ctrlTargets.picks[1].id].sort(),
    `Ctrl+click must add card to selection, got ${JSON.stringify(afterCtrlAdd)}`
  );
  assert.equal(afterCtrlAdd.multiBarVisible, true, "MultiSelectBar must appear after Ctrl+click multi-select");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: ctrlTargets.picks[1].cx, y: ctrlTargets.picks[1].cy, button: "left", buttons: 1, modifiers: 2, clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: ctrlTargets.picks[1].cx, y: ctrlTargets.picks[1].cy, button: "left", modifiers: 2, clickCount: 2 });
  await sleep(60);
  const afterCtrlRemove = await cdp.eval(`({
    selectedIds: Array.from(document.querySelectorAll('[data-node-id][data-selected="true"]')).map((el) => el.dataset.nodeId),
    editingCount: document.querySelectorAll('.df-node.editing').length,
  })`);
  assert.deepEqual(afterCtrlRemove.selectedIds, [ctrlTargets.picks[0].id], `Ctrl+click selected card must deselect it, got ${JSON.stringify(afterCtrlRemove)}`);
  assert.equal(afterCtrlRemove.editingCount, 0, "Rapid Ctrl+click must NOT trigger card editing");

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await sleep(70);
  const afterSelectAll = await cdp.eval(`(() => {
    const selectedCount = document.querySelectorAll('[data-node-id][data-selected="true"]').length;
    const bar = document.querySelector('.df-multi-bar');
    const br = bar ? bar.getBoundingClientRect() : null;
    return {
      selectedCount,
      hasMultiBar: Boolean(bar),
      nativeTitles: bar ? bar.querySelectorAll('[title]').length : -1,
      svgEdgeTitles: document.querySelectorAll('.df-edges-svg title').length,
      barInBounds: Boolean(br && br.left >= 0 && br.right <= window.innerWidth && br.top >= 0 && br.bottom <= window.innerHeight),
    };
  })()`);
  assert.equal(afterSelectAll.selectedCount, ctrlTargets.total, `Ctrl+A must select all ${ctrlTargets.total} cards, got ${afterSelectAll.selectedCount}`);
  assert.equal(afterSelectAll.hasMultiBar, true, "Ctrl+A on multi-card layer must show MultiSelectBar");
  assert.equal(afterSelectAll.nativeTitles, 0, "MultiSelectBar must use warm tooltips with zero native title attributes");
  assert.equal(afterSelectAll.svgEdgeTitles, 0, "SVG edges must not embed native tutorial <title> elements");
  assert.equal(afterSelectAll.barInBounds, true, `MultiSelectBar after Ctrl+A must stay within viewport (${JSON.stringify(afterSelectAll)})`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(60);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-node-id][data-selected="true"]').length`), 0, "Escape must clear Ctrl+A selection");

  // Ctrl+A while editing card text must stay native (must NOT select other canvas cards)
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: ctrlTargets.picks[0].cx, y: ctrlTargets.picks[0].cy, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: ctrlTargets.picks[0].cx, y: ctrlTargets.picks[0].cy, button: "left", clickCount: 1 });
  await sleep(40);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "F2", code: "F2", windowsVirtualKeyCode: 113 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "F2", code: "F2", windowsVirtualKeyCode: 113 });
  await cdp.waitForSelector(".df-node.editing .ProseMirror", 3000);
  await sleep(60);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await sleep(50);
  const duringEditCtrlA = await cdp.eval(`({
    editingCount: document.querySelectorAll('.df-node.editing').length,
    selectedCount: document.querySelectorAll('[data-node-id][data-selected="true"]').length,
  })`);
  assert.equal(duringEditCtrlA.editingCount, 1, "Card must remain in editing mode on Ctrl+A");
  assert.equal(duringEditCtrlA.selectedCount, 1, `Ctrl+A inside card editor must NOT select all canvas cards, got ${duringEditCtrlA.selectedCount}`);

  // Shift+Enter inside card editor must insert a new paragraph line cleanly
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await sleep(40);
  const beforeShiftEnterParas = await cdp.eval(`document.querySelectorAll('.df-node.editing .ProseMirror p').length`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 0 });
  await sleep(60);
  await cdp.send("Input.insertText", { text: "第二行正文" });
  await sleep(60);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 0 });
  await sleep(60);
  await cdp.send("Input.insertText", { text: "第三行说明" });
  await sleep(60);
  const afterShiftEnter = await cdp.eval(`(() => {
    const ps = Array.from(document.querySelectorAll('.df-node.editing .ProseMirror p')).map((p) => p.textContent || "");
    return {
      editingCount: document.querySelectorAll('.df-node.editing').length,
      paraCount: ps.length,
      tail: ps.slice(-2),
    };
  })()`);
  assert.equal(afterShiftEnter.editingCount, 1, "Shift+Enter must keep card in editing mode");
  assert.equal(
    afterShiftEnter.paraCount,
    beforeShiftEnterParas + 2,
    `Shift+Enter twice must add 2 paragraphs (${JSON.stringify(afterShiftEnter)})`
  );
  assert.deepEqual(afterShiftEnter.tail, ["第二行正文", "第三行说明"], `Shift+Enter lines must preserve typed content (${JSON.stringify(afterShiftEnter)})`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(50);

  // Verify card width resize handle: geometrically disjoint from right link port, 60fps drag widen,
  // zero conflict with card drag / edit / link creation, live badge, double-click reset & Undo
  await cdp.eval(`document.querySelector('[data-testid="canvas-reset-view-btn"]')?.click()`);
  await sleep(220);
  const resizeTargetClick = await cdp.eval(`(() => {
    const n = document.querySelector('[data-node-id="m-hot"]');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { cx: Math.round((r.left + r.right) / 2), cy: Math.round((r.top + r.bottom) / 2) };
  })()`);
  assert.ok(resizeTargetClick, "m-hot must be visible for card width resize verification");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: resizeTargetClick.cx, y: resizeTargetClick.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizeTargetClick.cx, y: resizeTargetClick.cy, button: "left", clickCount: 1 });
  await sleep(140);

  const resizeSetup = await cdp.eval(`(() => {
    const n = document.querySelector('[data-node-id="m-hot"]');
    const grip = n?.querySelector('[data-testid="node-resize-w"]');
    const portR = n?.querySelector('[data-testid="node-port-right"]');
    if (!n || !grip || !portR) return null;
    const nr = n.getBoundingClientRect();
    const gr = grip.getBoundingClientRect();
    const pr = portR.getBoundingClientRect();
    const overlapsPortR = gr.left < pr.right && gr.right > pr.left && gr.top < pr.bottom && gr.bottom > pr.top;
    return {
      nodeW: Math.round(n.offsetWidth),
      leftStyle: n.style.left,
      topStyle: n.style.top,
      edgeCount: document.querySelectorAll('.df-edges-svg path.df-edge-hit').length,
      gripCx: Math.round((gr.left + gr.right) / 2),
      gripCy: Math.round((gr.top + gr.bottom) / 2),
      overlapsPortR,
      nodeRight: Math.round(nr.right),
    };
  })()`);
  assert.ok(resizeSetup, "Single-selected desktop card must mount [data-testid='node-resize-w'] and right link port");
  assert.equal(resizeSetup.overlapsPortR, false, "Width resize grip must have ZERO bounding-box overlap with right link port");

  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizeSetup.gripCx, y: resizeSetup.gripCy });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: resizeSetup.gripCx, y: resizeSetup.gripCy, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizeSetup.gripCx + 110, y: resizeSetup.gripCy + 4, buttons: 1 });
  await sleep(50);
  const midResize = await cdp.eval(`({
    resizingClass: document.querySelector('[data-node-id="m-hot"]')?.classList.contains('is-resizing-w') ?? false,
    badgeText: document.querySelector('[data-testid="node-resize-badge"]')?.textContent || '',
    actionBarHidden: document.querySelectorAll('[data-testid="node-action-bar"]').length === 0,
    editingCount: document.querySelectorAll('.df-node.editing').length,
  })`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: resizeSetup.gripCx + 220, y: resizeSetup.gripCy + 6, buttons: 1 });
  await sleep(50);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: resizeSetup.gripCx + 220, y: resizeSetup.gripCy + 6, button: "left", clickCount: 1 });
  await sleep(180);

  const afterResize = await cdp.eval(`(() => {
    const n = document.querySelector('[data-node-id="m-hot"]');
    const all = Array.from(document.querySelectorAll('[data-node-id]')).map((el) => ({
      id: el.dataset.nodeId,
      r: el.getBoundingClientRect(),
    }));
    let overlapPairs = 0;
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const a = all[i].r;
        const b = all[j].r;
        if (a.left < b.right - 2 && a.right > b.left + 2 && a.top < b.bottom - 2 && a.bottom > b.top + 2) {
          overlapPairs += 1;
        }
      }
    }
    return {
      nodeW: Math.round(n.offsetWidth),
      hasCustomW: n.classList.contains('has-custom-w'),
      leftStyle: n.style.left,
      topStyle: n.style.top,
      editingCount: document.querySelectorAll('.df-node.editing').length,
      edgeCount: document.querySelectorAll('.df-edges-svg path.df-edge-hit').length,
      actionBarRestored: document.querySelectorAll('[data-testid="node-action-bar"]').length === 1,
      overlapPairs,
    };
  })()`);
  assert.equal(midResize.resizingClass, true, `Mid-drag resize must mark .is-resizing-w (${JSON.stringify(midResize)})`);
  assert.match(midResize.badgeText, /^\d+px$/, `Mid-drag resize must show live px badge (${JSON.stringify(midResize)})`);
  assert.equal(midResize.actionBarHidden, true, "NodeActionBar must hide during active width resize");
  assert.equal(midResize.editingCount, 0, "Resizing must never trigger text editing");
  assert.equal(afterResize.hasCustomW, true, "Released resized card must retain .has-custom-w");
  assert.ok(afterResize.nodeW >= resizeSetup.nodeW + 140, `Resized card must grow wider without snap-back: before=${resizeSetup.nodeW} after=${afterResize.nodeW}`);
  assert.equal(afterResize.leftStyle, resizeSetup.leftStyle, "Resizing width must NOT trigger card horizontal drag");
  assert.equal(afterResize.topStyle, resizeSetup.topStyle, "Resizing width must NOT trigger card vertical drag");
  assert.equal(afterResize.editingCount, 0, "Releasing resize handle must NOT open card editor");
  assert.equal(afterResize.edgeCount, resizeSetup.edgeCount, "Resizing width must NOT accidentally spawn a link edge");
  assert.equal(afterResize.actionBarRestored, true, "NodeActionBar must restore cleanly after resize release");
  assert.equal(afterResize.overlapPairs, 0, `Widened card must keep zero overlapping cards (${JSON.stringify(afterResize)})`);
  if (screenshotsDir && shots) {
    shots.desktopCardResize = await cdp.screenshot(path.join(screenshotsDir, "desktop-08b-card-resize.png"));
  }

  // Double-click resize grip -> resets back to auto-fit width without entering editing
  const resetGrip = await cdp.eval(`(() => {
    const gr = document.querySelector('[data-node-id="m-hot"] [data-testid="node-resize-w"]')?.getBoundingClientRect();
    return gr ? { x: Math.round((gr.left + gr.right) / 2), y: Math.round((gr.top + gr.bottom) / 2) } : null;
  })()`);
  assert.ok(resetGrip, "Resize grip must remain present after widening");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: resetGrip.x, y: resetGrip.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: resetGrip.x, y: resetGrip.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: resetGrip.x, y: resetGrip.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: resetGrip.x, y: resetGrip.y, button: "left", clickCount: 2 });
  await sleep(160);
  const afterResetW = await cdp.eval(`(() => {
    const n = document.querySelector('[data-node-id="m-hot"]');
    return {
      nodeW: Math.round(n.offsetWidth),
      hasCustomW: n.classList.contains('has-custom-w'),
      editingCount: document.querySelectorAll('.df-node.editing').length,
    };
  })()`);
  assert.equal(afterResetW.hasCustomW, false, `Double-clicking resize grip must reset custom width (${JSON.stringify(afterResetW)})`);
  assert.ok(afterResetW.nodeW <= 284, `Reset card must return to auto-fit <= 280px, got ${afterResetW.nodeW}`);
  assert.equal(afterResetW.editingCount, 0, "Double-clicking resize grip must NOT enter card editing");

  // Reset zoom back to fit for clean bilateral test coordinates
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "0", code: "Digit0", windowsVirtualKeyCode: 48, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "0", code: "Digit0", windowsVirtualKeyCode: 48, modifiers: 2 });
  await sleep(160);

  // Verify clean neutral backdrop + HiDPI transparent dot-grid canvas mounted (grain & lamp removed)
  const backdropCheck = await cdp.eval(`(() => {
    const stage = document.querySelector('.df-stage');
    const canvas = document.querySelector('[data-testid="canvas-backdrop"]');
    const lamp = document.querySelector('.df-stage-lamp');
    const grain = document.querySelector('.df-stage-grain');
    if (!(canvas instanceof HTMLCanvasElement) || !stage) return { ok: false };
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const ctx = canvas.getContext('2d');
    let paintedPixels = 0;
    if (ctx) {
      const sampleW = Math.min(180, canvas.width);
      const sampleH = Math.min(180, canvas.height);
      const sx = Math.max(0, Math.floor((canvas.width - sampleW) / 2));
      const sy = Math.max(0, Math.floor((canvas.height - sampleH) / 2));
      const data = ctx.getImageData(sx, sy, sampleW, sampleH).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 0) paintedPixels += 1;
      }
    }
    return {
      ok: true,
      tag: canvas.tagName,
      w: canvas.width,
      h: canvas.height,
      expectedW: Math.round(stage.clientWidth * dpr),
      expectedH: Math.round(stage.clientHeight * dpr),
      paintedPixels,
      grainRemoved: grain === null,
      lampRemoved: lamp === null,
      theme: stage.dataset.backdropTheme || '',
      ambient: stage.dataset.ambientMode || '',
      offscreen: stage.dataset.backdropOffscreen || '',
    };
  })()`);
  assert.equal(backdropCheck.ok, true, "HiDPI canvas backdrop layers must be mounted");
  assert.equal(backdropCheck.tag, "CANVAS", "canvas-backdrop must be a <canvas> element");
  assert.ok(
    Math.abs(backdropCheck.w - backdropCheck.expectedW) <= 2 && Math.abs(backdropCheck.h - backdropCheck.expectedH) <= 2,
    `Backdrop canvas physical size must match stage*dpr (${JSON.stringify(backdropCheck)})`
  );
  assert.ok(backdropCheck.paintedPixels > 0, `Backdrop dot-grid canvas must paint visible grid dots (${JSON.stringify(backdropCheck)})`);
  assert.equal(backdropCheck.grainRemoved, true, `Paper grain overlay must be removed (${JSON.stringify(backdropCheck)})`);
  assert.equal(backdropCheck.lampRemoved, true, `Desk lamp overlay must be removed (${JSON.stringify(backdropCheck)})`);
  assert.ok(backdropCheck.theme === "day" || backdropCheck.theme === "night", `Invalid backdrop theme: ${backdropCheck.theme}`);
  assert.equal(backdropCheck.offscreen, "false", `Centered board must not trigger offscreen edge glow (${JSON.stringify(backdropCheck)})`);
}
