import React from "react";
import { ExternalLink, LogIn, RotateCcw } from "lucide-react";
import { isStandaloneDemo, PUBLIC_REPO_URL } from "../api/demoState.js";
import { useI18n } from "../hooks/useLocale.js";

interface DemoPillProps {
  onReset: () => void;
  onLogin: () => void;
}

/**
 * Quiet bottom-left desktop pill shown only in zero-login local sandbox mode.
 * In standalone static deployments (Cloudflare Pages), links directly to the
 * self-hosted open-source repo instead of a dead login screen.
 */
export const DemoPill: React.FC<DemoPillProps> = ({ onReset, onLogin }) => {
  const { t } = useI18n();
  const standalone = isStandaloneDemo();
  return (
    <div
      className="df-demo-pill"
      data-testid="demo-pill"
      role="status"
      aria-label={standalone ? t("demo.localMode") : t("demo.sandboxMode")}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="df-demo-pill-tag" title={t("demo.localStorageTip")}>
        <i className="df-demo-pill-dot" aria-hidden="true" />
        <span>{standalone ? t("demo.localMode") : t("demo.sandboxMode")}</span>
      </span>
      <span className="df-demo-pill-sep" aria-hidden="true" />
      <button
        type="button"
        className="df-demo-pill-btn"
        data-testid="demo-reset-btn"
        title={t("demo.resetTip")}
        onClick={onReset}
      >
        <RotateCcw size={12} strokeWidth={2} />
        <span>{t("common.reset")}</span>
      </button>
      {standalone ? (
        <a
          className="df-demo-pill-btn is-primary"
          data-testid="demo-selfhost-link"
          href={PUBLIC_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          title={t("demo.selfHostTip")}
        >
          <span>{t("demo.selfHost")}</span>
          <ExternalLink size={11.5} strokeWidth={2} />
        </a>
      ) : (
        <button
          type="button"
          className="df-demo-pill-btn is-primary"
          data-testid="demo-login-btn"
          title={t("demo.loginTip")}
          onClick={onLogin}
        >
          <LogIn size={12} strokeWidth={2} />
          <span>{t("demo.login")}</span>
        </button>
      )}
    </div>
  );
};
