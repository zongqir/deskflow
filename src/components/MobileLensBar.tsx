import React from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type { MobileLens } from "../domain/mobileOutline.js";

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
}) => (
  <div className="df-ml-lenses" onClick={(e) => e.stopPropagation()}>
    <div className="df-ml-tabs" role="tablist" aria-label="视图筛选">
      <button
        type="button"
        role="tab"
        data-testid="lens-tab-outline"
        aria-selected={!isWorkspaceLens && activeLens === "outline"}
        className={`df-ml-tab${!isWorkspaceLens && activeLens === "outline" ? " active" : ""}`}
        onClick={() => onSelectLens("outline")}
      >
        {hasEdges ? "大纲" : "全部"}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="lens-tab-focus"
        aria-selected={!isWorkspaceLens && activeLens === "focus"}
        className={`df-ml-tab${!isWorkspaceLens && activeLens === "focus" ? " active" : ""}`}
        onClick={() => onSelectLens("focus")}
      >
        <span>重点</span>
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
          阶段
        </button>
      )}
    </div>

    <div className="df-ml-lens-end">
      {canFoldAll && (
        <button
          type="button"
          className="df-ml-fold-all"
          data-testid="mobile-fold-all"
          aria-label={allTreesCollapsed ? "展开全部" : "收起全部"}
          onClick={onToggleFoldAll}
        >
          {allTreesCollapsed ? (
            <ChevronsUpDown size={13} strokeWidth={1.9} />
          ) : (
            <ChevronsDownUp size={13} strokeWidth={1.9} />
          )}
          <span>{allTreesCollapsed ? "展开" : "收起"}</span>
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
          <span>全部盘</span>
        </button>
      )}
    </div>
  </div>
);
