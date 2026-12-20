import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { PUBLIC_REPO_URL } from "../api/demoState.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";

const DOCKER_RUN_CMD =
  "docker run -d --name desk-flow -p 4321:4321 -v deskflow_data:/data ghcr.io/zongqir/deskflow:latest";

interface SelfHostModalProps {
  open: boolean;
  onClose: () => void;
}

export const SelfHostModal: React.FC<SelfHostModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(DOCKER_RUN_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="df-modal-scrim"
      data-testid="selfhost-modal"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-help-panel"
        style={{ width: "min(540px, 92vw)" }}
        role="dialog"
        aria-modal="true"
        aria-label={t("demo.selfHostTitle")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <span>{t("demo.selfHostTitle")}</span>
          <button
            type="button"
            className="df-icon-btn"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>
        <div style={{ padding: "14px 18px 18px" }}>
          <div className="df-help-sec-title" style={{ marginBottom: 8 }}>
            {t("demo.selfHostCmdLabel")}
          </div>
          <div className="df-selfhost-cmd">
            <code>{DOCKER_RUN_CMD}</code>
            <button
              type="button"
              className="df-demo-pill-btn is-primary"
              data-testid="selfhost-copy-btn"
              onClick={handleCopy}
            >
              {copied ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={2} />}
              <span>{copied ? t("demo.selfHostCopied") : t("demo.selfHostCopy")}</span>
            </button>
          </div>
          <ul className="df-selfhost-perks">
            <li>{t("demo.selfHostPerk1")}</li>
            <li>{t("demo.selfHostPerk2")}</li>
            <li>{t("demo.selfHostPerk3")}</li>
            <li>{t("demo.selfHostPerk4")}</li>
          </ul>
          <div className="df-selfhost-links">
            <a
              className="df-demo-pill-btn is-primary"
              href={PUBLIC_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{t("demo.selfHostRepo")}</span>
              <ExternalLink size={11.5} strokeWidth={2} />
            </a>
            <a
              className="df-demo-pill-btn"
              href={`${PUBLIC_REPO_URL}/blob/main/docs/SELF-HOSTING.md`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{t("demo.selfHostDocs")}</span>
              <ExternalLink size={11.5} strokeWidth={2} />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
