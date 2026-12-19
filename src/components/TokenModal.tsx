import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, Plus, Trash2, X } from "lucide-react";
import { api, ApiError, type ApiTokenInfo } from "../api/client.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

interface TokenModalProps {
  open: boolean;
  onClose: () => void;
}

function buildAuthCommand(secret: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
  if (origin && !isLoopback) {
    return `desk-cli auth --token ${secret} --public-url ${origin}`;
  }
  if (origin) {
    return `desk-cli auth --token ${secret} --url ${origin}`;
  }
  return `desk-cli auth --token ${secret}`;
}

function formatShortDate(iso?: string): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export const TokenModal: React.FC<TokenModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copiedMode, setCopiedMode] = useState<"cmd" | "raw" | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);

  const loadTokens = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTokens();
      setTokens(res.tokens ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("tokens.errLoad"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) {
      setCreatedSecret(null);
      setConfirmRevokeId(null);
      setCopiedMode(null);
      setError(null);
      return;
    }
    void loadTokens();
  }, [loadTokens, open]);

  useEffect(() => {
    if (!open || exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [exiting, open, onClose]);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.createToken(label.trim() || "desk-cli");
      setCreatedSecret(res.secret);
      setLabel("");
      setTokens((prev) => [res.token, ...prev]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("tokens.errCreate"));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async (text: string, mode: "cmd" | "raw") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      setError(t("tokens.errClipboard"));
    }
  };

  const armRevoke = (id: string) => {
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    setConfirmRevokeId(id);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmRevokeId((cur) => (cur === id ? null : cur));
    }, 3500);
  };

  const handleRevoke = async (id: string) => {
    setConfirmRevokeId(null);
    setError(null);
    try {
      await api.revokeToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("tokens.errRevoke"));
    }
  };

  const authCmd = createdSecret ? buildAuthCommand(createdSecret) : "";

  return (
    <div
      className="df-modal-scrim"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-token-panel"
        data-testid="token-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("tokens.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <span className="df-token-title">
            <KeyRound size={14} strokeWidth={1.9} />
            <span>{t("tokens.title")}</span>
          </span>
          <button type="button" className="df-icon-btn" onClick={onClose} aria-label={t("common.close")}>
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>

        <form className="df-token-create" onSubmit={(e) => void handleCreate(e)}>
          <input
            type="text"
            className="df-token-input"
            data-testid="token-label-input"
            value={label}
            maxLength={32}
            placeholder={t("tokens.placeholder")}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <button
            type="submit"
            className="df-token-create-btn"
            data-testid="token-create-btn"
            disabled={creating}
          >
            <Plus size={13} strokeWidth={2} />
            <span>{creating ? t("tokens.creating") : t("tokens.create")}</span>
          </button>
        </form>

        {error && <div className="df-token-err">{error}</div>}

        {createdSecret && (
          <div className="df-token-secret-box" data-testid="token-created-box">
            <div className="df-token-secret-head">
              <span>{t("tokens.createdNotice")}</span>
              <div className="df-token-secret-acts">
                <button
                  type="button"
                  className="df-token-copy-btn primary"
                  data-testid="token-copy-cmd-btn"
                  onClick={() => void handleCopy(authCmd, "cmd")}
                >
                  {copiedMode === "cmd" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedMode === "cmd" ? t("common.copied") : t("tokens.copyCmd")}</span>
                </button>
                <button
                  type="button"
                  className="df-token-copy-btn"
                  onClick={() => void handleCopy(createdSecret, "raw")}
                >
                  {copiedMode === "raw" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedMode === "raw" ? t("common.copied") : t("tokens.copyRaw")}</span>
                </button>
              </div>
            </div>
            <code className="df-token-cmd">{authCmd}</code>
          </div>
        )}

        <div className="df-token-list">
          {loading ? (
            <div className="df-token-empty">{t("common.loading")}</div>
          ) : tokens.length === 0 ? (
            <div className="df-token-empty">{t("tokens.empty")}</div>
          ) : (
            tokens.map((tok) => (
              <div key={tok.id} className="df-token-row" data-testid="token-row">
                <div className="df-token-meta">
                  <div className="df-token-label">
                    <span>{tok.label}</span>
                    {tok.source === "env" && <span className="df-token-src">{t("tokens.sourceEnv")}</span>}
                  </div>
                  <div className="df-token-sub">
                    <code>{tok.prefix}</code>
                    {tok.createdAt && <span> · {formatShortDate(tok.createdAt)}</span>}
                    {tok.lastUsedAt && <span>{t("tokens.lastUsed", { date: formatShortDate(tok.lastUsedAt) })}</span>}
                  </div>
                </div>
                {tok.source === "ui" && (
                  <div className="df-token-row-act">
                    {confirmRevokeId === tok.id ? (
                      <button
                        type="button"
                        className="df-board-confirm-del"
                        data-testid="token-confirm-revoke-btn"
                        onClick={() => void handleRevoke(tok.id)}
                      >
                        {t("tokens.confirmRevoke")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="df-board-act danger"
                        data-testid="token-revoke-btn"
                        title={t("tokens.revokeTip")}
                        aria-label={t("tokens.revokeTip")}
                        onClick={() => armRevoke(tok.id)}
                      >
                        <Trash2 size={13} strokeWidth={1.8} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
