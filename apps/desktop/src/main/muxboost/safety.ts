import { redactSecrets as baseRedact } from "@muse-code-desktop/shared-contracts/safety";
/** Additional local prompt/cache boundary. Never read provider stores to perform redaction. */
export function redactSecrets(text: string): string {
  return baseRedact(text)
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{25,})\b/g,
      "[redacted]",
    )
    .replace(
      /\b(?:access_token|refresh_token|client_secret|password|authorization|cookie)\b["']?\s*[:=]\s*["']?[^\s,"';}]{6,}/gi,
      "[redacted]",
    )
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      "[redacted private key]",
    );
}
