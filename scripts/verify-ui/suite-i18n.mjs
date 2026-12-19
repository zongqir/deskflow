import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./harness.mjs";

export async function runI18nSuite({ cdp, baseUrl, screenshotsDir, shots }) {
  // 1. Desktop 1440x900 English demo starter (?demo=1&lang=en)
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/?demo=1&lang=en` });
  await cdp.waitForSelector('[data-testid="demo-pill"]', 6000);
  await cdp.waitForSelector('[data-node-id="n-root"]', 6000);
  await sleep(320);

  const enDesktop = await cdp.eval(`(() => {
    const cjk = /[\\u4e00-\\u9fff]/;
    const selectors = ['.df-top-left', '.df-top-right', '.df-dock-wrap', '.df-demo-pill', '.df-viewport-hud', '.df-nodes-world'];
    const cjkLeaks = [];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && cjk.test(el.textContent || '')) {
        cjkLeaks.push({ sel, text: (el.textContent || '').trim().slice(0, 120) });
      }
    }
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
    const topbar = document.querySelector('.df-topbar');
    const topRight = document.querySelector('.df-top-right')?.getBoundingClientRect();
    return {
      lang: document.documentElement.lang,
      crumb: (document.querySelector('.df-crumbs')?.textContent || '').trim(),
      dockText: (document.querySelector('.df-dock-wrap')?.textContent || '').trim(),
      topbarOverflow: topbar ? topbar.scrollWidth > topbar.clientWidth + 1 : false,
      topRightClipped: topRight ? topRight.right > window.innerWidth + 1 : false,
      nodeCount: nodes.length,
      overlaps,
      cjkLeaks,
    };
  })()`);
  assert.equal(enDesktop.lang, "en", `Expected <html lang="en">, got ${enDesktop.lang}`);
  assert.equal(enDesktop.topbarOverflow, false, `English desktop topbar overflowed: ${JSON.stringify(enDesktop)}`);
  assert.equal(enDesktop.topRightClipped, false, `English desktop top-right clipped: ${JSON.stringify(enDesktop)}`);
  assert.equal(enDesktop.crumb, "Quick Start", `Expected English starter crumb "Quick Start", got "${enDesktop.crumb}"`);
  assert.equal(enDesktop.nodeCount, 11, `Expected 11 English starter cards, got ${enDesktop.nodeCount}`);
  assert.equal(enDesktop.overlaps, 0, `English starter board cards must have 0 overlaps: ${JSON.stringify(enDesktop)}`);
  assert.deepEqual(enDesktop.cjkLeaks, [], `English desktop UI leaked CJK text: ${JSON.stringify(enDesktop.cjkLeaks)}`);
  assert.ok(enDesktop.dockText.includes("Core") && enDesktop.dockText.includes("Done"), `Expected English dock labels, got "${enDesktop.dockText}"`);
  shots.desktopI18nEn = await cdp.screenshot(path.join(screenshotsDir, "desktop-i18n-en-starter.png"));

  // 2. Switch EN -> zh-CN via TopBarOverflowMenu segmented control
  await cdp.eval(`document.querySelector('[data-testid="topbar-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="topbar-locale-zh-CN"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="topbar-locale-zh-CN"]')?.click()`);
  await sleep(320);

  const zhDesktop = await cdp.eval(`(() => ({
    lang: document.documentElement.lang,
    stored: localStorage.getItem('deskflow-locale'),
    search: location.search,
    crumb: (document.querySelector('.df-crumbs')?.textContent || '').trim(),
    dockText: (document.querySelector('.df-dock-wrap')?.textContent || '').trim(),
    menuText: (document.querySelector('[data-testid="topbar-more-menu"]')?.textContent || '').trim(),
  }))()`);
  assert.equal(zhDesktop.lang, "zh-CN", `Expected <html lang="zh-CN"> after toggle, got ${zhDesktop.lang}`);
  assert.equal(zhDesktop.stored, "zh-CN", `Expected localStorage persisted zh-CN, got ${zhDesktop.stored}`);
  assert.equal(zhDesktop.search.includes("lang="), false, `Manual locale switch must strip ?lang= from URL: ${zhDesktop.search}`);
  assert.equal(zhDesktop.crumb, "上手试试看", `Untouched starter must flip to 上手试试看, got "${zhDesktop.crumb}"`);
  assert.ok(zhDesktop.dockText.includes("核心") && zhDesktop.dockText.includes("了结"), `Expected Chinese dock labels, got "${zhDesktop.dockText}"`);
  assert.ok(!zhDesktop.menuText.includes("Language"), `Menu label should switch to Chinese, got "${zhDesktop.menuText}"`);
  shots.desktopI18nZh = await cdp.screenshot(path.join(screenshotsDir, "desktop-i18n-zh-starter.png"));

  // 3. Switch back zh-CN -> EN
  await cdp.eval(`document.querySelector('[data-testid="topbar-locale-en"]')?.click()`);
  await sleep(240);
  const backEnCrumb = await cdp.eval(`(document.querySelector('.df-crumbs')?.textContent || '').trim()`);
  assert.equal(backEnCrumb, "Quick Start", `Switching back to EN must restore Quick Start, got "${backEnCrumb}"`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(120);

  // 4. Mobile 390x844 English layout & overflow check + locale switcher
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/?demo=1&lang=en` });
  await cdp.waitForSelector('[data-testid="mobile-list-view"]', 6000);
  await sleep(260);
  shots.mobileI18nEnList = await cdp.screenshot(path.join(screenshotsDir, "mobile-i18n-en-list.png"));

  // Select first card to open MobileSelectionBar with 6 English orbs
  await cdp.eval(`document.querySelector('[data-testid="mobile-outline-row"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-selection-bar"]', 3000);
  await sleep(220);

  const enMobile = await cdp.eval(`(() => {
    const header = document.querySelector('[data-testid="mobile-header"]');
    const lenses = document.querySelector('.df-ml-lenses');
    const bar = document.querySelector('[data-testid="mobile-selection-bar"]');
    const orbs = Array.from(document.querySelectorAll('.df-msel-orb')).map((el) => {
      const r = el.getBoundingClientRect();
      const lbl = el.querySelector('.df-msel-orb-lbl')?.getBoundingClientRect();
      return {
        id: el.getAttribute('data-testid'),
        text: (el.textContent || '').trim(),
        left: Math.round(r.left),
        right: Math.round(r.right),
        lblOverflow: lbl ? lbl.right > r.right + 2 || lbl.left < r.left - 2 : false,
      };
    });
    return {
      lang: document.documentElement.lang,
      title: (document.querySelector('[data-testid="mobile-list-title"]')?.textContent || '').trim(),
      headerOverflow: header ? header.scrollWidth > header.clientWidth + 1 : true,
      lensOverflow: lenses ? lenses.scrollWidth > lenses.clientWidth + 1 : true,
      barRight: bar ? Math.round(bar.getBoundingClientRect().right) : 999,
      orbs,
    };
  })()`);
  assert.equal(enMobile.lang, "en", `Mobile expected lang=en, got ${enMobile.lang}`);
  assert.equal(enMobile.title, "Quick Start", `Mobile expected Quick Start title, got "${enMobile.title}"`);
  assert.equal(enMobile.headerOverflow, false, `English mobile header overflowed: ${JSON.stringify(enMobile)}`);
  assert.equal(enMobile.lensOverflow, false, `English mobile lens bar overflowed: ${JSON.stringify(enMobile)}`);
  assert.ok(enMobile.barRight <= 390, `Mobile selection bar clipped right edge: ${JSON.stringify(enMobile)}`);
  assert.equal(enMobile.orbs.length, 6, `Expected 6 mobile orbs, got ${enMobile.orbs.length}`);
  assert.ok(
    enMobile.orbs.every((o) => o.left >= 0 && o.right <= 390 && !o.lblOverflow),
    `English mobile orb label clipped or out of bounds: ${JSON.stringify(enMobile.orbs)}`
  );
  shots.mobileI18nEnSelection = await cdp.screenshot(path.join(screenshotsDir, "mobile-i18n-en-selection.png"));

  // Mobile overflow menu locale toggle EN -> zh-CN -> EN
  await cdp.eval(`document.querySelector('[data-testid="mobile-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-locale-zh-CN"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="mobile-locale-zh-CN"]')?.click()`);
  await sleep(240);
  const zhMobileTitle = await cdp.eval(`(document.querySelector('[data-testid="mobile-list-title"]')?.textContent || '').trim()`);
  assert.equal(zhMobileTitle, "上手试试看", `Mobile locale switch to zh-CN failed, title="${zhMobileTitle}"`);

  // Restore EN so clean state remains
  await cdp.eval(`document.querySelector('[data-testid="mobile-more-btn"]')?.click()`);
  await cdp.waitForSelector('[data-testid="mobile-locale-en"]', 3000);
  await cdp.eval(`document.querySelector('[data-testid="mobile-locale-en"]')?.click()`);
  await sleep(160);

  return { enDesktop, zhDesktop, enMobile };
}
