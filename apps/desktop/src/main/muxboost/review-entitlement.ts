import { INTERNAL_DEV_BUILD } from "../dev-identity.js";
import type { MuxBoostEntitlement } from "../../muxboost/contracts.js";

declare const __MUXBOOST_REVIEW_BUILD__: boolean;
declare const __MUXCODE_BUILD_CHANNEL__: string | undefined;
declare const __MUXCODE_APP_VERSION__: string | undefined;
export const REVIEW_EXPIRES_AT = "2026-10-01T00:00:00Z";
/** Current package version, injected by the build driver — there is no
 * hardcoded per-release constant to keep in sync (beta.13.0). */
export const REVIEW_VERSION =
  typeof __MUXCODE_APP_VERSION__ !== "undefined" && typeof __MUXCODE_APP_VERSION__ === "string"
    ? __MUXCODE_APP_VERSION__
    : "dev";
/** Canonical build channel injected by the build driver; "dev" outside a
 * packaged bundle. */
export const BUILD_CHANNEL =
  typeof __MUXCODE_BUILD_CHANNEL__ !== "undefined" && typeof __MUXCODE_BUILD_CHANNEL__ === "string"
    ? __MUXCODE_BUILD_CHANNEL__
    : "dev";
/** Replaced by the build driver only. Runtime env/preferences cannot unlock a packaged build. */
export const REVIEW_BUILD = typeof __MUXBOOST_REVIEW_BUILD__ !== "undefined" && __MUXBOOST_REVIEW_BUILD__;
export function reviewEntitlement(isPackaged: boolean, reviewBuild = REVIEW_BUILD, now = Date.now(), internalDev = INTERNAL_DEV_BUILD): MuxBoostEntitlement {
  // Internal DEV is a compile-time, unpackaged-only policy, never a review renewal.
  if (internalDev) return isPackaged
    ? { entitled: false, source: "none", expiresAt: null, offlineUntil: null, status: "unconfigured" }
    : { entitled: true, source: "development-test", expiresAt: null, offlineUntil: null, status: "active" };
  if (reviewBuild) return { entitled: Number.isFinite(now) && now < Date.parse(REVIEW_EXPIRES_AT), source: "review", expiresAt: REVIEW_EXPIRES_AT, offlineUntil: REVIEW_EXPIRES_AT, status: Number.isFinite(now) && now < Date.parse(REVIEW_EXPIRES_AT) ? "active" : "expired" };
  return isPackaged
    ? { entitled: false, source: "none", expiresAt: null, offlineUntil: null, status: "unconfigured" }
    : { entitled: true, source: "development-test", expiresAt: null, offlineUntil: null, status: "active" };
}
