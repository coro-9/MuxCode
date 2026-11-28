// Customer-owned decision credentials. The existing OS vault is the only
// persistence boundary; no environment, renderer, or session-only fallback.
import { randomUUID } from 'node:crypto';
import type { PluginVault } from './plugins/vault.js';
import { JevSavingsProvider, type JevCredentialExecutor } from './jev-savings-provider.js';
import { SavingsDecisionError } from './savings-decision.js';
import type { JevStatus } from '../jev/contracts.js';
import { conversationOperation } from './conversation-operation.js';

export interface JevActor {
  readonly ownerId: string;
  readonly sender: object;
  readonly current: () => boolean;
}
export interface JevMutation { readonly requestId: string; readonly revision: string }
const VAULT_KEY = 'customerjev';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validJevKey(value: unknown): value is string {
  // Header safety only. This is deliberately not a claim about service validity.
  return typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\s\x00-\x1f\x7f]/.test(value);
}

export class JevCredentials {
  readonly #ownerId: string;
  readonly #prepareVault: () => Promise<PluginVault>;
  readonly #probe: (execute: JevCredentialExecutor, signal: AbortSignal) => Promise<void>;
  readonly #onAuthorityRevoke?: (listener: () => void) => () => void;
  #vault?: PluginVault;
  #ready?: Promise<void>;
  #tail: Promise<unknown> = Promise.resolve();
  #revision = randomUUID();
  #configured = false;
  #usable = false;
  #validation: JevStatus['validation'] = 'missing';
  #connection: JevStatus['connection'] = 'not-tested';
  #code?: JevStatus['code'];
  #requests = new Set<string>();
  #leases = new Set<AbortController>();
  #listeners = new Set<() => void>();
  #test?: { id: string; sender: object; controller: AbortController };
  #closed = false;

