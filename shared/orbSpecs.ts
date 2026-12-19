import type { FlowState, OrbKind, Weight } from "./types.js";

export type OrbAxis = "weight" | "flow" | "action";

export interface OrbSpec {
  kind: OrbKind;
  axis: OrbAxis;
  label: string;
  shortLabel: string;
  titleLabel: string;
  shortcutKey?: string;
  dividerBefore?: boolean;
  /** Desktop-only utility action (mobile relies on tap-to-toggle + multi-select clear) */
  desktopOnly?: boolean;
}

/**
 * Single source of truth for DeskFlow's 2×4 orthogonal optical orbs:
 * - Weight axis (mutually exclusive): core | recede
 * - Flow axis (mutually exclusive): active | fuzzy | waiting | done
 * - Utility action (desktop compact eraser): reset
 */
export const ORB_SPECS: readonly OrbSpec[] = [
  { kind: "core", axis: "weight", label: "核心", shortLabel: "核心", titleLabel: "核心 · 关键权重", shortcutKey: "1" },
  { kind: "recede", axis: "weight", label: "弱化退后", shortLabel: "弱化", titleLabel: "弱化 · 退后降噪", shortcutKey: "2" },
  {
    kind: "active",
    axis: "flow",
    label: "在推 · 进行中",
    shortLabel: "在推",
    titleLabel: "在推 · 此刻进行中",
    shortcutKey: "3",
    dividerBefore: true,
  },
  { kind: "fuzzy", axis: "flow", label: "模糊 · 待澄清", shortLabel: "模糊", titleLabel: "模糊 · 信息待澄清", shortcutKey: "4" },
  { kind: "waiting", axis: "flow", label: "阻塞 · 外部卡点", shortLabel: "阻塞", titleLabel: "阻塞 · 被外部/条件卡住", shortcutKey: "5" },
  { kind: "done", axis: "flow", label: "已了结", shortLabel: "了结", titleLabel: "已了结 (Ctrl+Enter)", shortcutKey: "6" },
  {
    kind: "reset",
    axis: "action",
    label: "清除状态",
    shortLabel: "清除",
    titleLabel: "清除全部状态（还原白卡）",
    shortcutKey: "0",
    dividerBefore: true,
    desktopOnly: true,
  },
] as const;

export const ORB_SHORTCUT_MAP: Readonly<Record<string, OrbKind>> = Object.freeze(
  Object.fromEntries(
    ORB_SPECS.filter((s) => Boolean(s.shortcutKey)).map((s) => [s.shortcutKey as string, s.kind])
  )
);

export const MOBILE_ORB_SPECS: readonly OrbSpec[] = ORB_SPECS.filter((s) => !s.desktopOnly);

export const ORB_LABELS: Record<OrbKind, string> = {
  core: "核心",
  recede: "弱化退后",
  active: "在推 · 进行中",
  fuzzy: "模糊 · 待澄清",
  waiting: "阻塞 · 外部卡点",
  done: "已了结",
  reset: "清除状态",
};

/** Normalize legacy clarity/flow values safely ("clear" -> "none"). */
export function normalizeFlowState(raw: unknown): FlowState {
  if (raw === "active" || raw === "fuzzy" || raw === "waiting") return raw;
  return "none";
}

export function nodeFlagsToOrbLabel(weight: Weight, flow: FlowState, done: boolean): string {
  if (done) return "done";
  if (flow === "fuzzy") return "fuzzy";
  if (flow === "waiting") return "waiting";
  if (weight === 1) return "core";
  if (flow === "active") return "active";
  if (weight === -1) return "recede";
  return "none";
}
