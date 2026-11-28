// Real Meta account-auth state machine and official device-flow parser.
// Patterns below come from OBSERVED official `muse login` output
// (linux CLI 1.0.2, captured 2026-09-04):
//   "Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=XXXX-XXXX\n" +
//   "confirm this code matches:\n  XXXX-XXXX\n\nWaiting for approval…"
// Success/failure terminal lines were NOT observable without completing a
// real browser approval, so terminal classification combines conservative
// output cues with the official process exit code — and success is only
// reported when the official host process itself proves it (exit 0 with no
// failure cue). This module never touches tokens: parsing is limited to the
// verification URL and the user code, both of which the official CLI prints
// for the user to see.

/** Auth states surfaced in the UI and diagnostics (campaign auth contract). */
export type AuthState =
  | 'runtime-unavailable'
  | 'runtime-preparing'
  | 'unauthenticated'
  | 'login-pending'
  | 'authenticated'
  | 'login-expired'
  | 'login-failed';

/** Official authorization host. Exact match only — no subdomains, no http. */
export const OFFICIAL_AUTH_HOST = 'auth.meta.com';

export type LoginOutputStage =
  | 'idle'
  | 'challenge'
  | 'waiting'
  | 'succeeded'
  | 'denied'
  | 'expired'
  | 'failed';

export interface ParsedLoginOutput {
  readonly url: string | null;
  readonly userCode: string | null;
  readonly stage: LoginOutputStage;
}

/** Code shape printed by the official CLI: XXXX-XXXX (observed). */
const USER_CODE_PATTERN = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/;

/** https URL on the official auth host, as printed by the official CLI. */
const AUTH_URL_PATTERN = /https:\/\/auth\.meta\.com\/[^\s"'<>]*/i;

// ── Output sanitization (ANSI / CRLF / wrapped lines) ──────────────────────
// Piped official output carries no ANSI (verified against CLI 1.0.2 with the
// exact piped-stdio spawn the app uses: plain LF text on stdout, empty
// stderr), but a colorized or line-wrapped variant must never break challenge
// detection — nor smuggle an untrusted URL past the allowlist. Sanitizing
// only removes decoration; the exact-host gate still applies to the result.
const ANSI_OSC_PATTERN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_CHARSET_PATTERN = /\x1b\([0-9A-B]/g;

/** Strip terminal decoration (ANSI escapes, CR) without touching content. */
export function sanitizeLoginOutputText(text: string): string {
  return text
    .replace(ANSI_OSC_PATTERN, '')
    .replace(ANSI_CSI_PATTERN, '')
    .replace(ANSI_CHARSET_PATTERN, '')
    .replace(/\r/g, '');
}

/**
 * A line already holding the official URL prefix that ends mid-URL at a safe
 * fold boundary (`=`, `?`, `&`, `/`): only such a line may absorb a
 * continuation. Anything else is left untouched, so reconstruction can never
 * concatenate unrelated following text into the URL.
 */
const SAFE_FOLD_ENDING = /https:\/\/auth\.meta\.com\/[^\s"'<>]*[=?&/]$/;

/** First character a folded continuation may start with (URL-token shape). */
const CONTINUATION_START = /^[A-Za-z0-9?/]/;

/**
 * Rejoin a device URL folded across physical output lines
 * ("...?code=\n  XXXX-XXXX"). A following line is absorbed only when the
 * current line ends at a safe fold boundary AND the next line is an indented
 * URL-token continuation. Hostile hosts, non-indented text, and notes
 * starting with punctuation are never folded — so the official host can
 * never be fabricated across a fold boundary and foreign text can never be
 * absorbed into the URL. The reconstructed URL is still allowlisted by the
 * caller; reconstruction alone trusts nothing.
 */
function reconstructWrappedLines(text: string): string {
  const lines = text.split('\n');
  const merged: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let line = lines[i] ?? '';
    let next: string | undefined = lines[i + 1];
    while (
      next !== undefined &&
      SAFE_FOLD_ENDING.test(line) &&
      /^[ \t]+\S/.test(next) &&
      CONTINUATION_START.test(next.replace(/^[ \t]+/, ''))
    ) {
      line += next.replace(/^[ \t]+/, '');
      i += 1;
      next = lines[i + 1];
    }
    merged.push(line);
    i += 1;
  }
  return merged.join('\n');
}

/** Trailing sentence/terminal punctuation is not part of the device URL. */
const TRAILING_URL_PUNCT = /[.,;:!?)\]}]+$/;

