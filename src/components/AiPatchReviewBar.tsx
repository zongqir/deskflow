import React, { useEffect } from "react";
import { Check, Sparkles, X } from "lucide-react";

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
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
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
  if (addedCount > 0) counts.push(`+${addedCount} 增`);
  if (updatedCount > 0) counts.push(`~${updatedCount} 改`);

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
          AI 拟融入 · <strong>{summary || "画布增量建议"}</strong>
          {counts.length > 0 ? `（${counts.join(" · ")}）` : ""}
        </span>
        <button
          type="button"
          className="df-spotlight-pill-exit df-ai-review-accept"
          data-testid="ai-patch-accept"
          onClick={onAccept}
        >
          <Check size={12} strokeWidth={2.4} />
          <span>接受融入</span>
        </button>
        <button
          type="button"
          className="df-spotlight-pill-exit"
          data-testid="ai-patch-reject"
          onClick={onReject}
        >
          <X size={12} strokeWidth={2.2} />
          <span>放弃</span>
        </button>
      </div>
    </div>
  );
};
