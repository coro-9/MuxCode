// Official command catalog (UX3 §18, K01-K03). Typed, version-pinned
// inventory of the 13 top-level `muse` commands observed via
// `muse --help` on Muse Code 1.0.3 — the ONLY source of truth used here
// (full matrix: evidence/ux3-approved-patterns/COMMAND_CAPABILITY_MATRIX.md).
//
// This catalog is DESCRIPTIVE, not an executor: most rows map to
// 'unsupported' or to a pre-existing in-app action with its exact owner.
// Dispatching anything destructive, session-scoped, or inference-bearing
// through a new generic bridge is forbidden (K06) — supported rows name
// their existing owner action instead.

export const COMMAND_CATALOG_VERSION = 'muse-1.0.3-help';

export type CommandKind =
  | 'session-op'
  | 'inference'
  | 'transcript-read'
  | 'diagnostics'
  | 'skills'
  | 'environment'
  | 'schema'
  | 'lifecycle'
  | 'messaging'
  | 'auth'
  | 'admin'
  | 'scaffolding';

export type CommandScope = 'session' | 'workspace' | 'account' | 'environment' | 'none';

export type AppMapping =
  /**
   * Reuses a pre-existing in-app action; owner + action named exactly.
   * Destructive rows may only map here with confirmed: true (an explicit
   * user confirmation owned by the same action, e.g. sign-out dialog).
   */
  | { readonly type: 'existing-action'; readonly action: string; readonly owner: string; readonly confirmed?: boolean }
  /** Read-only evidence for diagnostics/capability views; never executed. */
  | { readonly type: 'diagnostics-only'; readonly note: string }
  /** Not offered in-app; reason recorded so nobody re-adds it casually. */
  | { readonly type: 'unsupported'; readonly reason: string }
  /** Lifecycle/auth owned elsewhere; the app never invokes it directly. */
  | { readonly type: 'owned-elsewhere'; readonly owner: string };

export interface CommandEntry {
  readonly id: string;
  /** One-line observed semantics from `muse <id> --help` (1.0.3). */
  readonly summary: string;
  readonly kind: CommandKind;
  readonly destructive: boolean;
  readonly scope: CommandScope;
  readonly requiresAuth: boolean;
  readonly mapping: AppMapping;
}

