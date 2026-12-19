/// <reference types="vite/client" />
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/theme.css";
import { App } from "./App.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { reportClientError } from "./api/clientErrorReporter.js";
import { isStandaloneDemo } from "./api/demoState.js";
import { initAppLocale } from "./hooks/useLocale.js";

const localeReady = initAppLocale().catch(() => {});

// Overlap main view chunk download with locale bundle & /api/bootstrap immediately on boot.
{
  const isMobileBoot =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 768px)").matches;
  let mobilePrefView: string | null = null;
  try {
    mobilePrefView = sessionStorage.getItem("deskflow-mobile-view");
  } catch {
    // ignore storage restrictions
  }
  if (isMobileBoot) {
    void import("./components/MobileTopHeader.js").catch(() => {});
  }
  if (isMobileBoot && mobilePrefView !== "canvas") {
    void import("./components/MobileListView.js").catch(() => {});
  } else {
    void import("./canvas/InfiniteCanvas.js").catch(() => {});
  }
}

void localeReady.finally(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
});

if (import.meta.env.PROD) {
  const getLocalBuildTag = (): string | null => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="deskflow-build"]');
    if (meta?.content && meta.content !== "__DESKFLOW_BUILD__") {
      return meta.content;
    }
    const scripts = document.querySelectorAll<HTMLScriptElement>("script[src]");
    for (const s of scripts) {
      const m = s.src.match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
      if (m) return m[1];
    }
    return null;
  };

  let swReg: ServiceWorkerRegistration | null = null;
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then((reg) => {
          swReg = reg;
          void reg.update().catch(() => {});
        })
        .catch(() => {
          // ignore registration error on unsupported origins
        });
    });
  }

  let notified = false;
  const checkServerBuild = () => {
    if (notified || isStandaloneDemo()) return;
    const localTag = getLocalBuildTag();
    if (!localTag) return;
    if (swReg) void swReg.update().catch(() => {});
    fetch("/api/health", { cache: "no-store" })
      .then((res) => {
        const remoteTag = res.headers.get("X-DeskFlow-Build");
        if (remoteTag && remoteTag !== "dev" && remoteTag !== localTag) {
          notified = true;
          window.dispatchEvent(new CustomEvent("deskflow:update-available"));
        }
      })
      .catch(() => {});
  };

  window.setTimeout(checkServerBuild, 1200);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkServerBuild();
  });
  window.addEventListener("focus", checkServerBuild);
  window.addEventListener("error", (ev) => {
    reportClientError({
      scope: "window:error",
      message: ev.message || (ev.error instanceof Error ? ev.error.message : "Unhandled error"),
      stack: ev.error instanceof Error ? ev.error.stack : undefined,
    });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason;
    reportClientError({
      scope: "window:unhandledrejection",
      message: r instanceof Error ? r.message : String(r ?? "Unhandled rejection"),
      stack: r instanceof Error ? r.stack : undefined,
    });
  });
}
