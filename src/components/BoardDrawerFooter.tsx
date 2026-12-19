import React from "react";
import { ExternalLink, HelpCircle, KeyRound, LogIn, LogOut, RotateCcw } from "lucide-react";
import type { AuthUserInfo } from "../api/client.js";
import { isStandaloneDemo, PUBLIC_REPO_URL } from "../api/demoState.js";
import { useI18n } from "../hooks/useLocale.js";

export interface BoardDrawerFooterProps {
  isMobile: boolean;
  isDemo: boolean;
  authUser: AuthUserInfo | null;
  onClose: () => void;
  onResetDemo?: () => void;
  onOpenShortcuts: () => void;
  onOpenTokens?: () => void;
  onLogout: () => void;
}

export const BoardDrawerFooter: React.FC<BoardDrawerFooterProps> = ({
  isMobile,
  isDemo,
  authUser,
  onClose,
  onResetDemo,
  onOpenShortcuts,
  onOpenTokens,
  onLogout,
}) => {
  const { t } = useI18n();
  if (!authUser && isMobile) return null;

  return (
    <div className="df-drawer-foot" data-testid="drawer-footer">
      {authUser ? (
        <>
          <div
            className="df-drawer-account"
            data-testid="drawer-account-avatar"
            title={authUser.id}
            aria-label={authUser.id}
          >
            <span className="df-drawer-avatar" aria-hidden="true">
              {(authUser.id.trim() || authUser.label.trim() || "U").slice(0, 1).toUpperCase()}
            </span>
          </div>
          <div className="df-drawer-foot-acts">
            {isDemo && onResetDemo && (
              <button
                type="button"
                className="df-drawer-foot-icon"
                data-testid="drawer-demo-reset-btn"
                title={t("demo.resetTip")}
                aria-label={t("demo.resetTip")}
                onClick={() => {
                  onClose();
                  onResetDemo();
                }}
              >
                <RotateCcw size={13.5} strokeWidth={1.85} />
              </button>
            )}
            {!isDemo && onOpenTokens && (
              <button
                type="button"
                className="df-drawer-foot-icon"
                data-testid="drawer-tokens-btn"
                title={t("drawer.apiTokensTip")}
                aria-label={t("drawer.apiTokensAria")}
                onClick={() => {
                  onClose();
                  onOpenTokens();
                }}
              >
                <KeyRound size={13.5} strokeWidth={1.85} />
              </button>
            )}
            {!isMobile && (
              <button
                type="button"
                className="df-drawer-foot-icon"
                data-testid="drawer-shortcuts-btn"
                title={t("drawer.shortcutsTip")}
                aria-label={t("drawer.shortcutsAria")}
                onClick={() => {
                  onClose();
                  onOpenShortcuts();
                }}
              >
                <HelpCircle size={13.5} strokeWidth={1.85} />
              </button>
            )}
            <span className="df-drawer-foot-sep" aria-hidden="true" />
            {isDemo && isStandaloneDemo() ? (
              <a
                className="df-logout-btn"
                data-testid="drawer-selfhost-link"
                href={PUBLIC_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                title={t("drawer.selfHostTip")}
              >
                <span>{t("demo.selfHost")}</span>
                <ExternalLink size={12.5} strokeWidth={1.85} />
              </a>
            ) : (
              <button
                type="button"
                className="df-logout-btn"
                data-testid="drawer-logout-btn"
                title={isDemo ? t("demo.loginTip") : t("drawer.signOutTip")}
                aria-label={isDemo ? t("demo.loginTip") : t("drawer.signOutTip")}
                onClick={() => {
                  onClose();
                  onLogout();
                }}
              >
                {isDemo ? <LogIn size={13} strokeWidth={1.85} /> : <LogOut size={13} strokeWidth={1.85} />}
                <span>{isDemo ? t("demo.login") : t("drawer.signOut")}</span>
              </button>
            )}
          </div>
        </>
      ) : (
        <button
          type="button"
          className="df-drawer-help-btn"
          data-testid="drawer-shortcuts-btn"
          title={t("drawer.shortcutsTip")}
          onClick={() => {
            onClose();
            onOpenShortcuts();
          }}
        >
          <span className="df-drawer-help-left">
            <HelpCircle size={13.5} strokeWidth={1.85} />
            <span>{t("drawer.shortcutsLabel")}</span>
          </span>
          <kbd className="df-kbd">?</kbd>
        </button>
      )}
    </div>
  );
};
