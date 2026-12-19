import React from "react";
import type { CardShape } from "../../shared/types.js";

export const CARD_SHAPE_SPECS: ReadonlyArray<{ id: CardShape; label: string; shortLabel: string }> = [
  { id: "rect", label: "圆角卡", shortLabel: "圆角" },
  { id: "pill", label: "起止胶囊", shortLabel: "胶囊" },
  { id: "decision", label: "决策六边", shortLabel: "六边" },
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
