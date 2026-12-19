import React, { useMemo } from "react";
import { ArrowUp, CornerDownRight, Loader2, Sparkles, X } from "lucide-react";
import { getQuickCaptureDateTokens } from "../../shared/deadline.js";

export interface CaptureParentTarget {
  id: string;
  title: string;
}

interface MobileQuickCaptureProps {
  quickText: string;
  quickFocused: boolean;
  captureParent: CaptureParentTarget | null;
  quickInputRef: React.RefObject<HTMLInputElement | null>;
  aiEnabled?: boolean;
  aiActive?: boolean;
  aiBusy?: boolean;
  aiBusyStage?: string | null;
  aiError?: string | null;
  aiIsExpand?: boolean;
  aiAllowEmptySubmit?: boolean;
  onToggleAi?: () => void;
  onCancelAi?: () => void;
  onChangeText: (value: string) => void;
  onFocusChange: (focused: boolean) => void;
  onAppendToken: (token: string) => void;
  onClearParent: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const MobileQuickCapture: React.FC<MobileQuickCaptureProps> = ({
  quickText,
  quickFocused,
  captureParent,
  quickInputRef,
  aiEnabled = false,
  aiActive = false,
  aiBusy = false,
  aiBusyStage = null,
  aiError = null,
  aiIsExpand = false,
  aiAllowEmptySubmit = false,
  onToggleAi,
  onCancelAi,
  onChangeText,
  onFocusChange,
  onAppendToken,
  onClearParent,
  onSubmit,
}) => {
  const dateTokens = useMemo(() => getQuickCaptureDateTokens(), []);
  const showAiMode = aiEnabled && !captureParent && (aiActive || aiBusy);
  const canSubmit = showAiMode
    ? !aiBusy && (Boolean(quickText.trim()) || (aiIsExpand && aiAllowEmptySubmit))
    : Boolean(quickText.trim());
  const aiStatusLabel =
    aiBusyStage === "compiling"
      ? "编译排布…"
      : aiBusyStage === "retrying"
        ? "校验修正…"
        : aiIsExpand
          ? "拆解子空间…"
          : "AI 推演画布…";

  return (
    <div
      className={`df-m-capture-dock${quickFocused ? " focused" : ""}${captureParent ? " has-parent" : ""}${showAiMode ? " is-ai" : ""}`}
      data-testid="mobile-quick-capture"
      data-capture-mode={showAiMode ? "ai" : "note"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {showAiMode && aiError && !aiBusy && (
        <div className="df-m-capture-err" data-testid="mobile-capture-ai-error" role="alert">
          {aiError}
        </div>
      )}

      {quickFocused && !showAiMode && (
        <div className="df-m-quick-chips">
          {dateTokens.map((tok) => (
            <button
              key={tok}
              type="button"
              className="df-m-quick-chip"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onAppendToken(tok)}
            >
              +{tok}
            </button>
          ))}
          <button
            type="button"
            className="df-m-quick-chip dismiss"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => quickInputRef.current?.blur()}
          >
            收起
          </button>
        </div>
      )}

      <div className="df-m-capture-card">
        {captureParent && (
          <div className="df-m-capture-ctx" data-testid="mobile-capture-ctx">
            <CornerDownRight size={12} strokeWidth={2.1} className="df-m-capture-ctx-ico" />
            <span className="df-m-capture-ctx-text">
              添加到「{captureParent.title || "未命名"}」下
            </span>
            <button
              type="button"
              className="df-m-capture-ctx-x"
              data-testid="mobile-capture-ctx-clear"
              title="切换回添加到本层"
              aria-label="取消分支定位"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClearParent}
            >
              <X size={13} strokeWidth={2} />
            </button>
          </div>
        )}

        <form className="df-m-quick" onSubmit={onSubmit}>
          {showAiMode && aiBusy ? (
            <span className="df-m-quick-ai-status" data-testid="mobile-capture-ai-status">
              {aiStatusLabel}
            </span>
          ) : (
            <input
              ref={quickInputRef}
              type="text"
              className="df-m-quick-input"
              data-testid="mobile-capture-input"
              enterKeyHint="send"
              placeholder={
                showAiMode
                  ? aiIsExpand
                    ? "补充拆解方向…"
                    : "说说想干什么，AI 铺盘…"
                  : captureParent
                    ? "输入子节点内容…"
                    : "记一条新事项…"
              }
              value={quickText}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
              onChange={(e) => onChangeText(e.target.value)}
            />
          )}

          {aiEnabled && !captureParent && onToggleAi && (
            <button
              type="button"
              className={`df-m-quick-ai-btn${showAiMode ? " active" : ""}`}
              data-testid="mobile-capture-ai-toggle"
              aria-pressed={showAiMode}
              aria-label={showAiMode ? "切回速记" : "AI 一句话铺盘"}
              disabled={aiBusy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onToggleAi}
            >
              {aiBusy ? (
                <Loader2 size={13.5} strokeWidth={1.9} className="df-ai-spin" />
              ) : (
                <Sparkles size={13.5} strokeWidth={1.7} />
              )}
            </button>
          )}

          {showAiMode && aiBusy && onCancelAi ? (
            <button
              type="button"
              className="df-m-quick-cancel"
              data-testid="mobile-capture-ai-cancel"
              onClick={onCancelAi}
            >
              取消
            </button>
          ) : (
            <button
              type="submit"
              className={`df-m-quick-btn${showAiMode ? " is-ai" : ""}`}
              data-testid="mobile-capture-submit"
              disabled={!canSubmit}
              onMouseDown={(e) => e.preventDefault()}
              aria-label={showAiMode ? "AI 生成" : captureParent ? "添加到分支" : "添加到当前盘面"}
              title={showAiMode ? "AI 生成" : captureParent ? "添加到分支" : "添加到当前盘面"}
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
