import React from "react";
import type { CardShape } from "../../shared/types.js";
import { getLocale, t, type Locale } from "../../shared/i18n/index.js";

export function getCardShapeSpecs(
  locale: Locale = getLocale()
): ReadonlyArray<{ id: CardShape; label: string; shortLabel: string }> {
  return [
    { id: "rect", label: t("shape.rect.label", undefined, locale), shortLabel: t("shape.rect.short", undefined, locale) },
    { id: "pill", label: t("shape.pill.label", undefined, locale), shortLabel: t("shape.pill.short", undefined, locale) },
    { id: "decision", label: t("shape.decision.label", undefined, locale), shortLabel: t("shape.decision.short", undefined, locale) },
  ];
}

export const CARD_SHAPE_SPECS: ReadonlyArray<{ id: CardShape; label: string; shortLabel: string }> = [
  { id: "rect", label: "Rounded card", shortLabel: "Card" },
  { id: "pill", label: "Start/End pill", shortLabel: "Pill" },
  { id: "decision", label: "Decision hex", shortLabel: "Hex" },
];

interface CardShapeGlyphProps {
  shape: CardShape;
  size?: number;
  strokeWidth?: number;
}

/**
 * Pixel-aligned 14x14 silhouettes mirroring real DeskFlow card contours
 * (horizontal rounded card, stadium pill, chamfered horizontal hexagon).
 */
export const CardShapeGlyph: React.FC<CardShapeGlyphProps> = ({
  shape,
  size = 14,
  strokeWidth = 1.65,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 14 14"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {shape === "pill" ? (
      <rect x="1.5" y="3.5" width="11" height="7" rx="3.5" />
    ) : shape === "decision" ? (
      <polygon points="4.1,2.75 9.9,2.75 12.5,7 9.9,11.25 4.1,11.25 1.5,7" />
    ) : (
      <rect x="1.5" y="2.75" width="11" height="8.5" rx="1.8" />
    )}
  </svg>
);
