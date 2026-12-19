import React, { useEffect, useRef, useState } from "react";
import type { LayerBreadcrumb } from "../domain/layerTree.js";
import { useI18n } from "../hooks/useLocale.js";

interface MobileMastheadProps {
  crumbs: LayerBreadcrumb[];
  title: string;
  canRename: boolean;
  onJumpDepth: (depth: number) => void;
  onRename?: (nextTitle: string) => void;
}

export const MobileMasthead: React.FC<MobileMastheadProps> = ({
  crumbs,
  title,
  canRename,
  onJumpDepth,
  onRename,
}) => {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [editing, title]);

  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [editing]);

  useEffect(() => {
    if (!canRename && editing) setEditing(false);
  }, [canRename, editing]);

  const editable = canRename && Boolean(onRename);

  const commit = () => {
    const clean = draft.trim();
    setEditing(false);
    if (clean && clean !== title) {
      onRename?.(clean);
    } else {
      setDraft(title);
    }
  };

  return (
    <div className="df-ml-masthead">
      {crumbs.length > 1 && (
        <nav className="df-ml-crumbs" aria-label={t("mobile.crumbsAria")}>
          {crumbs.slice(0, -1).map((c, idx) => (
            <React.Fragment key={c.id ?? "root"}>
              {idx > 0 && <span className="df-ml-crumb-sep">›</span>}
              <button
                type="button"
                className="df-ml-crumb-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpDepth(idx);
                }}
              >
                {c.title}
              </button>
            </React.Fragment>
          ))}
        </nav>
      )}
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          className="df-ml-title-input"
          data-testid="mobile-list-title-input"
          aria-label={t("mobile.renameTitleAria")}
          value={draft}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (composingRef.current || e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(title);
              setEditing(false);
            }
          }}
        />
      ) : (
        <h1
          className={`df-ml-title${editable ? " is-editable" : ""}`}
          data-testid="mobile-list-title"
          onClick={
            editable
              ? (e) => {
                  e.stopPropagation();
                  setDraft(title);
                  setEditing(true);
                }
              : undefined
          }
        >
          {title}
        </h1>
      )}
    </div>
  );
};
