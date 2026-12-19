import React from "react";
import { t } from "../../shared/i18n/index.js";
import { reportClientError } from "../api/clientErrorReporter.js";

export type ErrorBoundaryScope = "app" | "canvas" | "overlays";

interface ErrorBoundaryProps {
  scope: ErrorBoundaryScope;
  resetKey?: string;
  onReset?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
}

function detectChunkError(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  return /ChunkLoadError|Loading chunk|Loading CSS chunk|dynamically imported module|Failed to fetch dynamically imported/i.test(
    msg
  );
}

function resolveDocumentTheme(): "day" | "night" {
  if (typeof document === "undefined") return "day";
  return document.documentElement.dataset.theme === "night" ? "night" : "day";
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, isChunkError: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, isChunkError: detectChunkError(error) };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[DeskFlow:${this.props.scope}] render error`, error, info.componentStack);
    if (import.meta.env.PROD) {
      reportClientError({
        scope: `boundary:${this.props.scope}`,
        message: error.message || error.name,
        stack: `${error.stack ?? ""}\n${info.componentStack ?? ""}`,
      });
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isChunkError: false });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, isChunkError: false });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { scope } = this.props;
    const { isChunkError } = this.state;

    if (scope === "overlays") {
      return (
        <div className="df-toast" role="alert" data-testid="error-boundary-overlays">
          <span>{isChunkError ? t("err.overlayUpdated") : t("err.overlayFailed")}</span>
          <button type="button" className="df-toast-undo" onClick={this.handleRetry}>
            {t("common.retry")}
          </button>
          <button type="button" className="df-toast-undo" onClick={this.handleReload}>
            {t("common.refresh")}
          </button>
        </div>
      );
    }

    const title = isChunkError
      ? t("err.versionUpdated")
      : scope === "canvas"
        ? t("err.canvasFailed")
        : t("err.appFailed");
    const sub = isChunkError
      ? t("err.reloadHint")
      : scope === "canvas"
        ? t("err.canvasHint")
        : t("err.appHint");

    const card = (
      <div className="df-login-stage" role="alert" data-testid={`error-boundary-${scope}`}>
        <div className="df-login-card">
          <div className="df-login-mark" aria-hidden="true">
            <span className="df-login-dot core" />
            <span className="df-login-dot fuzzy" />
            <span className="df-login-dot clear" />
          </div>
          <h1 className="df-login-title">{title}</h1>
          <p className="df-login-sub">{sub}</p>
          <div className="df-login-actions">
            {!isChunkError && (
              <button type="button" className="df-login-secondary" onClick={this.handleRetry}>
                {t("common.retry")}
              </button>
            )}
            <button type="button" className="df-login-submit" onClick={this.handleReload}>
              {t("common.refreshPage")}
            </button>
          </div>
        </div>
      </div>
    );

    if (scope === "app") {
      return <div className={`df-app theme-${resolveDocumentTheme()}`}>{card}</div>;
    }
    return card;
  }
}
