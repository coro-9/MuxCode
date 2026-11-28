/** Additive result authority. Transcript text is never an accepted payload. */
export interface MuxResultContract {
  readonly id: string;
  readonly version: 1;
  readonly kind: 'json' | 'narrative';
  readonly jsonSchema?: Readonly<Record<string, unknown>>;
}

export interface NativeFinalResult {
  readonly state: 'completed' | 'missing' | 'ambiguous' | 'interrupted' | 'invalid';
  readonly text: string | null;
  readonly rawText?: string;
  readonly providerSessionId: string;
  readonly providerTurnId: string;
  readonly itemIds: readonly string[];
  readonly mechanism: 'codex-item' | 'muse-envelope';
  readonly errorCode?: string;
}

export interface MuxResultProvenance {
  readonly projectId: string;
  readonly jobId: string;
  readonly taskId: string | null;
  readonly stepId: string;
  readonly invocationId: string;
  readonly botId: string;
  readonly providerId: string;
  /** Coordinator binding, distinct from the provider's native session. */
  readonly providerSessionId: string;
  readonly providerRunId: string;
  readonly nativeSessionId: string;
  readonly nativeTurnId: string;
  readonly itemIds: readonly string[];
}

export interface MuxAcceptedResult {
  readonly contractId: string;
  readonly contractVersion: 1;
  readonly state: 'pending' | 'validated' | 'invalid' | 'ambiguous' | 'interrupted';
  readonly payload?: unknown;
  readonly payloadHash?: string;
  readonly provenance: MuxResultProvenance;
  readonly validatedAt?: string;
  readonly errorCode?: string;
}

export interface MuxResultRef {
  readonly contractId: string;
  readonly contractVersion: 1;
  readonly payloadHash: string;
  readonly invocationId: string;
}
