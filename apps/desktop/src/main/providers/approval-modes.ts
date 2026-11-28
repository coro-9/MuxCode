// Unified three-mode approval product contract (beta.12).
//
// User-facing menu (identical for Meta Muse, OpenAI Codex, GitHub Copilot,
// MU-1, in this order):
//   Full Access / Ask for approval / Approve for me
//
// Product semantics path: RECONSTRUCTED_COMPATIBLE_SEMANTICS. The current
// repo history contains no recoverable prior three-option implementation
// (two commits; beta.11 shipped ask/scoped-auto/full only for Muse,
// ask/readonly for MU-1, and a fixed on-request policy for Codex/Copilot).
// The mapping below reconstructs the requested product semantics on top of
// each backend's official, currently-supported mechanisms:
//
// - ASK_FOR_APPROVAL ('ask'): the user is the reviewer. Approval-required
//   actions surface to the MuxCode Approval Card; the user allows/denies.
//   Hard provider-managed denies still win. No automatic approval.
// - APPROVE_FOR_ME ('scoped-auto', historic wire id): MuxCode acts as the
//   reviewer on the user's behalf through the provider's official
//   auto-review mechanism where available, else a bounded MuxCode
//   risk-policy reviewer. Managed/hard-required human approvals still
//   surface. Explicit denies always win. NOT identical to Full Access.
// - FULL_ACCESS ('full'): the provider/backend's official
//   maximum-permission mode where technically supported. No ordinary
//   per-action prompts. Provider-managed enterprise/security restrictions
//   and MuxCode hard safety boundaries (credentials, app-owned secrets,
//   cross-account leakage) still override. Never faked: when managed
//   policy forbids it, the mode stays selectable but the restriction
//   surfaces truthfully instead of silently falling back.
//
// The wire ids reuse the existing ProductPermission vocabulary
// ('ask' | 'scoped-auto' | 'full') so persisted conversations, IPC
// validation, and the Muse Host mapping keep working unchanged.

import type { ProductPermission } from '@muse-code-desktop/shared-contracts';

/** Menu order is product law: Full Access, Ask for approval, Approve for me. */
export const APPROVAL_MENU_ORDER: readonly ProductPermission[] = [
  'full',
  'ask',
  'scoped-auto',
] as const;

export const APPROVAL_MENU_LABEL: Record<ProductPermission, string> = {
  full: 'Full Access',
  ask: 'Ask for approval',
  'scoped-auto': 'Approve for me',
};

export function isApprovalMode(value: unknown): value is ProductPermission {
  return value === 'ask' || value === 'scoped-auto' || value === 'full';
}

export function assertApprovalMode(value: unknown): ProductPermission {
  if (!isApprovalMode(value)) throw new Error('APPROVAL_MODE_ARG: mode');
  return value;
}

// ── Canonical persisted source (beta.12.1) ───────────────────────────────
// The conversation registry's `approvalMode` is the ONE persisted source.
// Adapter in-memory maps and renderer state are runtime caches. Unknown or
// absent values read as 'ask' but are never written back over stored data.

/** Read a persisted/raw mode safely: legacy rows without the field → 'ask'. */
export function normalizeApprovalMode(value: unknown): ProductPermission {
  return isApprovalMode(value) ? value : 'ask';
}

/**
 * Product mode → MU-1 Host local policy. The Host authority keeps its own
 * vocabulary ('auto' for Approve-for-me); this is the only mapping point.
 */
export function productToLocalPolicy(
  mode: ProductPermission,
): 'ask' | 'auto' | 'full' {
  return mode === 'scoped-auto' ? 'auto' : mode === 'full' ? 'full' : 'ask';
}

/**
 * MU-1 Host local policy → product mode. Legacy 'readonly' (and anything
 * unknown) maps to null: the caller must leave the stored product mode
 * untouched rather than mutate it to Ask.
 */
export function localPolicyToProduct(
  policy: unknown,
): ProductPermission | null {
  if (policy === 'auto') return 'scoped-auto';
  if (policy === 'full') return 'full';
  if (policy === 'ask') return 'ask';
  return null;
}

// ── OpenAI Codex App Server mapping (pinned runtime 0.153.4) ──────────────
// Uses only thread/start + turn/start fields the packaged schema supports:
// approvalPolicy, approvalsReviewer, and the workspace sandbox policy
// object. No CODEX_HOME, auth, or key changes.

export interface CodexApprovalWire {
  readonly approvalPolicy: 'on-request' | 'never';
  /** Reviewer the runtime consults for on-request approvals. */
  readonly approvalsReviewer: 'user' | 'auto_review';
  /**
   * Thread-level profile verified against the packaged 0.153.4 generated
   * schema. Full Access uses its explicit danger-full-access profile.
   */
  readonly sandbox: 'workspace-write' | 'danger-full-access';
  /** Per-turn network relaxation that Full Access actually enforces. */
  readonly turnNetworkAccess: boolean;
}

export function codexApprovalWire(mode: ProductPermission): CodexApprovalWire {
  switch (mode) {
    case 'ask':
      return {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
        turnNetworkAccess: false,
      };
    case 'scoped-auto':
      return {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandbox: 'workspace-write',
        turnNetworkAccess: false,
      };
    case 'full':
      return {
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandbox: 'danger-full-access',
        turnNetworkAccess: true,
      };
  }
}

// ── GitHub Copilot SDK mapping ─────────────────────────────────────────────
// The SDK has no named approval-policy field; the mode selects which
// permission handler MuxCode attaches. 'ask' surfaces every pending
// permission RPC to the user. 'scoped-auto' auto-resolves only eligible
// bounded requests and surfaces the rest (including every
// managedApprovalRequired request). 'full' auto-resolves everything the
// managed settings permit and surfaces managed-required requests with
// their reason instead of bypassing them.

export type CopilotApprovalMode = ProductPermission;

export interface CopilotPermissionShape {
  readonly kind?: unknown;
  readonly managedApprovalRequired?: unknown;
  readonly path?: unknown;
  readonly fullCommandText?: unknown;
  readonly intention?: unknown;
}

/** True when the Copilot runtime marks a request as manager-required. */
export function copilotManagedRequired(
  permission: CopilotPermissionShape | null | undefined,
): boolean {
  return permission?.managedApprovalRequired === true;
}

/**
 * Bounded MuxCode risk-policy reviewer for 'scoped-auto' (Approve for me).
 * Eligible: non-shell requests scoped to a path inside the project, or
 * requests with no executable content at all. Shell/command execution,
 * unknown executable kinds, out-of-project paths, and managed-required
 * requests are never eligible and must surface to the user.
 */
export function copilotAutoEligible(
  permission: CopilotPermissionShape | null | undefined,
  isInsideProject: (path: string) => boolean,
): boolean {
  if (!permission || copilotManagedRequired(permission)) return false;
  const kind =
    typeof permission.kind === 'string' ? permission.kind.toLowerCase() : '';
  if (kind === 'shell' || kind === 'command' || kind === 'exec' || kind === 'terminal')
    return false;
  if (typeof permission.fullCommandText === 'string' && permission.fullCommandText.trim() !== '')
    return false;
  const target =
    typeof permission.path === 'string'
      ? permission.path
      : typeof permission.intention === 'string'
        ? permission.intention
        : null;
  if (target === null) return kind !== '';
  return isInsideProject(target);
}
