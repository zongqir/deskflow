import assert from "node:assert/strict";
import path from "node:path";
import { ensureDesktopBoard, seedFixtureBoard, sleep } from "./harness.mjs";

export async function runKbFlowSuite({ cdp, baseUrl, screenshotsDir, shots }) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // 1. Empty board -> Enter creates first card & enters edit mode -> Tab -> Enter -> Shift+Arrow -> L linking -> Cmd+K
  const res = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "无鼠标流测试" }),
  });
  const { board: emptyBoard } = await res.json();
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(emptyBoard.id)}` });
  await cdp.waitForSelector(".df-stage", 5000);
  await sleep(260);

  const pressKey = async (key, opts = {}) => {
    await cdp.eval(
      `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, bubbles: true, cancelable: true, ...opts })}))`
    );
    await sleep(90);
  };

  // Press Enter on empty canvas -> creates first card & starts editing
  await pressKey("Enter");
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 4000);
  await sleep(80);
  const firstEdit = await cdp.eval(`(() => ({
    nodes: document.querySelectorAll('[data-testid="canvas-node"]').length,
    editing: document.querySelectorAll('[data-testid="canvas-node"].editing [contenteditable="true"]').length,
  }))()`);
  assert.equal(firstEdit.nodes, 1, "Enter on empty layer must create first card");
  assert.equal(firstEdit.editing, 1, "First card created via Enter must enter edit mode immediately");

  await cdp.send("Input.insertText", { text: "主卡" });
  await sleep(60);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  // Tab -> right child, commit, Enter -> sibling, commit
  await pressKey("Tab");
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await sleep(60);
  await cdp.send("Input.insertText", { text: "分支一" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  await pressKey("Enter");
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await sleep(60);
  await cdp.send("Input.insertText", { text: "分支二" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  // Shift+ArrowUp extends selection from 1 -> 2, Shift+ArrowDown shrinks 2 -> 1
  await pressKey("ArrowUp", { shiftKey: true });
  const extCount = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length`);
  assert.equal(extCount, 2, `Shift+ArrowUp must extend multi-selection to 2, got ${extCount}`);
  await pressKey("ArrowDown", { shiftKey: true });
  const shrunkCount = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length`);
  assert.equal(shrunkCount, 1, `Shift+ArrowDown must shrink selection back to 1, got ${shrunkCount}`);

  // Press L on non-blank selected card -> enters keyboard linking mode -> Enter creates edge
  const edgesBefore = await cdp.eval(`document.querySelectorAll('.df-edge-vis').length`);
  await pressKey("l");
  const linkUi = await cdp.eval(`(() => ({
    livePaths: document.querySelectorAll('.df-edge-live').length,
    targets: document.querySelectorAll('[data-testid="canvas-node"].drop-target').length,
  }))()`);
  assert.equal(linkUi.livePaths, 1, "Keyboard L mode must render live link preview path");
  assert.equal(linkUi.targets, 1, "Keyboard L mode must highlight candidate target card");
  await pressKey("Enter");
  await sleep(140);
  const edgesAfter = await cdp.eval(`document.querySelectorAll('.df-edge-vis').length`);
  assert.equal(edgesAfter, edgesBefore + 1, `Confirming keyboard link must add 1 edge (${edgesBefore} -> ${edgesAfter})`);

  // Ctrl+K with selected card surfaces contextual shape switch
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await cdp.waitForSelector('[data-testid="cmd-ctx-shape"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="cmd-ctx-shape"]')?.click()`);
  await sleep(150);
  const shapeChanged = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"].shape-pill').length`);
  assert.equal(shapeChanged, 1, "Contextual Cmd+K shape command must switch selected card to pill");

  // 2. StageFrame.pinned lock toggle + full autoLayout preserves locked frame 0px
  const pinFixture = {
    name: "底框锁定测试",
    schemaVersion: 2,
    root: {
      nodes: [
        { id: "p1", html: "<p>锁卡一</p>", title: "锁卡一", x: 40, y: 60, frameId: "f-lock", weight: 1, flow: "active", done: false, children: { nodes: [], edges: [] } },
        { id: "p2", html: "<p>锁卡二</p>", title: "锁卡二", x: 240, y: 90, frameId: "f-lock", weight: 0, flow: "fuzzy", done: false, children: { nodes: [], edges: [] } },
        { id: "u1", html: "<p>待整理主卡</p>", title: "待整理主卡", x: 80, y: 100, weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
        { id: "u2", html: "<p>待整理子卡</p>", title: "待整理子卡", x: 300, y: 130, weight: 0, flow: "none", done: true, children: { nodes: [], edges: [] } },
      ],
      edges: [
        { id: "ep", from: "p1", to: "p2" },
        { id: "eu", from: "u1", to: "u2" },
      ],
      frames: [{ id: "f-lock", title: "固定空间", x: 12, y: 16, w: 420, h: 180, tint: "sky" }],
    },
  };
  const pinBoard = await seedFixtureBoard(baseUrl, (id) => ({
    id,
    archived: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...pinFixture,
  }));
  await ensureDesktopBoard(cdp, baseUrl, pinBoard.id);

  // Hover frame bar & click pin button
  const pinPos = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-testid="stage-frame-bar"]');
    const btn = document.querySelector('[data-testid="stage-frame-pin"]');
    if (!bar || !btn) return null;
    const br = bar.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    return { bx: Math.round(br.left + br.width / 2), by: Math.round(br.top + br.height / 2), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(pinPos, "StageFrame pin button must exist");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pinPos.bx, y: pinPos.by });
  await sleep(100);
  await cdp.eval(`document.querySelector('[data-testid="stage-frame-pin"]')?.click()`);
  await sleep(150);

  const beforeLayout = await cdp.eval(`(() => {
    const f = document.querySelector('[data-frame-id="f-lock"]');
    const p1 = document.querySelector('[data-node-id="p1"]');
    const p2 = document.querySelector('[data-node-id="p2"]');
    return {
      pinned: f?.getAttribute('data-pinned'),
      fx: f?.style.left, fy: f?.style.top,
      p1x: p1?.style.left, p1y: p1?.style.top,
      p2x: p2?.style.left, p2y: p2?.style.top,
    };
  })()`);
  assert.equal(beforeLayout.pinned, "true", "StageFrame must expose data-pinned=true after locking");

  await cdp.eval(`document.querySelector('[data-testid="topbar-layout-btn"]')?.click()`);
  await sleep(360);

  const afterLayout = await cdp.eval(`(() => {
    const f = document.querySelector('[data-frame-id="f-lock"]');
    const p1 = document.querySelector('[data-node-id="p1"]');
    const p2 = document.querySelector('[data-node-id="p2"]');
    const u1 = document.querySelector('[data-node-id="u1"]');
    const u2 = document.querySelector('[data-node-id="u2"]');
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const fr = f.getBoundingClientRect();
    return {
      fx: f?.style.left, fy: f?.style.top,
      p1x: p1?.style.left, p1y: p1?.style.top,
      p2x: p2?.style.left, p2y: p2?.style.top,
      u1Hit: overlap(u1.getBoundingClientRect(), fr),
      u2Hit: overlap(u2.getBoundingClientRect(), fr),
    };
  })()`);
  assert.equal(afterLayout.fx, beforeLayout.fx, "Pinned StageFrame X must remain 0px moved after full autoLayout");
  assert.equal(afterLayout.fy, beforeLayout.fy, "Pinned StageFrame Y must remain 0px moved after full autoLayout");
  assert.equal(afterLayout.p1x, beforeLayout.p1x, "Pinned member p1 X must remain frozen");
  assert.equal(afterLayout.p2y, beforeLayout.p2y, "Pinned member p2 Y must remain frozen");
  assert.equal(afterLayout.u1Hit, false, "Unlocked card u1 must clear pinned StageFrame after autoLayout");
  assert.equal(afterLayout.u2Hit, false, "Unlocked card u2 must clear pinned StageFrame after autoLayout");

  shots.desktopPinnedFrame = await cdp.screenshot(path.join(screenshotsDir, "desktop-kb-pinned-frame.png"));

  // 3. Zero-line StageFrame flow: G creates side-by-side empty frames -> dblclick inside -> Enter stacks in-frame -> single-card G framing
  const resStage = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "无连线底框流测试" }),
  });
  const { board: stageBoard } = await resStage.json();
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(stageBoard.id)}` });
  await cdp.waitForSelector(".df-stage", 5000);
  await sleep(240);

  // Press G on empty canvas -> creates 1st empty StageFrame & focuses title input
  await pressKey("g");
  await cdp.waitForSelector('[data-testid="stage-frame-title-input"]', 3000);
  await cdp.send("Input.insertText", { text: "现状" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  // Press G again -> creates 2nd empty StageFrame horizontally side-by-side & top-aligned
  await pressKey("g");
  await cdp.waitForSelector('[data-testid="stage-frame-title-input"]', 3000);
  await cdp.send("Input.insertText", { text: "推进中" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  const twoFramesCheck = await cdp.eval(`(() => {
    const frames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]'));
    if (frames.length !== 2) return { count: frames.length };
    const r0 = frames[0].getBoundingClientRect();
    const r1 = frames[1].getBoundingClientRect();
    return {
      count: 2,
      f0Id: frames[0].getAttribute('data-frame-id'),
      f0Center: { x: Math.round(r0.left + r0.width / 2), y: Math.round(r0.top + r0.height * 0.55) },
      r0: { left: Math.round(r0.left), top: Math.round(r0.top), right: Math.round(r0.right), bottom: Math.round(r0.bottom) },
      r1: { left: Math.round(r1.left), top: Math.round(r1.top), right: Math.round(r1.right), bottom: Math.round(r1.bottom) },
    };
  })()`);
  assert.equal(twoFramesCheck.count, 2, "Pressing G twice on empty canvas must create 2 empty StageFrames");
  assert.ok(twoFramesCheck.r1.left > twoFramesCheck.r0.right + 10, `2nd empty frame must sit to the right of 1st (${JSON.stringify(twoFramesCheck)})`);
  assert.ok(Math.abs(twoFramesCheck.r1.top - twoFramesCheck.r0.top) <= 2, `Consecutive empty frames must be top-aligned (${JSON.stringify(twoFramesCheck)})`);

  // Double-click inside 1st frame -> create Card 1 -> Enter commits -> Enter stacks Card 2 STILL inside 1st frame with 0 edges
  const f0Pt = twoFramesCheck.f0Center;
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: f0Pt.x, y: f0Pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: f0Pt.x, y: f0Pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: f0Pt.x, y: f0Pt.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: f0Pt.x, y: f0Pt.y, button: "left", clickCount: 2 });
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await cdp.send("Input.insertText", { text: "梳理现状一" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  await pressKey("Enter");
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await cdp.send("Input.insertText", { text: "梳理现状二" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  // Also test single-card framing via G on a standalone card below:
  const loosePt = { x: twoFramesCheck.r0.left + 80, y: Math.min(760, twoFramesCheck.r0.bottom + 140) };
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: loosePt.x, y: loosePt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: loosePt.x, y: loosePt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: loosePt.x, y: loosePt.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: loosePt.x, y: loosePt.y, button: "left", clickCount: 2 });
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await cdp.send("Input.insertText", { text: "独立卡先写" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  // Press G on that single selected card -> wraps into 3rd StageFrame, clears card selection so no action bar obscures the title
  await pressKey("g");
  await cdp.waitForSelector('[data-testid="stage-frame-title-input"]', 3000);
  await sleep(80);
  const renameLayoutAudit = await cdp.eval(`(() => {
    const input = document.querySelector('[data-testid="stage-frame-title-input"]');
    const frame = input?.closest('[data-testid="stage-frame"]');
    const memberCard = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).find((el) =>
      (el.textContent || '').includes('独立卡先写')
    );
    const bars = document.querySelectorAll('[data-testid="node-action-bar"]').length;
    const selected = document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length;
    if (!input || !frame || !memberCard) return { ok: false, bars, selected };
    const ir = input.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    const cr = memberCard.getBoundingClientRect();
    return {
      ok: true,
      bars,
      selected,
      inputInFrameX: ir.left >= fr.left && ir.right <= fr.right - 4,
      inputAboveCard: ir.bottom <= cr.top - 4,
      ir: { left: Math.round(ir.left), top: Math.round(ir.top), right: Math.round(ir.right), bottom: Math.round(ir.bottom) },
      fr: { left: Math.round(fr.left), top: Math.round(fr.top), right: Math.round(fr.right), bottom: Math.round(fr.bottom) },
      cr: { left: Math.round(cr.left), top: Math.round(cr.top), right: Math.round(cr.right), bottom: Math.round(cr.bottom) },
    };
  })()`);
  assert.equal(renameLayoutAudit.bars, 0, "NodeActionBar must not show while renaming newly created StageFrame");
  assert.equal(renameLayoutAudit.selected, 0, "Single-card framing must clear card selection during rename");
  assert.equal(renameLayoutAudit.ok, true, `Rename audit elements missing: ${JSON.stringify(renameLayoutAudit)}`);
  assert.equal(renameLayoutAudit.inputInFrameX, true, `Frame title input must stay inside narrow frame borders: ${JSON.stringify(renameLayoutAudit)}`);
  assert.equal(renameLayoutAudit.inputAboveCard, true, `Frame title input must clear member card below (zero overlap): ${JSON.stringify(renameLayoutAudit)}`);
  shots.desktopSingleFrameRename = await cdp.screenshot(path.join(screenshotsDir, "desktop-kb-single-frame-rename.png"));
  await cdp.send("Input.insertText", { text: "后起底框" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(160);

  // After committing frame title, card selection & NodeActionBar must stay clear so the new title is never obscured
  const postRenameState = await cdp.eval(`(() => {
    const memberCard = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).find((el) =>
      (el.textContent || '').includes('独立卡先写')
    );
    const cr = memberCard?.getBoundingClientRect();
    return {
      bars: document.querySelectorAll('[data-testid="node-action-bar"]').length,
      selected: document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length,
      cardPt: cr ? { x: Math.round(cr.left + cr.width / 2), y: Math.round(cr.top + cr.height / 2) } : null,
    };
  })()`);
  assert.equal(postRenameState.bars, 0, "Committing StageFrame title must NOT pop up NodeActionBar over the title");
  assert.equal(postRenameState.selected, 0, "Committing StageFrame title must keep card unselected");
  assert.ok(postRenameState.cardPt, "Framed card rect must exist after title commit");
  shots.desktopSingleFrameCommitted = await cdp.screenshot(path.join(screenshotsDir, "desktop-kb-single-frame-committed.png"));

  // Click card inside "后起底框" -> press Enter to stack a 2nd card inside the same frame
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: postRenameState.cardPt.x, y: postRenameState.cardPt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: postRenameState.cardPt.x, y: postRenameState.cardPt.y, button: "left", clickCount: 1 });
  await sleep(120);
  await pressKey("Enter");
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 3000);
  await cdp.send("Input.insertText", { text: "紧跟第二条" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(180);

  const stageFlowAudit = await cdp.eval(`(() => {
    const frames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]'));
    const nodes = Array.from(document.querySelectorAll('[data-testid="canvas-node"]'));
    const edges = document.querySelectorAll('.df-edge-vis').length;
    const f0Rect = frames[0]?.getBoundingClientRect();
    const f2Rect = frames[2]?.getBoundingClientRect();
    const inside = (nr, fr) => Boolean(nr && fr && nr.left >= fr.left && nr.right <= fr.right && nr.top >= fr.top && nr.bottom <= fr.bottom);
    const n0 = nodes[0]?.getBoundingClientRect();
    const n1 = nodes[1]?.getBoundingClientRect();
    const n2 = nodes[2]?.getBoundingClientRect();
    const n3 = nodes[3]?.getBoundingClientRect();
    return {
      frameCount: frames.length,
      nodeCount: nodes.length,
      edges,
      n0InF0: inside(n0, f0Rect),
      n1InF0: inside(n1, f0Rect),
      n0n1AlignedX: Boolean(n0 && n1 && Math.abs(n0.left - n1.left) <= 2),
      n2InF2: inside(n2, f2Rect),
      n3InF2: inside(n3, f2Rect),
      n2n3AlignedX: Boolean(n2 && n3 && Math.abs(n2.left - n3.left) <= 2),
    };
  })()`);
  assert.equal(stageFlowAudit.frameCount, 3, `Expected 3 StageFrames, got ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.nodeCount, 4, `Expected 4 stacked cards, got ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.edges, 0, `No-line StageFrame flow must create 0 edges, got ${stageFlowAudit.edges}`);
  assert.equal(stageFlowAudit.n0InF0, true, `Card 1 must stay inside 1st frame: ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.n1InF0, true, `Enter-stacked Card 2 must stay inside 1st frame: ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.n0n1AlignedX, true, `Stacked cards in 1st frame must left-align: ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.n2InF2, true, `Single-framed card must stay inside 3rd frame: ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.n3InF2, true, `Post-rename Enter Card 4 must stay inside 3rd frame: ${JSON.stringify(stageFlowAudit)}`);
  assert.equal(stageFlowAudit.n2n3AlignedX, true, `Stacked cards in 3rd frame must left-align: ${JSON.stringify(stageFlowAudit)}`);

  shots.desktopStageFlow = await cdp.screenshot(path.join(screenshotsDir, "desktop-kb-stage-flow.png"));
  return { firstEdit, extCount, shrunkCount, edgesBefore, edgesAfter, shapeChanged, afterLayout, stageFlowAudit };
}
