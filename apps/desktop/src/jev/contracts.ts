/** Customer-owned decision-engine settings. No response can contain a key. */
export type JevConnectionState =
  | 'not-tested'
  | 'testing'
  | 'verified'
  | 'invalid-key'
  | 'payment-required'
  | 'timeout'
  | 'transport-error'
  | 'http-error'
  | 'invalid-response'
  | 'cancelled'
  | 'unavailable';

export type JevStatusCode =
  | 'invalid-request'
  | 'stale-request'
  | 'permission-denied'
  | 'invalid-key-format'
  | 'vault-unavailable'
  | 'vault-error'
  | 'invalid-response'
  | 'busy';

export interface JevStatus {
  /** Opaque MAIN-issued credential revision, not a credential identifier. */
  readonly revision: string;
  readonly configured: boolean;
  readonly vault: 'protected' | 'unavailable';
  /** Local input validation does not verify service access or entitlement. */
  readonly validation: 'missing' | 'locally-valid' | 'invalid';
  readonly connection: JevConnectionState;
  readonly code?: JevStatusCode;
}

export interface JevMutationRequest {
  readonly requestId: string;
  readonly revision: string;
}

export interface JevSettingsApi {
  status(): Promise<JevStatus>;
  save(request: JevMutationRequest & { readonly key: string }): Promise<JevStatus>;
  remove(request: JevMutationRequest): Promise<JevStatus>;
  /** Explicit customer request to test one fixed decision through TypeSafe. */
  test(request: JevMutationRequest): Promise<JevStatus>;
  cancel(request: { readonly requestId: string }): Promise<JevStatus>;
}

declare global {
  interface Window {
    muxJev?: JevSettingsApi;
  }
}
