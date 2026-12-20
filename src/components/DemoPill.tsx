import React, { lazy, Suspense, useState } from "react";
import { LogIn, RotateCcw, Server } from "lucide-react";
import { isStandaloneDemo } from "../api/demoState.js";
import { useI18n } from "../hooks/useLocale.js";

const SelfHostModal = lazy(() =>
  import("./SelfHostModal.js").then((m) => ({ default: m.SelfHostModal }))
);

interface DemoPillProps {
  onReset: () => void;
  onLogin: () => void;
}

/**
 * Quiet bottom-left desktop pill shown only in zero-login local sandbox mode.
 * In standalone static deployments (Cloudflare Pages), opens a 1-line Docker
 * self-hosting dialog instead of jumping away to a login screen.
 */
export const DemoPill: React.FC<DemoPillProps> = ({ onReset, onLogin }) => {
  const { t } = useI18n();
  const standalone = isStandaloneDemo();
  const [selfHostOpen, setSelfHostOpen] = useState(false);
  return (
    <>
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
          <button
            type="button"
            className="df-demo-pill-btn is-primary"
            data-testid="demo-selfhost-link"
            title={t("demo.selfHostTip")}
            onClick={() => setSelfHostOpen(true)}
          >
            <Server size={11.5} strokeWidth={2} />
            <span>{t("demo.selfHost")}</span>
          </button>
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
      {standalone && selfHostOpen && (
        <Suspense fallback={null}>
          <SelfHostModal open={selfHostOpen} onClose={() => setSelfHostOpen(false)} />
        </Suspense>
      )}
    </>
  );
};
