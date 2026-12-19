import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorBoundary } from "../src/components/ErrorBoundary.js";

describe("ErrorBoundary", () => {
  it("renders children untouched when healthy", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ErrorBoundary,
        { scope: "canvas" },
        React.createElement("div", { "data-testid": "child-ok" }, "healthy")
      )
    );
    expect(html).toContain('data-testid="child-ok"');
    expect(html).toContain("healthy");
  });

  it("classifies standard render errors vs dynamic chunk load errors", () => {
    expect(ErrorBoundary.getDerivedStateFromError(new Error("boom"))).toEqual({
      hasError: true,
      isChunkError: false,
    });
    expect(
      ErrorBoundary.getDerivedStateFromError(
        new TypeError("Failed to fetch dynamically imported module: /assets/CommandPalette.js")
      )
    ).toEqual({
      hasError: true,
      isChunkError: true,
    });
  });

  it("renders calm scope-specific fallback without exposing raw error text", () => {
    const instCanvas = new ErrorBoundary({ scope: "canvas", children: null });
    instCanvas.state = { hasError: true, isChunkError: false };
    const canvasHtml = renderToStaticMarkup(instCanvas.render() as React.ReactElement);
    expect(canvasHtml).toContain('data-testid="error-boundary-canvas"');
    expect(canvasHtml).toContain("Retry");
    expect(canvasHtml).toContain("Refresh page");

    const instOverlays = new ErrorBoundary({ scope: "overlays", children: null });
    instOverlays.state = { hasError: true, isChunkError: true };
    const overlayHtml = renderToStaticMarkup(instOverlays.render() as React.ReactElement);
    expect(overlayHtml).toContain('data-testid="error-boundary-overlays"');
    expect(overlayHtml).toContain("df-toast");
    expect(overlayHtml).toContain("Module updated");

    const instApp = new ErrorBoundary({ scope: "app", children: null });
    instApp.state = { hasError: true, isChunkError: true };
    const appHtml = renderToStaticMarkup(instApp.render() as React.ReactElement);
    expect(appHtml).toContain('data-testid="error-boundary-app"');
    expect(appHtml).toContain("New version available");
    expect(appHtml).not.toContain("Retry");
  });
});
