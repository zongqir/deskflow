import React from "react";
import { ExternalLink, LogIn, RotateCcw } from "lucide-react";
import { isStandaloneDemo, PUBLIC_REPO_URL } from "../api/demoState.js";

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
  const standalone = isStandaloneDemo();
  return (
    <div
      className="df-demo-pill"
      data-testid="demo-pill"
      role="status"
      aria-label={standalone ? "本地模式" : "体验沙盒"}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="df-demo-pill-tag" title="数据保存在当前浏览器本地（IndexedDB）">
        <i className="df-demo-pill-dot" aria-hidden="true" />
        <span>{standalone ? "本地模式" : "体验沙盒"}</span>
      </span>
      <span className="df-demo-pill-sep" aria-hidden="true" />
      <button
        type="button"
        className="df-demo-pill-btn"
        data-testid="demo-reset-btn"
        title="恢复初始示例盘"
        onClick={onReset}
      >
        <RotateCcw size={12} strokeWidth={2} />
        <span>重置</span>
      </button>
      {standalone ? (
        <a
          className="df-demo-pill-btn is-primary"
          data-testid="demo-selfhost-link"
          href={PUBLIC_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub 开源自托管（解锁多端同步与 AI 协同）"
        >
          <span>自托管</span>
          <ExternalLink size={11.5} strokeWidth={2} />
        </a>
      ) : (
        <button
          type="button"
          className="df-demo-pill-btn is-primary"
          data-testid="demo-login-btn"
          title="返回账号登录"
          onClick={onLogin}
        >
          <LogIn size={12} strokeWidth={2} />
          <span>登录</span>
        </button>
      )}
    </div>
  );
};
