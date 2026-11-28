// MSP client correctness layer (campaign section 16). This package never
// touches React; it wraps the official @muse-code/sdk with durable
// state machines: capability detection, turn lifecycle, item folding.

// ── Compatibility / fingerprint ─────────────────────────────────────────────

export const PINNED_SCHEMA_VERSION = 1;
export const PINNED_FINGERPRINT =
  'sha256:5d3b43e5ccdb7dc4f5a32c380f5f2cde0f10e3059b93610afb2e73f73b1d914c';
export const PINNED_SDK_VERSION = '1.4.9';
export const PINNED_HOST_VERSION = '1.4.9';

export type CompatVerdict =
  | { readonly kind: 'exact' }
  | { readonly kind: 'compatible-warning'; readonly detail: string }
  | { readonly kind: 'blocked'; readonly detail: string };

export function checkSchemaCompat(
  actualFingerprint: string | undefined,
  actualVersion: number | undefined,
  sdkReportsCompatible: boolean,
): CompatVerdict {
  if (actualFingerprint === PINNED_FINGERPRINT && actualVersion === PINNED_SCHEMA_VERSION) {
    return { kind: 'exact' };
  }
  if (sdkReportsCompatible) {
    return {
      kind: 'compatible-warning',
      detail: `Host schema differs from pinned ${PINNED_FINGERPRINT}; SDK reports continued compatibility. Nonfatal warning shown; unsupported functions blocked individually.`,
    };
  }
  return {
    kind: 'blocked',
    detail: `Host schema ${actualFingerprint ?? 'unknown'} v${actualVersion ?? '?'} is not compatible with this client. Update the app or pin a known-good Muse version.`,
  };
}

// ── Capability map ──────────────────────────────────────────────────────────

export type Capability =
  | 'session.start' | 'session.resume' | 'session.list' | 'session.fork'
  | 'session.compact' | 'turn.cancel' | 'turn.queue' | 'turn.steer'
  | 'model.list' | 'approval.decide' | 'userInput.answer' | 'view.history';

export class CapabilityMap {
  private readonly granted = new Set<string>();
  constructor(grantedCapabilities: readonly string[]) {
    for (const c of grantedCapabilities) this.granted.add(c);
  }
  has(cap: Capability): boolean {
    return this.granted.has(cap);
  }
  /** Block only functions that are actually unsupported. */
  require(cap: Capability): void {
    if (!this.has(cap)) {
      throw new Error(`MSP_UNSUPPORTED: ${cap} is not granted by this host`);
    }
  }
}

// ── Turn state machine ──────────────────────────────────────────────────────

export type TurnState =
  | 'idle' | 'accepted' | 'started' | 'queued' | 'running'
  | 'cancelling' | 'cancelled' | 'failed' | 'completed';

const TURN_TRANSITIONS: Readonly<Record<TurnState, ReadonlySet<TurnState>>> = {
  idle: new Set(['accepted', 'queued']),
  accepted: new Set(['started', 'queued', 'cancelled']),
  started: new Set(['running', 'cancelled', 'failed']),
  queued: new Set(['started', 'cancelled']),
  running: new Set(['cancelling', 'completed', 'failed']),
  cancelling: new Set(['cancelled', 'failed']),
  cancelled: new Set(['idle']),
  failed: new Set(['idle']),
  completed: new Set(['idle']),
};

export function nextTurnState(from: TurnState, to: TurnState): TurnState {
  const allowed = TURN_TRANSITIONS[from];
  if (!allowed || !allowed.has(to)) {
    throw new Error(`MSP_TURN_TRANSITION: ${from} -> ${to} is illegal`);
  }
  return to;
}

// ── Revisioned item fold ────────────────────────────────────────────────────

export interface HistoryItem {
  readonly id: string;
  /** Monotonic revision; higher wins. */
  readonly revision: number;
  readonly kind: string;
  readonly payload: unknown;
}

export function foldItems(existing: readonly HistoryItem[], incoming: readonly HistoryItem[]): HistoryItem[] {
  const byId = new Map<string, HistoryItem>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of incoming) {
    const prev = byId.get(item.id);
    if (!prev || item.revision >= prev.revision) byId.set(item.id, item);
  }
  return [...byId.values()];
}

/** Exact exported host/schema pairs qualified for SDK 1.4.9. No future-schema inference. */
export function checkMuseRuntimeCompat(fingerprint:string|undefined,schemaVersion:number|undefined,hostVersion:string|undefined):CompatVerdict {
 const qualified=hostVersion==='1.3.0'?['sha256:ab69549a7ebb423fce94068762da0b5ff3cdec1f8fc263dcc17248eda117f852','sha256:3ebfa82522616e8bef05585ee0c9c84263956b95fa991d45f5b05ed93e3ea9a3']:hostVersion==='1.4.9'?['sha256:5d3b43e5ccdb7dc4f5a32c380f5f2cde0f10e3059b93610afb2e73f73b1d914c','sha256:e8b3d24f3922af8e567838a9ebdf8a28b64e6e0ddb516689f1a760e46c2f7fa1']:[];
 if(schemaVersion!==1||!fingerprint||!qualified.includes(fingerprint))return{kind:'blocked',detail:'Unqualified Muse runtime/schema pair. Use the verified 1.3.0 rollback or the qualified exact 1.4.9 candidate.'};
 return checkSchemaCompat(fingerprint,schemaVersion,true);
}
