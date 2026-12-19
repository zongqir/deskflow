import { describe, expect, it } from "vitest";
import {
  isEditableTarget,
  isSelectableReadTarget,
  shouldSuppressContextMenu,
  shouldSuppressDragStart,
  shouldSuppressSelectStart,
} from "../src/hooks/useNativeTouchGuard.js";

interface FakeElInit {
  tag: string;
  classes?: string[];
  attrs?: Record<string, string>;
  isContentEditable?: boolean;
  parent?: FakeEl | null;
}

class FakeEl {
  tag: string;
  classes: Set<string>;
  attrs: Record<string, string>;
  isContentEditable: boolean;
  parentElement: FakeEl | null;

  constructor(init: FakeElInit) {
    this.tag = init.tag.toLowerCase();
    this.classes = new Set(init.classes ?? []);
    this.attrs = { ...(init.attrs ?? {}) };
    this.isContentEditable = Boolean(init.isContentEditable);
    this.parentElement = init.parent ?? null;
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  matchesSingle(part: string): boolean {
    const s = part.trim();
    if (!s) return false;
    if (s.startsWith(".")) return this.classes.has(s.slice(1));
    if (s === '[contenteditable]:not([contenteditable="false"])') {
      return this.getAttribute("contenteditable") !== null && this.getAttribute("contenteditable") !== "false";
    }
    if (s.startsWith("[") && s.endsWith("]")) {
      const inner = s.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx < 0) return this.getAttribute(inner) !== null;
      const k = inner.slice(0, eqIdx).trim();
      const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
      return this.getAttribute(k) === v;
    }
    return this.tag === s.toLowerCase();
  }

