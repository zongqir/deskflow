import { useEffect, useRef } from "react";
import { t } from "../../shared/i18n/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import type { AiComposeTarget } from "./useCanvasUiState.js";

export type PwaShortcutAction = "capture" | "focus" | "canvas";

export function parsePwaShortcut(raw: string | null): PwaShortcutAction | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "capture" || v === "focus" || v === "canvas") return v;
  return null;
}

export interface UseShareTargetParams {
  ready: boolean;
  isMobile: boolean;
  canUseAi: boolean;
  isEmptyLayer: boolean;
  onOpenAiCompose: (target: AiComposeTarget) => void;
  onQuickAddCard: (text: string) => void;
  onChangeMobileView?: (mode: "list" | "canvas") => void;
  onSetFocusOnly?: (focus: boolean) => void;
  onClearSelection?: () => void;
  onCreateDesktopCard?: () => void;
  showToast: (text: string) => void;
}

/**
 * Consumes PWA launch URL query params once authenticated:
 * - Web Share Target (`?share=1&share_title=...&share_text=...&share_url=...`)
 * - Home-screen icon shortcuts (`?shortcut=capture|focus|canvas`)
 * Preserves existing `history.state` when stripping consumed query parameters.
 */
export function useShareTarget({
  ready,
  isMobile,
  canUseAi,
  isEmptyLayer,
  onOpenAiCompose,
  onQuickAddCard,
  onChangeMobileView,
  onSetFocusOnly,
  onClearSelection,
  onCreateDesktopCard,
  showToast,
}: UseShareTargetParams): void {
  const handledRef = useRef(false);

  useEffect(() => {
    if (!ready || handledRef.current) return;
    const url = new URL(window.location.href);
    const title = (url.searchParams.get("share_title") ?? "").trim();
    const text = (url.searchParams.get("share_text") ?? "").trim();
    const sharedUrl = (url.searchParams.get("share_url") ?? "").trim();
    const hasShare =
      url.searchParams.get("share") === "1" || Boolean(title || text || sharedUrl);
    const shortcut = parsePwaShortcut(url.searchParams.get("shortcut"));
    if (!hasShare && !shortcut) return;

    handledRef.current = true;
    url.searchParams.delete("share");
    url.searchParams.delete("share_title");
    url.searchParams.delete("share_text");
    url.searchParams.delete("share_url");
    url.searchParams.delete("shortcut");
    window.history.replaceState(window.history.state, "", url.toString());

    if (hasShare) {
      const parts: string[] = [];
      if (title && !text.startsWith(title)) parts.push(title);
      if (text) parts.push(text);
      if (sharedUrl && !text.includes(sharedUrl)) parts.push(sharedUrl);
      const combined = parts.join("\n").trim();
      if (combined) {
        if (canUseAi && (combined.length >= 45 || combined.includes("\n"))) {
          onOpenAiCompose({
            mode: isEmptyLayer ? "board" : "patch_layer",
            canPatch: !isEmptyLayer,
            initialDraft: combined,
          });
          showToast(t("toast.shareLoadedAi"));
          return;
        }
        onQuickAddCard(combined);
        showToast(t("toast.shareCaptured"));
        return;
      }
    }

    if (shortcut === "canvas") {
      onClearSelection?.();
      onChangeMobileView?.("canvas");
    } else if (shortcut === "focus") {
      onSetFocusOnly?.(true);
    } else if (shortcut === "capture") {
      onClearSelection?.();
      if (isMobile) {
        useUiTransientStore.getState().requestFocusQuickCapture();
        onChangeMobileView?.("list");
      } else {
        onCreateDesktopCard?.();
      }
    }
  }, [
    canUseAi,
    isEmptyLayer,
    isMobile,
    onChangeMobileView,
    onClearSelection,
    onCreateDesktopCard,
    onOpenAiCompose,
    onQuickAddCard,
    onSetFocusOnly,
    ready,
    showToast,
  ]);
}
