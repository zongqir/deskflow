import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, GitBranchPlus, Layers, Sparkles, X } from "lucide-react";
import {
  AI_MAX_EXPAND_CHARS,
  AI_MAX_PROMPT_CHARS,
  type AIJobMode,
} from "../../shared/contracts.js";
import type { AiComposeTarget } from "../hooks/useCanvasUiState.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";
import { useSegmentedThumb } from "../hooks/useSegmentedThumb.js";
import { useI18n } from "../hooks/useLocale.js";
import { isImeComposing } from "../utils/ime.js";

export type { AiComposeTarget };

interface AiComposeModalProps {
  target: AiComposeTarget | null;
  busy: boolean;
  dailyLimit?: number;
  remaining?: number;
  sourcesCount?: number;
  onOpenSources?: () => void;
  onClose: () => void;
  onSubmitBoard: (prompt: string) => void;
  onSubmitExpand: (nodeId: string, prompt: string) => void;
  onSubmitPatch: (prompt: string) => void;
}

export const AiComposeModal: React.FC<AiComposeModalProps> = ({
  target,
  busy,
  dailyLimit = 0,
  remaining = 0,
  sourcesCount = 0,
  onOpenSources,
  onClose,
  onSubmitBoard,
  onSubmitExpand,
  onSubmitPatch,
}) => {
  const { locale, t } = useI18n();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<AIJobMode>("board");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(Boolean(target));
  const modeCount = target ? (target.nodeId ? 1 : 0) + (target.canPatch ? 1 : 0) + 1 : 0;
  const modeSeg = useSegmentedThumb(`${mode}:${locale}`, modeCount);

  useEffect(() => {
    if (!target) return;
    setMode(target.mode);
    setText(target.initialDraft ?? "");
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.style.height = "auto";
        el.focus();
      }
    });
  }, [target]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  if (!target) return null;

  const isExpand = mode === "expand_node" && Boolean(target.nodeId);
  const isPatch = mode === "patch_layer";
  const maxChars = isExpand ? AI_MAX_EXPAND_CHARS : AI_MAX_PROMPT_CHARS;
  const parentSubstantive = (target.nodeText || target.nodeTitle || "").trim().length >= 6;
  const trimmed = text.trim();
  const charCount = Array.from(trimmed).length;
  const overLimit = charCount > maxChars;
  const quotaExhausted = dailyLimit > 0 && remaining <= 0;
  const canSubmit =
    !busy && !overLimit && !quotaExhausted && (trimmed.length > 0 || (isExpand && parentSubstantive));

  const submitNow = () => {
    if (!canSubmit) return;
    const payload = trimmed;
    onClose();
    if (isExpand && target.nodeId) {
      onSubmitExpand(target.nodeId, payload);
    } else if (isPatch) {
      onSubmitPatch(payload);
    } else {
      onSubmitBoard(payload);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (exiting) return;
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitNow();
    }
  };

  const showModeSwitch = Boolean(target.canPatch || target.nodeId);
  const placeholder = isExpand
    ? t("ai.expandPlaceholder")
    : isPatch
      ? t("ai.patchPlaceholder")
      : t("ai.boardPlaceholder");

  return (
    <div
      className="df-modal-scrim"
      data-testid="ai-compose-modal"
      data-ai-mode={mode}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-ai-compose-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("ai.modalAria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (exiting || isImeComposing(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="df-ai-compose-head">
          {showModeSwitch ? (
            <div ref={modeSeg.containerRef} className="df-ai-mode-seg" role="tablist" aria-label={t("ai.modeSegAria")}>
              <span ref={modeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
              {target.nodeId && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "expand_node"}
                  data-seg-active={mode === "expand_node" ? "true" : undefined}
                  className={`df-ai-mode-btn${mode === "expand_node" ? " active" : ""}`}
                  data-testid="ai-mode-expand"
                  onClick={() => setMode("expand_node")}
                >
                  <GitBranchPlus size={12.5} />
                  <span>{t("ai.modeExpand")}</span>
                </button>
              )}
              {target.canPatch && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "patch_layer"}
                  data-seg-active={mode === "patch_layer" ? "true" : undefined}
                  className={`df-ai-mode-btn${mode === "patch_layer" ? " active" : ""}`}
                  data-testid="ai-mode-patch"
                  onClick={() => setMode("patch_layer")}
                >
                  <Layers size={12.5} />
                  <span>{t("ai.modePatch")}</span>
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={mode === "board"}
                data-seg-active={mode === "board" ? "true" : undefined}
                className={`df-ai-mode-btn${mode === "board" ? " active" : ""}`}
                data-testid="ai-mode-board"
                onClick={() => setMode("board")}
              >
                <Sparkles size={12.5} />
                <span>{t("ai.modeBoard")}</span>
              </button>
            </div>
          ) : (
            <div className="df-ai-compose-title">
              <Sparkles size={14} strokeWidth={1.95} />
              <span>{t("ai.modeBoard")}</span>
            </div>
          )}

          <div className="df-ai-compose-head-right">
            {sourcesCount > 0 && onOpenSources && (
              <button
                type="button"
                className="df-icon-btn"
                data-testid="ai-compose-sources-btn"
                title={t("ai.sourcesTip", { count: sourcesCount })}
                aria-label={t("ai.sourcesAria")}
                onClick={() => {
                  onClose();
                  onOpenSources();
                }}
              >
                <FileText size={13.5} strokeWidth={1.85} />
              </button>
            )}
            <button type="button" className="df-icon-btn" aria-label={t("common.close")} onClick={onClose}>
              <X size={14} strokeWidth={1.9} />
            </button>
          </div>
        </div>

        {isExpand && target.nodeTitle && (
          <div className="df-ai-compose-ctx">
            <span>{t("ai.targetCardLabel")}</span>
            <strong>{target.nodeTitle}</strong>
          </div>
        )}

        {isPatch && (target.selectedCount ?? 0) > 0 && (
          <div className="df-ai-compose-ctx">
            <span>{t("ai.selectedFocus", { count: target.selectedCount ?? 0 })}</span>
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={3}
          className="df-ai-compose-area"
          data-testid="ai-compose-input"
          value={text}
          placeholder={placeholder}
          aria-label={isExpand ? t("ai.inputExpandAria") : isPatch ? t("ai.inputPatchAria") : t("ai.inputBoardAria")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
        />

        <div className="df-ai-compose-foot">
          <span className={`df-ai-compose-count${overLimit || quotaExhausted ? " over" : ""}`} data-testid="ai-compose-meta">
            {[
              dailyLimit > 0
                ? quotaExhausted
                  ? t("ai.quotaExhausted", { limit: dailyLimit })
                  : t("ai.quotaRemaining", { remaining, limit: dailyLimit })
                : "",
              charCount > 0 ? `${charCount} / ${maxChars}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <div className="df-ai-compose-btns">
            <button type="button" className="df-ai-empty-act cancel" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className={`df-ai-empty-act primary${canSubmit ? "" : " disabled"}`}
              data-testid="ai-compose-submit"
              disabled={!canSubmit}
              onClick={submitNow}
            >
              <ArrowUp size={13} strokeWidth={2.2} />
              <span>{isExpand ? t("ai.submitExpand") : isPatch ? t("ai.submitPatch") : t("ai.submitBoard")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
