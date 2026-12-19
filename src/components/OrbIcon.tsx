import React from "react";
import { Check, Eraser, EyeOff, Star } from "lucide-react";
import type { OrbKind } from "../../shared/types.js";

interface OrbIconProps {
  kind: OrbKind;
  active: boolean;
  size?: number;
}

/**
 * Single source of truth for DeskFlow's 2x4 orthogonal optical marks.
 * Flow marks (active / fuzzy / waiting / done) use the exact physical optical grammar
 * rendered on cards and outline rows so users build immediate muscle memory.
 */
export const OrbIcon: React.FC<OrbIconProps> = ({ kind, active, size = 13.5 }) => {
  switch (kind) {
    case "core":
      return <Star size={size} strokeWidth={2} fill={active ? "currentColor" : "none"} />;
    case "recede":
      return <EyeOff size={size} strokeWidth={1.85} />;
    case "active":
      return <span className={`df-og df-og-active${active ? " is-on" : ""}`} aria-hidden="true" />;
    case "fuzzy":
      return <span className={`df-og df-og-fuzzy${active ? " is-on" : ""}`} aria-hidden="true" />;
    case "waiting":
      return <span className={`df-og df-og-waiting${active ? " is-on" : ""}`} aria-hidden="true" />;
    case "done":
      return (
        <span className={`df-og df-og-done${active ? " is-on" : ""}`} aria-hidden="true">
          <Check size={Math.max(10, size - 2.5)} strokeWidth={2.6} />
        </span>
      );
    case "reset":
      return <Eraser size={Math.max(12, size - 0.5)} strokeWidth={1.9} />;
  }
};
