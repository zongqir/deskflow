import assert from "node:assert/strict";
import path from "node:path";
import { openBoardInDrawer, sleep } from "./harness.mjs";

export async function runDesktopTreeSuite({ cdp, baseUrl, screenshotsDir, shots, boards }) {
  const { mixedBoard, treeBoard } = boards;
  // ==================== SUITE D & E-2: Desktop 1440x900 Canvas ====================
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/` });
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  // ==================== SUITE D-0: Desktop Semantic Tree 0px Edge Alignment & Live Resize ====================
  await openBoardInDrawer(cdp, treeBoard.name);
  await cdp.waitForSelector('[data-node-id="t-staff"]');
  await sleep(360);
  const desktopTreeAlign = await cdp.eval(`(() => {
    const rectOf = (id) => {
      const el = document.querySelector('[data-node-id="' + id + '"]');
      return el ? el.getBoundingClientRect() : null;
    };
    const staffKids = ['t-p1', 't-p2', 't-p3', 't-p4', 't-p5'].map(id => ({ id, r: rectOf(id) }));
    const workKids = ['t-w1', 't-w2', 't-w3', 't-w4', 't-w5'].map(id => ({ id, r: rectOf(id) }));
    const maxDelta = (list) => {
      const xs = list.map(item => item.r?.left ?? 0);
      return Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100;
    };
    const allCards = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map(el => ({
      id: el.getAttribute('data-node-id'),
      r: el.getBoundingClientRect(),
    }));
    let overlapPairs = 0;
    for (let i = 0; i < allCards.length; i++) {
      for (let j = i + 1; j < allCards.length; j++) {
        const a = allCards[i].r, b = allCards[j].r;
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
          overlapPairs += 1;
        }
      }
    }
    return {
      staffLeftDeltaPx: maxDelta(staffKids),
      workLeftDeltaPx: maxDelta(workKids),
      p1Width: Math.round(rectOf('t-p1')?.width ?? 0),
      p2Width: Math.round(rectOf('t-p2')?.width ?? 0),
      w2Width: Math.round(rectOf('t-w2')?.width ?? 0),
      w3Width: Math.round(rectOf('t-w3')?.width ?? 0),
      overlapPairs,
    };
  })()`);
  assert.ok(
    desktopTreeAlign.staffLeftDeltaPx <= 1,
    `Desktop sibling tree cards (吴学明/杨乐/杨帆/延顺/傅立) misaligned: ${JSON.stringify(desktopTreeAlign)}`
  );
  assert.ok(
    desktopTreeAlign.workLeftDeltaPx <= 1,
    `Desktop variable-length sibling cards (S1/Asset/资产发现/高亮信息/OOM) misaligned: ${JSON.stringify(desktopTreeAlign)}`
  );
  assert.equal(
    desktopTreeAlign.overlapPairs,
    0,
    `Desktop semantic tree board had overlapping cards: ${JSON.stringify(desktopTreeAlign)}`
  );
  shots.desktopTreeAligned = await cdp.screenshot(path.join(screenshotsDir, "desktop-06c-tree-aligned.png"));

  // Verify single-track real-browser invariants on desktopTreeAligned:
  // 1. Unified single-track edges render clean arrow markers (zero dual-track tree/free split)
  // 2. Delete middle node t-p3 -> its child t-p3a splices cleanly between t-p2 and t-p4 at 0px left-edge delta, Ctrl+Z restores
  // 3. Tab spawn + immediate Esc cancel leaves bottom tree t-work at its exact pre-Tab Y (0px permanent drift)
  const routeADesktop = await cdp.eval(`(async () => {
    const allEdges = Array.from(document.querySelectorAll('.df-edge-vis'));
    const allUseArr = allEdges.length > 0 && allEdges.every(p => (p.getAttribute('marker-end') || '').includes('df-arr'));
    const workTopBefore = Math.round(document.querySelector('[data-node-id="t-work"]')?.getBoundingClientRect().top ?? 0);
    return { edgeCount: allEdges.length, allUseArr, workTopBefore };
  })()`);
  assert.equal(routeADesktop.allUseArr, true, `Unified single-track edges must render arrow marker: ${JSON.stringify(routeADesktop)}`);

  // Select t-p3 ("杨帆") and delete -> t-p3a ("IDT暂停了") splices cleanly between t-p2 and t-p4 at 0px left delta
  const p3Center = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="t-p3"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(p3Center, "t-p3 rect must exist");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p3Center.x, y: p3Center.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p3Center.x, y: p3Center.y, button: "left", clickCount: 1 });
  await sleep(120);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
  await sleep(220);

  const afterMidDelete = await cdp.eval(`(() => {
    const r = (id) => document.querySelector('[data-node-id="' + id + '"]')?.getBoundingClientRect() ?? null;
    const p2 = r('t-p2'), p3a = r('t-p3a'), p4 = r('t-p4');
    return {
      p3Gone: !r('t-p3'),
      p3aBetween: Boolean(p2 && p3a && p4 && p2.top < p3a.top && p3a.top < p4.top),
      leftDeltaPx: p2 && p3a ? Math.round(Math.abs(p2.left - p3a.left) * 100) / 100 : 999,
    };
  })()`);
  assert.equal(afterMidDelete.p3Gone, true, "t-p3 must be deleted");
  assert.equal(afterMidDelete.p3aBetween, true, `Promoted child t-p3a must splice cleanly between t-p2 and t-p4: ${JSON.stringify(afterMidDelete)}`);
  assert.ok(afterMidDelete.leftDeltaPx <= 1, `Promoted child left edge must align to 0px: ${JSON.stringify(afterMidDelete)}`);

  // Undo deletion with Ctrl+Z
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))`);
  await cdp.waitForSelector('[data-node-id="t-p3"]', 3000);
  await sleep(180);

  // Tab spawn empty child under t-staff then Escape cancel -> bottom tree t-work returns to exact pre-Tab Y (0px drift)
  const staffCenter = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="t-staff"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: staffCenter.x, y: staffCenter.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: staffCenter.x, y: staffCenter.y, button: "left", clickCount: 1 });
  await sleep(120);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await cdp.waitForSelector(".ProseMirror");
  await sleep(280);
  const ambientEditing = await cdp.eval(`(() => ({
    intent: document.querySelector('.df-stage')?.getAttribute('data-backdrop-intent'),
    topRightOp: parseFloat(getComputedStyle(document.querySelector('.df-top-right')).opacity),
    dockOp: parseFloat(getComputedStyle(document.querySelector('.df-dock-wrap')).opacity),
  }))()`);
  assert.equal(ambientEditing.intent, "editing");
  assert.ok(ambientEditing.topRightOp <= 0.45 && ambientEditing.dockOp <= 0.45, `Ambient quietness must recede chrome during editing: ${JSON.stringify(ambientEditing)}`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(280);
  const ambientRestored = await cdp.eval(`parseFloat(getComputedStyle(document.querySelector('.df-top-right')).opacity)`);
  assert.ok(ambientRestored >= 0.98, `Chrome opacity must restore to 1 after exiting edit, got ${ambientRestored}`);
  const workTopAfterEsc = await cdp.eval(`Math.round(document.querySelector('[data-node-id="t-work"]')?.getBoundingClientRect().top ?? 0)`);
  assert.ok(
    Math.abs(workTopAfterEsc - routeADesktop.workTopBefore) <= 1,
    `Esc cancelling new child must restore neighbor tree t-work to original Y (${routeADesktop.workTopBefore} vs ${workTopAfterEsc})`
  );

  // Round 1 Frontier Lens real-browser gate (Scheme C cascading category containers + real bottleneck restore + 0px CLS)
  const frontierNormalBadges = await cdp.eval(`document.querySelectorAll('[data-testid="node-bottleneck-badge"]').length`);
  assert.equal(frontierNormalBadges, 0, "Normal canvas mode must render zero bottleneck badges (Plan A)");
  const p4RectBeforeLens = await cdp.eval(`(() => { const r = document.querySelector('[data-node-id="t-p4"]')?.getBoundingClientRect(); return r ? { top: Math.round(r.top), height: Math.round(r.height) } : null; })()`);
  await cdp.eval(`document.querySelector('[data-testid="topbar-focus-btn"]')?.click()`);
  await sleep(80);
  await cdp.eval(`document.querySelector('[data-testid="topbar-focus-btn"]')?.click()`);
  await sleep(160);
  const cascadeCheck = await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="topbar-focus-btn"]');
    const el = (id) => document.querySelector('[data-node-id="' + id + '"]');
    const info = (id) => {
      const node = el(id);
      return {
        role: node?.getAttribute('data-topo-role'),
        dimmed: node?.classList.contains('dimmed') ?? null,
      };
    };
    return {
      lens: btn?.getAttribute('data-lens'),
      staff: info('t-staff'),
      p1: info('t-p1'),
      p1a: info('t-p1a'),
      p4: info('t-p4'),
      p4a: info('t-p4a'),
      p4b: info('t-p4b'),
    };
  })()`);
  assert.equal(cascadeCheck.lens, "frontier", `Expected frontier lens active: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.staff.role, "container", `Root t-staff must be container: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p4.role, "container", `Unmarked multi-child sub-header t-p4 must cascade as container: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p4a.role, "actionable", `Leaf t-p4a under container must be actionable: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p4a.dimmed, false, "Leaf t-p4a under container must stay lit");
  assert.equal(cascadeCheck.p4b.role, "actionable", `Leaf t-p4b under container must be actionable: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p4b.dimmed, false, "Leaf t-p4b under container must stay lit");
  assert.equal(cascadeCheck.p1.role, "actionable", `Single-chain t-p1 (out=1) must stay actionable: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p1a.role, "blocked", `Single-chain child t-p1a must stay blocked: ${JSON.stringify(cascadeCheck)}`);
  assert.equal(cascadeCheck.p1a.dimmed, true, "Single-chain child t-p1a must dim back in frontier lens");

  // Stamp active orb (key '3', keeps w-0 height exact) on t-p4 -> immediately turns into real blocking bottleneck with 0px CLS
  const p4Pt = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="t-p4"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(p4Pt, "t-p4 rect must exist for Scheme C bottleneck check");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p4Pt.x, y: p4Pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p4Pt.x, y: p4Pt.y, button: "left", clickCount: 1 });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "3", code: "Digit3", windowsVirtualKeyCode: 51 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "3", code: "Digit3", windowsVirtualKeyCode: 51 });
  await sleep(160);
  const frontierCheck = await cdp.eval(`(() => {
    const p4 = document.querySelector('[data-node-id="t-p4"]');
    const p4a = document.querySelector('[data-node-id="t-p4a"]');
    const p4b = document.querySelector('[data-node-id="t-p4b"]');
    const p4Rect = p4?.getBoundingClientRect();
    return {
      p4Role: p4?.getAttribute('data-topo-role'),
      p4Dimmed: p4?.classList.contains('dimmed'),
      p4Badge: p4?.querySelector('[data-testid="node-bottleneck-badge"]')?.textContent?.trim() || '',
      p4BadgeHasIcon: Boolean(p4?.querySelector('[data-testid="node-bottleneck-badge"] svg')),
      p4aRole: p4a?.getAttribute('data-topo-role'),
      p4aDimmed: p4a?.classList.contains('dimmed'),
      p4bRole: p4b?.getAttribute('data-topo-role'),
      p4bDimmed: p4b?.classList.contains('dimmed'),
      p4Top: p4Rect ? Math.round(p4Rect.top) : null,
      p4Height: p4Rect ? Math.round(p4Rect.height) : null,
    };
  })()`);
  assert.equal(frontierCheck.p4Role, "actionable", `Marked t-p4 must become actionable bottleneck: ${JSON.stringify(frontierCheck)}`);
  assert.equal(frontierCheck.p4Dimmed, false, "Actionable bottleneck t-p4 must stay lit");
  assert.ok(
    frontierCheck.p4BadgeHasIcon && frontierCheck.p4Badge === "2",
    `Bottleneck t-p4 must show vector icon + hairline gate count 2: ${JSON.stringify(frontierCheck)}`
  );
  assert.equal(frontierCheck.p4aRole, "blocked", `Downstream child t-p4a must turn blocked once t-p4 is marked: ${JSON.stringify(frontierCheck)}`);
  assert.equal(frontierCheck.p4aDimmed, true, "Blocked downstream card t-p4a must dim back in frontier lens");
  assert.equal(frontierCheck.p4bRole, "blocked", `Downstream child t-p4b must turn blocked once t-p4 is marked: ${JSON.stringify(frontierCheck)}`);
  assert.equal(frontierCheck.p4bDimmed, true, "Blocked downstream card t-p4b must dim back in frontier lens");
  assert.equal(frontierCheck.p4Top, p4RectBeforeLens.top, "Frontier lens must introduce 0px vertical layout shift");
  assert.equal(frontierCheck.p4Height, p4RectBeforeLens.height, "Bottleneck badge must introduce 0px card height change (CLS=0)");
  shots.desktopFrontierLens = await cdp.screenshot(path.join(screenshotsDir, "desktop-06f-frontier-lens.png"));
  // Clear orb (key '0'), deselect (Escape), and click once more to return cleanly to 'all'
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "0", code: "Digit0", windowsVirtualKeyCode: 48 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "0", code: "Digit0", windowsVirtualKeyCode: 48 });
  await sleep(80);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(80);
  await cdp.eval(`document.querySelector('[data-testid="topbar-focus-btn"]')?.click()`);
  await sleep(100);
  const badgesAfterReset = await cdp.eval(`document.querySelectorAll('[data-testid="node-bottleneck-badge"]').length`);
  assert.equal(badgesAfterReset, 0, "Returning to 'all' lens must remove all bottleneck badges");

  await openBoardInDrawer(cdp, mixedBoard.name);
  await sleep(450);

  const desktopMixed = await cdp.eval(`(() => {
    const nodes = document.querySelectorAll('[data-testid="canvas-node"]').length;
    const paths = Array.from(document.querySelectorAll('.df-edge-vis'));
    const minSpan = paths.length
      ? Math.round(Math.min(...paths.map(p => { const r = p.getBoundingClientRect(); return Math.hypot(r.width, r.height); })))
      : 0;
    return { nodes, edges: paths.length, minSpan };
  })()`);
  assert.equal(desktopMixed.nodes, 7);
  assert.equal(desktopMixed.edges, 2);
  assert.ok(desktopMixed.minSpan > 18, `Desktop edge collapsed: minSpan=${desktopMixed.minSpan}px`);

  // Verify restrained lightweight overdue styling & done-state alarm suppression
  const overdueAudit = await cdp.eval(`(() => {
    const ov = document.querySelector('[data-node-id="m-cr"]');
    const dn = document.querySelector('[data-node-id="m-done"]');
    const ovDue = ov?.querySelector('.df-due');
    const dnDue = dn?.querySelector('.df-due');
    const ovFoot = ov?.querySelector('.df-node-foot');
    return {
      ovDataDue: ov?.getAttribute('data-due'),
      ovDueText: ovDue?.textContent?.trim() ?? '',
      ovDueClass: ovDue?.classList.contains('overdue') ?? false,
      ovDueWeight: ovDue ? Number(getComputedStyle(ovDue).fontWeight) : 0,
      ovHasDivider: ovFoot ? parseFloat(getComputedStyle(ovFoot).borderTopWidth) > 0 : false,
      ovHasSpine: ov ? getComputedStyle(ov, '::before').content !== 'none' : false,
      dnDataDue: dn?.getAttribute('data-due'),
      dnDueText: dnDue?.textContent?.trim() ?? '',
      dnDueHasOverdue: dnDue?.classList.contains('overdue') ?? false,
    };
  })()`);
  assert.equal(overdueAudit.ovDataDue, "overdue");
  assert.ok(
    overdueAudit.ovDueText.includes("overdue") || overdueAudit.ovDueText.includes("超期"),
    `Overdue footer text missing: ${overdueAudit.ovDueText}`
  );
  assert.equal(overdueAudit.ovDueClass, true);
  assert.ok(overdueAudit.ovDueWeight > 0 && overdueAudit.ovDueWeight <= 500, `Overdue footer text must stay lightweight (<=500), got ${overdueAudit.ovDueWeight}`);
  assert.equal(overdueAudit.ovHasDivider, false, "Overdue card must stay light without heavy footer divider");
  assert.equal(overdueAudit.ovHasSpine, false, "Overdue card must stay pure paper without heavy left spine");
  assert.equal(overdueAudit.dnDataDue, "done");
  assert.equal(overdueAudit.dnDueHasOverdue, false, "Done card deadline must suppress overdue alarm class");
  assert.ok(
    !overdueAudit.dnDueText.includes("overdue") && !overdueAudit.dnDueText.includes("超期"),
    `Done card must show short date instead of overdue alarm: ${overdueAudit.dnDueText}`
  );

  shots.desktopCanvas = await cdp.screenshot(path.join(screenshotsDir, "desktop-06-canvas.png"));

  // Verify desktop quiet overflow menu + Day/Night sliding toggle, color-scheme sync & meta alignment
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-more-menu"]', 3000);
  await sleep(160);
  const moreMenuSurface = await cdp.eval(`(() => {
    const m = document.querySelector('[data-testid="topbar-more-menu"]');
    if (!m) return null;
    const cs = getComputedStyle(m);
    return {
      insideApp: Boolean(m.closest('.df-app')),
      bg: cs.backgroundColor,
      shadow: cs.boxShadow,
    };
  })()`);
  assert.ok(
    moreMenuSurface && moreMenuSurface.insideApp && moreMenuSurface.bg !== "rgba(0, 0, 0, 0)" && moreMenuSurface.shadow !== "none",
    `TopBar overflow menu must portal inside .df-app with opaque glass surface & shadow: ${JSON.stringify(moreMenuSurface)}`
  );
  shots.desktopTopBarMore = await cdp.screenshot(path.join(screenshotsDir, "desktop-06a-topbar-more.png"));
  const desktopThemeToggle = await cdp.eval(`(async () => {
    const read = () => ({
      segTheme: document.querySelector('[data-testid="topbar-theme-seg"]')?.getAttribute('data-theme'),
      thumbMeasured: document.querySelector('[data-testid="topbar-theme-seg"]')?.getAttribute('data-thumb-measured'),
      rootTheme: document.documentElement.dataset.theme,
      colorScheme: getComputedStyle(document.querySelector('.df-app')).colorScheme,
      metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
      stored: localStorage.getItem('deskflow-theme'),
    });
    const before = read();
    document.querySelector('[data-testid="topbar-theme-night"]')?.click();
    await new Promise((r) => setTimeout(r, 140));
    const night = read();
    return { before, night };
  })()`);
  assert.equal(desktopThemeToggle.before.rootTheme, "day", "Desktop initial theme must be day");
  assert.equal(desktopThemeToggle.before.thumbMeasured, "true", "TopBar overflow theme switcher must measure sliding thumb");
  assert.equal(desktopThemeToggle.before.colorScheme, "light", "Day theme must expose light color-scheme");
  assert.equal(desktopThemeToggle.night.segTheme, "night", "Clicking night must switch theme seg to night");
  assert.equal(desktopThemeToggle.night.rootTheme, "night", "Night theme must sync data-theme");
  assert.equal(desktopThemeToggle.night.colorScheme, "dark", "Night theme must expose dark color-scheme");
  assert.equal(desktopThemeToggle.night.metaColor, "#111215", "Night theme must update theme-color meta");
  assert.equal(desktopThemeToggle.night.stored, "night", "Manual toggle must persist night in localStorage");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(120);
  shots.desktopCanvasNight = await cdp.screenshot(path.join(screenshotsDir, "desktop-06b-canvas-night.png"));

  // Switch back to Day for subsequent assertions
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-theme-day"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-theme-day"]')?.click()`);
  await sleep(120);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(100);
  const restoredDay = await cdp.eval(`document.documentElement.dataset.theme`);
  assert.equal(restoredDay, "day", "Clicking day must toggle back to day");

  return {
    desktopTreeAlign,
    routeADesktop: { ...routeADesktop, afterMidDelete, workTopAfterEsc },
    desktopMixed,
  };
}