/**
 * True only for the official Meta authorization page. Rejects http,
 * foreign hosts, lookalike hosts (e.g. auth.meta.com.evil.test), userinfo,
 * and unparseable input. The desktop app opens ONLY urls passing this gate.
 */
export function isAllowedAuthUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.hostname.toLowerCase() !== OFFICIAL_AUTH_HOST) return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return true;
}

/** Scan combined official-login output for the device challenge + stage. */
export function parseLoginOutput(text: string): ParsedLoginOutput {
  const clean = sanitizeLoginOutputText(text);
  // Reconstruct BEFORE matching: a fold-naive first match would accept a
  // codeless "...?code=" prefix and shadow the true continuation. The
  // reconstructed URL is validated by the allowlist below — never trusted
  // on the strength of reconstruction alone.
  const recon = reconstructWrappedLines(clean);
  const urlMatch = AUTH_URL_PATTERN.exec(recon);
  const codeMatch = USER_CODE_PATTERN.exec(clean);
  const rawUrl = urlMatch?.[0] ?? null;
  const url = rawUrl !== null ? rawUrl.replace(TRAILING_URL_PUNCT, '') : null;
  // Never trust a url-shaped string that fails the allowlist: surface the
  // code (harmless, user-visible) but drop the url so the UI cannot open it.
  const safeUrl = url !== null && isAllowedAuthUrl(url) ? url : null;
  const userCode = codeMatch?.[1] ?? null;
  return { url: safeUrl, userCode, stage: classifyStage(recon, safeUrl, userCode) };
}

function classifyStage(text: string, url: string | null, code: string | null): LoginOutputStage {
  const lower = text.toLowerCase();
  if (/the sign-in request was denied|access_denied|sign-in request was denied/.test(lower)) {
    return 'denied';
  }
  if (/expired before it was approved|expired_token|sign-in request expired/.test(lower)) {
    return 'expired';
  }
  if (
    /sign-in (failed|could not be started|is not available)|no usable token|redirected the request/.test(lower)
  ) {
    return 'failed';
  }
  if (/signed in\.?/.test(lower)) return 'succeeded';
  if (/waiting for approval/.test(lower)) return 'waiting';
  // An actionable challenge needs the allowlisted URL: a bare user code with
  // no (or a dropped hostile) URL is not something the UI can present, so it
  // stays 'idle' rather than masquerading as a challenge.
  if (url !== null) return 'challenge';
  return 'idle';
}

export type ProvenLoginOutcome = 'authenticated' | 'login-failed' | 'login-expired' | 'login-denied';

/**
 * Classify a finished official `muse login` process. Exit 0 from the
 * official binary is host proof of success UNLESS its own output carries a
 * failure cue (defensive: never claim success on contradictory evidence).
 */
export function classifyLoginExit(exitCode: number | null, output: string): ProvenLoginOutcome {
  const stage = parseLoginOutput(output).stage;
  if (stage === 'denied') return 'login-denied';
  if (stage === 'expired') return 'login-expired';
  if (stage === 'failed') return 'login-failed';
  if (exitCode === 0) return 'authenticated';
  return 'login-failed';
}

// ── Staged failure diagnosis (never collapse to one generic code) ──────────
// AUTH_FAILED-style collapsing is what made the installed-app blocker
// undiagnosable: a missing install, a denied approval, and a dead process
// all looked identical. Every terminal login failure keeps its own stable code.

/** Stable machine codes for terminal login failures (UI-safe to display). */
export type AuthFailureCode =
  | 'AUTH_SETUP_REQUIRED'
  | 'NATIVE_NOT_INSTALLED'
  | 'LOGIN_SPAWN_FAILED'
  | 'LOGIN_EXITED_BEFORE_CHALLENGE'
  | 'CHALLENGE_PARSE_FAILED'
  | 'LOGIN_NONZERO_EXIT'
  | 'AUTH_EXPIRED'
  | 'AUTH_DENIED'
  | 'AUTH_STATE_SAVE_FAILED'
  | 'AUTH_ALREADY_PENDING';

