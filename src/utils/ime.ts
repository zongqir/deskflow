/**
 * Cross-browser IME composition guard (handles Safari/macOS `keyCode === 229` on Enter/Tab/Escape
 * as well as standard `isComposing` and an optional ref tracking compositionstart/compositionend).
 */
export function isImeComposing(
  e: { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } },
  composingRef?: { current: boolean }
): boolean {
  if (composingRef?.current) return true;
  const native = e.nativeEvent ?? e;
  return Boolean(native.isComposing || e.isComposing || native.keyCode === 229 || e.keyCode === 229);
}
