import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { sleep } from "./harness.mjs";

function runCli(root, args, env) {
  const hasArgc = spawnSync("argc", ["--argc-version"], { stdio: "ignore" }).status === 0;
  if (hasArgc) {
    return execFileSync(path.join(root, "bin/desk-cli"), args, { env, encoding: "utf8" });
  }
  return execFileSync("node", [path.join(root, "dist-cli/desk-cli.mjs"), ...args], { env, encoding: "utf8" });
}

export async function runAiPlanSuite({ cdp, baseUrl, screenshotsDir, shots, paths }) {
  const { ROOT, tmpDir } = paths;
  // AI Plan deep-link (?board=<id>), multi-stage DOM non-overlap & foreground rev hot-sync
  const aiPlanYaml = [
    "name: AI 多阶段验证盘",
    "stages:",
    "  - title: 阶段一 · 取证",
    "    tint: sky",
    "    nodes: [v1, v2]",
    "  - title: 阶段二 · 落地",
    "    tint: mint",
    "    nodes: [v3, v4]",
    "nodes:",
    "  - id: v1",
    "    orb: core",
    "    shape: pill",
    "    md: 采集火焰图基线",
    "  - id: v2",
    "    orb: fuzzy",
    "    shape: decision",
    "    md: 是否缓存未设 TTL？",
    "  - id: v3",
    "    orb: clear",
    "    md: 补齐 TTL 随机抖动",
    "  - id: v4",
    "    orb: none",
    "    md: 核对 Goroutine 数量",
    "edges:",
    "  - v1 -> v2 : 拿到证据",
    "  - v2 -> v3 : 是",
    "  - v2 -.-> v4 : 否",
    "",
  ].join("\n");
  const aiPlanPath = path.join(tmpDir, "verify-ai-plan.yaml");
  fs.writeFileSync(aiPlanPath, aiPlanYaml, "utf8");
  const aiCliEnv = {
    ...process.env,
    DESKFLOW_URL: baseUrl,
    DESKFLOW_SNAPSHOT_DIR: path.join(tmpDir, "ai-snaps"),
  };
  const aiCreated = JSON.parse(
    runCli(ROOT, ["create", aiPlanPath, "--json"], aiCliEnv)
  );
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(aiCreated.id)}` });
  await cdp.waitForSelector('[data-node-id="v1"]');
  await sleep(420);
  const aiStageDom = await cdp.eval(`(() => {
    const frames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]')).map(el => el.getBoundingClientRect());
    let frameOverlaps = 0;
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        const a = frames[i], b = frames[j];
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) frameOverlaps++;
      }
    }
    const v1 = document.querySelector('[data-node-id="v1"]');
    const v1Text = (v1?.textContent || '').trim();
    const v1Done = v1?.getAttribute('data-done') === 'true';
    return { frameCount: frames.length, frameOverlaps, v1Text, v1Done };
  })()`);
  assert.equal(aiStageDom.frameCount, 2, `Expected 2 rendered stage frames, got ${aiStageDom.frameCount}`);
  assert.equal(aiStageDom.frameOverlaps, 0, `AI multi-stage frames overlapped in real DOM`);
  assert.equal(aiStageDom.v1Done, false, "v1 must start active before AI patch");

  // Background CLI patch -> trigger foreground focus -> verify silent rev hot-sync without 409
  runCli(
    ROOT,
    ["patch", aiCreated.id, "--expected-rev", "1", "--node", "v1", "--orb", "done", "--append-md", "已完成热同步验证", "--json"],
    aiCliEnv
  );
  await sleep(1300);
  await cdp.eval(`window.dispatchEvent(new Event('focus'))`);
  await sleep(500);
  const aiHotSync = await cdp.eval(`(() => {
    const v1 = document.querySelector('[data-node-id="v1"]');
    return {
      v1Text: (v1?.textContent || '').trim(),
      v1Done: v1?.getAttribute('data-done') === 'true',
      conflictVisible: Boolean(document.querySelector('.df-conflict-bar')),
    };
  })()`);
  assert.equal(aiHotSync.v1Done, true, `Foreground hot-sync must reflect patched done orb: ${JSON.stringify(aiHotSync)}`);

  // Verify Option 2 automatic multi-block first-line title / body visual hierarchy (single-line unchanged)
  const proseHierarchy = await cdp.eval(`(() => {
    const v1Ps = Array.from(document.querySelectorAll('[data-node-id="v1"] .df-prose > p'));
    const v4P = document.querySelector('[data-node-id="v4"] .df-prose > p');
    const s0 = v1Ps[0] ? getComputedStyle(v1Ps[0]) : null;
    const s1 = v1Ps[1] ? getComputedStyle(v1Ps[1]) : null;
    const sSingle = v4P ? getComputedStyle(v4P) : null;
    return {
      v1Count: v1Ps.length,
      firstWeight: s0 ? Number(s0.fontWeight) : 0,
      firstSize: s0 ? parseFloat(s0.fontSize) : 0,
      bodySize: s1 ? parseFloat(s1.fontSize) : 0,
      bodyOpacity: s1 ? parseFloat(s1.opacity) : 1,
      singleWeight: sSingle ? Number(sSingle.fontWeight) : 0,
    };
  })()`);
  assert.ok(proseHierarchy.v1Count >= 2, `Expected multi-paragraph v1 card: ${JSON.stringify(proseHierarchy)}`);
  assert.ok(proseHierarchy.firstWeight >= 550, `Multi-block card first line must elevate weight (>=550): ${JSON.stringify(proseHierarchy)}`);
  assert.ok(proseHierarchy.bodySize < proseHierarchy.firstSize, `Multi-block body must step down font-size: ${JSON.stringify(proseHierarchy)}`);
  assert.ok(proseHierarchy.bodyOpacity <= 0.82, `Multi-block body must soften opacity: ${JSON.stringify(proseHierarchy)}`);
  assert.ok(proseHierarchy.singleWeight < 550, `Single-line card must remain unchanged (<550): ${JSON.stringify(proseHierarchy)}`);
  assert.ok(aiHotSync.v1Text.includes("已完成热同步验证"), `Foreground hot-sync must show appended text: ${JSON.stringify(aiHotSync)}`);
  assert.equal(aiHotSync.conflictVisible, false, "Foreground hot-sync must not trigger conflict banner");
  shots.desktopAiPlan = await cdp.screenshot(path.join(screenshotsDir, "desktop-08-ai-plan.png"));

  // Verify lightweight canvas image export (clipboard write or PNG download fallback + valid PNG IHDR + 0 DOM leaks)
  await cdp.eval(`(() => {
    window.__dfExportProbe = { mode: null, type: null, size: 0, width: 0, height: 0, sigOk: false };
    const origCreateUrl = URL.createObjectURL.bind(URL);
    const origWrite = navigator.clipboard?.write?.bind(navigator.clipboard);
    const inspectBlob = async (blob, mode) => {
      const buf = new Uint8Array(await blob.arrayBuffer());
      const sigOk = buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const dv = new DataView(buf.buffer);
      const width = sigOk ? dv.getUint32(16) : 0;
      const height = sigOk ? dv.getUint32(20) : 0;
      window.__dfExportProbe = { mode, type: blob.type, size: blob.size, width, height, sigOk };
    };
    if (navigator.clipboard && origWrite) {
      navigator.clipboard.write = async (items) => {
        const item = items?.[0];
        if (item && item.types?.includes('image/png')) {
          const blob = await item.getType('image/png');
          await inspectBlob(blob, 'clipboard');
        }
        throw new DOMException('Simulated headless clipboard restriction', 'NotAllowedError');
      };
    }
    URL.createObjectURL = (blob) => {
      if (blob instanceof Blob && blob.type === 'image/png') {
        void inspectBlob(blob, window.__dfExportProbe.mode || 'download');
      }
      return origCreateUrl(blob);
    };
    window.__dfRestoreExportProbe = () => {
      URL.createObjectURL = origCreateUrl;
      if (navigator.clipboard && origWrite) navigator.clipboard.write = origWrite;
    };
  })()`);
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-export-image"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-export-image"]')?.click()`);
  await sleep(900);
  const desktopImageExport = await cdp.eval(`(() => {
    const probe = window.__dfExportProbe;
    window.__dfRestoreExportProbe?.();
    const toastText = (document.querySelector('.df-toast')?.textContent || '').trim();
    const leakedHosts = document.querySelectorAll('.df-app > [aria-hidden="true"]').length;
    return { ...probe, toastText, leakedHosts };
  })()`);
  assert.equal(desktopImageExport.sigOk, true, `Exported canvas image is not a valid PNG: ${JSON.stringify(desktopImageExport)}`);
  assert.equal(desktopImageExport.type, "image/png", `Exported MIME must be image/png: ${JSON.stringify(desktopImageExport)}`);
  assert.ok(desktopImageExport.size > 2000, `Exported PNG too small: ${JSON.stringify(desktopImageExport)}`);
  assert.ok(
    desktopImageExport.width > 400 && desktopImageExport.height > 200,
    `Exported PNG dimensions invalid: ${JSON.stringify(desktopImageExport)}`
  );
  assert.equal(desktopImageExport.leakedHosts, 0, `Offscreen export host leaked in DOM: ${JSON.stringify(desktopImageExport)}`);
  assert.ok(
    desktopImageExport.toastText.includes("PNG") ||
      desktopImageExport.toastText.includes("canvas image") ||
      desktopImageExport.toastText.includes("画布图片"),
    `Unexpected export toast: ${JSON.stringify(desktopImageExport)}`
  );

  // Phase 2 Web UI AI generation (desktop empty board -> generate -> expand single card -> undo + mobile empty list)
  const emptyBoardRes = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "新盘面" }),
  });
  const { board: emptyBoard } = await emptyBoardRes.json();
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(emptyBoard.id)}` });
  await cdp.waitForSelector('[data-testid="ai-empty-prompt"]');
  await sleep(220);
  shots.desktopAiEmpty = await cdp.screenshot(path.join(screenshotsDir, "desktop-09-ai-empty-prompt.png"));

  await cdp.eval(`(() => {
    const input = document.querySelector('[data-testid="ai-prompt-input"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '规划周末京都两日轻旅行\\n重点避开人流高峰');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await cdp.eval(`document.querySelector('[data-testid="ai-prompt-submit"]')?.click()`);
  await cdp.waitForSelector('[data-node-id="k1"]', 8000);
  await sleep(450);

  const webAiDesktop = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-node-id]'));
    const frames = Array.from(document.querySelectorAll('[data-testid="stage-frame"]')).map(el => el.getBoundingClientRect());
    let frameOverlaps = 0;
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        const a = frames[i], b = frames[j];
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) frameOverlaps++;
      }
    }
    const promptStillVisible = Boolean(document.querySelector('[data-testid="ai-empty-prompt"]'));
    const crumbText = (document.querySelector('.df-crumbs')?.textContent || '').trim();
    const topbarAiVisible = Boolean(document.querySelector('[data-testid="topbar-ai-compose"]'));
    return { nodeCount: nodes.length, frameCount: frames.length, frameOverlaps, promptStillVisible, crumbText, topbarAiVisible };
  })()`);
  assert.equal(webAiDesktop.nodeCount, 4, `Expected 4 web-AI generated nodes, got ${JSON.stringify(webAiDesktop)}`);
  assert.equal(webAiDesktop.frameCount, 2, `Expected 2 web-AI stage frames, got ${JSON.stringify(webAiDesktop)}`);
  assert.equal(webAiDesktop.frameOverlaps, 0, "Web-AI stage frames must not overlap");
  assert.equal(webAiDesktop.promptStillVisible, false, "Empty prompt must auto-hide after cards appear");
  assert.equal(webAiDesktop.topbarAiVisible, true, "Global topbar AI compose trigger must be visible on non-empty board");
  assert.ok(webAiDesktop.crumbText.includes("周末京都两日规划"), `Expected auto-renamed board title, got ${webAiDesktop.crumbText}`);
  const coreCb = await cdp.eval(`(() => {
    const inp = document.querySelector('[data-node-id="k1"] input[type="checkbox"]');
    const cs = inp ? getComputedStyle(inp) : null;
    return cs ? { appearance: cs.appearance, bg: cs.backgroundColor, color: cs.color } : null;
  })()`);
  assert.ok(coreCb && coreCb.appearance === "none" && coreCb.bg === "rgba(0, 0, 0, 0)" && coreCb.color !== "rgb(0, 0, 0)", `Dark core card checkbox must be custom hollow & inherit light ink: ${JSON.stringify(coreCb)}`);
  shots.desktopAiGenerated = await cdp.screenshot(path.join(screenshotsDir, "desktop-10-ai-web-generated.png"));

  // Verify global topbar "AI 画盘" opens multi-line compose modal defaulting to patch_layer on non-empty board
  await cdp.eval(`document.querySelector('[data-testid="topbar-ai-compose"]')?.click()`);
  await cdp.waitForSelector('[data-testid="ai-compose-modal"]', 4000);
  await sleep(160);
  const composeMode = await cdp.eval(`document.querySelector('[data-testid="ai-compose-modal"]')?.getAttribute('data-ai-mode')`);
  assert.equal(composeMode, "patch_layer", "Global AI compose modal on non-empty board must default to patch_layer mode");
  shots.desktopAiCompose = await cdp.screenshot(path.join(screenshotsDir, "desktop-12-ai-compose-modal.png"));

  // Submit incremental patch -> verify in-canvas preview review bar (Reject restores cleanly, then Accept persists)
  const beforeK1Rect = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="k1"]')?.getBoundingClientRect();
    return r ? { left: Math.round(r.left), top: Math.round(r.top) } : null;
  })()`);
  const submitPatchDraft = async () => {
    await cdp.eval(`(() => {
      const input = document.querySelector('[data-testid="ai-compose-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, '补充购买关西周游券，并在清水寺段加鸭川咖啡店');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await cdp.eval(`document.querySelector('[data-testid="ai-compose-submit"]')?.click()`);
    await cdp.waitForSelector('[data-testid="ai-patch-review-bar"]', 8000);
    await cdp.waitForSelector('[data-node-id="p1"]', 4000);
    await sleep(220);
  };
  await submitPatchDraft();
  const reviewState = await cdp.eval(`(() => ({
    barVisible: Boolean(document.querySelector('[data-testid="ai-patch-review-bar"]')),
    p1Review: document.querySelector('[data-node-id="p1"]')?.getAttribute('data-ai-review') || null,
    k2Review: document.querySelector('[data-node-id="k2"]')?.getAttribute('data-ai-review') || null,
  }))()`);
  assert.equal(reviewState.barVisible, true, `Expected AI patch review bar: ${JSON.stringify(reviewState)}`);
  assert.equal(reviewState.p1Review, "added", `Added node p1 must wear added review ring: ${JSON.stringify(reviewState)}`);
  assert.equal(reviewState.k2Review, "updated", `Updated node k2 must wear updated review ring: ${JSON.stringify(reviewState)}`);
  shots.desktopAiPatchReview = await cdp.screenshot(path.join(screenshotsDir, "desktop-12d-ai-patch-review.png"));

  // Reject preview -> verify p1 removed & k2 restored cleanly
  await cdp.eval(`document.querySelector('[data-testid="ai-patch-reject"]')?.click()`);
  await sleep(220);
  const afterReject = await cdp.eval(`(() => ({
    barVisible: Boolean(document.querySelector('[data-testid="ai-patch-review-bar"]')),
    count: document.querySelectorAll('[data-node-id]').length,
    k2Text: (document.querySelector('[data-node-id="k2"]')?.textContent || '').trim(),
  }))()`);
  assert.equal(afterReject.barVisible, false, "Reject must close review bar");
  assert.equal(afterReject.count, 4, `Reject must restore original 4 cards: ${JSON.stringify(afterReject)}`);
  assert.equal(afterReject.k2Text.includes("鸭川咖啡店"), false, `Reject must revert k2 content: ${afterReject.k2Text}`);

  // Re-run patch & Accept -> verify +1 card persisted without moving existing cards + review rings cleared
  await cdp.eval(`document.querySelector('[data-testid="topbar-ai-compose"]')?.click()`);
  await cdp.waitForSelector('[data-testid="ai-compose-modal"]', 4000);
  await sleep(100);
  await submitPatchDraft();
  await cdp.eval(`document.querySelector('[data-testid="ai-patch-accept"]')?.click()`);
  await sleep(360);
  const patchCheck = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-node-id]'));
    const rects = nodes.map((el) => el.getBoundingClientRect());
    let overlaps = 0;
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlaps++;
      }
    }
    const k1After = document.querySelector('[data-node-id="k1"]')?.getBoundingClientRect();
    const k2Text = (document.querySelector('[data-node-id="k2"]')?.textContent || '').trim();
    const remainingRings = document.querySelectorAll('[data-ai-review]').length;
    return {
      count: nodes.length,
      overlaps,
      k1After: k1After ? { left: Math.round(k1After.left), top: Math.round(k1After.top) } : null,
      k2Text,
      remainingRings,
    };
  })()`);
  assert.equal(patchCheck.count, 5, `Expected 5 nodes after incremental patch, got ${JSON.stringify(patchCheck)}`);
  assert.equal(patchCheck.overlaps, 0, `Incremental patch caused card overlap: ${JSON.stringify(patchCheck)}`);
  assert.equal(patchCheck.remainingRings, 0, `Accept must clear data-ai-review rings: ${JSON.stringify(patchCheck)}`);
  assert.deepEqual(patchCheck.k1After, beforeK1Rect, "Incremental patch must preserve existing card coordinates");
  assert.ok(patchCheck.k2Text.includes("鸭川咖啡店"), `Expected k2 updated by patch, got ${patchCheck.k2Text}`);

  // Verify SourcesModal opens from quiet TopBar overflow menu and displays archived original inputs
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-sources-btn"]', 3000);
  const sourcesMenuText = await cdp.eval(`(document.querySelector('[data-testid="topbar-sources-btn"]')?.textContent || '').trim()`);
  assert.ok(
    sourcesMenuText.includes("Sources") || sourcesMenuText.includes("原文溯源"),
    `Overflow menu must list Sources / 原文溯源, got "${sourcesMenuText}"`
  );
  await cdp.eval(`document.querySelector('[data-testid="topbar-sources-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="sources-modal"]', 4000);
  await sleep(160);
  const sourcesState = await cdp.eval(`(() => ({
    items: document.querySelectorAll('[data-testid="source-list-item"]').length,
    detail: (document.querySelector('[data-testid="source-detail-content"]')?.textContent || '').trim(),
  }))()`);
  assert.ok(sourcesState.items >= 2, `Expected >=2 archived source records, got ${JSON.stringify(sourcesState)}`);
  assert.ok(sourcesState.detail.includes("关西周游券"), `Expected archived prompt text, got ${sourcesState.detail}`);
  shots.desktopSourcesModal = await cdp.screenshot(path.join(screenshotsDir, "desktop-12c-sources-modal.png"));
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(140);

  // Select empty card k1 via real CDP click -> TopBar AI morphs to "AI 拆解" -> clicking opens modal with 2-state segmented toggle
  const k1Center = await cdp.eval(`(() => {
    const r = document.querySelector('[data-node-id="k1"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(k1Center, "k1 bounding rect must exist");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: k1Center.x, y: k1Center.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: k1Center.x, y: k1Center.y, button: "left", clickCount: 1 });
  await sleep(180);
  const topbarAiExpandState = await cdp.eval(`(() => {
    const island = document.querySelector('[data-testid="topbar-island"]');
    const btn = document.querySelector('[data-testid="topbar-ai-compose"]');
    const barAi = document.querySelector('[data-testid="node-action-bar"] [data-testid="node-ai-expand"]');
    return {
      intent: btn?.getAttribute('data-ai-intent') || null,
      text: (btn?.textContent || '').trim(),
      ariaLabel: btn?.getAttribute('aria-label') || '',
      islandText: (island?.textContent || '').trim(),
      contextual: btn?.getAttribute('data-contextual') || null,
      hasActiveClass: Boolean(btn?.classList.contains('active')),
      barAiExists: Boolean(barAi),
      anyNativeTitle: Array.from(island?.querySelectorAll('button') || []).some((b) => b.hasAttribute('title')),
    };
  })()`);
  assert.equal(topbarAiExpandState.intent, "expand_node", `Selecting empty card must morph TopBar AI to expand_node: ${JSON.stringify(topbarAiExpandState)}`);
  assert.equal(topbarAiExpandState.text, "", `Quiet TopBar AI button must stay icon-only, got "${topbarAiExpandState.text}"`);
  assert.ok(
    /^(AI expand|AI 拆解)$/.test(topbarAiExpandState.ariaLabel),
    `Expected contextual aria-label "AI expand" / "AI 拆解", got ${topbarAiExpandState.ariaLabel}`
  );
  assert.equal(topbarAiExpandState.islandText, "", `Quiet TopBar right island must have 0 permanent text, got "${topbarAiExpandState.islandText}"`);
  assert.equal(topbarAiExpandState.anyNativeTitle, false, "TopBar icon buttons must use warm tooltip instead of native title");
  assert.equal(topbarAiExpandState.contextual, "true", `Contextual AI button must expose data-contextual=true: ${JSON.stringify(topbarAiExpandState)}`);
  assert.equal(topbarAiExpandState.hasActiveClass, false, `Contextual AI button must NOT reuse toggle .active fill: ${JSON.stringify(topbarAiExpandState)}`);
  assert.equal(topbarAiExpandState.barAiExists, false, "NodeActionBar must no longer carry Sparkles AI button");

  // Hover TopBar AI button -> warm custom tooltip with label + <kbd> appears cleanly inside viewport
  const aiBtnCenter = await cdp.eval(`(() => {
    const r = document.querySelector('[data-testid="topbar-ai-compose"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: aiBtnCenter.x, y: aiBtnCenter.y });
  await sleep(280);
  const topTip = await cdp.eval(`(() => {
    const t = document.querySelector('[data-testid="topbar-tooltip"]');
    const r = t?.getBoundingClientRect();
    return t && r ? { text: t.textContent || '', hasKbd: Boolean(t.querySelector('kbd')), right: Math.round(r.right) } : null;
  })()`);
  assert.ok(
    topTip &&
      (topTip.text.includes("AI expand") || topTip.text.includes("AI 拆解")) &&
      topTip.hasKbd &&
      topTip.right <= 1436,
    `Warm TopBar tooltip invalid: ${JSON.stringify(topTip)}`
  );
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 200 });
  await sleep(80);

  // Multi-select invariant: Ctrl+A must NOT turn layout icon into .active toggle pill or widen island
  const islandWidthBeforeMulti = await cdp.eval(
    `Math.round(document.querySelector('[data-testid="topbar-island"]')?.getBoundingClientRect().width || 0)`
  );
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }))`);
  await sleep(140);
  const multiSelectTopbarCheck = await cdp.eval(`(() => {
    const layoutBtn = document.querySelector('[data-testid="topbar-layout-btn"]');
    const islandWidth = Math.round(document.querySelector('[data-testid="topbar-island"]')?.getBoundingClientRect().width || 0);
    return {
      layoutText: (layoutBtn?.textContent || '').trim(),
      layoutHasActive: Boolean(layoutBtn?.classList.contains('active')),
      islandWidth,
      multiBarVisible: Boolean(document.querySelector('.df-multi-bar')),
    };
  })()`);
  assert.equal(multiSelectTopbarCheck.multiBarVisible, true, `Ctrl+A must open MultiSelectBar: ${JSON.stringify(multiSelectTopbarCheck)}`);
  assert.equal(multiSelectTopbarCheck.layoutText, "", `TopBar layout button must stay icon-only during multi-select: ${JSON.stringify(multiSelectTopbarCheck)}`);
  assert.equal(multiSelectTopbarCheck.layoutHasActive, false, `One-shot layout action must NEVER wear .active toggle fill: ${JSON.stringify(multiSelectTopbarCheck)}`);
  assert.equal(multiSelectTopbarCheck.islandWidth, islandWidthBeforeMulti, `Multi-select must introduce 0px TopBar width jump: ${JSON.stringify(multiSelectTopbarCheck)}`);
  // Exit Ctrl+A multi-select and re-select single empty card k1 cleanly (avoid <500ms same-coord dblclick flake)
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(100);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: k1Center.x + 12, y: k1Center.y - 14, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: k1Center.x + 12, y: k1Center.y - 14, button: "left", clickCount: 1 });
  await sleep(160);

  await cdp.eval(`document.querySelector('[data-testid="topbar-ai-compose"]')?.click()`);
  await cdp.waitForSelector('[data-testid="ai-compose-modal"][data-ai-mode="expand_node"]', 4000);
  await sleep(140);
  await cdp.eval(`(() => {
    const input = document.querySelector('[data-testid="ai-compose-input"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '重点排早班车时间与避人流路线');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  // Verify lossless in-modal mode toggle between "AI 画新盘" and "拆解当前卡" preserves typed draft
  await cdp.eval(`document.querySelector('[data-testid="ai-mode-board"]')?.click()`);
  await sleep(60);
  const switchedToBoardCheck = await cdp.eval(`(() => ({
    mode: document.querySelector('[data-testid="ai-compose-modal"]')?.getAttribute('data-ai-mode'),
    draft: document.querySelector('[data-testid="ai-compose-input"]')?.value,
  }))()`);
  assert.equal(switchedToBoardCheck.mode, "board", "In-modal toggle must switch to board mode");
  assert.equal(switchedToBoardCheck.draft, "重点排早班车时间与避人流路线", "Switching mode inside modal must preserve typed draft");
  await cdp.eval(`document.querySelector('[data-testid="ai-mode-expand"]')?.click()`);
  await sleep(80);
  shots.desktopAiComposeSwitch = await cdp.screenshot(path.join(screenshotsDir, "desktop-12b-ai-compose-switch.png"));
  await cdp.eval(`document.querySelector('[data-testid="ai-compose-submit"]')?.click()`);
  await cdp.waitForSelector('[data-node-id="sub1"]', 8000);
  await sleep(360);
  const subExpandedCount = await cdp.eval(`document.querySelectorAll('[data-node-id]').length`);
  assert.equal(subExpandedCount, 3, `Expected 3 expanded sub-canvas cards, got ${subExpandedCount}`);
  const toastVsFocal = await cdp.eval(`(() => {
    const t = document.querySelector('.df-toast')?.getBoundingClientRect();
    const f = document.querySelector('[data-focal-header="1"]')?.getBoundingClientRect();
    return { tBottom: t ? Math.round(t.bottom) : null, fTop: f ? Math.round(f.top) : null };
  })()`);
  assert.ok(
    toastVsFocal.tBottom === null || toastVsFocal.fTop === null || toastVsFocal.tBottom <= toastVsFocal.fTop + 2,
    `Toast must not overlap FocalMasthead: ${JSON.stringify(toastVsFocal)}`
  );
  shots.desktopAiSubExpanded = await cdp.screenshot(path.join(screenshotsDir, "desktop-11-ai-subcanvas-expanded.png"));

  // Verify 1-click Zundo undo clears the AI expansion cleanly
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))`);
  await cdp.waitForSelector('[data-testid="ai-empty-prompt"]', 4000);
  const undoExpandMode = await cdp.eval(`document.querySelector('[data-testid="ai-empty-prompt"]')?.getAttribute('data-ai-mode')`);
  assert.equal(undoExpandMode, "expand_node", "Undoing sub-canvas expansion must return to expand_node empty prompt");

  return {
    desktopAiPlan: { boardId: aiCreated.id, ...aiStageDom, ...aiHotSync, desktopImageExport },
    webAiDesktop,
    subExpandedCount,
    undoExpandMode,
  };
}
