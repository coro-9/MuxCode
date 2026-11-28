import { useId, type ReactNode } from "react";
import { resolveFrameStyle, type FrameStyle } from "@muse-code-desktop/domain/profile";
import type { en } from "./locales/en.js";
const LABELS: Record<FrameStyle, keyof typeof en> = {
  none: "frameNone",
  thin: "frameThin",
  double: "frameDouble",
  "soft-glow": "frameSoftGlow",
  "neon-halo": "frameNeonHalo",
  "gradient-rim": "frameGradientRim",
  "orbital-arcs": "frameOrbitalArcs",
  "segmented-ring": "frameSegmentedRing",
  "circuit-rim": "frameCircuitRim",
  "rounded-square": "frameRoundedSquare",
  hexagonal: "frameHexagonal",
  "prism-edge": "framePrismEdge",
};
export function frameName(id: FrameStyle, t: typeof en): string {
  return t[LABELS[id]];
}
// Decoration has no hit target and never changes avatar layout dimensions.
export function ProfileFrame({
  children,
  frame: storedFrame,
  accent,
  size,
}: {
  children: ReactNode;
  frame: string;
  accent: string;
  size: number;
}): JSX.Element {
  // Raw stored IDs never enter CSS or drawing conditions.
  const frame = resolveFrameStyle(storedFrame);
  const uid = `frame-${useId().replace(/:/g, "")}`;
  return (
    <span
      className={`profile-avatar-frame mux-frame frame-${frame}`}
      data-small={size <= 28 ? "true" : undefined}
      style={{ color: `var(--accent-${accent})`, width: size, height: size }}
    >
      {children}
      {frame !== "none" && (
        <svg
          className="frame-decoration"
          viewBox="0 0 80 80"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
              <stop stopColor="currentColor" />
              <stop offset=".48" stopColor="#f3efff" />
              <stop offset="1" stopColor="#9886cc" />
            </linearGradient>
          </defs>
          <g
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {frame === "thin" && <circle cx="40" cy="40" r="33" />}
            {frame === "double" && (
              <>
                <circle cx="40" cy="40" r="33" />
                <circle cx="40" cy="40" r="37" strokeWidth="1" />
              </>
            )}
            {frame === "soft-glow" && (
              <>
                <circle cx="40" cy="40" r="34" strokeWidth="9" opacity=".09" />
                <circle cx="40" cy="40" r="34" strokeWidth="5" opacity=".19" />
                <circle
                  cx="40"
                  cy="40"
                  r="34"
                  strokeWidth="1.5"
                  opacity=".85"
                />
              </>
            )}
            {frame === "gradient-rim" && (
              <circle
                cx="40"
                cy="40"
                r="34"
                stroke={`url(#${uid})`}
                strokeWidth="4"
              />
            )}
            {frame === "neon-halo" && (
              <>
                <circle cx="40" cy="40" r="34" strokeWidth="5" opacity=".22" />
                <circle cx="40" cy="40" r="34" strokeWidth="2.5" />
                <circle
                  cx="40"
                  cy="40"
                  r="33"
                  stroke="#f4faff"
                  strokeWidth=".7"
                />
              </>
            )}
            {frame === "orbital-arcs" && (
              <>
                <path
                  d="M9 45A32 32 0 0 1 55 12M70 31A32 32 0 0 1 27 70"
                  strokeWidth="2.5"
                />
                <path
                  d="M18 14a37 37 0 0 1 49 5M62 68a37 37 0 0 1-49-5"
                  strokeWidth="1"
                />
                <circle cx="10" cy="48" r="2" fill="currentColor" />
                <circle cx="70" cy="30" r="2" fill="currentColor" />
              </>
            )}
            {frame === "segmented-ring" && (
              <circle
                cx="40"
                cy="40"
                r="34"
                strokeWidth="3"
                strokeDasharray={size <= 28 ? "43 10" : "21 5.7"}
                transform="rotate(-90 40 40)"
              />
            )}
            {frame === "circuit-rim" && (
              <>
                <path
                  d="M10 29V20l10-10h13m14 0h13l10 10v13m0 14v13L60 70H47m-14 0H20L10 60V47"
                  strokeWidth="2"
                />
                {size > 28 && (
                  <path d="M17 25v-3l6-6h6m34 39v3l-6 6h-6" strokeWidth="1" />
                )}
                <g fill="currentColor">
                  <circle cx="34" cy="10" r="2" />
                  <circle cx="70" cy="34" r="2" />
                  <circle cx="46" cy="70" r="2" />
                  <circle cx="10" cy="46" r="2" />
                </g>
              </>
            )}
            {frame === "rounded-square" && (
              <rect
                x="4"
                y="4"
                width="72"
                height="72"
                rx="17"
                strokeWidth="2.5"
              />
            )}
            {frame === "hexagonal" && (
              <path d="M21 6h38l19 34-19 34H21L2 40Z" strokeWidth="2.5" />
            )}
            {frame === "prism-edge" && (
              <>
                <path
                  d="m24 5 33 2 19 22-2 27-21 19-29-2L5 53l2-29Z"
                  stroke={`url(#${uid})`}
                  strokeWidth="3"
                />
                {size > 28 && (
                  <path
                    d="m24 5 2 5m31-3-2 5m21 17-5 2m3 25-5-2M53 75l-2-5m-27 3 2-5M5 53l5-2M7 24l5 2"
                    stroke="#e1dcf0"
                    strokeWidth="1"
                  />
                )}
              </>
            )}
          </g>
        </svg>
      )}
    </span>
  );
}
