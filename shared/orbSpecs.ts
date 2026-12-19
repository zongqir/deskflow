import { getLocale, t, type Locale, type MessageKey } from "./i18n/index.js";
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

interface OrbSpecDef {
  kind: OrbKind;
  axis: OrbAxis;
  labelKey: MessageKey;
  shortKey: MessageKey;
  titleKey: MessageKey;
  shortcutKey?: string;
  dividerBefore?: boolean;
  desktopOnly?: boolean;
}

const ORB_SPEC_DEFS: readonly OrbSpecDef[] = [
  { kind: "core", axis: "weight", labelKey: "orb.core.label", shortKey: "orb.core.short", titleKey: "orb.core.title", shortcutKey: "1" },
  { kind: "recede", axis: "weight", labelKey: "orb.recede.label", shortKey: "orb.recede.short", titleKey: "orb.recede.title", shortcutKey: "2" },
  { kind: "active", axis: "flow", labelKey: "orb.active.label", shortKey: "orb.active.short", titleKey: "orb.active.title", shortcutKey: "3", dividerBefore: true },
  { kind: "fuzzy", axis: "flow", labelKey: "orb.fuzzy.label", shortKey: "orb.fuzzy.short", titleKey: "orb.fuzzy.title", shortcutKey: "4" },
  { kind: "waiting", axis: "flow", labelKey: "orb.waiting.label", shortKey: "orb.waiting.short", titleKey: "orb.waiting.title", shortcutKey: "5" },
  { kind: "done", axis: "flow", labelKey: "orb.done.label", shortKey: "orb.done.short", titleKey: "orb.done.title", shortcutKey: "6" },
  { kind: "reset", axis: "action", labelKey: "orb.reset.label", shortKey: "orb.reset.short", titleKey: "orb.reset.title", shortcutKey: "0", dividerBefore: true, desktopOnly: true },
] as const;

export function getOrbSpecs(locale: Locale = getLocale()): readonly OrbSpec[] {
  return ORB_SPEC_DEFS.map((d) => ({
    kind: d.kind,
    axis: d.axis,
    label: t(d.labelKey, undefined, locale),
    shortLabel: t(d.shortKey, undefined, locale),
    titleLabel: t(d.titleKey, undefined, locale),
    shortcutKey: d.shortcutKey,
    dividerBefore: d.dividerBefore,
    desktopOnly: d.desktopOnly,
  }));
}

export function getMobileOrbSpecs(locale: Locale = getLocale()): readonly OrbSpec[] {
  return getOrbSpecs(locale).filter((s) => !s.desktopOnly);
}

export function getOrbLabel(kind: OrbKind, locale: Locale = getLocale()): string {
  const def = ORB_SPEC_DEFS.find((d) => d.kind === kind);
  return def ? t(def.labelKey, undefined, locale) : kind;
}

/** Static default exports preserved for non-localized tests & shortcut map */
export const ORB_SPECS: readonly OrbSpec[] = [
  { kind: "core", axis: "weight", label: "Core", shortLabel: "Core", titleLabel: "Core · Key priority", shortcutKey: "1" },
  { kind: "recede", axis: "weight", label: "Recede", shortLabel: "Dim", titleLabel: "Recede · Step back & declutter", shortcutKey: "2" },
  { kind: "active", axis: "flow", label: "Active · In progress", shortLabel: "Active", titleLabel: "Active · Working now", shortcutKey: "3", dividerBefore: true },
  { kind: "fuzzy", axis: "flow", label: "Fuzzy · Needs clarity", shortLabel: "Fuzzy", titleLabel: "Fuzzy · Open question", shortcutKey: "4" },
  { kind: "waiting", axis: "flow", label: "Blocked · External wait", shortLabel: "Blocked", titleLabel: "Blocked · Waiting externally", shortcutKey: "5" },
  { kind: "done", axis: "flow", label: "Done", shortLabel: "Done", titleLabel: "Done (Ctrl+Enter)", shortcutKey: "6" },
  { kind: "reset", axis: "action", label: "Clear state", shortLabel: "Clear", titleLabel: "Clear all states (reset card)", shortcutKey: "0", dividerBefore: true, desktopOnly: true },
] as const;

export const ORB_SHORTCUT_MAP: Readonly<Record<string, OrbKind>> = Object.freeze(
  Object.fromEntries(
    ORB_SPEC_DEFS.filter((s) => Boolean(s.shortcutKey)).map((s) => [s.shortcutKey as string, s.kind])
  )
);

export const MOBILE_ORB_SPECS: readonly OrbSpec[] = ORB_SPECS.filter((s) => !s.desktopOnly);

export const ORB_LABELS: Record<OrbKind, string> = {
  core: "Core",
  recede: "Recede",
  active: "Active · In progress",
  fuzzy: "Fuzzy · Needs clarity",
  waiting: "Blocked · External wait",
  done: "Done",
  reset: "Clear state",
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