  constructor(options: {
    ownerId: string;
    prepareVault: () => Promise<PluginVault>;
    probe?: (execute: JevCredentialExecutor, signal: AbortSignal) => Promise<void>;
    onAuthorityRevoke?: (listener: () => void) => () => void;
  }) {
    this.#ownerId = options.ownerId;
    this.#prepareVault = options.prepareVault;
    this.#onAuthorityRevoke = options.onAuthorityRevoke;
    this.#probe = options.probe ?? (async (execute, signal) => {
      // Reuse the existing capability_bundle decision protocol. This explicit
      // test sends only fixed synthetic text, never project/conversation data.
      await new JevSavingsProvider({ withCredential: execute }).decide({
        userRequest: 'Connection check: simple explanation without project tools.',
        projectAttached: false, ecoAvailable: false,
      }, signal);
    });
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #emit(): void { for (const listener of this.#listeners) { try { listener(); } catch {} } }
  #authorize(actor: JevActor): void {
    if (this.#closed || actor.ownerId !== this.#ownerId || !actor.current()) throw new Error('JEV_PERMISSION_DENIED');
  }
  async #init(): Promise<void> {
    this.#ready ??= (async () => {
      try {
        this.#vault = await this.#prepareVault();
        const key = await this.#vault.retrieve(VAULT_KEY);
        if (this.#closed) throw new Error('JEV_CLOSED');
        this.#configured = key !== null;
        this.#usable = key !== null && validJevKey(key);
        this.#validation = key === null ? 'missing' : this.#usable ? 'locally-valid' : 'invalid';
      } catch {
        this.#vault = undefined;
        this.#usable = false;
        this.#code = 'vault-unavailable';
        this.#connection = 'unavailable';
      }
      this.#emit();
    })();
    await this.#ready;
  }
  #snapshot(code = this.#code): JevStatus {
    return { revision: this.#revision, configured: this.#configured,
      vault: this.#vault ? 'protected' : 'unavailable', validation: this.#validation,
      connection: this.#connection, ...(code ? { code } : {}) };
  }
  async status(actor: JevActor): Promise<JevStatus> {
    this.#authorize(actor); await this.#init(); await this.#tail; this.#authorize(actor);
    return this.#snapshot();
  }
  async available(): Promise<boolean> {
    await this.#init(); await this.#tail;
    return !this.#closed && !!this.#vault && this.#usable;
  }
  get configured(): boolean { return !this.#closed && !!this.#vault && this.#usable; }
  #admit(actor: JevActor, request: JevMutation): void {
    this.#authorize(actor);
    if (!uuid.test(request.requestId) || !uuid.test(request.revision)) throw new Error('JEV_REQUEST_DENIED');
    if (request.revision !== this.#revision || this.#requests.has(request.requestId)) throw new Error('JEV_STALE_REQUEST');
    if (this.#requests.size >= 4096) throw new Error('JEV_REQUEST_LIMIT');
    this.#requests.add(request.requestId);
  }
  #invalidate(): void {
    this.#revision = randomUUID();
    this.#usable = false;
    for (const lease of this.#leases) lease.abort();
    this.#test?.controller.abort();
    this.#test = undefined;
    this.#connection = 'not-tested';
    this.#code = undefined;
  }
  async save(actor: JevActor, request: JevMutation & { readonly key: string }): Promise<JevStatus> {
    // Snapshot immutable request fields before any asynchronous work.
    const { requestId, revision, key } = request;
    this.#authorize(actor); await this.#init();
    this.#admit(actor, { requestId, revision });
    if (!validJevKey(key)) { this.cancelTests(); return this.#snapshot('invalid-key-format'); }
    return this.#mutate(actor, key);
  }
  async remove(actor: JevActor, request: JevMutation): Promise<JevStatus> {
    const { requestId, revision } = request;
    this.#authorize(actor); await this.#init(); this.#admit(actor, { requestId, revision });
    return this.#mutate(actor, null);
  }
  async #mutate(actor: JevActor, key: string | null): Promise<JevStatus> {
    this.#invalidate();
    const revision = this.#revision;
    this.#emit();
    const work = async (): Promise<void> => {
      this.#authorize(actor);
      if (revision !== this.#revision) return;
      if (!this.#vault) { this.#code = 'vault-unavailable'; this.#connection = 'unavailable'; return; }
      try {
        if (key === null) await this.#vault.remove(VAULT_KEY);
        else await this.#vault.store(VAULT_KEY, key);
        // A completed old write cannot re-enable a superseded credential.
        if (revision !== this.#revision) return;
        this.#authorize(actor);
        this.#configured = key !== null;
        this.#usable = key !== null;
        this.#validation = key === null ? 'missing' : 'locally-valid';
      } catch {
        if (revision !== this.#revision) return;
        this.#usable = false;
        this.#code = 'vault-error';
        this.#connection = 'unavailable';
      }
    };
    const result = this.#tail.then(work, work);
    this.#tail = result.catch(() => undefined);
    await result; this.#authorize(actor); this.#emit();
    return this.#snapshot();
  }

  readonly withCredential: JevCredentialExecutor = async (signal, work) => {
    const admission = this.#revision;
    const operation = conversationOperation();
    const authorized = (): void => {
      if (this.#closed) throw new SavingsDecisionError('cancelled');
      try { operation?.check(); } catch { throw new SavingsDecisionError('cancelled'); }
    };
    authorized();
    if (signal?.aborted) throw new SavingsDecisionError('cancelled');
    await this.#init(); await this.#tail;
    authorized();
    if (admission !== this.#revision) throw new SavingsDecisionError('credential-revoked');
    if (signal?.aborted) throw new SavingsDecisionError('cancelled');
    if (!this.#vault) throw new SavingsDecisionError('vault-unavailable');
    if (!this.#usable) throw new SavingsDecisionError(this.#validation === 'invalid' ? 'malformed-api-key' : this.#configured ? 'credential-revoked' : 'missing-api-key');
    const revision = this.#revision;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    this.#leases.add(controller);
    const unsubscribe = operation ? this.#onAuthorityRevoke?.(abort) : undefined;
    const check = (): void => {
      authorized();
      if (revision !== this.#revision || !this.#usable) throw new SavingsDecisionError('credential-revoked');
      if (signal?.aborted || controller.signal.aborted) throw new SavingsDecisionError('cancelled');
    };
    let rejectAbort: (() => void) | undefined;
    try {
      const pending = (async () => {
        let key: string | null;
        try { key = await this.#vault!.retrieve(VAULT_KEY); }
        catch { throw new SavingsDecisionError('vault-unavailable'); }
        check();
        if (key === null) throw new SavingsDecisionError('missing-api-key');
        if (!validJevKey(key)) throw new SavingsDecisionError('malformed-api-key');
        const value = await work(key, controller.signal);
        check();
        return value;
      })();
      const cancelled = new Promise<never>((_, reject) => {
        rejectAbort = () => reject(new SavingsDecisionError(revision !== this.#revision ? 'credential-revoked' : 'cancelled'));
        controller.signal.addEventListener('abort', rejectAbort, { once: true });
        if (controller.signal.aborted) rejectAbort();
      });
      const value = await Promise.race([pending, cancelled]);
      check();
      return value;
    } finally {
      unsubscribe?.();
      signal?.removeEventListener('abort', abort);
      if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
      this.#leases.delete(controller);
    }
  };

  async test(actor: JevActor, request: JevMutation): Promise<JevStatus> {
    const { requestId, revision } = request;
    this.#authorize(actor); await this.#init(); await this.#tail; this.#admit(actor, { requestId, revision });
    if (!this.#vault) return this.#snapshot('vault-unavailable');
    if (!this.#usable) return this.#snapshot(this.#configured ? 'invalid-key-format' : undefined);
    this.#test?.controller.abort();
    const flight = { id: requestId, sender: actor.sender, controller: new AbortController() };
    this.#test = flight; this.#connection = 'testing'; this.#code = undefined; this.#emit();
    try {
      await this.#probe(this.withCredential, flight.controller.signal);
      this.#authorize(actor);
      if (this.#test === flight && revision === this.#revision && !flight.controller.signal.aborted) this.#connection = 'verified';
    } catch (error) {
      if (this.#test === flight && revision === this.#revision) {
        const reason = error instanceof SavingsDecisionError ? error.reason : 'transport-error';
        this.#connection = reason === 'invalid-api-key' || reason === 'malformed-api-key' ? 'invalid-key'
          : reason === 'payment-required' ? 'payment-required'
          : reason === 'timeout' ? 'timeout' : reason === 'http-error' ? 'http-error'
          : reason === 'invalid-response' ? 'invalid-response'
          : reason === 'cancelled' || reason === 'credential-revoked' ? 'cancelled'
          : reason === 'vault-unavailable' || reason === 'missing-api-key' ? 'unavailable' : 'transport-error';
      }
    } finally {
      if (this.#test === flight) this.#test = undefined;
      this.#emit();
    }
    this.#authorize(actor);
    return this.#snapshot();
  }
  async cancel(actor: JevActor, requestId: string): Promise<JevStatus> {
    this.#authorize(actor);
    if (!uuid.test(requestId)) throw new Error('JEV_REQUEST_DENIED');
    if (this.#test?.id === requestId) {
      if (this.#test.sender !== actor.sender) throw new Error('JEV_PERMISSION_DENIED');
      this.#test.controller.abort(); this.#test = undefined; this.#connection = 'cancelled'; this.#emit();
    }
    return this.#snapshot();
  }
  /** A reload/closed sender cannot keep a Settings connection test running. */
  cancelTests(): void {
    if (!this.#test) return;
    this.#test.controller.abort(); this.#test = undefined;
    this.#connection = 'cancelled'; this.#emit();
  }
  dispose(): void { this.#closed = true; this.#invalidate(); this.#listeners.clear(); }
}
