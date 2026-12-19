import React, { useEffect } from "react";
import { Check, Sparkles, X } from "lucide-react";
import { useI18n } from "../hooks/useLocale.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";

export interface AiPatchReviewBarProps {
  summary: string;
  addedCount: number;
  updatedCount: number;
  onAccept: () => void;
  onReject: () => void;
}

export const AiPatchReviewBar: React.FC<AiPatchReviewBarProps> = ({
  summary,
  addedCount,
  updatedCount,
  onAccept,
  onReject,
}) => {
  const { t } = useI18n();
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (useUiTransientStore.getState().activeModalCount > 0) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      e.preventDefault();
      onReject();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onReject]);

  const counts: string[] = [];
  if (addedCount > 0) counts.push(t("ai.reviewAdded", { count: addedCount }));
  if (updatedCount > 0) counts.push(t("ai.reviewUpdated", { count: updatedCount }));

  return (
    <div
      className="df-ai-review-wrap"
      data-testid="ai-patch-review-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="df-spotlight-pill df-ai-review-pill">
        <Sparkles size={13} strokeWidth={2} className="df-ai-review-ico" />
        <span className="df-ai-review-text">
          {t("ai.reviewPrefix")}<strong>{summary || t("ai.reviewFallback")}</strong>
          {counts.length > 0 ? ` (${counts.join(" · ")})` : ""}
        </span>
        <button
          type="button"
          className="df-spotlight-pill-exit df-ai-review-accept"
          data-testid="ai-patch-accept"
          onClick={onAccept}
        >
          <Check size={12} strokeWidth={2.4} />
          <span>{t("ai.reviewAccept")}</span>
        </button>
        <button
          type="button"
          className="df-spotlight-pill-exit"
          data-testid="ai-patch-reject"
          onClick={onReject}
        >
          <X size={12} strokeWidth={2.2} />
          <span>{t("ai.reviewDiscard")}</span>
        </button>
      </div>
    </div>
  );
};
