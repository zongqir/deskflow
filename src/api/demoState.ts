import type { AuthUserInfo } from "../../shared/contracts.js";
import { t } from "../../shared/i18n/index.js";

export const DEMO_USER: AuthUserInfo = { id: "demo", label: "Sandbox" };
export function getDemoUser(): AuthUserInfo {
  return { id: "demo", label: t("demo.userLabel") };
}
export const STANDALONE_DEMO = import.meta.env.VITE_STANDALONE_DEMO === "1";
export const PUBLIC_REPO_URL =
  (import.meta.env.VITE_PUBLIC_REPO_URL as string | undefined)?.trim() ||
  "https://github.com/zongqir/deskflow";

let demoActive = STANDALONE_DEMO;

export function isStandaloneDemo(): boolean {
  return STANDALONE_DEMO;
}

export function hasDemoQueryParam(): boolean {
  if (STANDALONE_DEMO) return true;
  if (typeof window === "undefined") return false;
  const raw = new URLSearchParams(window.location.search).get("demo");
  return raw !== null && raw !== "0" && raw.toLowerCase() !== "false";
}

export function isDemoMode(): boolean {
  return STANDALONE_DEMO || demoActive;
}

export function enterDemoMode(opts?: { updateUrl?: boolean }): void {
  demoActive = true;
  if (STANDALONE_DEMO) return;
  if (opts?.updateUrl !== false && typeof window !== "undefined") {
    const url = new URL(window.location.href);
    url.searchParams.set("demo", "1");
    url.searchParams.delete("board");
    window.history.replaceState(null, "", url.toString());
  }
}

export function exitDemoMode(opts?: { updateUrl?: boolean }): void {
  if (STANDALONE_DEMO) return;
  demoActive = false;
  if (opts?.updateUrl !== false && typeof window !== "undefined") {
    const url = new URL(window.location.href);
    url.searchParams.delete("demo");
    url.searchParams.delete("board");
    window.history.replaceState(null, "", url.toString());
  }
}
