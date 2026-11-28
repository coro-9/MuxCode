import type { ModelId, Preferences } from "../../muxboost/contracts.js";
import { object, keys } from "./tools.js";
export type ComputePurpose = "assist" | "localChat";
export const DEFAULT_LOCAL_COMPUTE = {
  high: { gpu: false },
  ecoReviewer: { enabled: false, gpu: false, gate: "always" as const },
} as const;
export function localCompute(
  value: unknown,
): NonNullable<Preferences["localChat"]> {
  if (value === undefined)
    return {
      high: { gpu: false },
      ecoReviewer: { enabled: false, gpu: false, gate: "always" },
    };
  const v = object(value);
  keys(v, ["high", "ecoReviewer"]);
  const high = object(v.high),
    reviewer = object(v.ecoReviewer);
  keys(high, ["gpu"]);
  keys(reviewer, ["enabled", "gpu", "gate"]);
  if (
    typeof high.gpu !== "boolean" ||
    typeof reviewer.gpu !== "boolean" ||
    typeof reviewer.enabled !== "boolean" ||
    (reviewer.gate !== undefined &&
      reviewer.gate !== "always" &&
      reviewer.gate !== "jev")
  )
    throw Error("INVALID_LOCAL_COMPUTE");
  return {
    high: { gpu: high.gpu },
    ecoReviewer: {
      enabled: reviewer.enabled,
      gpu: reviewer.gpu,
      gate: (reviewer.gate as "always" | "jev" | undefined) ?? "always",
    },
  };
}
export function computeFor(
  prefs: Preferences,
  id: ModelId,
  purpose: ComputePurpose,
): { enabled: boolean; gpu: boolean } {
  if (purpose === "assist") return prefs[id];
  const local = localCompute(prefs.localChat);
  return id === "high"
    ? { enabled: true, gpu: local.high.gpu }
    : local.ecoReviewer;
}
