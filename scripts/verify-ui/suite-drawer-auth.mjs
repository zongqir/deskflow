import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { getFreePort, sleep, waitForHttp } from "./harness.mjs";
import { verifyDemoCommandPalette, verifyModalShortcutIsolation } from "./drawer-modal-checks.mjs";

export async function runDrawerAuthSuite({ cdp, baseUrl, screenshotsDir, shots, paths }) {
  const { ROOT, GO_BINARY, DIST_DIR, tmpDir } = paths;
  // Mobile 390x844 empty board list view & drawer AI entry check
  const emptyMobileRes = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "新盘面 2" }),
  });
  const { board: emptyMobileBoard } = await emptyMobileRes.json();
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(emptyMobileBoard.id)}` });
  await cdp.waitForSelector('[data-testid="mobile-empty-state"]', 6000);
  await sleep(220);
  const mobileAiBox = await cdp.eval(`(() => {
    const inputs = document.querySelectorAll('input, textarea').length;
    const aiTrigger = document.querySelector('[data-testid="mobile-empty-ai-trigger"]');
    const aiToggle = document.querySelector('[data-testid="mobile-capture-ai-toggle"]');
    const cap = document.querySelector('[data-testid="mobile-quick-capture"]');
    const r = cap?.getBoundingClientRect();
    return {
      inputs,
      hasAiTrigger: Boolean(aiTrigger),
      hasAiToggle: Boolean(aiToggle),
      modeBefore: cap?.getAttribute('data-capture-mode') || '',
      left: Math.round(r?.left ?? -1),
      right: Math.round(r?.right ?? 9999),
      top: Math.round(r?.top ?? -1),
      bottom: Math.round(r?.bottom ?? 9999),
    };
  })()`);
  assert.equal(mobileAiBox.inputs, 1, `Empty mobile list must have exactly 1 unified input (no dual-input clash): ${JSON.stringify(mobileAiBox)}`);
  assert.equal(mobileAiBox.hasAiTrigger, true, "Empty mobile list must expose quiet AI trigger");
  assert.equal(mobileAiBox.hasAiToggle, true, "Unified bottom capture pill must expose ✨ AI mode toggle");
  assert.equal(mobileAiBox.modeBefore, "note", "Default capture mode must be note");
  assert.ok(
    mobileAiBox.left >= 4 && mobileAiBox.right <= 386 && mobileAiBox.top >= 40 && mobileAiBox.bottom <= 840,
    `Mobile unified capture pill out of bounds: ${JSON.stringify(mobileAiBox)}`
  );
  shots.mobileAiEmpty = await cdp.screenshot(path.join(screenshotsDir, "mobile-08-ai-empty-prompt.png"));
  await cdp.eval(`document.querySelector('[data-testid="mobile-empty-ai-trigger"]')?.click()`);
  await sleep(120);
  const mobileAiModeAfter = await cdp.eval(`document.querySelector('[data-testid="mobile-quick-capture"]')?.getAttribute('data-capture-mode') || ''`);
  assert.equal(mobileAiModeAfter, "ai", "Tapping empty-state AI trigger must morph unified bottom pill into AI mode");
  await cdp.eval(`document.querySelector('[data-testid="mobile-capture-ai-toggle"]')?.click()`);
  await sleep(80);

  // Verify mobile "全部盘" cross-board triage tab renders active items cleanly with zero globe icon
  await cdp.waitForSelector('[data-testid="lens-tab-workspace"]', 4000);
  const wsSvgCount = await cdp.eval(`document.querySelectorAll('[data-testid="lens-tab-workspace"] svg').length`);
  assert.equal(wsSvgCount, 0, `Workspace lens tab must not render a globe icon, got ${wsSvgCount}`);
  await cdp.eval(`document.querySelector('[data-testid="lens-tab-workspace"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-workspace-triage"]', 4000);
  await sleep(320);
  const mobileWorkspaceItems = await cdp.eval(`document.querySelectorAll('[data-testid="mobile-workspace-item"]').length`);
  assert.ok(mobileWorkspaceItems >= 1, `Expected >=1 item in mobile workspace triage, got ${mobileWorkspaceItems}`);
  const mobileWorkspaceTitle = await cdp.eval(`(document.querySelector('[data-testid="mobile-list-title"]')?.textContent || '').trim()`);
  assert.ok(
    /^(Boards|全部盘)$/.test(mobileWorkspaceTitle),
    `Workspace lens title must read Boards or 全部盘, got: ${mobileWorkspaceTitle}`
  );
  shots.mobileWorkspaceTriage = await cdp.screenshot(path.join(screenshotsDir, "mobile-11-workspace-triage.png"));
  await cdp.eval(`document.querySelector('[data-testid="lens-tab-outline"]')?.click()`);
  await sleep(120);

  // Verify tapping mobile list title enters inline rename and Escape exits cleanly
  await cdp.eval(`document.querySelector('[data-testid="mobile-list-title"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-list-title-input"]', 2000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(80);
  const titleInputAfterEsc = await cdp.eval(`document.querySelectorAll('[data-testid="mobile-list-title-input"]').length`);
  assert.equal(titleInputAfterEsc, 0, "Pressing Escape must cancel mobile title inline rename");

  // Open mobile drawer and verify "AI 画新盘" button, footer padding, non-occlusion & touch progressive disclosure
  await cdp.eval(`document.querySelector('[data-testid="mobile-drawer-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="drawer-ai-compose-btn"]', 4000);
  await sleep(220);
  const mobileDrawerCheck = await cdp.eval(`(() => {
    const drawer = document.querySelector('[data-testid="board-drawer"]');
    if (!drawer) return { ok: false, reason: 'missing drawer' };
    const shortcutsBtn = drawer.querySelector('[data-testid="drawer-shortcuts-btn"]');
    const firstRow = drawer.querySelector('.df-board-row');
    const moreBtn = firstRow?.querySelector('.df-board-more-btn');
    const acts = firstRow?.querySelector('.df-board-acts');
    const moreDisplay = moreBtn ? getComputedStyle(moreBtn).display : 'none';
    const actsOpacityClosed = acts ? parseFloat(getComputedStyle(acts).opacity) : -1;
    return {
      ok: true,
      hasDesktopShortcuts: Boolean(shortcutsBtn),
      moreDisplay,
      actsOpacityClosed,
    };
  })()`);
  assert.equal(mobileDrawerCheck.ok, true, `Mobile drawer check failed: ${JSON.stringify(mobileDrawerCheck)}`);
  assert.equal(
    mobileDrawerCheck.hasDesktopShortcuts,
    false,
    `Mobile drawer must omit desktop keyboard-shortcut footer: ${JSON.stringify(mobileDrawerCheck)}`
  );
  assert.notEqual(
    mobileDrawerCheck.moreDisplay,
    "none",
    `Touch drawer row must expose progressive more button: ${JSON.stringify(mobileDrawerCheck)}`
  );
  assert.equal(
    mobileDrawerCheck.actsOpacityClosed,
    0,
    `Touch drawer row must hide 4-icon strip until toggled: ${JSON.stringify(mobileDrawerCheck)}`
  );
  shots.mobileDrawerAi = await cdp.screenshot(path.join(screenshotsDir, "mobile-09-drawer-ai-entry.png"));

  // Verify tapping row more button expands actions cleanly
  await cdp.eval(`document.querySelector('.df-board-row .df-board-more-btn')?.click()`);
  await sleep(160);
  const mobileRowActsExpanded = await cdp.eval(`(() => {
    const acts = document.querySelector('.df-board-row.menu-open .df-board-acts');
    return acts ? parseFloat(getComputedStyle(acts).opacity) : 0;
  })()`);
  assert.equal(mobileRowActsExpanded, 1, "Tapping row more button must reveal row action strip");

  // Authenticated desktop drawer footer & TopBar alignment regression check (Day + Night)
  const authPort = await getFreePort();
  const authBaseUrl = `http://127.0.0.1:${authPort}`;
  const authDataDir = path.join(tmpDir, "auth-data");
  const authPass = "Verify-UI-Auth-2026!";
  const authSalt = crypto.randomBytes(16).toString("hex");
  const authHash = `scrypt$${authSalt}$${crypto.scryptSync(authPass, authSalt, 32).toString("hex")}`;
  const authServer = spawn(GO_BINARY, ["serve"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(authPort),
      HOST: "127.0.0.1",
      DESKFLOW_DATA_DIR: authDataDir,
      DESKFLOW_DIST_DIR: DIST_DIR,
      AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
      AUTH_USERS: `alice|Alice|${authHash}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let authDrawerCheck;
  try {
    await waitForHttp(`${authBaseUrl}/api/health`, 8000);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: authBaseUrl });
    await cdp.waitForSelector(".df-login-card", 6000);
    await cdp.waitForSelector('[data-testid="login-demo-btn"]', 4000);
    await sleep(160);
    shots.desktopLoginDemoEntry = await cdp.screenshot(path.join(screenshotsDir, "desktop-13e-login-demo.png"));

    // Zero-login local sandbox demo flow: enter -> verify starter layout & zero overlap -> mutate -> reload -> reset -> return to login
    await cdp.eval(`document.querySelector('[data-testid="login-demo-btn"]')?.click()`);
    await cdp.waitForSelector('[data-testid="demo-pill"]', 6000);
    await cdp.waitForSelector('[data-node-id="n-root"]', 6000);
    await sleep(320);
    const demoCheck = await cdp.eval(`(() => {
      const nodes = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.getAttribute('data-node-id'), l: r.left, r: r.right, t: r.top, b: r.bottom };
      });
      let overlaps = 0;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          if (nodes[i].l < nodes[j].r && nodes[i].r > nodes[j].l && nodes[i].t < nodes[j].b && nodes[i].b > nodes[j].t) overlaps++;
        }
      }
      const pill = document.querySelector('[data-testid="demo-pill"]')?.getBoundingClientRect();
      const dock = document.querySelector('.df-dock-wrap')?.getBoundingClientRect();
      const pillClearDock = Boolean(pill && dock && pill.right + 16 < dock.left);
      const minEdgeSpan = Math.min(999, ...Array.from(document.querySelectorAll('.df-edge-path')).map((p) => {
        const b = p.getBBox();
        return Math.round(Math.hypot(b.width, b.height));
      }));
      const frameRect = document.querySelector('[data-frame-id="f-selfhost"]')?.getBoundingClientRect();
      return { url: location.search, count: nodes.length, overlaps, pillClearDock, minEdgeSpan, hasSelfHostFrame: Boolean(frameRect && frameRect.width >= 200) };
    })()`);
    assert.ok(demoCheck.url.includes("demo=1"), `Demo entry must set ?demo=1, got ${demoCheck.url}`);
    assert.equal(demoCheck.count, 11, `Starter board must render 11 root cards, got ${JSON.stringify(demoCheck)}`);
    assert.equal(demoCheck.hasSelfHostFrame, true, `Starter board must render f-selfhost StageFrame: ${JSON.stringify(demoCheck)}`);
    assert.equal(demoCheck.overlaps, 0, `Starter board cards must have 0 overlaps: ${JSON.stringify(demoCheck)}`);
    assert.equal(demoCheck.pillClearDock, true, `DemoPill must sit cleanly clear of OpticalDock: ${JSON.stringify(demoCheck)}`);
    assert.ok(demoCheck.minEdgeSpan > 18, `Starter board must have no P1 short edge: ${JSON.stringify(demoCheck)}`);
    shots.desktopDemoSandbox = await cdp.screenshot(path.join(screenshotsDir, "desktop-13f-demo-sandbox.png"));

    const demoPts = await cdp.eval(`(() => {
      const pt = (sel) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
      };
      return { orbCard: pt('[data-node-id="n-orb"]'), coreDock: pt('[data-testid="dock-orb-core"]') };
    })()`);
    assert.ok(demoPts.orbCard && demoPts.coreDock, `Missing demo orb test points: ${JSON.stringify(demoPts)}`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: demoPts.orbCard.x, y: demoPts.orbCard.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: demoPts.orbCard.x, y: demoPts.orbCard.y, button: "left", clickCount: 1 });
    await sleep(120);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: demoPts.coreDock.x, y: demoPts.coreDock.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: demoPts.coreDock.x, y: demoPts.coreDock.y, button: "left", clickCount: 1 });
    await sleep(460);
    const orbCoreWeight = await cdp.eval(`document.querySelector('[data-node-id="n-orb"]')?.getAttribute('data-weight')`);
    assert.equal(orbCoreWeight, "1", `Demo orb stamp must update n-orb weight to 1, got ${orbCoreWeight}`);
    await cdp.send("Page.navigate", { url: `${authBaseUrl}/?demo=1` });
    await cdp.waitForSelector('[data-node-id="n-orb"]', 6000);
    await sleep(220);
    const persistedWeight = await cdp.eval(`document.querySelector('[data-node-id="n-orb"]')?.getAttribute('data-weight')`);
    assert.equal(persistedWeight, "1", `Demo localStorage must persist stamped orb across reload, got ${persistedWeight}`);
    await cdp.eval(`document.querySelector('[data-testid="demo-reset-btn"]')?.click()`);
    await sleep(220);
    const resetWeight = await cdp.eval(`document.querySelector('[data-node-id="n-orb"]')?.getAttribute('data-weight')`);
    assert.equal(resetWeight, "0", `Demo reset must restore starter n-orb weight to 0, got ${resetWeight}`);
    await verifyDemoCommandPalette(cdp);
    await cdp.eval(`document.querySelector('[data-testid="demo-login-btn"]')?.click()`);
    await cdp.waitForSelector(".df-login-card", 6000);
    const loginUrlAfterExit = await cdp.eval(`location.search`);
    assert.equal(loginUrlAfterExit.includes("demo="), false, `Exiting demo must clear ?demo query, got ${loginUrlAfterExit}`);

    const loginOk = await cdp.eval(`(async () => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: ${JSON.stringify(authPass)} }),
      });
      return res.ok;
    })()`);
    assert.equal(loginOk, true, "Authenticated verification login must succeed");
    await cdp.send("Page.navigate", { url: authBaseUrl });
    await cdp.waitForSelector(".df-top-left .df-icon-btn", 6000);
    await sleep(260);
    await cdp.eval(`document.querySelector('.df-top-left .df-icon-btn')?.click()`);
    await cdp.waitForSelector('[data-testid="drawer-logout-btn"]', 4000);
    await sleep(220);

    authDrawerCheck = await cdp.eval(`(() => {
      const drawer = document.querySelector('[data-testid="board-drawer"]');
      const footer = document.querySelector('[data-testid="drawer-footer"]');
      const acct = footer?.querySelector('.df-drawer-account');
      const acts = footer?.querySelector('.df-drawer-foot-acts');
      const pills = Array.from(document.querySelectorAll('.df-pill-bar')).map(p => Math.round(p.getBoundingClientRect().height));
      const island = document.querySelector('[data-testid="topbar-island"]');
      const rightIsland = island ? {
        count: document.querySelectorAll('.df-top-right .df-pill-bar').length,
        width: Math.round(island.getBoundingClientRect().width),
        text: (island.textContent || '').trim(),
      } : null;
      const topL = document.querySelector('.df-top-left')?.getBoundingClientRect();
      const topR = document.querySelector('.df-top-right')?.getBoundingClientRect();
      if (!drawer || !footer || !acct || !acts) return { ok: false };
      const dr = drawer.getBoundingClientRect();
      const ar = acct.getBoundingClientRect();
      const cr = acts.getBoundingClientRect();
      const cs = getComputedStyle(footer);
      const btns = Array.from(footer.querySelectorAll('button')).map(b => {
        const r = b.getBoundingClientRect();
        return {
          id: b.getAttribute('data-testid') || '',
          leftGap: Math.round(r.left - dr.left),
          rightGap: Math.round(dr.right - r.right),
          bottomGap: Math.round(dr.bottom - r.bottom),
          height: Math.round(r.height),
        };
      });
      return {
        ok: true,
        padL: parseFloat(cs.paddingLeft),
        padR: parseFloat(cs.paddingRight),
        padB: parseFloat(cs.paddingBottom),
        acctToActsGap: Math.round(cr.left - ar.right),
        acctText: (acct.textContent || '').trim(),
        acctTitle: acct.getAttribute('title') || '',
        acctWidth: Math.round(ar.width),
        footerText: (footer.textContent || '').trim(),
        btns,
        pillHeights: pills,
        rightIsland,
        topBarGap: topL && topR ? Math.round(topR.left - topL.right) : 999,
      };
    })()`);
    assert.equal(authDrawerCheck.ok, true, `Auth drawer check failed: ${JSON.stringify(authDrawerCheck)}`);
    assert.ok(
      authDrawerCheck.rightIsland && authDrawerCheck.rightIsland.count === 1 && authDrawerCheck.rightIsland.width <= 240 && authDrawerCheck.rightIsland.text === "",
      `TopBar right must consolidate into 1 compact 0-text icon island: ${JSON.stringify(authDrawerCheck.rightIsland)}`
    );
    assert.ok(
      authDrawerCheck.padL >= 10 && authDrawerCheck.padR >= 10 && authDrawerCheck.padB >= 10,
      `Auth drawer footer padding too small: ${JSON.stringify(authDrawerCheck)}`
    );
    assert.ok(
      authDrawerCheck.acctToActsGap >= 4,
      `Auth drawer account label overlaps actions: ${JSON.stringify(authDrawerCheck)}`
    );
    assert.equal(authDrawerCheck.acctText, "A", `Auth drawer avatar must show ID initial A, got ${JSON.stringify(authDrawerCheck.acctText)}`);
    assert.equal(authDrawerCheck.acctTitle, "alice", `Auth drawer avatar title must be account ID, got ${JSON.stringify(authDrawerCheck.acctTitle)}`);
    assert.ok(
      authDrawerCheck.acctWidth >= 24 && authDrawerCheck.acctWidth <= 36,
      `Auth drawer avatar container must snug-fit single avatar (24-36px), got ${authDrawerCheck.acctWidth}`
    );
    assert.equal(
      authDrawerCheck.footerText.includes("Alice") || authDrawerCheck.footerText.includes("独立空间"),
      false,
      `Auth drawer footer must not render display label or 独立空间 subtitle: ${JSON.stringify(authDrawerCheck.footerText)}`
    );
    assert.ok(
      authDrawerCheck.btns.every((b) => b.leftGap >= 10 && b.rightGap >= 10 && b.bottomGap >= 10),
      `Auth drawer footer button clipped or flush with edge: ${JSON.stringify(authDrawerCheck)}`
    );
    const pillSpan = Math.max(...authDrawerCheck.pillHeights) - Math.min(...authDrawerCheck.pillHeights);
    assert.ok(pillSpan <= 1, `TopBar pill heights misaligned: ${JSON.stringify(authDrawerCheck.pillHeights)}`);
    assert.ok(authDrawerCheck.topBarGap >= 12, `TopBar left/right overlap: ${JSON.stringify(authDrawerCheck)}`);
    shots.desktopDrawerAuthDay = await cdp.screenshot(path.join(screenshotsDir, "desktop-13-drawer-auth-day.png"));

    // Toggle night theme via overflow menu while drawer closed then reopen to capture Night drawer
    await cdp.eval(`document.querySelector('.df-drawer-scrim')?.click()`);
    await sleep(120);
    await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
    await cdp.waitForSelector('[data-testid="topbar-theme-night"]', 3000);
    await cdp.eval(`document.querySelector('[data-testid="topbar-theme-night"]')?.click()`);
    await sleep(140);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(120);
    await cdp.eval(`document.querySelector('.df-top-left .df-icon-btn')?.click()`);
    await cdp.waitForSelector('[data-testid="drawer-logout-btn"]', 4000);
    await sleep(220);
    shots.desktopDrawerAuthNight = await cdp.screenshot(path.join(screenshotsDir, "desktop-13b-drawer-auth-night.png"));

    // Verify History snapshot modal & Trash restore end-to-end inside authenticated session
    const historyCheck = await cdp.eval(`(async () => {
      const c = await fetch('/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '时间机验收盘' }) }).then(r => r.json());
      const id = c.board.id;
      const makeRoot = (t) => ({ nodes: [{ id: 'h1', title: t, html: '<p>' + t + '</p>', x: 40, y: 40, weight: 0, flow: 'none', done: false, children: { nodes: [], edges: [] } }], edges: [] });
      await fetch('/api/boards/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRev: c.board.rev, root: makeRoot('旧版快照') }) });
      await fetch('/api/boards/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: makeRoot('覆盖后新版') }) });
      const d = await fetch('/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '待还原废纸篓盘' }) }).then(r => r.json());
      await fetch('/api/boards/' + d.board.id, { method: 'DELETE' });
      return { historyBoardId: id };
    })()`);
    await cdp.send("Page.navigate", { url: `${authBaseUrl}/?board=${encodeURIComponent(historyCheck.historyBoardId)}` });
    await cdp.waitForSelector('[data-node-id="h1"]', 6000);
    await sleep(180);
    await cdp.eval(`document.querySelector('.df-top-left .df-icon-btn')?.click()`);
    await cdp.waitForSelector('[data-testid="drawer-trash-toggle"]', 4000);
    await cdp.eval(`document.querySelector('[data-testid="drawer-trash-toggle"]')?.click()`);
    await cdp.waitForSelector('[data-testid="trash-restore-btn"]', 4000);
    const trashName = await cdp.eval(`(document.querySelector('.df-trash-name')?.textContent || '').trim()`);
    assert.equal(trashName, "待还原废纸篓盘", `Expected trashed board in drawer, got ${trashName}`);
    await cdp.eval(`document.querySelector('[data-testid="trash-restore-btn"]')?.click()`);
    await sleep(320);

    // Switch back to history board and restore snapshot from HistoryModal
    await cdp.send("Page.navigate", { url: `${authBaseUrl}/?board=${encodeURIComponent(historyCheck.historyBoardId)}` });
    await cdp.waitForSelector('[data-node-id="h1"]', 6000);
    await sleep(160);
    await cdp.eval(`document.querySelector('.df-top-left .df-icon-btn')?.click()`);
    await cdp.waitForSelector('.df-board-row.active [data-testid="board-history-btn"]', 4000);
    await cdp.eval(`document.querySelector('.df-board-row.active [data-testid="board-history-btn"]')?.click()`);
    await cdp.waitForSelector('[data-testid="snapshot-restore-btn"]', 4000);
    await sleep(180);
    const historyRect = await cdp.eval(`(() => {
      const r = document.querySelector('[data-testid="history-modal"]')?.getBoundingClientRect();
      return r ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : null;
    })()`);
    assert.ok(
      historyRect && historyRect.width >= 300 && historyRect.height >= 120 && historyRect.top >= 20 && historyRect.left >= 20,
      `History modal must render visibly centered on screen: ${JSON.stringify(historyRect)}`
    );
    // Expand snapshot diff preview before restoring
    await cdp.eval(`document.querySelector('[data-testid="snapshot-diff-btn"]')?.click()`);
    await cdp.waitForSelector('[data-testid="snapshot-diff-panel"]', 4000);
    await sleep(220);
    const diffText = await cdp.eval(`(document.querySelector('[data-testid="snapshot-diff-panel"]')?.textContent || '').trim()`);
    assert.ok(
      diffText.includes("Restoring will change") ||
        diffText.includes("Revert") ||
        diffText.includes("恢复将变更") ||
        diffText.includes("内容回退"),
      `Snapshot diff preview must describe delta, got: ${diffText}`
    );
    shots.desktopHistoryModal = await cdp.screenshot(path.join(screenshotsDir, "desktop-13c-history-modal.png"));
    await cdp.eval(`document.querySelector('[data-testid="snapshot-restore-btn"]')?.click()`);
    await sleep(340);
    const restoredTitle = await cdp.eval(`(document.querySelector('[data-node-id="h1"]')?.textContent || '').trim()`);
    assert.ok(restoredTitle.includes("旧版快照"), `History snapshot restore must revert card content, got: ${restoredTitle}`);

    // Verify Duplicate & Export-All buttons in BoardDrawer + Reorder / Import JSON endpoints
    await cdp.eval(`document.querySelector('.df-top-left .df-icon-btn')?.click()`);
    await cdp.waitForSelector('[data-testid="drawer-export-all-btn"]', 4000);
    await cdp.waitForSelector('.df-board-row.active [data-testid="board-duplicate-btn"]', 4000);
    await cdp.eval(`document.querySelector('.df-board-row.active [data-testid="board-duplicate-btn"]')?.click()`);
    await sleep(340);
    const dupCrumb = await cdp.eval(`(document.querySelector('.df-crumbs')?.textContent || '').trim()`);
    assert.ok(
      dupCrumb.includes("Copy") || dupCrumb.includes("副本"),
      `Duplicate board must activate cloned board, got: ${dupCrumb}`
    );
    const importOrderCheck = await cdp.eval(`(async () => {
      const imp = await fetch('/api/boards/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '导入验收盘', root: { nodes: [{ id: 'im1', title: '导入卡片', html: '<p>导入卡片</p>', x: 0, y: 0, weight: 0, flow: 'none', done: false, children: { nodes: [], edges: [] } }], edges: [] } }),
      }).then(r => r.json());
      const list = await fetch('/api/boards').then(r => r.json());
      const ids = list.boards.map(b => b.id).reverse();
      const ord = await fetch('/api/boards/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: ids }),
      }).then(r => r.json());
      return { importedName: imp.board?.name, orderOk: ord.ok && ord.boards?.[0]?.id === ids[0] };
    })()`);
    assert.equal(importOrderCheck.importedName, "导入验收盘", `JSON import check failed: ${JSON.stringify(importOrderCheck)}`);
    assert.equal(importOrderCheck.orderOk, true, `Board reorder check failed: ${JSON.stringify(importOrderCheck)}`);

    // Verify upgraded Cmd+K command palette: multi-word highlight + ">" command list + template duplicate
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
    await cdp.waitForSelector('[data-testid="cmd-palette-input"]', 4000);
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="cmd-palette-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '时间机 旧版');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitForSelector('.df-cmd-mark', 4000);
    await sleep(160);
    const markCount = await cdp.eval(`document.querySelectorAll('.df-cmd-mark').length`);
    assert.ok(markCount >= 2, `Multi-word Cmd+K search must highlight matched tokens, got ${markCount}`);
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="cmd-palette-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '>');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitForSelector('[data-testid="cmd-export-zip"]', 4000);
    await cdp.waitForSelector('[data-testid="cmd-duplicate-template"]', 4000);
    await cdp.eval(`document.querySelector('[data-testid="cmd-duplicate-template"]')?.click()`);
    await sleep(360);
    const tplCrumb = await cdp.eval(`(document.querySelector('.df-crumbs')?.textContent || '').trim()`);
    assert.ok(
      tplCrumb.includes("Template") || tplCrumb.includes("模板复用"),
      `Cmd+K template duplicate must activate template board, got: ${tplCrumb}`
    );

    // Verify desktop cross-board card transfer modal via NodeActionBar overflow menu
    const beforeTransfer = await cdp.eval(`(() => {
      const nodes = document.querySelectorAll('[data-testid="canvas-node"]');
      const r = nodes[0]?.getBoundingClientRect();
      return {
        count: nodes.length,
        pt: r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null,
      };
    })()`);
    assert.ok(beforeTransfer.count >= 1 && beforeTransfer.pt, "Template board must have at least 1 card before transfer");
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: beforeTransfer.pt.x, y: beforeTransfer.pt.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: beforeTransfer.pt.x, y: beforeTransfer.pt.y, button: "left", clickCount: 1 });
    await cdp.waitForSelector('[data-testid="node-act-more"]', 4000);
    await cdp.eval(`document.querySelector('[data-testid="node-act-more"]')?.click()`);
    await cdp.waitForSelector('[data-testid="node-act-transfer"]', 4000);
    await cdp.eval(`document.querySelector('[data-testid="node-act-transfer"]')?.click()`);
    await cdp.waitForSelector('[data-testid="move-to-board-modal"]', 4000);
    await cdp.waitForSelector('[data-testid="move-board-pick-btn"]', 4000);
    await sleep(160);
    const moveModalRect = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="move-to-board-modal"]');
      const r = el?.getBoundingClientRect();
      return r ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), outline: getComputedStyle(el).outlineStyle } : null;
    })()`);
    assert.ok(
      moveModalRect && moveModalRect.width >= 280 && moveModalRect.height >= 120 && moveModalRect.top >= 20 && moveModalRect.outline === "none",
      `Move-to-board modal must render visibly centered with zero native outline: ${JSON.stringify(moveModalRect)}`
    );
    shots.desktopMoveToBoardModal = await cdp.screenshot(path.join(screenshotsDir, "desktop-13d-move-to-board.png"));
    await verifyModalShortcutIsolation(cdp);
    await cdp.eval(`document.querySelector('[data-testid="move-board-pick-btn"]')?.click()`);
    const txDeadline = Date.now() + 4500;
    let afterTransferCount = beforeTransfer.count;
    while (Date.now() < txDeadline && (afterTransferCount = await cdp.eval(`document.querySelectorAll('[data-testid="canvas-node"]').length`)) !== beforeTransfer.count - 1) await sleep(100);
    assert.equal(afterTransferCount, beforeTransfer.count - 1, `Expected card count to drop by 1 after cross-board transfer (${beforeTransfer.count} -> ${afterTransferCount})`);
  } finally { authServer.kill("SIGTERM"); }
  return { mobileAiBox, drawerAndChrome: { mobileDrawerCheck, mobileRowActsExpanded, authDrawerCheck } };
}
