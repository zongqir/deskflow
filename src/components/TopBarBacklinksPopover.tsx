import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight } from "lucide-react";
import type { BoardBacklink } from "../../shared/types.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useI18n } from "../hooks/useLocale.js";

export interface TopBarBacklinksPopoverProps {
  anchor: AnchorBox;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  backlinks: BoardBacklink[];
  onJumpBacklink: (bl: BoardBacklink) => void;
  onClose: () => void;
}

export const TopBarBacklinksPopover: React.FC<TopBarBacklinksPopoverProps> = ({
  anchor,
  triggerRef,
  backlinks,
  onJumpBacklink,
  onClose,
}) => {
  const { t } = useI18n();
  const backlinksFloat = useFloatingAnchor<HTMLDivElement>({
    anchor,
    placement: "bottom-start",
    offsetPx: 6,
    paddingPx: 10,
  });

  useEffect(() => {
    const onDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (backlinksFloat.floatingRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [backlinksFloat.floatingRef, onClose, triggerRef]);

  return createPortal(
    <div
      ref={backlinksFloat.floatingRef}
      className="df-backlinks-pop"
      data-testid="topbar-backlinks-popover"
      role="menu"
      style={backlinksFloat.style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="df-backlinks-head">{t("topbar.backlinksHead")}</div>
      <div className="df-backlinks-list">
        {backlinks.map((bl) => (
          <button
            key={`${bl.fromBoardId}:${bl.fromNodeId}`}
            type="button"
            role="menuitem"
            className="df-backlinks-item"
            data-testid="topbar-backlink-item"
            onClick={() => {
              onClose();
              onJumpBacklink(bl);
            }}
          >
            <span className="df-backlinks-item-main">
              <span className="df-backlinks-board">{bl.fromBoardName}</span>
              {bl.fromNodeTitle && bl.fromNodeTitle !== bl.fromBoardName && (
                <span className="df-backlinks-node">{bl.fromNodeTitle}</span>
              )}
            </span>
            <ArrowUpRight size={12.5} strokeWidth={2} />
          </button>
        ))}
      </div>
    </div>,
    document.querySelector(".df-app") ?? document.body
  );
};