  closest(selector: string): FakeEl | null {
    const parts = selector.split(",").map((p) => p.trim());
    if (parts.some((p) => this.matchesSingle(p))) return this;
    let cur: FakeEl | null = this.parentElement;
    while (cur) {
      if (parts.some((p) => cur!.matchesSingle(p))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function makeChain(...specs: FakeElInit[]): FakeEl {
  let parent: FakeEl | null = null;
  for (const spec of specs) {
    parent = new FakeEl({ ...spec, parent });
  }
  return parent!;
}

describe("native touch & PWA long-press guard", () => {
  it("recognizes editable text inputs and contenteditable editors while rejecting checkboxes and buttons", () => {
    const textInput = makeChain({ tag: "div", classes: ["df-app"] }, { tag: "input", attrs: { type: "text" } });
    const bareInput = makeChain({ tag: "div", classes: ["df-app"] }, { tag: "input" });
    const textarea = makeChain({ tag: "div", classes: ["df-app"] }, { tag: "textarea" });
    const proseChild = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["ProseMirror"], attrs: { contenteditable: "true" }, isContentEditable: true },
      { tag: "p" }
    );
    const checkbox = makeChain({ tag: "div", classes: ["df-app"] }, { tag: "input", attrs: { type: "checkbox" } });
    const button = makeChain({ tag: "div", classes: ["df-app"] }, { tag: "button" });
    const ceFalse = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", attrs: { contenteditable: "false" } }
    );

    expect(isEditableTarget(textInput as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(bareInput as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(textarea as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(proseChild as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(checkbox as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(button as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(ceFalse as unknown as EventTarget)).toBe(false);
  });

  it("unwraps text nodes via parentElement for selectstart and contextmenu checks", () => {
    const rowSpan = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-mobile-list"] },
      { tag: "div", classes: ["df-ml-row"] },
      { tag: "p" }
    );
    const fakeTextNode = { parentElement: rowSpan } as unknown as EventTarget;

    expect(shouldSuppressSelectStart({ target: fakeTextNode, isTouchOrPwa: true })).toBe(true);
    expect(shouldSuppressContextMenu({ target: fakeTextNode, isTouchOrPwa: true })).toBe(true);
  });

  it("suppresses browser long-press menus on mobile list, chrome, links and checkboxes while preserving editors & opt-in readers", () => {
    const mobileRowLink = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-mobile-list"] },
      { tag: "div", classes: ["df-ml-row"] },
      { tag: "a", attrs: { href: "https://example.com" } }
    );
    const headerBtn = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "header", classes: ["df-mobile-header"] },
      { tag: "button" }
    );
    const taskCheck = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-mobile-list"] },
      { tag: "input", attrs: { type: "checkbox" } }
    );
    const quickInput = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-m-capture-dock"] },
      { tag: "input", attrs: { type: "text" } }
    );
    const readerText = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-reader-scroll"] },
      { tag: "p" }
    );
    const tokenCmd = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "code", classes: ["df-token-cmd"] }
    );
    const outsideApp = makeChain({ tag: "body" }, { tag: "div" });

    expect(shouldSuppressContextMenu({ target: mobileRowLink as unknown as EventTarget, isTouchOrPwa: true })).toBe(true);
    expect(shouldSuppressContextMenu({ target: headerBtn as unknown as EventTarget, isTouchOrPwa: true })).toBe(true);
    expect(shouldSuppressContextMenu({ target: taskCheck as unknown as EventTarget, isTouchOrPwa: true })).toBe(true);
    expect(shouldSuppressContextMenu({ target: quickInput as unknown as EventTarget, isTouchOrPwa: true })).toBe(false);
    expect(shouldSuppressContextMenu({ target: readerText as unknown as EventTarget, isTouchOrPwa: true })).toBe(false);
    expect(shouldSuppressContextMenu({ target: tokenCmd as unknown as EventTarget, isTouchOrPwa: true })).toBe(false);
    expect(isSelectableReadTarget(readerText as unknown as EventTarget)).toBe(true);
    expect(shouldSuppressContextMenu({ target: outsideApp as unknown as EventTarget, isTouchOrPwa: true })).toBe(false);
  });

  it("keeps desktop mouse right-click intact outside canvas while blocking canvas stage contextmenu everywhere non-editable", () => {
    const stageCard = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-stage"] },
      { tag: "div", classes: ["df-node"] }
    );
    const stageProseEditor = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-stage"] },
      { tag: "div", classes: ["df-node", "editing"] },
      { tag: "div", classes: ["ProseMirror"], attrs: { contenteditable: "true" }, isContentEditable: true }
    );
    const desktopDrawerRow = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "aside", classes: ["df-drawer"] },
      { tag: "div", classes: ["df-board-row"], attrs: { draggable: "true" } }
    );

    expect(shouldSuppressContextMenu({ target: stageCard as unknown as EventTarget, isTouchOrPwa: false })).toBe(true);
    expect(shouldSuppressContextMenu({ target: stageProseEditor as unknown as EventTarget, isTouchOrPwa: false })).toBe(false);
    expect(shouldSuppressContextMenu({ target: desktopDrawerRow as unknown as EventTarget, isTouchOrPwa: false })).toBe(false);
  });

  it("suppresses ghost link/card drag on mobile & touch while preserving desktop drawer drag reordering", () => {
    const drawerRow = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "aside", classes: ["df-drawer"] },
      { tag: "div", classes: ["df-board-row"], attrs: { draggable: "true" } }
    );
    const cardLink = makeChain(
      { tag: "div", classes: ["df-app"] },
      { tag: "div", classes: ["df-stage"] },
      { tag: "a", attrs: { href: "https://example.com" } }
    );

    expect(
      shouldSuppressDragStart({ target: drawerRow as unknown as EventTarget, isTouchOrPwa: false, isMobile: false })
    ).toBe(false);
    expect(
      shouldSuppressDragStart({ target: drawerRow as unknown as EventTarget, isTouchOrPwa: true, isMobile: false })
    ).toBe(false);
    expect(
      shouldSuppressDragStart({ target: drawerRow as unknown as EventTarget, isTouchOrPwa: true, isMobile: true })
    ).toBe(true);
    expect(
      shouldSuppressDragStart({ target: cardLink as unknown as EventTarget, isTouchOrPwa: false, isMobile: false })
    ).toBe(true);
  });
});
