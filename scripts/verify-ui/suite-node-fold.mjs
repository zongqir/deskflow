import assert from "node:assert/strict";
import path from "node:path";
import { ensureDesktopBoard, seedFixtureBoard, sleep, waitForSaved } from "./harness.mjs";

function makeNode(id, title, x, y, extra = {}) {
  return {
    id,
    html: `<p>${title}</p>`,
    title,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

function buildNodeFoldFixtureBoard(id) {
  const now = new Date().toISOString();
  return {
    id,
    name: "节点分支折叠验收盘",
    archived: false,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    root: {
      nodes: [
        makeNode("root-a", "发布前核对", -180, -40, { weight: 1, flow: "active" }),
        makeNode("a1", "接口契约自检", 90, -120),
        makeNode("a1a", "压测报告等待", 340, -120, { flow: "waiting" }),
        makeNode("a2", "回滚演练记录", 90, 30),
        makeNode("ext", "独立审核基线", -180, 150),
        makeNode("diamond", "上线审批汇合", 340, 110),
        makeNode("b-root", "阶段收尾", -150, 330, { frameId: "f-fold" }),
        makeNode("b1", "归档文档", 130, 330, { frameId: "f-fold", done: true }),
        makeNode("b-out", "外部交接卡", 540, 330),
        makeNode("iso", "独立备忘", 540, -40),
      ],
      edges: [
        { id: "e-ra1", from: "root-a", to: "a1" },
        { id: "e-a1a", from: "a1", to: "a1a" },
        { id: "e-ra2", from: "root-a", to: "a2" },
        { id: "e-a2d", from: "a2", to: "diamond" },
        { id: "e-extd", from: "ext", to: "diamond" },
        { id: "e-br1", from: "b-root", to: "b1" },
        { id: "e-b1o", from: "b1", to: "b-out" },
      ],
      frames: [
        { id: "f-fold", title: "收口阶段", x: -200, y: 260, w: 540, h: 150, tint: "mint" },
      ],
    },
  };
}

async function clickNode(cdp, nodeId) {
  const pt = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="${nodeId}"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(pt, `Card ${nodeId} must exist to click`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await sleep(160);
  return pt;
}

export async function runNodeFoldSuite({ cdp, baseUrl, screenshotsDir, shots }) {
  const foldBoard = await seedFixtureBoard(baseUrl, buildNodeFoldFixtureBoard);
  await ensureDesktopBoard(cdp, baseUrl, foldBoard.id);
  await cdp.waitForSelector('[data-node-id="root-a"]');
  await sleep(280);

  // 1. Isolated card hides both fold & spotlight buttons
  await clickNode(cdp, "iso");
  const isoBar = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    return {
      targetId: bar?.getAttribute('data-target-node-id'),
      hasFold: Boolean(bar?.querySelector('[data-testid="node-act-fold"]')),
      hasSpotlight: Boolean(bar?.querySelector('[data-testid="node-act-spotlight"]')),
    };
  })()`);
  assert.equal(isoBar.targetId, "iso");
  assert.equal(isoBar.hasFold, false, "Isolated card must not show fold button");
  assert.equal(isoBar.hasSpotlight, false, "Isolated card must not show spotlight button");

  // 2. Select root-a -> verify action bar fold icon beside spotlight, record pre-fold box & screen position
  const preFold = await cdp.eval(`(() => {
    const ra = document.querySelector('[data-node-id="root-a"]');
    const a1 = document.querySelector('[data-node-id="a1"]');
    const raRect = ra?.getBoundingClientRect();
    return {
      w: ra?.offsetWidth ?? 0,
      h: ra?.offsetHeight ?? 0,
      rootTop: raRect ? Math.round(raRect.top) : 0,
      rootLeft: raRect ? Math.round(raRect.left) : 0,
      a1Top: a1 ? Math.round(a1.getBoundingClientRect().top) : 0,
    };
  })()`);
  await clickNode(cdp, "root-a");
  const rootBar = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-testid="node-action-bar"]');
    return {
      hasFold: Boolean(bar?.querySelector('[data-testid="node-act-fold"]')),
      hasSpotlight: Boolean(bar?.querySelector('[data-testid="node-act-spotlight"]')),
      foldPressed: bar?.querySelector('[data-testid="node-act-fold"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  assert.equal(rootBar.hasFold, true, "Parent card root-a must show fold button");
  assert.equal(rootBar.hasSpotlight, true, "Parent card root-a must show spotlight button");
  assert.equal(rootBar.foldPressed, "false");

  // Click fold button -> hides a1/a1a/a2, keeps diamond & ext, renders +3 pill with waiting accent & proxy edge
  await cdp.eval(`document.querySelector('[data-testid="node-act-fold"]')?.click()`);
  await sleep(220);

  const foldedCheck = await cdp.eval(`(() => {
    const ra = document.querySelector('[data-node-id="root-a"]');
    const pill = ra?.querySelector('[data-testid="node-fold-pill"]');
    const raRect = ra?.getBoundingClientRect();
    const pillRect = pill?.getBoundingClientRect();
    return {
      foldedAttr: ra?.getAttribute('data-folded'),
      w: ra?.offsetWidth ?? 0,
      h: ra?.offsetHeight ?? 0,
      rootTop: raRect ? Math.round(raRect.top) : 0,
      rootLeft: raRect ? Math.round(raRect.left) : 0,
      pillText: pill?.textContent?.trim() || '',
      hasWaiting: Boolean(pill?.classList.contains('has-waiting')),
      isRight: Boolean(pill?.classList.contains('df-fold-right')),
      pillOutsideCard: Boolean(raRect && pillRect && pillRect.left >= raRect.right - 2),
      rightPortExists: Boolean(ra?.querySelector('[data-testid="node-port-right"]')),
      leftPortExists: Boolean(ra?.querySelector('[data-testid="node-port-left"]')),
      bottomPortExists: Boolean(ra?.querySelector('[data-testid="node-port-bottom"]')),
      a1Visible: Boolean(document.querySelector('[data-node-id="a1"]')),
      a1aVisible: Boolean(document.querySelector('[data-node-id="a1a"]')),
      a2Visible: Boolean(document.querySelector('[data-node-id="a2"]')),
      diamondVisible: Boolean(document.querySelector('[data-node-id="diamond"]')),
      extVisible: Boolean(document.querySelector('[data-node-id="ext"]')),
      macroEdgeCount: document.querySelectorAll('path[data-macro-edge-id]').length,
    };
  })()`);
  assert.equal(foldedCheck.foldedAttr, "true", "root-a must expose data-folded=true");
  assert.equal(foldedCheck.w, preFold.w, `Fold must cause 0px width jump (${preFold.w} vs ${foldedCheck.w})`);
  assert.equal(foldedCheck.h, preFold.h, `Fold must cause 0px height jump (${preFold.h} vs ${foldedCheck.h})`);
  assert.equal(foldedCheck.rootTop, preFold.rootTop, `In-place fold must cause 0px vertical camera/card jump (${preFold.rootTop} vs ${foldedCheck.rootTop})`);
  assert.equal(foldedCheck.rootLeft, preFold.rootLeft, `In-place fold must cause 0px horizontal camera/card jump (${preFold.rootLeft} vs ${foldedCheck.rootLeft})`);
  assert.equal(foldedCheck.pillText, "+3", `Expected +3 fold pill, got ${foldedCheck.pillText}`);
  assert.equal(foldedCheck.hasWaiting, true, "Fold pill must reflect hidden waiting child");
  assert.equal(foldedCheck.isRight, true, "Right-branch fold pill must attach on right side");
  assert.equal(foldedCheck.pillOutsideCard, true, "Fold pill must sit cleanly outside card right edge");
  assert.equal(foldedCheck.rightPortExists, false, "Colliding right link port must be suppressed while folded");
  assert.equal(foldedCheck.leftPortExists, true, "Opposite left link port must remain available");
  assert.equal(foldedCheck.bottomPortExists, true, "Folded card must expose vertical fallback bottom link port");
  assert.equal(foldedCheck.a1Visible || foldedCheck.a1aVisible || foldedCheck.a2Visible, false, "Exclusive descendants must be hidden");
  assert.equal(foldedCheck.diamondVisible && foldedCheck.extVisible, true, "DAG diamond target and other parent must remain visible");
  assert.ok(foldedCheck.macroEdgeCount >= 1, `Expected proxy edge from folded root-a to diamond, got ${foldedCheck.macroEdgeCount}`);

  // 3. Fold b-root inside StageFrame via Ctrl+/ -> stops at frame boundary, shows all-done +1 pill & proxy edge to b-out
  await clickNode(cdp, "b-root");
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true }))`);
  await sleep(220);
  const frameFoldCheck = await cdp.eval(`(() => {
    const br = document.querySelector('[data-node-id="b-root"]');
    const pill = br?.querySelector('[data-testid="node-fold-pill"]');
    return {
      folded: br?.getAttribute('data-folded'),
      pillText: pill?.textContent?.trim() || '',
      allDone: Boolean(pill?.classList.contains('is-all-done')),
      b1Visible: Boolean(document.querySelector('[data-node-id="b1"]')),
      bOutVisible: Boolean(document.querySelector('[data-node-id="b-out"]')),
      macroEdgeCount: document.querySelectorAll('path[data-macro-edge-id]').length,
    };
  })()`);
  assert.equal(frameFoldCheck.folded, "true", "Ctrl+/ must fold b-root");
  assert.equal(frameFoldCheck.pillText, "+1", `Expected +1 on b-root, got ${frameFoldCheck.pillText}`);
  assert.equal(frameFoldCheck.allDone, true, "All-done branch pill must carry is-all-done class");
  assert.equal(frameFoldCheck.b1Visible, false, "Same-frame child b1 must be hidden");
  assert.equal(frameFoldCheck.bOutVisible, true, "Cross-frame node b-out must stay visible");
  assert.ok(frameFoldCheck.macroEdgeCount >= 2, `Expected >=2 proxy edges (DAG + cross-frame), got ${frameFoldCheck.macroEdgeCount}`);

  // Clear selection, verify Orb Peek on waiting attributes hidden a1a up to folded root-a (not all-dimmed!)
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(160);
  const orbHoverPt = await cdp.eval(`(() => {
    const r = document.querySelector('[data-testid="dock-orb-waiting"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(orbHoverPt, "Desktop waiting dock orb must exist for Orb Peek check");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: orbHoverPt.x, y: orbHoverPt.y });
  await sleep(380);
  const orbPeekFoldCheck = await cdp.eval(`(() => ({
    peek: document.querySelector('.df-stage')?.getAttribute('data-orb-peek'),
    rootDimmed: Boolean(document.querySelector('[data-node-id="root-a"]')?.classList.contains('dimmed')),
    isoDimmed: Boolean(document.querySelector('[data-node-id="iso"]')?.classList.contains('dimmed')),
  }))()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 10 });
  await sleep(120);
  assert.equal(orbPeekFoldCheck.peek, "waiting", `Orb Peek on hidden waiting child must activate waiting peek: ${JSON.stringify(orbPeekFoldCheck)}`);
  assert.equal(orbPeekFoldCheck.rootDimmed, false, `Orb Peek must light folded root-a instead of dimming all visible cards: ${JSON.stringify(orbPeekFoldCheck)}`);
  assert.equal(orbPeekFoldCheck.isoDimmed, true, `Non-matching card iso must dim during waiting Orb Peek: ${JSON.stringify(orbPeekFoldCheck)}`);
  shots.desktopNodeFoldDay = await cdp.screenshot(path.join(screenshotsDir, "desktop-node-fold-day.png"));

  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-theme-night"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-theme-night"]')?.click()`);
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(220);
  shots.desktopNodeFoldNight = await cdp.screenshot(path.join(screenshotsDir, "desktop-node-fold-night.png"));
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-theme-day"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-theme-day"]')?.click()`);
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);

  // 4. Drag folded root-a downward -> live-updates proxy edge mid-drag & carries hidden descendants on unfold
  const dragStart = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="root-a"]');
    const r = el?.getBoundingClientRect();
    const edge = document.querySelector('path[data-macro-edge-id]');
    return {
      pt: r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null,
      rootTop: r ? Math.round(r.top) : 0,
      rootStyleTop: el?.style.top || '',
      d: edge?.getAttribute('d') || '',
    };
  })()`);
  assert.ok(dragStart.pt && dragStart.d, "root-a and proxy edge must exist before drag");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragStart.pt.x, y: dragStart.pt.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragStart.pt.x, y: dragStart.pt.y + 64, button: "left", buttons: 1 });
  await sleep(90);
  const dragMidD = await cdp.eval(`document.querySelector('path[data-macro-edge-id]')?.getAttribute('d') || ''`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragStart.pt.x, y: dragStart.pt.y + 64, button: "left", buttons: 0, clickCount: 1 });
  await sleep(180);
  assert.notEqual(dragMidD, dragStart.d, "Dragging a folded card must live-update proxy edge path before release");

  const afterDrag = await cdp.eval(`(() => {
    const el = document.querySelector('[data-node-id="root-a"]');
    const r = el?.getBoundingClientRect();
    return { rootTop: r ? Math.round(r.top) : 0, rootStyleTop: el?.style.top || '' };
  })()`);

  // Click +3 pill on root-a -> unfolds children at translated Y (carried with parent)
  await cdp.eval(`document.querySelector('[data-node-id="root-a"] [data-testid="node-fold-pill"]')?.click()`);
  await sleep(220);
  const afterUnfold = await cdp.eval(`(() => {
    const a1 = document.querySelector('[data-node-id="a1"]');
    const ra = document.querySelector('[data-node-id="root-a"]');
    return {
      a1Visible: Boolean(a1),
      a1Top: a1 ? Math.round(a1.getBoundingClientRect().top) : 0,
      a1StyleTop: a1?.style.top || '',
      rootStyleTop: ra?.style.top || '',
      rootFolded: ra?.getAttribute('data-folded'),
    };
  })()`);
  assert.equal(afterUnfold.a1Visible, true, "Clicking fold pill must unfold hidden descendants");
  assert.equal(afterUnfold.rootFolded, null, "Unfolded card must clear data-folded");
  assert.ok(
    afterUnfold.a1Top - preFold.a1Top >= 35,
    `Unfolded child a1 must inherit parent drag shift (before=${preFold.a1Top}, after=${afterUnfold.a1Top}, dragStart=${JSON.stringify(dragStart)}, afterDrag=${JSON.stringify(afterDrag)}, afterUnfold=${JSON.stringify(afterUnfold)})`
  );

  // 5. Persistence across full page reload (b-root remains folded)
  await waitForSaved(cdp);
  await cdp.send("Page.reload", { ignoreCache: false });
  await cdp.waitForSelector('[data-node-id="b-root"]');
  await sleep(320);
  const persisted = await cdp.eval(`(() => ({
    bRootFolded: document.querySelector('[data-node-id="b-root"]')?.getAttribute('data-folded'),
    b1Visible: Boolean(document.querySelector('[data-node-id="b1"]')),
    pillText: document.querySelector('[data-node-id="b-root"] [data-testid="node-fold-pill"]')?.textContent?.trim() || '',
  }))()`);
  assert.equal(persisted.bRootFolded, "true", "Folded state must persist across reload");
  assert.equal(persisted.b1Visible, false, "Hidden child must stay hidden after reload");
  assert.equal(persisted.pillText, "+1", "Persisted fold pill must still display +1");

  // 6. Auto-unfold on Tab spawn (fold root-a, press Tab -> unfolds & enters ProseMirror, Esc cancels cleanly)
  await clickNode(cdp, "root-a");
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true }))`);
  await sleep(180);
  assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-node-id="a1"]'))`), false, "root-a must refold before Tab check");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(160);
  assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-node-id="a1"]'))`), true, "Tab spawning child on folded card must auto-unfold descendants");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(160);

  // 6b. Spotlight on child a1 clears cleanly if upstream parent root-a is folded (no ghost spotlight)
  await clickNode(cdp, "a1");
  await cdp.eval(`document.querySelector('[data-testid="node-act-spotlight"]')?.click()`);
  await sleep(240);
  assert.equal(await cdp.eval(`document.querySelector('.df-stage')?.getAttribute('data-ambient-mode')`), "spotlight", "a1 must activate spotlight");
  await clickNode(cdp, "root-a");
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true }))`);
  await sleep(200);
  assert.notEqual(
    await cdp.eval(`document.querySelector('.df-stage')?.getAttribute('data-ambient-mode')`),
    "spotlight",
    "Folding parent root-a while child a1 is spotlight anchor must clear spotlight cleanly"
  );
  // Unfold root-a back cleanly
  await cdp.eval(`document.querySelector('[data-node-id="root-a"] [data-testid="node-fold-pill"]')?.click()`);
  await sleep(180);

  // 7. Auto-unfold on Command Palette search jump to hidden card b1 ("归档文档")
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await cdp.waitForSelector('[data-testid="cmd-palette-input"]', 3000);
  await cdp.eval(`(() => {
    const input = document.querySelector('[data-testid="cmd-palette-input"]');
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '归档文档');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(320);
  await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('.df-cmd-item:not(.df-cmd-ai-item)'));
    const target = items.find((el) => (el.textContent || '').includes('归档文档')) || items[0];
    target?.click();
  })()`);
  await sleep(260);
  assert.equal(
    await cdp.eval(`Boolean(document.querySelector('[data-node-id="b1"]'))`),
    true,
    "Jumping via search palette to hidden child b1 must auto-unfold ancestor b-root"
  );
  await waitForSaved(cdp);

  // 8. Mobile 390x844 canvas fold button & pill verification
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(foldBoard.id)}` });
  await cdp.waitForSelector('[data-testid="mobile-view-canvas"]');
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-canvas"]')?.click()`);
  await cdp.waitForSelector('[data-node-id="root-a"]');
  await sleep(360);

  await clickNode(cdp, "root-a");
  await cdp.waitForSelector('[data-testid="mcanvas-fold"]', 3000);
  const mobileTray = await cdp.eval(`(() => {
    const tray = document.querySelector('[data-testid="mobile-canvas-bar"]');
    return {
      hasFold: Boolean(tray?.querySelector('[data-testid="mcanvas-fold"]')),
      hasSpotlight: Boolean(tray?.querySelector('[data-testid="mcanvas-spotlight"]')),
      hasMore: Boolean(tray?.querySelector('[data-testid="mcanvas-more"]')),
      overflow: Array.from(tray?.querySelectorAll('button') ?? []).some((b) => {
        const r = b.getBoundingClientRect();
        return r.left < 0 || r.right > 390;
      }),
    };
  })()`);
  assert.equal(mobileTray.hasFold && mobileTray.hasSpotlight && mobileTray.hasMore, true, `Mobile canvas bar must show fold, spotlight & overflow menu: ${JSON.stringify(mobileTray)}`);
  assert.equal(mobileTray.overflow, false, "Mobile canvas bar with fold button must not overflow 390px");

  await cdp.eval(`document.querySelector('[data-testid="mcanvas-fold"]')?.click()`);
  await sleep(220);
  const mobileFolded = await cdp.eval(`(() => ({
    a1Visible: Boolean(document.querySelector('[data-node-id="a1"]')),
    pillText: document.querySelector('[data-node-id="root-a"] [data-testid="node-fold-pill"]')?.textContent?.trim() || '',
    rightPortExists: Boolean(document.querySelector('[data-node-id="root-a"] [data-testid="node-port-right"]')),
  }))()`);
  assert.equal(mobileFolded.a1Visible, false, "Mobile fold tap must hide descendants");
  assert.equal(mobileFolded.pillText, "+3", `Mobile fold pill must show +3, got ${mobileFolded.pillText}`);
  assert.equal(mobileFolded.rightPortExists, false, "Mobile fold pill must suppress colliding right '+' port");
  shots.mobileNodeFoldCanvas = await cdp.screenshot(path.join(screenshotsDir, "mobile-node-fold-canvas.png"));

  // Switch to Mobile List while root-a is folded -> list must inherit persisted collapsed state (hide a1)
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-list"]')?.click()`);
  await sleep(260);
  const mobileListFolded = await cdp.eval(`(() => ({
    rootVisible: Boolean(document.querySelector('[data-mobile-card-id="root-a"]')),
    a1Hidden: !document.querySelector('[data-mobile-card-id="a1"]'),
  }))()`);
  assert.equal(mobileListFolded.rootVisible && mobileListFolded.a1Hidden, true, `Mobile list must honor persisted node.collapsed: ${JSON.stringify(mobileListFolded)}`);

  // Return to canvas & unfold root-a cleanly
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-canvas"]')?.click()`);
  await cdp.waitForSelector('[data-node-id="root-a"]');
  await sleep(240);
  await cdp.eval(`document.querySelector('[data-node-id="root-a"] [data-testid="node-fold-pill"]')?.click()`);
  await sleep(220);
  assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-node-id="a1"]'))`), true, "Tapping mobile fold pill must unfold descendants");

  // Clear selection (releases mobile back-history sentinel cleanly), restore mobile default list view, and wait for auto-save flush
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await cdp.eval(`document.querySelector('[data-testid="mobile-view-list"]')?.click()`);
  await waitForSaved(cdp);
  await sleep(120);

  // Restore desktop viewport cleanly
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(120);

  return {
    desktopFoldPill: foldedCheck.pillText,
    frameFoldPill: frameFoldCheck.pillText,
    persistedAfterReload: persisted.bRootFolded === "true",
    mobileFoldPill: mobileFolded.pillText,
  };
}
