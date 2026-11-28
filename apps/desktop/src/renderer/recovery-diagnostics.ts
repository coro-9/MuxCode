// Export a fixed vocabulary, never provider failure text or owner identifiers.
// Error messages remain available on screen for local recovery, but may carry
// project paths, user content, or credentials that pattern redaction misses.
const HOST_STATES = new Set(['stopped', 'starting', 'ready', 'degraded', 'failed']);
const AUTH_STATES = new Set([
  'runtime-unavailable', 'runtime-preparing', 'unauthenticated', 'login-pending',
  'authenticated', 'login-expired', 'login-failed',
]);
const FAILURE_CODES = new Set([
  'NATIVE_NOT_INSTALLED', 'HOST_NOT_READY', 'HOST_TURN_FAILED',
  'SESSION_PROJECT_UNSUPPORTED', 'SESSION_PROJECT_UNREACHABLE', 'SESSION_PROJECT_NOT_FOUND',
  'SESSION_OPEN_FAILED', 'HOST_INTERRUPTED_WORK_PENDING', 'SESSION_RESUME_FAILED',
  'SESSION_UNKNOWN', 'PROJECT_ADD_FAILED', 'PROVIDER_CONNECTION',
]);

export function recoveryDiagnostics(input: {
  readonly hostState?: string;
  readonly authState?: string;
  readonly lastProven?: boolean;
  readonly failures: Readonly<Record<string, { readonly code: string; readonly message: string }>>;
}): string {
  const host = HOST_STATES.has(input.hostState ?? '') ? input.hostState : 'unknown';
  const auth = AUTH_STATES.has(input.authState ?? '') ? input.authState : 'unknown';
  const counts = new Map<string, number>();
  const failures = Object.values(input.failures);
  for (const failure of failures) {
    const code = FAILURE_CODES.has(failure.code) ? failure.code : 'UNCLASSIFIED';
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [
    `engine: ${host}`,
    `auth: ${auth}${input.lastProven === true ? ' (proven)' : ''}`,
    `sessions failed: ${failures.length}`,
    ...[...counts].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => `${code}: ${count}`),
    'Session identifiers and free-text error details are omitted. Review before sharing.',
  ].join('\n');
}