export interface LoginFailureInput {
  /** Official process exit code (null when never spawned / killed by signal). */
  readonly exitCode: number | null;
  /** Combined stdout+stderr captured from the official process. */
  readonly output: string;
  /** True once the official binary printed a device challenge. */
  readonly challengeDetected: boolean;
  /** True when the child failed to spawn at all ('error' event). */
  readonly spawnError: boolean;
}

/**
 * Map a settled login process to its specific failure code. Official
 * denied/expired cues win over everything; an exit with no challenge bytes
 * is an early exit (wrong distro, missing binary, instant crash), never a
 * denied approval; a user code without an allowlisted URL is a parse
 * failure, never something the UI may open.
 */
export function diagnoseLoginFailure(input: LoginFailureInput): AuthFailureCode {
  if (input.spawnError) return 'LOGIN_SPAWN_FAILED';
  const parsed = parseLoginOutput(input.output);
  if (parsed.stage === 'denied') return 'AUTH_DENIED';
  if (parsed.stage === 'expired') return 'AUTH_EXPIRED';
  if (parsed.stage === 'failed') return 'LOGIN_NONZERO_EXIT';
  if (!input.challengeDetected && parsed.url === null && parsed.userCode === null) {
    return 'LOGIN_EXITED_BEFORE_CHALLENGE';
  }
  if (parsed.userCode !== null && parsed.url === null) return 'CHALLENGE_PARSE_FAILED';
  return 'LOGIN_NONZERO_EXIT';
}

const SUMMARY_URL_PATTERN = /https?:\/\/[^\s"'<>]*/gi;
const SUMMARY_CODE_PATTERN = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g;

/**
 * Reduce captured process output to a UI-safe one-line summary: decoration
 * stripped, URLs replaced, device codes masked, whitespace collapsed,
 * truncated. Safe to show in diagnostics; never carries credentials (the
 * official profile owns the token and the app never reads it).
 */
export function summarizeLoginOutput(output: string, limit = 300): string {
  const clean = sanitizeLoginOutputText(output)
    .replace(SUMMARY_URL_PATTERN, '[url]')
    .replace(SUMMARY_CODE_PATTERN, '[code]')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, limit).trimEnd() + '…[truncated]';
}

export interface LaunchAuthInput {
  /** Official host lifecycle state (HostService). */
  readonly hostState: string;
  /** True only after a host-proven success (fresh flow or verified turn). */
  readonly lastProven: boolean;
  /** True while an official login child process is running. */
  readonly flowActive: boolean;
  /** Last terminal flow outcome, if any. */
  readonly lastOutcome?: ProvenLoginOutcome;
}

/** Resolve the diagnostics auth state shown on runtime/signin screens. */
export function resolveLaunchAuthState(input: LaunchAuthInput): AuthState {
  if (input.flowActive) return 'login-pending';
  if (input.lastOutcome === 'login-expired') return 'login-expired';
  if (input.lastOutcome === 'login-denied' || input.lastOutcome === 'login-failed') {
    return 'login-failed';
  }
  const hostReady = input.hostState === 'ready';
  if (input.lastProven && hostReady) return 'authenticated';
  if (!hostReady) {
    return input.hostState === 'failed' ? 'runtime-unavailable' : 'runtime-preparing';
  }
  return 'unauthenticated';
}

/**
 * Skip the sign-in screen only for host-proven authentication. A resumed
 * session (lastProven, host ready) skips the screen; the first real turn
 * re-confirms it, and an auth-denied turn bounces back to sign-in.
 */
export function shouldSkipSignIn(state: AuthState): boolean {
  return state === 'authenticated';
}

/** Heuristic: does this turn/host error look like revoked or expired auth? */
export function looksLikeAuthRevocation(message: string): boolean {
  return /unauthori[sz]ed|authentication|please (log|sign) in|login (required|expired)|auth (expired|revoked|denied)|401|403/.test(
    message.toLowerCase(),
  );
}
