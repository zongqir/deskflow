import assert from "node:assert/strict";
import { sleep } from "./harness.mjs";

export async function verifyModalShortcutIsolation(cdp) {
  const before = await cdp.eval(`({
    nodes: document.querySelectorAll('[data-testid="canvas-node"]').length,
    selected: document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length,
  })`);
  for (const [key, code, vk] of [
    ["1", "Digit1", 49],
    ["a", "KeyA", 65],
    ["Delete", "Delete", 46],
  ]) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
    await sleep(60);
  }
  const after = await cdp.eval(`({
    modalOpen: Boolean(document.querySelector('[data-testid="move-to-board-modal"]')),
    nodes: document.querySelectorAll('[data-testid="canvas-node"]').length,
    selected: document.querySelectorAll('[data-testid="canvas-node"][data-selected="true"]').length,
  })`);
  assert.equal(after.modalOpen, true, "Modal must remain open after canvas shortcut keys");
  assert.equal(after.nodes, before.nodes, `Canvas shortcut leaked through modal (nodes ${before.nodes} -> ${after.nodes})`);
  assert.equal(after.selected, before.selected, `Canvas selection changed behind modal (${before.selected} -> ${after.selected})`);
}

export async function verifyDemoCommandPalette(cdp) {
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await cdp.waitForSelector('[data-testid="cmd-palette-input"]', 4000);
  await cdp.eval(`(() => {
    const inp = document.querySelector('[data-testid="cmd-palette-input"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '>');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.waitForSelector('[data-testid="cmd-duplicate-template"]', 4000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(160);
}
