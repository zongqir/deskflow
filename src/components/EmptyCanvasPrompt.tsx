import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, Sparkles, X } from "lucide-react";
import {
  AI_MAX_EXPAND_CHARS,
  AI_MAX_PROMPT_CHARS,
  type AIJobMode,
} from "../../shared/contracts.js";
import { useI18n } from "../hooks/useLocale.js";

interface EmptyCanvasPromptProps {
  mode: AIJobMode;
  busy: boolean;
  busyStage?: string | null;
  error: string | null;
  allowEmptySubmit?: boolean;
  variant?: "canvas" | "mobile";
  onSubmit: (prompt: string) => void;
  onCancel: () => void;
  onClearError: () => void;
}

export const EmptyCanvasPrompt: React.FC<EmptyCanvasPromptProps> = ({
  mode,
  busy,
  busyStage = null,
  error,
  allowEmptySubmit = false,
  variant = "canvas",
  onSubmit,
  onCancel,
  onClearError,
}) => {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setText("");
  }, [mode]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const isExpand = mode === "expand_node";
  const trimmed = text.trim();
  const canSubmit = !busy && (trimmed.length > 0 || (isExpand && allowEmptySubmit));

  const submitNow = () => {
    if (!canSubmit) return;
    onSubmit(trimmed);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitNow();
  };

  return (
    <div
      className={`df-ai-empty${variant === "mobile" ? " is-mobile" : ""}${busy ? " is-busy" : ""}`}
      data-testid="ai-empty-prompt"
      data-ai-mode={mode}
      data-ai-busy={busy ? "true" : "false"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <form className="df-ai-empty-bar" onSubmit={handleSubmit}>
        <span className="df-ai-empty-ico" aria-hidden="true">
          {busy ? (
            <Loader2 size={14} strokeWidth={2} className="df-ai-spin" />
          ) : (
            <Sparkles size={14} strokeWidth={1.9} />
          )}
        </span>

        {busy ? (
          <span className="df-ai-empty-status" data-testid="ai-prompt-status">
            {busyStage === "compiling"
              ? t("ai.stageCompiling")
              : busyStage === "retrying"
                ? t("ai.stageRetrying")
                : isExpand
                  ? t("ai.stageExpanding")
                  : t("ai.stageThinking")}
          </span>
        ) : (
          <textarea
            ref={textareaRef}
            rows={1}
            className="df-ai-empty-input"
            data-testid="ai-prompt-input"
            value={text}
            maxLength={isExpand ? AI_MAX_EXPAND_CHARS : AI_MAX_PROMPT_CHARS}
            placeholder={isExpand ? t("ai.emptyExpandPh") : t("ai.emptyBoardPh")}
            aria-label={isExpand ? t("ai.emptyExpandAria") : t("ai.emptyBoardAria")}
            onChange={(e) => {
              if (error) onClearError();
              setText(e.target.value);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                textareaRef.current?.blur();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitNow();
              }
            }}
          />
        )}

        {busy ? (
          <button
            type="button"
            className="df-ai-empty-act cancel"
            data-testid="ai-prompt-cancel"
            onClick={onCancel}
          >
            <X size={13} strokeWidth={2} />
            <span>{t("common.cancel")}</span>
          </button>
        ) : (
          <button
            type="submit"
            className={`df-ai-empty-act primary${canSubmit ? "" : " disabled"}`}
            data-testid="ai-prompt-submit"
            disabled={!canSubmit}
          >
            {isExpand && !trimmed ? (
              <span>{t("ai.btnExpand")}</span>
            ) : (
              <>
                <ArrowUp size={13} strokeWidth={2.2} />
                <span>{isExpand ? t("ai.btnExpand") : t("ai.btnGenerate")}</span>
              </>
            )}
          </button>
        )}
      </form>

      {error && !busy && (
        <div className="df-ai-empty-err" data-testid="ai-prompt-error" role="alert">
          <span>{error}</span>
        </div>
      )}
    </div>
  );
};
