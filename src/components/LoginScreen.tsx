import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Eye, EyeOff, Globe, Lock, User } from "lucide-react";
import { LOCALE_OPTIONS } from "../../shared/i18n/index.js";
import { api, type AuthUserInfo } from "../api/client.js";
import { useI18n } from "../hooks/useLocale.js";

interface LoginScreenProps {
  onSuccess: (user: AuthUserInfo | null) => void;
  onEnterDemo?: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess, onEnterDemo }) => {
  const { locale, setLocale, t } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const shakeTimerRef = useRef<number | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);

  const triggerShake = () => {
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    setShaking(false);
    window.requestAnimationFrame(() => {
      setShaking(true);
      shakeTimerRef.current = window.setTimeout(() => {
        setShaking(false);
        shakeTimerRef.current = null;
      }, 300);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.authLogin(cleanUser, password);
      setPassword("");
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("login.authFailed"));
      triggerShake();
      window.requestAnimationFrame(() => {
        passwordInputRef.current?.focus();
        passwordInputRef.current?.select();
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="df-login-stage">
      <form
        method="post"
        className={`df-login-card${shaking ? " is-shaking" : ""}`}
        onSubmit={handleSubmit}
      >
        <div className="df-login-mark" aria-hidden="true">
          <span className="df-login-dot core" />
          <span className="df-login-dot fuzzy" />
          <span className="df-login-dot clear" />
        </div>
        <h1 className="df-login-title">DeskFlow</h1>
        <p className="df-login-sub">{t("login.subtitle")}</p>

        <div className="df-login-fields">
          <div className="df-login-field">
            <User size={14} strokeWidth={1.8} className="df-login-ico" />
            <input
              id="df-login-username"
              name="username"
              type="text"
              className="df-login-input"
              autoFocus
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={t("login.username")}
              aria-label={t("login.username")}
              value={username}
              disabled={busy}
              onChange={(e) => {
                setUsername(e.target.value);
                if (error) setError(null);
              }}
            />
          </div>

          <div className="df-login-field">
            <Lock size={14} strokeWidth={1.8} className="df-login-ico" />
            <input
              ref={passwordInputRef}
              id="df-login-password"
              name="password"
              type={showPwd ? "text" : "password"}
              className="df-login-input"
              autoComplete="current-password"
              placeholder={t("login.password")}
              aria-label={t("login.password")}
              value={password}
              disabled={busy}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
            />
            <button
              type="button"
              className="df-login-eye"
              tabIndex={-1}
              title={showPwd ? t("login.hidePwd") : t("login.showPwd")}
              aria-label={showPwd ? t("login.hidePwd") : t("login.showPwd")}
              onClick={() => setShowPwd((v) => !v)}
            >
              {showPwd ? <EyeOff size={14} strokeWidth={1.8} /> : <Eye size={14} strokeWidth={1.8} />}
            </button>
          </div>
        </div>

        {error && (
          <div className="df-login-err" role="alert">
            {error}
          </div>
        )}

        <button
          type="submit"
          className="df-login-submit"
          disabled={busy || username.trim().length === 0 || password.length === 0}
        >
          <span>{busy ? t("login.verifying") : t("login.submit")}</span>
          <ArrowRight size={14} strokeWidth={2} />
        </button>

        {onEnterDemo && (
          <button
            type="button"
            className="df-login-demo-btn"
            data-testid="login-demo-btn"
            disabled={busy}
            onClick={onEnterDemo}
          >
            <span>{t("login.tryDemo")}</span>
          </button>
        )}

        <div
          className="df-login-locale"
          role="group"
          aria-label={t("locale.switchAria")}
          data-testid="login-locale-toggle"
        >
          <Globe size={12} strokeWidth={1.85} aria-hidden="true" />
          {LOCALE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`df-login-locale-btn${locale === opt.id ? " active" : ""}`}
              data-testid={`login-locale-${opt.id}`}
              aria-pressed={locale === opt.id}
              onClick={() => setLocale(opt.id)}
            >
              {opt.shortLabel}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
};

export const BootGateScreen: React.FC<{ className: string }> = ({ className }) => {
  const { t } = useI18n();
  return (
    <div className={className}>
      <div className="df-boot-stage" role="status" aria-busy="true" aria-label={t("login.bootAria")}>
        <span className="df-boot-dots" aria-hidden="true">
          <i className="core" />
          <i className="fuzzy" />
          <i className="clear" />
        </span>
      </div>
    </div>
  );
};

export const OfflineGateScreen: React.FC<{ theme: string; isMobile?: boolean; onRetry: () => void }> = ({
  theme,
  isMobile = false,
  onRetry,
}) => {
  const { t } = useI18n();
  return (
    <div className={`df-app theme-${theme}${isMobile ? " is-mobile" : ""}`}>
      <div className="df-login-stage">
        <div className="df-login-card">
          <h1 className="df-login-title">DeskFlow</h1>
          <p className="df-login-sub">{t("login.offlineSub")}</p>
          <button type="button" className="df-login-submit" onClick={onRetry}>
            <span>{t("login.reconnect")}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
