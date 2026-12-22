import React, { useEffect, useMemo } from "react";
import { X } from "lucide-react";
import type { MessageKey } from "../../shared/i18n/index.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const SECTION_DEFS: Array<{ titleKey: MessageKey; indices: number[] }> = [
  { titleKey: "shortcuts.sec1", indices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { titleKey: "shortcuts.sec2", indices: [11, 12, 13, 14, 15, 16, 17, 18, 19, 31, 20, 21, 22, 23, 24] },
  { titleKey: "shortcuts.sec3", indices: [25, 26, 27, 28, 29, 30] },
];

export const ShortcutModal: React.FC<ShortcutModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);

  const groups = useMemo(
    () =>
      SECTION_DEFS.map((sec) => ({
        title: t(sec.titleKey),
        items: sec.indices.map((n) => ({
          keys: t(`shortcuts.k${n}` as MessageKey),
          desc: t(`shortcuts.d${n}` as MessageKey),
        })),
      })),
    [t]
  );

  useEffect(() => {
    if (!open || exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [exiting, open, onClose]);

  if (!open) return null;

  return (
    <div
      className="df-modal-scrim"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-help-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcuts.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <span>{t("shortcuts.title")}</span>
          <button type="button" className="df-icon-btn" aria-label={t("common.close")} onClick={onClose}>
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>
        <div className="df-help-grid">
          {groups.map((g) => (
            <div key={g.title} className="df-help-sec">
              <div className="df-help-sec-title">{g.title}</div>
              {g.items.map((it) => (
                <div key={it.keys} className="df-help-row">
                  <kbd className="df-kbd">{it.keys}</kbd>
                  <span>{it.desc}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