export const COMMAND_CATALOG: readonly CommandEntry[] = [
  {
    id: 'resume',
    summary: 'Resume a previous session: interactive picker, --session, --prompt, --append, --fork.',
    kind: 'session-op',
    destructive: false,
    scope: 'session',
    requiresAuth: true,
    mapping: { type: 'existing-action', action: 'openConversation', owner: 'shell/turn-input' },
  },
  {
    id: 'exec',
    summary: 'Headless single prompt (--prompt/--append, --mode read-only|full-access, --sandbox, --output-schema).',
    kind: 'inference',
    destructive: true,
    scope: 'session',
    requiresAuth: true,
    mapping: { type: 'unsupported', reason: 'headless inference with write-capable modes; no exact in-app dispatch exists' },
  },
  {
    id: 'config',
    summary: 'Model stacking and subagent targeting for enterprise administration.',
    kind: 'admin',
    destructive: false,
    scope: 'account',
    requiresAuth: true,
    mapping: { type: 'unsupported', reason: 'enterprise administration surface; semantics do not match any app setting' },
  },
  {
    id: 'export',
    summary: 'Export sessions/transcripts (--format json|markdown, --all, --redact, --output).',
    kind: 'transcript-read',
    destructive: false,
    scope: 'session',
    requiresAuth: true,
    mapping: { type: 'existing-action', action: 'exportConversation', owner: 'shell' },
  },
  {
    id: 'trace',
    summary: 'Export OpenTelemetry traces (--session, --all, --redact, --output/--format/--print).',
    kind: 'diagnostics',
    destructive: false,
    scope: 'session',
    requiresAuth: true,
    mapping: { type: 'diagnostics-only', note: 'read-only session evidence; no app execution path' },
  },
  {
    id: 'skills',
    summary: 'List/inspect/enable/disable skills (list --source/--enabled-only/--json; inspect; enable/disable).',
    kind: 'skills',
    destructive: false,
    scope: 'workspace',
    requiresAuth: false,
    mapping: { type: 'existing-action', action: 'skills list/inspect/set over IPC', owner: 'skills IPC + composer slash menu' },
  },
  {
    id: 'sandbox',
    summary: 'Install the development sandbox (resolves distro, installs deps, --yes/--clean/--no-launch).',
    kind: 'environment',
    destructive: true,
    scope: 'environment',
    requiresAuth: false,
    mapping: { type: 'unsupported', reason: 'environment-level installer; never an in-app action' },
  },
  {
    id: 'schema',
    summary: 'Offline MSP wire-schema export (generate-json-schema --out, --experimental).',
    kind: 'schema',
    destructive: false,
    scope: 'none',
    requiresAuth: false,
    mapping: { type: 'diagnostics-only', note: 'capability fingerprint source; the app pins the schema hash, never executes' },
  },
  {
    id: 'serve',
    summary: 'Internal MSP host serve (lifecycle-owned; not user-invoked).',
    kind: 'lifecycle',
    destructive: false,
    scope: 'none',
    requiresAuth: true,
    mapping: { type: 'owned-elsewhere', owner: 'host-service (single managed host)' },
  },
  {
    id: 'session-message',
    summary: 'Send a message to a running session (--target/--sender, --stdin/--file/--json).',
    kind: 'messaging',
    destructive: false,
    scope: 'session',
    requiresAuth: true,
    mapping: { type: 'unsupported', reason: 'cross-session writer; no exact in-app dispatch exists' },
  },
  {
    id: 'auth',
    summary: 'Credential store management (export/import/clear).',
    kind: 'auth',
    destructive: true,
    scope: 'account',
    requiresAuth: false,
    mapping: { type: 'owned-elsewhere', owner: 'auth-service (AUTH_C boundary)' },
  },
  {
    id: 'login',
    summary: 'Authenticate via the official browser device flow (--browser/--no-browser, --timeout).',
    kind: 'auth',
    destructive: false,
    scope: 'account',
    requiresAuth: false,
    mapping: { type: 'existing-action', action: 'sign-in device flow', owner: 'auth-service' },
  },
  {
    id: 'logout',
    summary: 'Remove locally stored authentication credentials.',
    kind: 'auth',
    destructive: true,
    scope: 'account',
    requiresAuth: false,
    mapping: { type: 'existing-action', action: 'sign-out with confirmation', owner: 'auth-service + shell', confirmed: true },
  },
  {
    id: 'init',
    summary: 'Workspace scaffolding (init/skills/agents, --path, --global, --force, --yes).',
    kind: 'scaffolding',
    destructive: true,
    scope: 'workspace',
    requiresAuth: false,
    mapping: { type: 'unsupported', reason: 'workspace-writing scaffolding; no scoped in-app action with permission exists' },
  },
];

/**
 * Destructive rows must NEVER gain an unconfirmed executable mapping
 * (K06). The sole exception is logout, whose existing sign-out action
 * carries its own explicit confirmation.
 */
export function catalogViolations(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const entry of COMMAND_CATALOG) {
    if (ids.has(entry.id)) problems.push(`duplicate: ${entry.id}`);
    ids.add(entry.id);
    if (entry.destructive && entry.mapping.type === 'existing-action' &&
      entry.mapping.confirmed !== true) {
      problems.push(`destructive with unconfirmed dispatch: ${entry.id}`);
    }
  }
  return problems;
}

/** Rows the app may surface (existing actions + diagnostics references). */
export function surfacedCommands(): CommandEntry[] {
  return COMMAND_CATALOG.filter((e) =>
    e.mapping.type === 'existing-action' || e.mapping.type === 'diagnostics-only');
}

/** Rows with no in-app trigger (must stay undispatched). */
export function unsupportedCommands(): CommandEntry[] {
  return COMMAND_CATALOG.filter((e) => e.mapping.type === 'unsupported');
}
