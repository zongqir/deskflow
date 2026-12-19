import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";

export async function runDesktopExecutionSuite({ cdp, screenshotsDir, shots }) {
  // Round 2 Desktop Execution Panel real-browser gate (Plan 2-A: 0px CLS + nested penetration + jump + live done)
  const beforeExecOpen = await cdp.eval(`(() => {
    const s = document.querySelector('.df-stage')?.getBoundingClientRect();
    const hot = document.querySelector('[data-node-id="m-hot"]')?.getBoundingClientRect();
    return {
      stageW: s ? Math.round(s.width) : 0,
      hotLeft: hot ? Math.round(hot.left) : 0,
      hotTop: hot ? Math.round(hot.top) : 0,
    };
  })()`);
  await cdp.eval(`document.querySelector('[data-testid="topbar-exec-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="execution-panel"]');
  await sleep(220);
  const execState = await cdp.eval(`(() => {
    const s = document.querySelector('.df-stage')?.getBoundingClientRect();
    const hot = document.querySelector('[data-node-id="m-hot"]')?.getBoundingClientRect();
    const panelRect = document.querySelector('[data-testid="execution-panel"]')?.getBoundingClientRect();
    const hudRect = document.querySelector('[data-testid="canvas-viewport-hud"]')?.getBoundingClientRect();
    const items = Array.from(document.querySelectorAll('[data-testid="exec-item"]')).map(el => ({
      id: el.getAttribute('data-node-id'),
      bucket: el.getAttribute('data-bucket'),
      nested: el.getAttribute('data-nested'),
      text: el.textContent?.trim() || '',
    }));
    return {
      stageW: s ? Math.round(s.width) : 0,
      hotLeft: hot ? Math.round(hot.left) : 0,
      hotTop: hot ? Math.round(hot.top) : 0,
      panelBottom: panelRect ? Math.round(panelRect.bottom) : 9999,
      hudTop: hudRect ? Math.round(hudRect.top) : 0,
      items,
    };
  })()`);
  assert.equal(execState.stageW, beforeExecOpen.stageW, "Opening ExecutionPanel must keep stage width unchanged (CLS=0)");
  assert.equal(execState.hotLeft, beforeExecOpen.hotLeft, "Opening ExecutionPanel must cause 0px horizontal card shift");
  assert.equal(execState.hotTop, beforeExecOpen.hotTop, "Opening ExecutionPanel must cause 0px vertical card shift");
  assert.ok(
    execState.panelBottom <= execState.hudTop - 4,
    `ExecutionPanel must clear bottom-right ViewportHud without overlap (panelBottom=${execState.panelBottom}, hudTop=${execState.hudTop})`
  );
  const nestedHot2 = execState.items.find((i) => i.id === "m-hot-2");
  assert.ok(nestedHot2, `Nested sub-canvas card m-hot-2 must bubble into ExecutionPanel: ${JSON.stringify(execState.items)}`);
  assert.equal(nestedHot2.bucket, "clarify");
  assert.equal(nestedHot2.nested, "true");
  assert.ok(nestedHot2.text.includes("线上报警根因排查"), `Nested item must show parent breadcrumb trail: ${nestedHot2.text}`);
  assert.equal(execState.items.filter((i) => i.id === "m-hot").length, 1, "Urgent parent m-hot must appear once (no duplication)");
  assert.equal(execState.items.some((i) => i.id === "m-low" || i.id === "m-done"), false, "Receded/done cards must not appear in ExecutionPanel");
  shots.desktopExecPanel = await cdp.screenshot(path.join(screenshotsDir, "desktop-06g-exec-panel.png"));

  // Click nested m-hot-2 -> jump into sub-canvas & select & ensure zero occlusion by right panel
  await cdp.eval(`document.querySelector('[data-testid="exec-item"][data-node-id="m-hot-2"] .df-exec-main')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"][data-node-id="m-hot-2"]');
  await sleep(260);
  const jumpCheck = await cdp.eval(`(() => {
    const card = document.querySelector('[data-testid="canvas-node"][data-node-id="m-hot-2"]');
    const panel = document.querySelector('[data-testid="execution-panel"]');
    const cr = card?.getBoundingClientRect();
    const pr = panel?.getBoundingClientRect();
    return {
      selected: card?.classList.contains('selected') ?? false,
      cardRight: cr ? Math.round(cr.right) : 9999,
      panelLeft: pr ? Math.round(pr.left) : 0,
    };
  })()`);
  assert.equal(jumpCheck.selected, true, "Jumping from ExecutionPanel must select target card m-hot-2");
  assert.ok(
    jumpCheck.cardRight < jumpCheck.panelLeft - 12,
    `Jumped card must land cleanly left of ExecutionPanel (cardRight=${jumpCheck.cardRight}, panelLeft=${jumpCheck.panelLeft})`
  );

  // Direct done toggle in ExecutionPanel updates list live, then undo & restore root layer
  await cdp.eval(`document.querySelector('[data-testid="exec-item"][data-node-id="m-hot-2"] [data-testid="exec-done-btn"]')?.click()`);
  await sleep(160);
  const afterExecDone = await cdp.eval(`Boolean(document.querySelector('[data-testid="exec-item"][data-node-id="m-hot-2"]'))`);
  assert.equal(afterExecDone, false, "Completing item directly in ExecutionPanel must remove it from active list live");
  await cdp.eval(`document.querySelector('.df-toast-undo')?.click()`);
  await sleep(180);
  const afterExecUndo = await cdp.eval(`Boolean(document.querySelector('[data-testid="exec-item"][data-node-id="m-hot-2"]'))`);
  assert.equal(afterExecUndo, true, "Undoing completion from toast must restore m-hot-2 in ExecutionPanel");
  await cdp.eval(`document.querySelector('[data-crumb-depth="0"]')?.click()`);
  await sleep(200);

  // Round 3 Cross-Board Workspace Triage gate (Plan 3-A 本盘|全空间 + Valve 3-V1 + cross-board jump)
  const segBefore = await cdp.eval(`(() => {
    const seg = document.querySelector('.df-exec-scope-seg');
    const thumb = seg?.querySelector('.df-seg-thumb');
    const active = seg?.querySelector('[data-seg-active="true"]');
    const sr = seg?.getBoundingClientRect();
    const tr = thumb?.getBoundingClientRect();
    const ar = active?.getBoundingClientRect();
    return {
      measured: seg?.getAttribute('data-thumb-measured') === 'true',
      segW: sr ? Math.round(sr.width) : 0,
      thumbDx: tr && ar ? Math.abs(tr.left - ar.left) : 99,
      thumbDw: tr && ar ? Math.abs(tr.width - ar.width) : 99,
      thumbLeft: tr ? tr.left : 0,
    };
  })()`);
  assert.equal(segBefore.measured, true, "ExecutionPanel segmented control must measure sliding thumb");
  assert.ok(segBefore.thumbDx <= 1.5 && segBefore.thumbDw <= 1.5, `Sliding thumb must align with active tab before switch (${JSON.stringify(segBefore)})`);
  await cdp.eval(`document.querySelector('[data-testid="exec-scope-workspace"]')?.click()`);
  await cdp.waitForSelector('[data-testid="execution-panel"][data-scope="workspace"]');
  await sleep(320);
  const segAfter = await cdp.eval(`(() => {
    const seg = document.querySelector('.df-exec-scope-seg');
    const thumb = seg?.querySelector('.df-seg-thumb');
    const active = seg?.querySelector('[data-testid="exec-scope-workspace"]');
    const sr = seg?.getBoundingClientRect();
    const tr = thumb?.getBoundingClientRect();
    const ar = active?.getBoundingClientRect();
    return {
      segW: sr ? Math.round(sr.width) : 0,
      thumbDx: tr && ar ? Math.abs(tr.left - ar.left) : 99,
      thumbDw: tr && ar ? Math.abs(tr.width - ar.width) : 99,
      thumbLeft: tr ? tr.left : 0,
    };
  })()`);
  assert.equal(segAfter.segW, segBefore.segW, `Segmented control must keep 0px width jitter on tab switch (${segBefore.segW} -> ${segAfter.segW})`);
  assert.ok(segAfter.thumbLeft > segBefore.thumbLeft + 10, `Sliding thumb must glide right to workspace tab (${segBefore.thumbLeft} -> ${segAfter.thumbLeft})`);
  assert.ok(segAfter.thumbDx <= 1.5 && segAfter.thumbDw <= 1.5, `Sliding thumb must settle onto workspace tab (${JSON.stringify(segAfter)})`);
  const wsCheck = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('[data-testid="exec-item"]')).map(el => ({
      boardId: el.getAttribute('data-board-id'),
      id: el.getAttribute('data-node-id'),
      bucket: el.getAttribute('data-bucket'),
      text: el.textContent?.trim() || '',
    }));
    const valveNote = document.querySelector('[data-testid="exec-valve-note"]')?.textContent?.trim() || '';
    const summary = document.querySelector('[data-testid="exec-summary"]')?.textContent?.trim() || '';
    return { items, valveNote, summary };
  })()`);
  const wsBoardIds = new Set(wsCheck.items.map((i) => i.boardId));
  assert.ok(wsBoardIds.size >= 2, `Workspace triage must aggregate multiple active boards: ${JSON.stringify(wsCheck)}`);
  const crossBottleneck = wsCheck.items.find((i) => i.id === "s-0-root");
  assert.ok(crossBottleneck && crossBottleneck.bucket === "actionable", `Cross-board bottleneck s-0-root must surface in workspace actionable: ${JSON.stringify(wsCheck.items)}`);
  assert.equal(wsCheck.items.some((i) => i.id === "t-p4"), false, "Scheme C must keep unmarked multi-child container t-p4 out of workspace triage bottlenecks");
  assert.equal(wsCheck.items.some((i) => i.id === "t-p2" || i.id === "t-p5"), false, "Valve 3-V1 must filter out low-signal unstarred drafts from workspace triage");
  assert.ok(wsCheck.valveNote.includes("hidden") || wsCheck.valveNote.includes("已过滤"), `Workspace triage must show Valve 3-V1 note: "${wsCheck.valveNote}"`);
  shots.desktopExecWorkspace = await cdp.screenshot(path.join(screenshotsDir, "desktop-06h-exec-workspace.png"));

  // Click cross-board item s-0-root -> switches to stressBoard, selects s-0-root cleanly left of panel
  await cdp.eval(`document.querySelector('[data-testid="exec-item"][data-node-id="s-0-root"] .df-exec-main')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"][data-node-id="s-0-root"]');
  await sleep(260);
  const crossJump = await cdp.eval(`(() => {
    const card = document.querySelector('[data-testid="canvas-node"][data-node-id="s-0-root"]');
    const panel = document.querySelector('[data-testid="execution-panel"]');
    const cr = card?.getBoundingClientRect();
    const pr = panel?.getBoundingClientRect();
    return {
      selected: card?.classList.contains('selected') ?? false,
      panelStillOpen: Boolean(panel),
      cardRight: cr ? Math.round(cr.right) : 9999,
      panelLeft: pr ? Math.round(pr.left) : 0,
    };
  })()`);
  assert.equal(crossJump.selected, true, "Cross-board jump from workspace triage must select s-0-root");
  assert.equal(crossJump.panelStillOpen, true, "Cross-board jump must keep ExecutionPanel open for continuous triage");
  assert.ok(crossJump.cardRight < crossJump.panelLeft - 12, `Cross-board jumped card must not be occluded by panel: ${JSON.stringify(crossJump)}`);

  // Jump back to mixedBoard via m-cr in workspace triage, test Structure Outline tab, then reset scope & close
  await cdp.eval(`document.querySelector('[data-testid="exec-item"][data-node-id="m-cr"] .df-exec-main')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"][data-node-id="m-cr"]');
  await sleep(240);

  // Whole-board Structure Outline tab: stage groups, recursive sub-canvas expansion, preset folding & cross-layer jump
  await cdp.eval(`document.querySelector('[data-testid="exec-scope-outline"]')?.click()`);
  await cdp.waitForSelector('[data-testid="outline-tree"]');
  await sleep(180);
  const outlineInitial = await cdp.eval(`(() => {
    const panel = document.querySelector('[data-testid="execution-panel"]');
    const rows = Array.from(document.querySelectorAll('[data-testid="outline-row"]')).map(el => ({
      id: el.getAttribute('data-row-id'),
      kind: el.getAttribute('data-row-kind'),
      nodeId: el.getAttribute('data-node-id'),
      origin: el.getAttribute('data-origin'),
      depth: Number(el.getAttribute('data-depth')),
      text: el.textContent?.trim() || '',
    }));
    const doneToggleText = document.querySelector('[data-testid="outline-done-toggle"]')?.textContent?.trim() || '';
    const foldBtns = Array.from(document.querySelectorAll('[data-testid^="outline-fold-"]')).map(b => b.getAttribute('data-testid'));
    return {
      scope: panel?.getAttribute('data-scope') || '',
      rows,
      doneToggleText,
      foldBtns,
    };
  })()`);
  assert.equal(outlineInitial.scope, "outline", "Clicking 结构 tab must switch panel data-scope to outline");
  assert.ok(
    outlineInitial.rows.some((r) => r.kind === "stage" && r.text.includes("需求与评审") && !r.text.endsWith("0")),
    `Structure outline must group cards inside 需求与评审 stage (non-zero count): ${JSON.stringify(outlineInitial.rows)}`
  );
  assert.ok(
    outlineInitial.rows.some((r) => r.kind === "stage" && r.text.includes("日常推进") && !r.text.endsWith("0")),
    `Structure outline must group cards inside 日常推进 stage (non-zero count): ${JSON.stringify(outlineInitial.rows)}`
  );
  assert.ok(
    outlineInitial.rows.some((r) => r.nodeId === "m-hot-1" && r.origin === "subcanvas"),
    `Structure outline must reveal sub-canvas root m-hot-1 with subcanvas origin: ${JSON.stringify(outlineInitial.rows)}`
  );
  assert.ok(
    outlineInitial.rows.some((r) => r.nodeId === "m-hot-2"),
    `Structure outline must penetrate sub-canvas tree to m-hot-2: ${JSON.stringify(outlineInitial.rows)}`
  );
  assert.equal(
    outlineInitial.rows.some((r) => r.nodeId === "m-done"),
    false,
    "Completed leaf m-done must be folded into bottom 已了结 section"
  );
  assert.ok(outlineInitial.doneToggleText.includes("Done") || outlineInitial.doneToggleText.includes("已了结"), `Outline must show collapsible Done section: "${outlineInitial.doneToggleText}"`);
  shots.desktopOutlinePanel = await cdp.screenshot(path.join(screenshotsDir, "desktop-06i-outline-panel.png"));

  // Preset folding: 仅阶段 -> 骨架 -> 全展
  await cdp.eval(`document.querySelector('[data-testid="outline-fold-stages"]')?.click()`);
  await sleep(100);
  const stagesOnly = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="outline-row"]')).map(el => el.getAttribute('data-row-kind'))`);
  assert.ok(
    stagesOnly.length >= 2 && stagesOnly.every((k) => k === "stage"),
    `仅阶段 preset must collapse all cards under stage headers: ${JSON.stringify(stagesOnly)}`
  );

  await cdp.eval(`document.querySelector('[data-testid="outline-fold-skeleton"]')?.click()`);
  await sleep(100);
  const skeletonNodes = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="outline-row"]')).map(el => el.getAttribute('data-node-id')).filter(Boolean)`);
  assert.ok(skeletonNodes.includes("m-hot"), `骨架 preset must show top-level card m-hot: ${JSON.stringify(skeletonNodes)}`);
  assert.equal(skeletonNodes.includes("m-hot-2"), false, `骨架 preset must hide nested m-hot-2: ${JSON.stringify(skeletonNodes)}`);

  await cdp.eval(`document.querySelector('[data-testid="outline-fold-all"]')?.click()`);
  await sleep(100);
  const allExpandedNodes = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="outline-row"]')).map(el => el.getAttribute('data-node-id')).filter(Boolean)`);
  assert.ok(allExpandedNodes.includes("m-hot-2"), `全展 preset must restore nested m-hot-2: ${JSON.stringify(allExpandedNodes)}`);

  // Click same-layer card m-biz in outline -> verify silky uninterrupted multi-frame camera glide
  const sameLayerGlide = await cdp.eval(`(async () => {
    const stage = document.querySelector('.df-stage');
    const world = document.querySelector('.df-nodes-world');
    const grid = document.querySelector('.df-stage-grid');
    const readTx = () => {
      const m = (world?.style.transform || '').match(/translate(?:3d)?\\(([\\-\\d.]+)px,\\s*([\\-\\d.]+)px/);
      return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : { x: 0, y: 0 };
    };
    const startPos = readTx();
    const startGridSize = grid?.style.backgroundSize || '';
    document.querySelector('[data-testid="outline-row"][data-node-id="m-biz"] .df-ol-main')?.click();
    const samples = [];
    let midGlidingSeen = false;
    let movingDropMidFlight = false;
    let gridSizeRepaints = 0;
    let prevGridSize = startGridSize;
    await new Promise((resolve) => {
      const t0 = performance.now();
      const step = () => {
        const moving = stage?.classList.contains('is-viewport-moving') ?? false;
        const gliding = stage?.classList.contains('is-camera-gliding') ?? false;
        if (gliding) midGlidingSeen = true;
        if (midGlidingSeen && gliding && !moving) movingDropMidFlight = true;
        const gs = grid?.style.backgroundSize || '';
        if (gliding && gs !== prevGridSize) {
          gridSizeRepaints += 1;
          prevGridSize = gs;
        }
        samples.push({ t: Math.round(performance.now() - t0), ...readTx(), gliding, moving });
        if (performance.now() - t0 < 520) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    const endPos = readTx();
    const totalDist = Math.hypot(endPos.x - startPos.x, endPos.y - startPos.y);
    const firstMoved = samples.find((s) => Math.hypot(s.x - startPos.x, s.y - startPos.y) > 0.5);
    const firstJumpRatio =
      firstMoved && totalDist > 10
        ? Number((Math.hypot(firstMoved.x - startPos.x, firstMoved.y - startPos.y) / totalDist).toFixed(3))
        : 0;
    const distinctMovingFrames = new Set(
      samples.filter((s) => s.gliding).map((s) => Math.round(s.x) + ',' + Math.round(s.y))
    ).size;
    const settledGliding = stage?.classList.contains('is-camera-gliding') ?? true;
    const settledMoving = stage?.classList.contains('is-viewport-moving') ?? true;
    return {
      totalDist: Math.round(totalDist),
      midGlidingSeen,
      movingDropMidFlight,
      gridSizeRepaints,
      firstJumpRatio,
      distinctMovingFrames,
      settledGliding,
      settledMoving,
    };
  })()`);
  assert.ok(sameLayerGlide.totalDist > 40, `Expected meaningful pan distance to m-biz: ${JSON.stringify(sameLayerGlide)}`);
  assert.equal(sameLayerGlide.midGlidingSeen, true, `Camera glide must enter is-camera-gliding state: ${JSON.stringify(sameLayerGlide)}`);
  assert.equal(sameLayerGlide.movingDropMidFlight, false, `GPU moving layer must not tear down mid-flight: ${JSON.stringify(sameLayerGlide)}`);
  assert.equal(sameLayerGlide.gridSizeRepaints, 0, `Grid backgroundSize must not repaint during camera glide: ${JSON.stringify(sameLayerGlide)}`);
  assert.ok(sameLayerGlide.firstJumpRatio < 0.3, `First animated frame must not teleport (>30% jump): ${JSON.stringify(sameLayerGlide)}`);
  assert.ok(sameLayerGlide.distinctMovingFrames >= 6, `Camera glide must render smooth multi-frame motion: ${JSON.stringify(sameLayerGlide)}`);
  assert.equal(sameLayerGlide.settledGliding, false, `is-camera-gliding must release cleanly on settle: ${JSON.stringify(sameLayerGlide)}`);
  assert.equal(sameLayerGlide.settledMoving, false, `is-viewport-moving must release cleanly on settle: ${JSON.stringify(sameLayerGlide)}`);

  // Click nested sub-canvas item m-hot-2 in outline -> cross-layer jump & zero panel occlusion
  await cdp.eval(`document.querySelector('[data-testid="outline-row"][data-node-id="m-hot-2"] .df-ol-main')?.click()`);
  await cdp.waitForSelector('[data-testid="canvas-node"][data-node-id="m-hot-2"]');
  await sleep(240);
  const outlineJump = await cdp.eval(`(() => {
    const card = document.querySelector('[data-testid="canvas-node"][data-node-id="m-hot-2"]');
    const panel = document.querySelector('[data-testid="execution-panel"]');
    const row = document.querySelector('[data-testid="outline-row"][data-node-id="m-hot-2"]');
    const cr = card?.getBoundingClientRect();
    const pr = panel?.getBoundingClientRect();
    return {
      cardSelected: card?.classList.contains('selected') ?? false,
      rowSelected: row?.getAttribute('data-selected') === 'true',
      cardRight: cr ? Math.round(cr.right) : 9999,
      panelLeft: pr ? Math.round(pr.left) : 0,
    };
  })()`);
  assert.equal(outlineJump.cardSelected, true, "Outline click must select nested card m-hot-2 on canvas");
  assert.equal(outlineJump.rowSelected, true, "Outline row must highlight active selected card bidirectionally");
  assert.ok(
    outlineJump.cardRight < outlineJump.panelLeft - 12,
    `Outline jumped card must land cleanly left of panel: ${JSON.stringify(outlineJump)}`
  );
  await cdp.eval(`document.querySelector('[data-crumb-depth="0"]')?.click()`);
  await sleep(200);

  await cdp.eval(`document.querySelector('[data-testid="exec-scope-board"]')?.click()`);
  await sleep(100);
  await cdp.eval(`document.querySelector('[data-testid="execution-panel-close"]')?.click()`);
  await sleep(140);
  const execClosed = await cdp.eval(`!document.querySelector('[data-testid="execution-panel"]')`);
  assert.equal(execClosed, true, "Close button must dismiss ExecutionPanel");

  // Keyboard flow regression: Ctrl+\ toggles ExecutionPanel; 1/4/0 orb shortcuts toggle card flags; sweptLog visible in Outline; dialog a11y
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "\\", code: "Backslash", modifiers: 2, windowsVirtualKeyCode: 220 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "\\", code: "Backslash", modifiers: 2, windowsVirtualKeyCode: 220 });
  await cdp.waitForSelector('[data-testid="execution-panel"]', 3000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "\\", code: "Backslash", modifiers: 2, windowsVirtualKeyCode: 220 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "\\", code: "Backslash", modifiers: 2, windowsVirtualKeyCode: 220 });
  await sleep(140);
  assert.equal(
    await cdp.eval(`!document.querySelector('[data-testid="execution-panel"]')`),
    true,
    "Ctrl+\\ must toggle ExecutionPanel closed"
  );

  // Sweep done item (m-done) via quiet overflow menu -> outline view reveals sweptLog weekly review section, then undo restores clean fixture
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-sweep-done-btn"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-sweep-done-btn"]')?.click()`);
  await sleep(180);
  await cdp.eval(`document.querySelector('[data-testid="topbar-exec-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="execution-panel"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="exec-scope-outline"]')?.click()`);
  await cdp.waitForSelector('[data-testid="outline-swept-toggle"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="outline-swept-toggle"]')?.click()`);
  await cdp.waitForSelector('[data-testid="outline-swept-row"]', 3000);
  const sweptCount = await cdp.eval(`document.querySelectorAll('[data-testid="outline-swept-row"]').length`);
  assert.ok(sweptCount >= 1, `Swept log section must list swept done cards, got ${sweptCount}`);
  await cdp.eval(`document.querySelector('[data-testid="exec-scope-board"]')?.click()`);
  await cdp.eval(`document.querySelector('[data-testid="execution-panel-close"]')?.click()`);
  await sleep(120);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 });
  await sleep(180);

  // Single-key optical orb shortcuts (1=core, 4=fuzzy, 0=reset) on selected non-blank card m-cr
  const crPt = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="m-cr"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(crPt, "m-cr must be visible for orb shortcut test");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: crPt.x, y: crPt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: crPt.x, y: crPt.y, button: "left", clickCount: 1 });
  await sleep(100);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "1", code: "Digit1", windowsVirtualKeyCode: 49 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "1", code: "Digit1", windowsVirtualKeyCode: 49 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "4", code: "Digit4", windowsVirtualKeyCode: 52 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "4", code: "Digit4", windowsVirtualKeyCode: 52 });
  await sleep(120);
  const afterOrbKeys = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="m-cr"]');
    return { weight: el?.getAttribute('data-weight'), flow: el?.getAttribute('data-flow') };
  })()`);
  assert.deepEqual(afterOrbKeys, { weight: "1", flow: "fuzzy" }, "Keys 1 & 4 must attach core + fuzzy orbs");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "0", code: "Digit0", windowsVirtualKeyCode: 48 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "0", code: "Digit0", windowsVirtualKeyCode: 48 });
  await sleep(120);
  const afterOrbReset = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="m-cr"]');
    return { weight: el?.getAttribute('data-weight'), flow: el?.getAttribute('data-flow') };
  })()`);
  assert.deepEqual(afterOrbReset, { weight: "0", flow: "none" }, "Key 0 must clear all orbs on selected card");

  // Modal dialog ARIA semantics check on CommandPalette
  await cdp.eval(`document.querySelector('[data-testid="topbar-search-btn"]')?.click()`);
  await cdp.waitForSelector('.df-cmd-panel[role="dialog"][aria-modal="true"]', 3000);
  await cdp.eval(`(async () => {
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const inp = document.querySelector('[data-testid="cmd-palette-input"]');
      if (inp && document.activeElement === inp) return;
      await new Promise(r => setTimeout(r, 20));
    }
  })()`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.eval(`(async () => {
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      if (!document.querySelector('.df-cmd-panel')) return;
      await new Promise(r => setTimeout(r, 20));
    }
  })()`);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.eval(`(document.querySelector('[data-testid="canvas-reset-view-btn"]') || document.querySelector('[data-testid="canvas-zoom-pct-btn"]'))?.click()`);
  await sleep(220);

  // Quiescent desktop orb hover-peek verification (all 4 guardrails: cold delay, warm lateral slide, 0px CLS, instant leave restore, silent when selected)
  const dockPts = await cdp.eval(`(() => {
    const pt = (sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
    };
    const blocked = document.querySelector('[data-node-id="m-data"]')?.getBoundingClientRect();
    return {
      waiting: pt('[data-testid="dock-orb-waiting"]'),
      core: pt('[data-testid="dock-orb-core"]'),
      reset: pt('[data-testid="dock-orb-reset"]'),
      cr: pt('[data-node-id="m-cr"]'),
      blockedTop: blocked ? Math.round(blocked.top) : null,
    };
  })()`);
  assert.ok(dockPts.waiting && dockPts.core && dockPts.reset && dockPts.cr && dockPts.blockedTop !== null, `Dock orb buttons & m-data/m-cr must be measurable: ${JSON.stringify(dockPts)}`);
  const readPeekState = () =>
    cdp.eval(`(() => {
      const stage = document.querySelector('.df-stage');
      const nodes = [...document.querySelectorAll('[data-testid="canvas-node"]')];
      const lit = nodes.filter((n) => !n.classList.contains('dimmed')).map((n) => n.getAttribute('data-node-id')).sort();
      const dimmed = nodes.filter((n) => n.classList.contains('dimmed')).length;
      const blocked = document.querySelector('[data-node-id="m-data"]')?.getBoundingClientRect();
      return { peek: stage?.getAttribute('data-orb-peek') ?? null, lit, dimmed, blockedTop: blocked ? Math.round(blocked.top) : null };
    })()`);

  // Guardrail #2: cold hover <280ms must not flicker/dim
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dockPts.waiting.x, y: dockPts.waiting.y });
  await sleep(100);
  const coldPeek = await readPeekState();
  assert.equal(coldPeek.peek, null, `Cold hover at 100ms must not trigger orb peek: ${JSON.stringify(coldPeek)}`);
  assert.equal(coldPeek.dimmed, 0, "Cold hover must keep 0 dimmed cards");

  // Hold >=280ms -> lights ONLY blocked card m-data with 0px CLS
  await sleep(240);
  const waitingPeek = await readPeekState();
  assert.equal(waitingPeek.peek, "waiting", `Holding hover >=280ms must activate waiting peek: ${JSON.stringify(waitingPeek)}`);
  assert.deepEqual(waitingPeek.lit, ["m-data"], `Waiting peek must light only blocked card m-data: ${JSON.stringify(waitingPeek)}`);
  assert.equal(waitingPeek.blockedTop, dockPts.blockedTop, "Orb hover-peek must introduce 0px vertical CLS");
  shots.desktopOrbPeekBlocked = await cdp.screenshot(path.join(screenshotsDir, "desktop-06j-orb-peek-blocked.png"));

  // Warm lateral slide onto core -> 0ms instant switch to core cards
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dockPts.core.x, y: dockPts.core.y });
  await sleep(60);
  const corePeek = await readPeekState();
  assert.equal(corePeek.peek, "core", `Warm lateral slide must instantly switch to core peek: ${JSON.stringify(corePeek)}`);
  assert.deepEqual(corePeek.lit, ["m-arch", "m-hot"], `Core peek must light only core cards: ${JSON.stringify(corePeek)}`);

  // Guardrail #4: leaving dock restores all cards immediately
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 24, y: 240 });
  await sleep(80);
  const leftPeek = await readPeekState();
  assert.equal(leftPeek.peek, null, `Leaving dock must immediately clear orb peek: ${JSON.stringify(leftPeek)}`);
  assert.equal(leftPeek.dimmed, 0, "Leaving dock must restore 0 dimmed cards");

  // Guardrail #1: hovering dock while a card is selected must stay completely silent
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: dockPts.cr.x, y: dockPts.cr.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dockPts.cr.x, y: dockPts.cr.y, button: "left", clickCount: 1 });
  await sleep(80);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dockPts.waiting.x, y: dockPts.waiting.y });
  await sleep(340);
  const selectedHoverPeek = await readPeekState();
  assert.equal(selectedHoverPeek.peek, null, `Orb peek must stay silent when a card is selected: ${JSON.stringify(selectedHoverPeek)}`);
  assert.equal(selectedHoverPeek.dimmed, 0, "Selected state must never trigger orb peek dimming");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 24, y: 240 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(80);

  return {};
}
