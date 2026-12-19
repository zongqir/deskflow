import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Star } from "lucide-react";
import type { Board, SearchHit } from "../../shared/types.js";
import { api } from "../api/client.js";
import { useI18n } from "../hooks/useLocale.js";
import { hapticTap } from "../hooks/useMobileRowSwipe.js";
import {
  buildWorkspaceExecutionPlan,
  hydrateWorkspaceTriage,
  type BoardExecutionPlan,
  type ExecutionItem,
} from "../domain/boardExecution.js";
import { loadAllOfflineBoards } from "../domain/index.js";

export interface MobileWorkspaceTriageProps {
  activeBoard: Board | null;
  isOffline: boolean;
  onJumpToHit: (hit: SearchHit) => void;
  onQuickToggleDone: (hit: SearchHit) => Promise<void>;
}

function toSearchHit(item: ExecutionItem): SearchHit {
  return {
    boardId: item.boardId,
    boardName: item.boardName,
    archived: false,
    nodeId: item.nodeId,
    path: item.path,
    trail: item.trail,
    title: item.title,
    snippet: "",
    weight: item.weight,
    flow: item.flow,
    done: false,
    deadline: item.deadline,
    urgent: item.deadlineUrgency === "urgent" || item.deadlineUrgency === "overdue",
    overdue: item.deadlineUrgency === "overdue",
  };
}

function buildOfflinePlan(liveBoard: Board | null): BoardExecutionPlan {
  const cached = loadAllOfflineBoards();
  if (!liveBoard) return buildWorkspaceExecutionPlan(cached);
  const replaced = cached.some((b) => b.id === liveBoard.id)
    ? cached.map((b) => (b.id === liveBoard.id ? liveBoard : b))
    : [liveBoard, ...cached];
  return buildWorkspaceExecutionPlan(replaced);
}

export const MobileWorkspaceTriage: React.FC<MobileWorkspaceTriageProps> = ({
  activeBoard,
  isOffline,
  onJumpToHit,
  onQuickToggleDone,
}) => {
  const { locale, t } = useI18n();
  const [plan, setPlan] = useState<BoardExecutionPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [showBlocked, setShowBlocked] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    void locale;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      if (isOffline) {
        if (seq === seqRef.current) setPlan(buildOfflinePlan(activeBoard));
        return;
      }
      const res = await api.triage();
      if (seq === seqRef.current) setPlan(hydrateWorkspaceTriage(res));
    } catch {
      if (seq === seqRef.current) setPlan(buildOfflinePlan(activeBoard));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [activeBoard, isOffline, locale]);

  const boardKey = `${activeBoard?.id ?? ""}:${activeBoard?.rev ?? 0}`;
  useEffect(() => {
    void load();
  }, [boardKey, load]);

  const handleToggleDone = async (item: ExecutionItem) => {
    hapticTap(12);
    setPlan((prev) => {
      if (!prev) return prev;
      const drop = (list: ExecutionItem[]) => list.filter((x) => x.key !== item.key);
      const clarify = drop(prev.clarify);
      const urgent = drop(prev.urgent);
      const actionable = drop(prev.actionable);
      const blocked = drop(prev.blocked);
      return {
        ...prev,
        clarify,
        urgent,
        actionable,
        blocked,
        totalActive: clarify.length + urgent.length + actionable.length + blocked.length,
      };
    });
    try {
      await onQuickToggleDone(toSearchHit(item));
      void load();
    } catch {
      void load();
    }
  };

  if (loading && !plan) {
    return <div className="df-m-empty" data-testid="mobile-workspace-triage">{t("mobile.triageLoading")}</div>;
  }

  const sections: Array<{ id: string; title: string; items: ExecutionItem[] }> = [
    { id: "clarify", title: t("exec.clarify"), items: plan?.clarify ?? [] },
    { id: "urgent", title: t("exec.urgent"), items: plan?.urgent ?? [] },
    { id: "actionable", title: t("exec.actionable"), items: plan?.actionable ?? [] },
  ].filter((s) => s.items.length > 0);
  const blocked = plan?.blocked ?? [];

  const renderRow = (item: ExecutionItem) => (
    <div
      key={item.key}
      className="df-mw-row"
      data-testid="mobile-workspace-item"
      onClick={() => onJumpToHit(toSearchHit(item))}
    >
      <span className="df-mw-dot-slot" aria-hidden="true">
        {item.flow === "active" ? (
          <span className="df-ml-dot is-active" />
        ) : item.flow === "fuzzy" ? (
          <span className="df-ml-dot is-fuzzy" />
        ) : item.flow === "waiting" ? (
          <span className="df-ml-dot is-waiting" />
        ) : item.weight === 1 ? (
          <Star size={12} fill="currentColor" strokeWidth={1.8} className="df-mw-star" />
        ) : (
          <span className="df-ml-dot is-plain" />
        )}
      </span>
      <div className="df-mw-main">
        <div className="df-mw-title-line">
          {item.weight === 1 && item.flow !== "none" && (
            <Star size={11} fill="currentColor" strokeWidth={1.8} className="df-mw-star" aria-hidden="true" />
          )}
          <span className={`df-mw-title${item.weight === 1 ? " is-core" : ""}`}>{item.title}</span>
        </div>
        <div className="df-mw-meta">
          <span>{item.boardName}</span>
          {item.trail.length > 0 && <span>· {item.trail.join(" / ")}</span>}
          {item.deadlineText && (
            <span className={`df-mw-due ${item.deadlineUrgency ?? ""}`}>· {item.deadlineText}</span>
          )}
        </div>
      </div>
      <button
        type="button"
        className="df-mw-check"
        data-testid="mobile-workspace-done-btn"
        aria-label={t("exec.markDoneAria", { title: item.title })}
        onClick={(e) => {
          e.stopPropagation();
          void handleToggleDone(item);
        }}
      >
        <Check size={11} strokeWidth={2.4} />
      </button>
    </div>
  );

  if (sections.length === 0 && blocked.length === 0) {
    return (
      <div className="df-m-empty" data-testid="mobile-workspace-triage">
        {t("mobile.triageEmpty")}
      </div>
    );
  }

  return (
    <div className="df-ml-groups" data-testid="mobile-workspace-triage" onClick={(e) => e.stopPropagation()}>
      {sections.map((sec) => (
        <section key={sec.id} className="df-ml-group">
          <div className="df-ml-sec-head">
            <span className="df-ml-sec-title">{sec.title}</span>
            <span className="df-ml-sec-count">{sec.items.length}</span>
          </div>
          <div className="df-ml-sheet">{sec.items.map(renderRow)}</div>
        </section>
      ))}
      {blocked.length > 0 && (
        <section className="df-ml-done-sec">
          <button
            type="button"
            className="df-ml-done-toggle"
            onClick={() => setShowBlocked((v) => !v)}
          >
            {showBlocked ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>{t("mobile.triageWaitingUpstream")}</span>
            <span className="df-ml-sec-count">{blocked.length}</span>
          </button>
          {showBlocked && <div className="df-ml-sheet is-done-sheet">{blocked.map(renderRow)}</div>}
        </section>
      )}
    </div>
  );
};
