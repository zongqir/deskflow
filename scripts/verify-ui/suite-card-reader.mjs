import assert from "node:assert/strict";
import path from "node:path";
import { seedFixtureBoard, sleep, waitUntilSaved } from "./harness.mjs";
import {
  buildCardReaderFixtureBoard,
  verifyDesktopCardMetaAndTags,
  verifyMobileCardMetaAndTags,
} from "./card-meta-checks.mjs";

export async function runCardReaderSuite({ cdp, baseUrl, screenshotsDir, shots }) {
  await sleep(420);
  const readerBoard = await seedFixtureBoard(baseUrl, buildCardReaderFixtureBoard);
  try {
    // 1. Desktop (1440x900) Day & Night verification
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${readerBoard.id}` });
    await cdp.waitForSelector('[data-node-id="cr-long"]');
    const curTheme = await cdp.eval(`localStorage.getItem('deskflow-theme')`);
    if (curTheme && curTheme !== "day") {
      await cdp.eval(`localStorage.setItem('deskflow-theme', 'day')`);
      await cdp.send("Page.reload");
      await cdp.waitForSelector('[data-node-id="cr-long"]');
    }
    await sleep(260);
    assert.equal(cdp.failedRequests.length, 0, `Phase 1 load failedRequests: ${JSON.stringify(cdp.failedRequests)}`);

    const desktopSurface = await cdp.eval(`(() => {
      const inspect = (id) => {
        const card = document.querySelector('[data-node-id="' + id + '"]');
        const prose = card?.querySelector('.df-prose');
        const more = card?.querySelector('[data-testid="node-read-more"]');
        const r = card?.getBoundingClientRect();
        return {
          clampedAttr: card?.getAttribute('data-clamped'),
          clampedClass: prose?.classList.contains('clamped') ?? false,
          hasMoreBtn: Boolean(more),
          proseClientH: prose ? Math.round(prose.clientHeight) : 0,
          proseScrollH: prose ? Math.round(prose.scrollHeight) : 0,
          maskImage: prose ? getComputedStyle(prose).maskImage : '',
          rect: r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null,
        };
      };
      return {
        short: inspect('cr-short'),
        longCore: inspect('cr-long'),
        longRight: inspect('cr-long-right'),
      };
    })()`);

    assert.equal(desktopSurface.short.clampedAttr, null, `Short 3-item card must not clamp: ${JSON.stringify(desktopSurface.short)}`);
    assert.equal(desktopSurface.short.hasMoreBtn, false, "Short card must not show read-more trigger");
    assert.equal(desktopSurface.short.maskImage, "none", "Short card must not show fade mask");

    assert.equal(desktopSurface.longCore.clampedAttr, "true", `Long core card must clamp: ${JSON.stringify(desktopSurface.longCore)}`);
    assert.equal(desktopSurface.longCore.hasMoreBtn, true, "Long core card must expose node-read-more");
    assert.ok(desktopSurface.longCore.proseClientH <= 106, `Compact prose height must stay <=106px, got ${desktopSurface.longCore.proseClientH}`);
    assert.ok(desktopSurface.longCore.proseScrollH > desktopSurface.longCore.proseClientH + 40, "Long card must genuinely overflow");
    assert.equal(desktopSurface.longRight.clampedAttr, "true");
    assert.equal(desktopSurface.longRight.hasMoreBtn, true);

    // Click "全文" on cr-long -> open floating reader, verify CLS=0, Pitfall P15 portal/bg/shadow, bounds & checkbox sync
    await cdp.eval(`document.querySelector('[data-node-id="cr-long"] [data-testid="node-read-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="card-reader-popover"]', 3000);
    await sleep(160);

    const desktopPop = await cdp.eval(`(() => {
      const pop = document.querySelector('[data-testid="card-reader-popover"]');
      const scroll = pop?.querySelector('[data-testid="card-reader-scroll"]');
      const card = document.querySelector('[data-node-id="cr-long"]');
      if (!pop || !scroll || !card) return null;
      const pr = pop.getBoundingClientRect();
      const cr = card.getBoundingClientRect();
      const cs = getComputedStyle(pop);
      const checks = pop.querySelectorAll('ul[data-type="taskList"] input[type="checkbox"]');
      return {
        sheet: pop.getAttribute('data-sheet'),
        targetId: pop.getAttribute('data-reader-node-id'),
        inAppScope: Boolean(pop.closest('.df-app')),
        bg: cs.backgroundColor,
        shadow: cs.boxShadow,
        rect: { left: Math.round(pr.left), top: Math.round(pr.top), right: Math.round(pr.right), bottom: Math.round(pr.bottom), w: Math.round(pr.width), h: Math.round(pr.height) },
        cardRect: { x: Math.round(cr.left), y: Math.round(cr.top), w: Math.round(cr.width), h: Math.round(cr.height) },
        checkCount: checks.length,
        hasTailText: scroll.textContent?.includes('顺滑滚读') ?? false,
      };
    })()`);

    assert.ok(desktopPop, "Desktop reader popover must mount");
    assert.equal(desktopPop.sheet, "desktop");
    assert.equal(desktopPop.targetId, "cr-long");
    assert.equal(desktopPop.inAppScope, true, "Reader portal must mount inside .df-app (Pitfall P15)");
    assert.notEqual(desktopPop.bg, "rgba(0, 0, 0, 0)", "Reader popover background must inherit theme variable");
    assert.notEqual(desktopPop.shadow, "none", "Reader popover shadow must inherit theme variable");
    assert.ok(
      desktopPop.rect.left >= 8 &&
        desktopPop.rect.top >= 56 &&
        desktopPop.rect.right <= 1432 &&
        desktopPop.rect.bottom <= 824,
      `Desktop reader popover must stay within safe viewport bounds: ${JSON.stringify(desktopPop.rect)}`
    );
    assert.deepEqual(desktopPop.cardRect, desktopSurface.longCore.rect, "Opening reader must cause 0px card shift (CLS = 0)");
    assert.equal(desktopPop.checkCount, 5, "Reader must display all 5 checklist items");
    assert.equal(desktopPop.hasTailText, true, "Reader must expose full tail paragraph");

    shots.desktopReaderDay = await cdp.screenshot(path.join(screenshotsDir, "desktop-reader-day.png"));

    // Toggle the 5th (clamped/hidden) checkbox directly inside the reader -> live sync to card behind it
    const checkboxSync = await cdp.eval(`(async () => {
      const popChecks = document.querySelectorAll('[data-testid="card-reader-popover"] ul[data-type="taskList"] input[type="checkbox"]');
      popChecks[4]?.click();
      await new Promise((r) => setTimeout(r, 80));
      const popAfter = document.querySelectorAll('[data-testid="card-reader-popover"] ul[data-type="taskList"] input[type="checkbox"]')[4]?.checked ?? false;
      const cardAfter = document.querySelectorAll('[data-node-id="cr-long"] ul[data-type="taskList"] input[type="checkbox"]')[4]?.checked ?? false;
      // Wheel inside reader scroll area must NOT dismiss it
      const sc = document.querySelector('[data-testid="card-reader-scroll"]');
      sc?.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 60));
      const openAfterInnerWheel = Boolean(document.querySelector('[data-testid="card-reader-popover"]'));
      // Wheel on canvas stage outside reader MUST dismiss it
      document.querySelector('.df-stage')?.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 180));
      const openAfterOuterWheel = Boolean(document.querySelector('[data-testid="card-reader-popover"]'));
      return { popAfter, cardAfter, openAfterInnerWheel, openAfterOuterWheel };
    })()`);
    assert.equal(checkboxSync.popAfter, true, "5th checkbox inside reader must toggle checked");
    assert.equal(checkboxSync.cardAfter, true, "Underlying card must stay live-synced with reader checkbox");
    assert.equal(checkboxSync.openAfterInnerWheel, true, "Wheel inside reader must scroll without closing");
    assert.equal(checkboxSync.openAfterOuterWheel, false, "Wheel outside reader on canvas must dismiss it");

    // Keyboard V shortcut + Escape priority (closes reader while preserving card selection)
    const rightPt = await cdp.eval(`(() => {
      const r = document.querySelector('[data-node-id="cr-long-right"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
    })()`);
    assert.ok(rightPt, "cr-long-right rect must exist");
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rightPt.x, y: rightPt.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rightPt.x, y: rightPt.y, button: "left", clickCount: 1 });
    await sleep(120);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86 });
    await cdp.waitForSelector('[data-testid="card-reader-popover"]', 3000);
    await sleep(140);

    const kbdReader = await cdp.eval(`(() => {
      const pop = document.querySelector('[data-testid="card-reader-popover"]');
      const r = pop?.getBoundingClientRect();
      return {
        targetId: pop?.getAttribute('data-reader-node-id'),
        hasMarker: pop?.textContent?.includes('READER_TAIL_MARKER_OK') ?? false,
        inBounds: Boolean(r && r.left >= 8 && r.top >= 56 && r.right <= 1432 && r.bottom <= 824),
      };
    })()`);
    assert.equal(kbdReader.targetId, "cr-long-right");
    assert.equal(kbdReader.hasMarker, true);
    assert.equal(kbdReader.inBounds, true, `Right-side card reader must stay in viewport bounds via flip: ${JSON.stringify(kbdReader)}`);

    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(160);
    const afterEsc = await cdp.eval(`({
      readerOpen: Boolean(document.querySelector('[data-testid="card-reader-popover"]')),
      stillSelected: document.querySelector('[data-node-id="cr-long-right"]')?.getAttribute('data-selected') === 'true',
    })`);
    assert.equal(afterEsc.readerOpen, false, "Escape must dismiss reader popover");
    assert.equal(afterEsc.stillSelected, true, "Escape dismissing reader must keep node selected");

    // Night theme screenshot + Edit handoff (allow 320ms debounced checkbox save to settle before reload)
    await sleep(480);
    assert.equal(cdp.failedRequests.length, 0, `Phase 2 post-checkbox failedRequests: ${JSON.stringify(cdp.failedRequests)}`);

    // 1b. 2D diagonal corner resize:
    // (a) Drag cr-short (unclamped 3-item card) vertically UP -> shrinks to 1 crisp line (<=26px, NO fade blur!), auto shows "全文" & opens reader!
    const shortPt = await cdp.eval(`(() => {
      const r = document.querySelector('[data-node-id="cr-short"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
    })()`);
    assert.ok(shortPt, "cr-short rect must exist for 2D resize check");
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: shortPt.x, y: shortPt.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: shortPt.x, y: shortPt.y, button: "left", clickCount: 1 });
    await sleep(120);
    const shortGrip = await cdp.eval(`(() => {
      const g = document.querySelector('[data-node-id="cr-short"] [data-testid="node-resize-w"]');
      if (!g) return null;
      const r = g.getBoundingClientRect();
      return { x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2), cursor: getComputedStyle(g).cursor };
    })()`);
    assert.ok(shortGrip, "cr-short must expose corner resize grip");
    assert.equal(shortGrip.cursor, "nwse-resize", `Corner resize grip must use nwse-resize cursor, got ${shortGrip.cursor}`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: shortGrip.x, y: shortGrip.y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: shortGrip.x, y: shortGrip.y, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: shortGrip.x + 2, y: shortGrip.y - 80, buttons: 1 });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: shortGrip.x + 2, y: shortGrip.y - 80, button: "left", clickCount: 1 });
    await sleep(180);

    const shortCompressed = await cdp.eval(`(() => {
      const card = document.querySelector('[data-node-id="cr-short"]');
      const prose = card?.querySelector('.df-prose');
      return {
        customH: card?.getAttribute('data-custom-h'),
        hasCustomW: card?.classList.contains('has-custom-w') ?? false,
        clampedAttr: card?.getAttribute('data-clamped'),
        compactClass: prose?.classList.contains('clamped-compact') ?? false,
        maskImage: prose ? getComputedStyle(prose).maskImage : '',
        proseClientH: prose ? Math.round(prose.clientHeight) : 0,
        hasMoreBtn: Boolean(card?.querySelector('[data-testid="node-read-more"]')),
      };
    })()`);
    assert.ok(shortCompressed.customH && Number(shortCompressed.customH) <= 26, `Dragging cr-short UP must compress prose <=26px: ${JSON.stringify(shortCompressed)}`);
    assert.equal(shortCompressed.hasCustomW, false, "Pure vertical drag must NOT lock custom width");
    assert.equal(shortCompressed.clampedAttr, "true", "Compressed short card must enter clamped state");
    assert.equal(shortCompressed.compactClass, true, "Single-line compressed card must carry .clamped-compact");
    assert.equal(shortCompressed.maskImage, "none", "Single-line compressed card must disable bottom fade mask so line 1 stays razor-sharp");
    assert.equal(shortCompressed.hasMoreBtn, true, "Compressed short card must reveal '全文' trigger");

    // Clicking '全文' on compressed 1-line card opens reader with all 3 checklist items
    await cdp.eval(`document.querySelector('[data-node-id="cr-short"] [data-testid="node-read-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="card-reader-popover"][data-reader-node-id="cr-short"]', 3000);
    await sleep(140);
    shots.desktopReaderCompact1Line = await cdp.screenshot(path.join(screenshotsDir, "desktop-reader-compact-1line.png"));
    const compactReaderChecks = await cdp.eval(`document.querySelectorAll('[data-testid="card-reader-popover"] ul[data-type="taskList"] input[type="checkbox"]').length`);
    assert.equal(compactReaderChecks, 3, "Reader for 1-line compressed card must reveal all 3 checklist items");
    await cdp.eval(`document.querySelector('[data-testid="reader-close-btn"]')?.click()`);
    await sleep(140);

    // (b) Drag cr-long diagonally (+140, +340) -> expands BOTH w & h, unrolls full text & hides '全文'; double-click grip resets BOTH!
    const longPt = await cdp.eval(`(() => {
      const r = document.querySelector('[data-node-id="cr-long"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: longPt.x, y: longPt.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: longPt.x, y: longPt.y, button: "left", clickCount: 1 });
    await sleep(120);
    const longGrip = await cdp.eval(`(() => {
      const r = document.querySelector('[data-node-id="cr-long"] [data-testid="node-resize-w"]')?.getBoundingClientRect();
      return r ? { x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2) } : null;
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: longGrip.x, y: longGrip.y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: longGrip.x, y: longGrip.y, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: longGrip.x + 140, y: longGrip.y + 340, buttons: 1 });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: longGrip.x + 140, y: longGrip.y + 340, button: "left", clickCount: 1 });
    await sleep(180);

    const longExpanded = await cdp.eval(`(() => {
      const card = document.querySelector('[data-node-id="cr-long"]');
      const prose = card?.querySelector('.df-prose');
      return {
        hasCustomW: card?.classList.contains('has-custom-w') ?? false,
        customH: card?.getAttribute('data-custom-h'),
        clampedAttr: card?.getAttribute('data-clamped'),
        hasMoreBtn: Boolean(card?.querySelector('[data-testid="node-read-more"]')),
        proseClientH: prose ? Math.round(prose.clientHeight) : 0,
      };
    })()`);
    assert.equal(longExpanded.hasCustomW, true, "Diagonal drag must persist custom width");
    assert.ok(longExpanded.proseClientH > 200, `Diagonal drag on cr-long must unroll long prose >200px: ${JSON.stringify(longExpanded)}`);
    assert.equal(longExpanded.clampedAttr, null, `Fully expanded long card must clear data-clamped: ${JSON.stringify(longExpanded)}`);
    assert.equal(longExpanded.hasMoreBtn, false, "Fully expanded long card must hide '全文' trigger");
    shots.desktopReaderExpanded = await cdp.screenshot(path.join(screenshotsDir, "desktop-reader-expanded.png"));

    // Double-click grip on both cr-short & cr-long -> reset back to clean auto dimensions before Night/Mobile tests
    for (const id of ["cr-long", "cr-short"]) {
      const pt = await cdp.eval(`(() => {
        const r = document.querySelector('[data-node-id="${id}"]')?.getBoundingClientRect();
        return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await sleep(100);
      const g = await cdp.eval(`(() => {
        const r = document.querySelector('[data-node-id="${id}"] [data-testid="node-resize-w"]')?.getBoundingClientRect();
        return r ? { x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2) } : null;
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: g.x, y: g.y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: g.x, y: g.y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: g.x, y: g.y, button: "left", clickCount: 2 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: g.x, y: g.y, button: "left", clickCount: 2 });
      await sleep(140);
    }
    const afterReset2D = await cdp.eval(`({
      longW: document.querySelector('[data-node-id="cr-long"]')?.classList.contains('has-custom-w') ?? false,
      longH: document.querySelector('[data-node-id="cr-long"]')?.getAttribute('data-custom-h'),
      shortH: document.querySelector('[data-node-id="cr-short"]')?.getAttribute('data-custom-h'),
      longClamped: document.querySelector('[data-node-id="cr-long"]')?.getAttribute('data-clamped'),
      shortClamped: document.querySelector('[data-node-id="cr-short"]')?.getAttribute('data-clamped'),
    })`);
    assert.equal(afterReset2D.longW, false, "Double-click grip must reset cr-long custom width");
    assert.equal(afterReset2D.longH, null, "Double-click grip must reset cr-long custom height");
    assert.equal(afterReset2D.shortH, null, "Double-click grip must reset cr-short custom height");
    assert.equal(afterReset2D.longClamped, "true", "Reset cr-long must return to default 104px clamp");
    assert.equal(afterReset2D.shortClamped, null, "Reset cr-short must return to unclamped");
    await waitUntilSaved(cdp);

    await cdp.eval(`localStorage.setItem('deskflow-theme', 'night')`);
    await cdp.send("Page.reload");
    await cdp.waitForSelector('[data-node-id="cr-long"]');
    await sleep(220);
    assert.equal(cdp.failedRequests.length, 0, `Phase 3 night-reload failedRequests: ${JSON.stringify(cdp.failedRequests)}`);
    await cdp.eval(`document.querySelector('[data-node-id="cr-long"] [data-testid="node-read-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="card-reader-popover"]', 3000);
    await sleep(160);
    shots.desktopReaderNight = await cdp.screenshot(path.join(screenshotsDir, "desktop-reader-night.png"));

    await cdp.eval(`document.querySelector('[data-testid="reader-edit-btn"]')?.click()`);
    await cdp.waitForSelector('[data-node-id="cr-long"] .ProseMirror', 4000);
    await sleep(120);
    const afterEditHandoff = await cdp.eval(`({
      readerOpen: Boolean(document.querySelector('[data-testid="card-reader-popover"]')),
      editing: document.querySelector('[data-node-id="cr-long"]')?.classList.contains('editing') ?? false,
    })`);
    assert.equal(afterEditHandoff.readerOpen, false, "Clicking Edit in reader must close reader");
    assert.equal(afterEditHandoff.editing, true, "Clicking Edit in reader must enter inline card edit");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(160);
    const editExited = await cdp.eval(`!(document.querySelector('[data-node-id="cr-long"]')?.classList.contains('editing') ?? false)`);
    assert.equal(editExited, true, "Escape after ProseMirror mount must exit edit cleanly");
    await verifyDesktopCardMetaAndTags(cdp);
    assert.equal(cdp.failedRequests.length, 0, `Phase 4 post-edit failedRequests: ${JSON.stringify(cdp.failedRequests)}`);

    // 2. Mobile (390x844 @2x) Outline List + Mobile Canvas verification
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.eval(`localStorage.setItem('deskflow-theme', 'day')`);
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${readerBoard.id}` });
    await cdp.waitForSelector('[data-mobile-card-id="cr-long"]');
    await sleep(240);

    const mobileListState = await cdp.eval(`(() => {
      const inspect = (id) => {
        const item = document.querySelector('[data-mobile-card-id="' + id + '"]');
        const prose = item?.querySelector('.df-prose');
        const more = item?.querySelector('[data-testid="mobile-read-more"]');
        return {
          clampedAttr: item?.getAttribute('data-clamped'),
          hasMoreBtn: Boolean(more),
          proseClientH: prose ? Math.round(prose.clientHeight) : 0,
          maskImage: prose ? getComputedStyle(prose).maskImage : '',
        };
      };
      return { short: inspect('cr-short'), longCore: inspect('cr-long') };
    })()`);
    assert.equal(mobileListState.short.clampedAttr, null, `Mobile short 3-item card must not clamp: ${JSON.stringify(mobileListState.short)}`);
    assert.equal(mobileListState.short.hasMoreBtn, false);
    assert.equal(mobileListState.short.maskImage, "none");
    assert.equal(mobileListState.longCore.clampedAttr, "true", `Mobile long card must clamp cleanly: ${JSON.stringify(mobileListState.longCore)}`);
    assert.equal(mobileListState.longCore.hasMoreBtn, true);
    assert.ok(mobileListState.longCore.proseClientH <= 126, `Mobile list clamp height must stay <=126px, got ${mobileListState.longCore.proseClientH}`);
    await verifyMobileCardMetaAndTags(cdp);

    await cdp.eval(`document.querySelector('[data-mobile-card-id="cr-long"] [data-testid="mobile-read-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="card-reader-popover"]', 3000);
    await sleep(220);

    const mobileSheet = await cdp.eval(`(() => {
      const pop = document.querySelector('[data-testid="card-reader-popover"]');
      const r = pop?.getBoundingClientRect();
      const cs = pop ? getComputedStyle(pop) : null;
      return r && cs ? {
        sheet: pop.getAttribute('data-sheet'),
        inAppScope: Boolean(pop.closest('.df-app')),
        bg: cs.backgroundColor,
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
      } : null;
    })()`);
    assert.ok(mobileSheet, "Mobile reader bottom sheet must mount");
    assert.equal(mobileSheet.sheet, "mobile");
    assert.equal(mobileSheet.inAppScope, true);
    assert.notEqual(mobileSheet.bg, "rgba(0, 0, 0, 0)");
    assert.ok(mobileSheet.left >= 0 && mobileSheet.right <= 390 && mobileSheet.top >= 48 && mobileSheet.bottom <= 844, `Mobile reader sheet out of bounds: ${JSON.stringify(mobileSheet)}`);
    shots.mobileReaderDay = await cdp.screenshot(path.join(screenshotsDir, "mobile-reader-day.png"));

    await cdp.eval(`document.querySelector('[data-testid="card-reader-scrim"]')?.click()`);
    await sleep(180);
    const mobileClosed = await cdp.eval(`Boolean(document.querySelector('[data-testid="card-reader-popover"]'))`);
    assert.equal(mobileClosed, false, "Tapping scrim must dismiss mobile reader sheet");

    // Switch to Mobile Canvas and open reader from canvas card footer too
    await cdp.eval(`document.querySelector('[data-testid="mobile-view-canvas"]')?.click()`);
    await cdp.waitForSelector('[data-node-id="cr-long"] [data-testid="node-read-more"]', 4000);
    await sleep(200);
    await cdp.eval(`document.querySelector('[data-node-id="cr-long"] [data-testid="node-read-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="card-reader-popover"][data-sheet="mobile"]', 3000);
    await sleep(160);
    await cdp.eval(`document.querySelector('[data-testid="reader-close-btn"]')?.click()`);
    await sleep(160);
    const mobileCanvasClosed = await cdp.eval(`Boolean(document.querySelector('[data-testid="card-reader-popover"]'))`);
    assert.equal(mobileCanvasClosed, false, "Close button must dismiss mobile canvas reader sheet");
    await cdp.eval(`document.querySelector('[data-testid="mobile-view-list"]')?.click()`);
    await sleep(360);

    return {
      cardReader: {
        desktopClampedH: desktopSurface.longCore.proseClientH,
        mobileClampedH: mobileListState.longCore.proseClientH,
        zeroCls: true,
        checkboxSync: true,
        keyboardToggle: true,
        editHandoff: true,
        resize2DVerified: true,
        mobileSheetVerified: true,
      },
    };
  } finally {
    await fetch(`${baseUrl}/api/boards/${readerBoard.id}`, { method: "DELETE" });
  }
}
