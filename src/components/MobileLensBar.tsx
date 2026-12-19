import React from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type { MobileLens } from "../domain/mobileOutline.js";
import { useI18n } from "../hooks/useLocale.js";

interface MobileLensBarProps {
  activeLens: MobileLens;
  isWorkspaceLens: boolean;
  hasEdges: boolean;
  focusCount: number;
  showStageTab: boolean;
  canShowWorkspace: boolean;
  canFoldAll: boolean;
  allTreesCollapsed: boolean;
  onSelectLens: (lens: MobileLens | "workspace") => void;
  onToggleFoldAll: () => void;
}

export const MobileLensBar: React.FC<MobileLensBarProps> = ({
  activeLens,
  isWorkspaceLens,
  hasEdges,
  focusCount,
  showStageTab,
  canShowWorkspace,
  canFoldAll,
  allTreesCollapsed,
  onSelectLens,
  onToggleFoldAll,
}) => {
  const { t } = useI18n();
  return (
  <div className="df-ml-lenses" onClick={(e) => e.stopPropagation()}>
    <div className="df-ml-tabs" role="tablist" aria-label={t("mobile.lensAria")}>
      <button
        type="button"
        role="tab"
        data-testid="lens-tab-outline"
        aria-selected={!isWorkspaceLens && activeLens === "outline"}
        className={`df-ml-tab${!isWorkspaceLens && activeLens === "outline" ? " active" : ""}`}
        onClick={() => onSelectLens("outline")}
      >
        {hasEdges ? t("mobile.lensOutline") : t("mobile.lensAll")}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="lens-tab-focus"
        aria-selected={!isWorkspaceLens && activeLens === "focus"}
        className={`df-ml-tab${!isWorkspaceLens && activeLens === "focus" ? " active" : ""}`}
        onClick={() => onSelectLens("focus")}
      >
        <span>{t("mobile.lensFocus")}</span>
        {focusCount > 0 && <span className="df-ml-tab-num">{focusCount}</span>}
      </button>
      {showStageTab && (
        <button
          type="button"
          role="tab"
          data-testid="lens-tab-stage"
          aria-selected={!isWorkspaceLens && activeLens === "stage"}
          className={`df-ml-tab${!isWorkspaceLens && activeLens === "stage" ? " active" : ""}`}
          onClick={() => onSelectLens("stage")}
        >
          {t("mobile.lensStages")}
        </button>
      )}
    </div>

    <div className="df-ml-lens-end">
      {canFoldAll && (
        <button
          type="button"
          className="df-ml-fold-all"
          data-testid="mobile-fold-all"
          aria-label={allTreesCollapsed ? t("mobile.expandAll") : t("mobile.collapseAll")}
          onClick={onToggleFoldAll}
        >
          {allTreesCollapsed ? (
            <ChevronsUpDown size={13} strokeWidth={1.9} />
          ) : (
            <ChevronsDownUp size={13} strokeWidth={1.9} />
          )}
          <span>{allTreesCollapsed ? t("mobile.expandShort") : t("mobile.collapseShort")}</span>
        </button>
      )}
      {canShowWorkspace && (
        <button
          type="button"
          role="tab"
          data-testid="lens-tab-workspace"
          aria-selected={isWorkspaceLens}
          className={`df-ml-scope-btn${isWorkspaceLens ? " active" : ""}`}
          onClick={() => onSelectLens("workspace")}
        >
          <span>{t("mobile.lensBoards")}</span>
        </button>
      )}
    </div>
  </div>
  );
};
