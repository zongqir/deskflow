import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";
import { runDesktopStressSuite, verifyBilateralStageFrameClearance } from "./suite-desktop-stress.mjs";

export async function runDesktopBilateralSuite({ cdp, screenshotsDir, shots, boards }) {
  const { stressBoard } = boards;
  // ==================== SUITE D-2: Bilateral Left/Right Child Spawn, Port Drag & TopBar Layout ====================
  const getHotBox = () =>
    cdp.eval(`(() => {
      const el = document.querySelector('[data-node-id="m-hot"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, selected: el.getAttribute('data-selected') };
    })()`);

  let hotBox = await getHotBox();
  assert.ok(hotBox, "m-hot card must exist on desktop mixed board");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await sleep(140);

  // Verify desktop card shows ONLY left & right ports (top & bottom removed)
  const desktopPortCounts = await cdp.eval(`({
    left: document.querySelectorAll('[data-node-id="m-hot"] [data-testid="node-port-left"]').length,
    right: document.querySelectorAll('[data-node-id="m-hot"] [data-testid="node-port-right"]').length,
    top: document.querySelectorAll('[data-node-id="m-hot"] [data-testid="node-port-top"]').length,
    bottom: document.querySelectorAll('[data-node-id="m-hot"] [data-testid="node-port-bottom"]').length,
  })`);
  assert.deepEqual(desktopPortCounts, { left: 1, right: 1, top: 0, bottom: 0 }, "Desktop card must render only left and right ports");

  // Verify Chinese IME Shift+Tab (key="Process", code="Tab", keyCode=229, shiftKey=true) spawns left child & Escape prunes empty card
  const imeShiftTabSpawned = await cdp.eval(`(async () => {
    const before = document.querySelectorAll('[data-testid="canvas-node"]').length;
    const ev = new KeyboardEvent('keydown', { key: 'Process', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'keyCode', { value: 229 });
    window.dispatchEvent(ev);
    await new Promise(r => setTimeout(r, 120));
    const after = document.querySelectorAll('[data-testid="canvas-node"]').length;
    return { before, after };
  })()`);
  assert.equal(imeShiftTabSpawned.after, imeShiftTabSpawned.before + 1, `IME Shift+Tab must spawn a left child (${JSON.stringify(imeShiftTabSpawned)})`);
  await cdp.waitForSelector(".ProseMirror");
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(160);
  const afterEscCount = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"]').length`);
  assert.equal(afterEscCount, imeShiftTabSpawned.before, "Escape must prune empty card spawned by IME Shift+Tab");
  // Re-select m-hot cleanly
  hotBox = await getHotBox();
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await sleep(140);

  // 1a. Tab -> spawn right child first so m-hot becomes a true bilateral tree
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(120);
  await cdp.send("Input.insertText", { text: "右侧支线一" });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  // 1b. Select m-hot, press Shift+Tab -> spawns left child, type text, press Tab while editing -> continues further LEFT
  hotBox = await getHotBox();
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await sleep(140);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(120);
  await cdp.send("Input.insertText", { text: "左侧支线一" });
  await sleep(100);
  // Tab while editing a left child -> auto-inherits LEFT direction for grandchild!
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(120);
  await cdp.send("Input.insertText", { text: "继续向左深挖" });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  // 2. Click left port on m-hot -> spawns 2nd balanced left child
  hotBox = await getHotBox();
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await sleep(160);
  const leftPort = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="m-hot"] [data-testid="node-port-left"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
  assert.ok(leftPort, "m-hot left port must be rendered when selected");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: leftPort.cx, y: leftPort.cy });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: leftPort.cx, y: leftPort.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: leftPort.cx, y: leftPort.cy, button: "left", clickCount: 1 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(120);
  await cdp.send("Input.insertText", { text: "左侧支线二" });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  // 2b. Smart 4-way link snap & vertical exit: drag from upper left-branch card's right port to lower sibling's top edge
  const verticalPair = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]'));
    const upper = cards.find((el) => (el.textContent || "").includes("左侧支线一"));
    const lower = cards.find((el) => (el.textContent || "").includes("左侧支线二"));
    if (!upper || !lower) return null;
    const ur = upper.getBoundingClientRect();
    const lr = lower.getBoundingClientRect();
    const first = ur.top <= lr.top ? { id: upper.dataset.nodeId, r: ur } : { id: lower.dataset.nodeId, r: lr };
    const second = ur.top <= lr.top ? { id: lower.dataset.nodeId, r: lr } : { id: upper.dataset.nodeId, r: ur };
    return {
      srcId: first.id,
      srcCx: first.r.left + first.r.width / 2,
      srcCy: first.r.top + first.r.height / 2,
      dstId: second.id,
      dstTopX: second.r.left + second.r.width / 2,
      dstTopY: second.r.top + 3,
      edgesBefore: document.querySelectorAll('.df-edges-svg path.df-edge-vis').length,
    };
  })()`);
  assert.ok(verticalPair, "Must find vertically stacked sibling pair for 4-way link snap test");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: verticalPair.srcCx, y: verticalPair.srcCy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: verticalPair.srcCx, y: verticalPair.srcCy, button: "left", clickCount: 1 });
  await sleep(140);
  const srcRightPort = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="${verticalPair.srcId}"] [data-testid="node-port-right"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(srcRightPort, "Upper card right port must exist when selected");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: srcRightPort.x, y: srcRightPort.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: srcRightPort.x, y: srcRightPort.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: verticalPair.dstTopX, y: verticalPair.dstTopY, buttons: 1 });
  await sleep(120);
  const snapDiag = await cdp.eval(`(() => {
    const dst = document.querySelector('[data-node-id="${verticalPair.dstId}"]');
    const src = document.querySelector('[data-node-id="${verticalPair.srcId}"]');
    return {
      dstPorts: {
        left: dst?.querySelectorAll('[data-testid="node-port-left"]').length ?? 0,
        right: dst?.querySelectorAll('[data-testid="node-port-right"]').length ?? 0,
        top: dst?.querySelectorAll('[data-testid="node-port-top"]').length ?? 0,
        bottom: dst?.querySelectorAll('[data-testid="node-port-bottom"]').length ?? 0,
      },
      dstTopSnapped: Boolean(dst?.querySelector('[data-testid="node-port-top"].is-snap-target')),
      srcBottomActive: Boolean(src?.querySelector('[data-testid="node-port-bottom"].is-link-source')),
      actionBarHidden: !document.querySelector('[data-testid="node-action-bar"]'),
    };
  })()`);
  assert.deepEqual(
    snapDiag.dstPorts,
    { left: 1, right: 1, top: 1, bottom: 1 },
    `Drop-target card must expose all 4 landing ports while linking (${JSON.stringify(snapDiag)})`
  );
  assert.equal(snapDiag.dstTopSnapped, true, `Hovering lower card top edge must snap to top port (${JSON.stringify(snapDiag)})`);
  assert.equal(snapDiag.srcBottomActive, true, `Upper card must auto-switch source exit to bottom port (${JSON.stringify(snapDiag)})`);
  assert.equal(snapDiag.actionBarHidden, true, "Single-node action bar must stay hidden while dragging a link");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: verticalPair.dstTopX, y: verticalPair.dstTopY, button: "left", clickCount: 1 });
  await sleep(160);
  const edgesAfterLink = await cdp.eval(`document.querySelectorAll('.df-edges-svg path.df-edge-vis').length`);
  assert.equal(edgesAfterLink, verticalPair.edgesBefore + 1, "Releasing on top landing port must commit the vertical link");
  // Undo temporary vertical link so subsequent bilateral tree assertions remain untouched
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await sleep(160);

  // 2c. Explicit opposite-side link (lower-left card's LEFT port -> upper-right m-hot's BOTTOM port) must NEVER flip to right port
  const oppDiagSetup = await cdp.eval(`(() => {
    const src = document.querySelector('[data-node-id="${verticalPair.dstId}"]');
    const dst = document.querySelector('[data-node-id="m-hot"]');
    if (!src || !dst) return null;
    const sr = src.getBoundingClientRect();
    const dr = dst.getBoundingClientRect();
    return {
      srcCx: sr.left + sr.width / 2,
      srcCy: sr.top + sr.height / 2,
      dstBottomX: dr.left + dr.width / 2,
      dstBottomY: dr.bottom - 2,
      edgeIdsBefore: Array.from(document.querySelectorAll('.df-edges-svg g[data-edge-id]')).map((g) => g.getAttribute('data-edge-id')),
    };
  })()`);
  assert.ok(oppDiagSetup, "Must locate lower-left card and m-hot for opposite-side port preservation test");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: oppDiagSetup.srcCx, y: oppDiagSetup.srcCy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: oppDiagSetup.srcCx, y: oppDiagSetup.srcCy, button: "left", clickCount: 1 });
  await sleep(140);
  const srcLeftPort = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="${verticalPair.dstId}"] [data-testid="node-port-left"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(srcLeftPort, "Lower-left card left port must exist when selected");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: srcLeftPort.x, y: srcLeftPort.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: srcLeftPort.x, y: srcLeftPort.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: oppDiagSetup.dstBottomX, y: oppDiagSetup.dstBottomY, buttons: 1 });
  await sleep(120);
  const oppPreview = await cdp.eval(`(() => {
    const src = document.querySelector('[data-node-id="${verticalPair.dstId}"]');
    const dst = document.querySelector('[data-node-id="m-hot"]');
    return {
      dstBottomSnapped: Boolean(dst?.querySelector('[data-testid="node-port-bottom"].is-snap-target')),
      srcLeftActive: Boolean(src?.querySelector('[data-testid="node-port-left"].is-link-source')),
      srcRightActive: Boolean(src?.querySelector('[data-testid="node-port-right"].is-link-source')),
    };
  })()`);
  assert.equal(oppPreview.dstBottomSnapped, true, `Hovering m-hot bottom edge must snap to bottom port (${JSON.stringify(oppPreview)})`);
  assert.equal(oppPreview.srcLeftActive, true, `Explicit left-port drag must keep left source port active (${JSON.stringify(oppPreview)})`);
  assert.equal(oppPreview.srcRightActive, false, `Explicit left-port drag must NOT hijack to right port (${JSON.stringify(oppPreview)})`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: oppDiagSetup.dstBottomX, y: oppDiagSetup.dstBottomY, button: "left", clickCount: 1 });
  await sleep(160);
  const oppCommitted = await cdp.eval(`(() => {
    const before = new Set(${JSON.stringify(oppDiagSetup.edgeIdsBefore)});
    const newGroup = Array.from(document.querySelectorAll('.df-edges-svg g[data-edge-id]')).find(
      (g) => !before.has(g.getAttribute('data-edge-id'))
    );
    const pathEl = newGroup?.querySelector('path.df-edge-vis');
    const svg = document.querySelector('.df-edges-svg');
    const src = document.querySelector('[data-node-id="${verticalPair.dstId}"]');
    const dst = document.querySelector('[data-node-id="m-hot"]');
    if (!pathEl || !svg || !src || !dst) return null;
    const svgRect = svg.getBoundingClientRect();
    const sr = src.getBoundingClientRect();
    const dr = dst.getBoundingClientRect();
    const p0 = pathEl.getPointAtLength(0);
    const p1 = pathEl.getPointAtLength(pathEl.getTotalLength());
    return {
      startClientX: Math.round(svgRect.left + p0.x),
      endClientY: Math.round(svgRect.top + p1.y),
      srcLeft: Math.round(sr.left),
      srcRight: Math.round(sr.right),
      dstBottom: Math.round(dr.bottom),
    };
  })()`);
  assert.ok(oppCommitted, "Opposite-side left->bottom drag must commit a visible SVG edge");
  assert.ok(
    oppCommitted.startClientX <= oppCommitted.srcLeft + 2,
    `Committed edge must start at source LEFT port, not right (${JSON.stringify(oppCommitted)})`
  );
  assert.ok(
    oppCommitted.endClientY >= oppCommitted.dstBottom - 2,
    `Committed edge must land at target BOTTOM port (${JSON.stringify(oppCommitted)})`
  );
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await sleep(160);

  // 3. Drag left port of m-hot into open blank canvas -> ghost preview appears, release spawns child at drop point
  hotBox = await getHotBox();
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hotBox.cx, y: hotBox.cy, button: "left", clickCount: 1 });
  await sleep(160);
  const dragStart = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="m-hot"] [data-testid="node-port-left"]');
    const r = p.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, hitTestId: hit?.getAttribute('data-testid') || hit?.className || '' };
  })()`);
  const dropX = dragStart.x - 180;
  const dropY = Math.max(85, dragStart.y - 120);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragStart.x, y: dragStart.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragStart.x, y: dragStart.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragStart.x - 40, y: dragStart.y - 25, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dropX, y: dropY, buttons: 1 });
  await sleep(120);
  const ghostDiag = await cdp.eval(`(() => ({
    ghostSeen: Boolean(document.querySelector('[data-testid="live-spawn-ghost"]')),
    livePath: Boolean(document.querySelector('.df-edges-svg path[marker-end="url(#df-arr-live)"]')),
    hotSelected: document.querySelector('[data-node-id="m-hot"]')?.getAttribute('data-selected'),
    nodeCount: document.querySelectorAll('[data-testid="canvas-node"]').length,
  }))()`);
  assert.equal(
    ghostDiag.ghostSeen,
    true,
    `Dragging a port onto blank canvas must show live spawn ghost preview (diag=${JSON.stringify({ dragStart, dropX, dropY, ghostDiag })})`
  );
  const ghostSeen = ghostDiag.ghostSeen;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dropX, y: dropY, button: "left", clickCount: 1 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(120);
  await cdp.send("Input.insertText", { text: "拖空白落卡" });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  // 4. Deselect and click TopBar '整理' button (Alt+L removed for browser compatibility) -> bilateral left children STAY left!
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(120);
  await cdp.eval(`document.querySelector('[data-testid="topbar-layout-btn"]')?.click()`);
  await sleep(360);

  const readBilateralSnapshot = () =>
    cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map(el => ({
      id: el.getAttribute('data-node-id'),
      text: (el.textContent || '').trim(),
      r: el.getBoundingClientRect(),
    }));
    const byText = (t) => cards.find(c => c.text.includes(t));
    const hot = cards.find(c => c.id === 'm-hot');
    const r1 = byText('右侧支线一');
    const l1 = byText('左侧支线一');
    const l1a = byText('继续向左深挖');
    const l2 = byText('左侧支线二');
    const drop = byText('拖空白落卡');
    const paths = Array.from(document.querySelectorAll('.df-edge-vis'));
    const minSpan = paths.length
      ? Math.round(Math.min(...paths.map(p => { const r = p.getBoundingClientRect(); return Math.hypot(r.width, r.height); })))
      : 0;
    let overlapPairs = 0;
    const overlapDetails = [];
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i].r;
        const b = cards[j].r;
        if (a.left < b.right - 2 && a.right > b.left + 2 && a.top < b.bottom - 2 && a.bottom > b.top + 2) {
          overlapPairs += 1;
          overlapDetails.push([cards[i].text, cards[j].text, { a: [Math.round(a.left), Math.round(a.top), Math.round(a.right), Math.round(a.bottom)], b: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)] }]);
        }
      }
    }
    return {
      totalNodes: cards.length,
      edgeCount: paths.length,
      minSpan,
      overlapPairs,
      overlapDetails,
      hotX: hot ? Math.round(hot.r.left + hot.r.width / 2) : null,
      r1X: r1 ? Math.round(r1.r.left + r1.r.width / 2) : null,
      l1X: l1 ? Math.round(l1.r.left + l1.r.width / 2) : null,
      l1aX: l1a ? Math.round(l1a.r.left + l1a.r.width / 2) : null,
      l2X: l2 ? Math.round(l2.r.left + l2.r.width / 2) : null,
      dropX: drop ? Math.round(drop.r.left + drop.r.width / 2) : null,
      l1Id: l1?.id || null,
      l1aId: l1a?.id || null,
      l1aCx: l1a ? l1a.r.left + l1a.r.width / 2 : null,
      l1aCy: l1a ? l1a.r.top + l1a.r.height / 2 : null,
      l1LeftX: l1 ? l1.r.left + 4 : null,
      l1Cy: l1 ? l1.r.top + l1.r.height / 2 : null,
    };
  })()`);
  const assertBilateralBounds = (snap, label, expectedEdges) => {
    assert.equal(snap.totalNodes, 12, `${label}: expected 12 nodes, got ${snap.totalNodes}`);
    assert.equal(snap.edgeCount, expectedEdges, `${label}: expected ${expectedEdges} edges, got ${snap.edgeCount}`);
    assert.equal(snap.overlapPairs, 0, `${label}: overlapped (${snap.overlapPairs} pairs) ${JSON.stringify(snap.overlapDetails)}`);
    assert.ok(snap.minSpan > 18, `${label}: edge collapsed minSpan=${snap.minSpan}px`);
    assert.ok(snap.r1X > snap.hotX, `${label}: r1 must stay RIGHT of m-hot (${snap.r1X} vs ${snap.hotX})`);
    assert.ok(snap.l1X < snap.hotX, `${label}: l1 must stay LEFT of m-hot (${snap.l1X} vs ${snap.hotX})`);
    assert.ok(snap.l2X < snap.hotX, `${label}: l2 must stay LEFT of m-hot (${snap.l2X} vs ${snap.hotX})`);
    assert.ok(snap.dropX < snap.hotX, `${label}: drop must stay LEFT of m-hot (${snap.dropX} vs ${snap.hotX})`);
    assert.ok(snap.l1aX < snap.l1X, `${label}: grandchild must stay further LEFT than l1 (${snap.l1aX} vs ${snap.l1X})`);
  };
  const bilateralCheck = await readBilateralSnapshot();
  assertBilateralBounds(bilateralCheck, "pure bilateral", 7);
  shots.desktopBilateral = await cdp.screenshot(path.join(screenshotsDir, "desktop-07-bilateral.png"));

  // 4b. Add a back-edge (继续向左深挖 -> 左侧支线一) creating a cycle, then click '整理' -> bilateral split MUST NOT collapse onto right!
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bilateralCheck.l1aCx, y: bilateralCheck.l1aCy, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bilateralCheck.l1aCx, y: bilateralCheck.l1aCy, button: "left", clickCount: 1 });
  await sleep(120);
  const l1aRightPort = await cdp.eval(`(() => {
    const p = document.querySelector('[data-node-id="${bilateralCheck.l1aId}"] [data-testid="node-port-right"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(l1aRightPort, "l1a right port must exist for cyclic bilateral layout test");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: l1aRightPort.x, y: l1aRightPort.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: l1aRightPort.x, y: l1aRightPort.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bilateralCheck.l1LeftX, y: bilateralCheck.l1Cy, buttons: 1 });
  await sleep(100);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bilateralCheck.l1LeftX, y: bilateralCheck.l1Cy, button: "left", clickCount: 1 });
  await sleep(140);
  await cdp.eval(`document.querySelector('[data-testid="topbar-layout-btn"]')?.click()`);
  await sleep(380);
  const cyclicBilateralCheck = await readBilateralSnapshot();
  assertBilateralBounds(cyclicBilateralCheck, "cyclic bilateral", 8);
  for (let u = 0; u < 2; u++) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await sleep(140);
  }

  // Verify Arrow-key spatial/topology navigation + minimal smooth camera ensure-visible
  const desktopArrowNav = await cdp.eval(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const selectedId = () =>
      document.querySelector('[data-testid="canvas-node"][data-selected="true"]')?.getAttribute('data-node-id') || null;
    const worldEl = () => document.querySelector('.df-nodes-world');
    const stageEl = () => document.querySelector('.df-stage');
    const press = async (key) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await wait(60);
      return selectedId();
    };

    const hotEl = document.querySelector('[data-testid="canvas-node"][data-node-id="m-hot"]');
    if (!hotEl) return { ok: false, reason: 'missing m-hot' };
    const hr = hotEl.getBoundingClientRect();
    const pt = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', clientX: hr.left + hr.width / 2, clientY: hr.top + hr.height / 2 };
    hotEl.dispatchEvent(new PointerEvent('pointerdown', pt));
    hotEl.dispatchEvent(new PointerEvent('pointerup', pt));
    await wait(80);
    const startSel = selectedId();
    const vpBeforeInView = worldEl()?.style.transform || '';

    const rightId = await press('ArrowRight');
    const vpAfterInView = worldEl()?.style.transform || '';
    const backToHot = await press('ArrowLeft');
    const leftId1 = await press('ArrowLeft');
    const leftDown = await press('ArrowDown');
    const backFromLeft = await press('ArrowRight');
    const leftRemembered = await press('ArrowLeft');

    // Pan canvas far right via wheel so right branch card goes off-screen, then select m-hot and press ArrowRight
    const sRect = stageEl().getBoundingClientRect();
    for (let i = 0; i < 10; i++) {
      stageEl().dispatchEvent(new WheelEvent('wheel', { deltaX: -240, deltaY: 0, deltaMode: 0, clientX: sRect.left + sRect.width / 2, clientY: sRect.top + sRect.height / 2, bubbles: true, cancelable: true }));
    }
    await wait(360);
    // Jump back to m-hot via ArrowRight from left branch, check offscreen right card becomes visible on next ArrowRight
    await press('ArrowRight');
    await wait(280);
    const offscreenTargetBefore = document.querySelector('[data-testid="canvas-node"][data-node-id="' + rightId + '"]')?.getBoundingClientRect();
    const wasOffscreen = Boolean(offscreenTargetBefore && offscreenTargetBefore.right > sRect.right - 20);
    const jumpedRight = await press('ArrowRight');
    await wait(320);
    const targetAfter = document.querySelector('[data-testid="canvas-node"][data-node-id="' + jumpedRight + '"]')?.getBoundingClientRect();
    const movingStill = stageEl()?.classList.contains('is-viewport-moving') ?? true;
    const inSafeViewportAfter = Boolean(
      targetAfter && targetAfter.left >= sRect.left + 8 && targetAfter.right <= sRect.right - 8 &&
      targetAfter.top >= sRect.top + 48 && targetAfter.bottom <= sRect.bottom - 20
    );

    return {
      ok: true,
      startSel,
      rightId,
      inViewCameraUnchanged: vpBeforeInView === vpAfterInView,
      backToHot,
      leftId1,
      leftDown,
      backFromLeft,
      leftRemembered,
      wasOffscreen,
      jumpedRight,
      inSafeViewportAfter,
      movingStill,
    };
  })()`);
  assert.ok(desktopArrowNav.ok, `desktopArrowNav setup failed: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.startSel, "m-hot", `Expected m-hot selected, got ${desktopArrowNav.startSel}`);
  assert.ok(desktopArrowNav.rightId && desktopArrowNav.rightId !== "m-hot", `ArrowRight from m-hot failed: ${JSON.stringify(desktopArrowNav)}`);
  assert.ok(desktopArrowNav.inViewCameraUnchanged, `Camera should NOT move when target card is already inside safe viewport: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.backToHot, "m-hot", `ArrowLeft from right child must return to m-hot: ${JSON.stringify(desktopArrowNav)}`);
  assert.ok(desktopArrowNav.leftId1 && desktopArrowNav.leftId1 !== "m-hot", `ArrowLeft from m-hot must enter left branch: ${JSON.stringify(desktopArrowNav)}`);
  assert.ok(desktopArrowNav.leftDown && desktopArrowNav.leftDown !== desktopArrowNav.leftId1, `ArrowDown must switch left sibling: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.backFromLeft, "m-hot", `ArrowRight from left sibling must return to m-hot: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.leftRemembered, desktopArrowNav.leftDown, `ArrowLeft from m-hot must remember last visited left child: ${JSON.stringify(desktopArrowNav)}`);
  assert.ok(desktopArrowNav.wasOffscreen, `Expected right child to be pushed offscreen before smooth pan check: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.jumpedRight, desktopArrowNav.rightId, `ArrowRight offscreen jump mismatch: ${JSON.stringify(desktopArrowNav)}`);
  assert.ok(desktopArrowNav.inSafeViewportAfter, `Offscreen card must be smoothly panned into safe viewport: ${JSON.stringify(desktopArrowNav)}`);
  assert.equal(desktopArrowNav.movingStill, false, `Stage must release is-viewport-moving after smooth pan settles: ${JSON.stringify(desktopArrowNav)}`);

  // Reset to fit view and verify bilateral StageFrame wrap + auto-layout clearance (including preserving existing f-1/f-2 members)
  await cdp.eval(`document.querySelector('[data-testid="canvas-reset-view-btn"]')?.click()`);
  await sleep(240);
  await verifyBilateralStageFrameClearance({ cdp, screenshotsDir, shots, readBilateralSnapshot, assertBilateralBounds });

  const stressDesktop = await runDesktopStressSuite({ cdp, screenshotsDir, shots, stressBoard });

  return { desktopPortCounts, ghostSeen, desktopArrowNav, bilateralCheck, stressDesktop };
}
