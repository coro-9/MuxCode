import { createHash, randomUUID } from 'node:crypto';
import type { UpdateLedgerWitness, UpdateSecurityLedger, UpdateSecurityRecord } from './update-security-ledger.js';
import { stableUpdateVersion } from './github-update-discovery.js';
import { authenticateUpdateKeyPolicy, authorizeUpdateKey, exactUpdateObject, updateCounter, updateDigest, validUpdateTime, verifyUpdateKeyPolicy,
  type UpdateAuthorization, type UpdateAuthorizationClaim, type UpdateTimeBounds } from './update-key-policy.js';
import { parseUpdateTrustAnchor } from './windows-update-signature.js';
import { openInstalledAuthoritySession, openInstalledAuthoritySessionAsync, UpdateAuthorityCancelled, type AuthorityStartupPhase, type ProtectedAuthoritySession } from './windows-protected-update-authority.js';
import type { ManualSquirrelLaunch } from './windows-update-native.js';

export interface UpdateWitnessState { readonly revision: number; readonly sha256: string }
export interface UpdateTrustContract {
  readonly installationId: string;
  /** Exact installedUpdateBinding(), including mode/source/installation identity. */
  readonly binding: string;
  readonly issuer: string;
  readonly policyRootPublicKeyPem: string;
  readonly maxClockUncertaintyMs: number;
}
export interface UpdateTrustEvidence {
  readonly challenge: string; readonly installationId: string; readonly binding: string;
  readonly time: UpdateTimeBounds & { readonly sequence: number };
  readonly policy: { readonly revision: number; readonly sha256: string; readonly envelope: string };
  readonly witness: UpdateWitnessState;
}
/** Future authenticated installer-owned channel, not JSON from a feed/profile.
 * The server must authenticate the caller token and immutable installation,
 * serialize/flush CAS across all sessions, protect time+policy+witness against
 * profile rollback, and bind each response to the fresh challenge. JS validation
 * cannot establish these OS guarantees. No native transport is implemented. */
export interface UpdateTrustPort {
  read(challenge: string): unknown;
  compareAndSwap(challenge: string, previous: UpdateWitnessState, next: UpdateWitnessState): unknown;
}
export interface UpdateTrustClient {
  readonly contract: Readonly<UpdateTrustContract>;
  readonly clock: () => number;
  readonly witness: UpdateLedgerWitness;
  readonly authorize: UpdateAuthorization;
}
declare const nativeQualification: unique symbol;
/** Cannot be obtained from the offline client factory. A future reviewed native
 * adapter must supply real qualification; a caller flag is never sufficient. */
export interface QualifiedNativeUpdateTrust extends UpdateTrustClient {
  readonly [nativeQualification]: true;
  dispatchAfterExit(request: ManualSquirrelLaunch, signedEnvelope: string): void;
  readonly installation: import('./windows-protected-update-authority.js').ProtectedAuthoritySession['installation'];
  readonly ledger: UpdateSecurityLedger;
  readonly asynchronous: AsyncUpdateSecurity;
}
export interface AsyncUpdateSecurity {
  observe(claim?: UpdateAuthorizationClaim): Promise<{ record: UpdateSecurityRecord; now: number }>;
  commit(previous: UpdateSecurityRecord, next: Omit<UpdateSecurityRecord, 'revision'>, current: () => boolean): Promise<UpdateSecurityRecord>;
  /** Stop new asynchronous admissions and drain observations before final synchronous quit checks. */
  settleForShutdown(): Promise<void>;
}
const observationVerifiers = new WeakMap<UpdateTrustClient, {
  accept(raw: unknown, challenge: string, claim?: UpdateAuthorizationClaim): UpdateTrustEvidence;
  poisoned(): boolean;
}>();
const nativeClients = new WeakSet<object>();
export function isQualifiedNativeUpdateTrust(value: unknown): value is QualifiedNativeUpdateTrust {
  return !!value && typeof value === 'object' && nativeClients.has(value);
}
/** Sole native factory: no injected transport, caller pins or qualification flag.
 * Unprovisioned immutable native/feed pins return null before OS side effects.
 * Offline createUpdateTrustClient() objects never enter the private registry. */
export function openQualifiedWindowsUpdateTrust(): QualifiedNativeUpdateTrust | null {
  const session = openInstalledAuthoritySession();
  if (!session) return null;
  const native = nativeTrust(session);
  native.clock();
  return native;
}
export async function openQualifiedWindowsUpdateTrustAsync(report?: (phase: AuthorityStartupPhase) => void): Promise<QualifiedNativeUpdateTrust | null> {
  const session = await openInstalledAuthoritySessionAsync(report);
  if (!session) return null;
  report?.('authority-evidence');
  const native = nativeTrust(session);
  await native.asynchronous.observe();
  return native;
}
function nativeTrust(session: ProtectedAuthoritySession): QualifiedNativeUpdateTrust {
  const client = createUpdateTrustClient(session.contract, session.port);
  let native: QualifiedNativeUpdateTrust;
  function record(raw:string, w=client.witness.read()):UpdateSecurityRecord {
    const r=JSON.parse(raw);
    if(JSON.stringify(r)!==raw||!exactUpdateObject(r,['revision','binding','version','metadataSha256','clock'])||
        !updateCounter(r.revision)||!updateCounter(r.clock)||!stableUpdateVersion(r.version)||!updateDigest(r.metadataSha256)||
        r.binding!==client.contract.binding||r.revision!==w.revision||createHash('sha256').update(raw).digest('hex')!==w.sha256)throw Error('native-ledger-rejected');
    return Object.freeze(r) as UpdateSecurityRecord;
  }
  function ledgerOperation(run:()=>UpdateSecurityRecord):UpdateSecurityRecord {
    if(!nativeClients.has(native))throw Error('native-ledger-session-closed');
    try{return run();}catch(error){nativeClients.delete(native);throw error;}
  }
  const ledger:UpdateSecurityLedger=Object.freeze({read:()=>ledgerOperation(()=>record(session.readLedger())),
    commit:(previous:UpdateSecurityRecord,next:Omit<UpdateSecurityRecord,'revision'>)=>ledgerOperation(()=>
      record(session.commitLedger(JSON.stringify(previous),JSON.stringify({...next,revision:previous.revision+1}))))});
  let closing = false, tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(Error('native-ledger-session-closing'));
    const result = tail.then(async () => {
      if (closing) throw Error('native-ledger-session-closing');
      if (!nativeClients.has(native)) throw Error('native-ledger-session-closed');
      return run();
    });
    tail = result.catch(() => undefined);
    return result;
  }
  async function observation(claim?: UpdateAuthorizationClaim, previous?: UpdateSecurityRecord, next?: Omit<UpdateSecurityRecord, 'revision'>, current?: () => boolean) {
    if(previous && (!current || current()!==true)) throw Error('native-ledger-commit-stale');
    const challenge = randomUUID();
    let reply: Awaited<ReturnType<ProtectedAuthoritySession['observeLedger']>>;
    try { reply = await session.observeLedger(challenge, previous && JSON.stringify(previous),
      previous && next && JSON.stringify({ ...next, revision: previous.revision + 1 }), current); }
    catch(error) { if(!(error instanceof UpdateAuthorityCancelled))nativeClients.delete(native); throw error; }
    // The ledger and witness are one authenticated response. A second RPC
    // would add latency and could observe a different concurrent revision.
    const verifier=observationVerifiers.get(client)!;
    let evidence:UpdateTrustEvidence;
    try { evidence=verifier.accept(reply.evidence, challenge, claim); }
    catch(error) { if(verifier.poisoned())nativeClients.delete(native);throw error; }
    try { return { record: record(reply.recordJson, evidence.witness), now: evidence.time.earliest }; }
    catch(error) { nativeClients.delete(native); throw error; }
  }
  const asynchronous: AsyncUpdateSecurity = Object.freeze({
    observe: (claim?: UpdateAuthorizationClaim) => { const captured=claim && structuredClone(claim); return enqueue(() => observation(captured)); },
    commit: (previous: UpdateSecurityRecord, next: Omit<UpdateSecurityRecord, 'revision'>, current: () => boolean) => {
      const before=structuredClone(previous),after=structuredClone(next);
      return enqueue(async () => (await observation(undefined, before, after, () => !closing && current()===true)).record);
    },
    settleForShutdown: async () => { closing = true; await tail; },
  });
  native = Object.freeze({ ...client, installation: session.installation, ledger, asynchronous, dispatchAfterExit: (request: ManualSquirrelLaunch, envelope: string) => {
    if(!nativeClients.has(native))throw Error('native-ledger-session-closed');
    session.launch(request, envelope, client.clock);
  } }) as QualifiedNativeUpdateTrust;
  nativeClients.add(native);
  return native;
}
export function validUpdateWitness(v: unknown, absent = true): v is UpdateWitnessState {
  return exactUpdateObject(v, ['revision','sha256']) &&
    (absent && v.revision === -1 && v.sha256 === 'absent' || updateCounter(v.revision) && updateDigest(v.sha256));
}
const same = (a: UpdateWitnessState, b: UpdateWitnessState) => a.revision === b.revision && a.sha256 === b.sha256;
const refuse = (): never => { throw Error('update-trust-capability-rejected'); };
/** Pure client validation for offline contract tests and future native binding.
 * This factory does NOT issue QualifiedNativeUpdateTrust or production consent.
 * Malformed/unauthenticated evidence or a port exception/rollback poisons the client.
 * Ordinary policy/claim expiry and revocation refuse the operation, retaining
 * all observed floors; a later valid policy can restore availability without
 * resetting authority. A poisoned client requires a new authenticated session
 * is established. Missing/corrupt/denied states are never treated as absence. */
export function createUpdateTrustClient(input: UpdateTrustContract, port: UpdateTrustPort): UpdateTrustClient {
  if (!exactUpdateObject(input, ['installationId','binding','issuer','policyRootPublicKeyPem','maxClockUncertaintyMs']) ||
      typeof input.installationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.installationId) ||
      !updateDigest(input.binding) || typeof input.issuer !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(input.issuer) ||
      !parseUpdateTrustAnchor(input.policyRootPublicKeyPem) || !updateCounter(input.maxClockUncertaintyMs) ||
      input.maxClockUncertaintyMs > 60000 || typeof port?.read !== 'function' || typeof port?.compareAndSwap !== 'function') return refuse();
  const contract = Object.freeze({ ...input });
  // Bind methods once: replacing an injected object's methods cannot change the
  // trusted channel after construction. Native token/channel liveness is still
  // the responsibility of the future native adapter on every call.
  const readPort = port.read.bind(port), casPort = port.compareAndSwap.bind(port);
  let poisoned = false, last: UpdateTrustEvidence | undefined;
  function validate(raw: unknown, challenge: string): UpdateTrustEvidence {
    if (!exactUpdateObject(raw, ['challenge','installationId','binding','time','policy','witness']) ||
        raw.challenge !== challenge || raw.installationId !== contract.installationId || raw.binding !== contract.binding ||
        !exactUpdateObject(raw.time, ['earliest','latest','sequence']) || !validUpdateTime(raw.time as any) ||
        !updateCounter(raw.time.sequence) || raw.time.latest - raw.time.earliest > contract.maxClockUncertaintyMs ||
        !exactUpdateObject(raw.policy, ['revision','sha256','envelope']) || !updateCounter(raw.policy.revision) ||
        !updateDigest(raw.policy.sha256) || !validUpdateWitness(raw.witness)) return refuse();
    const e = structuredClone(raw) as UpdateTrustEvidence;
    if (last && (e.time.sequence < last.time.sequence || e.time.earliest < last.time.earliest || e.time.latest < last.time.latest ||
        e.policy.revision < last.policy.revision || e.policy.revision === last.policy.revision && e.policy.sha256 !== last.policy.sha256 ||
        e.witness.revision < last.witness.revision || e.witness.revision === last.witness.revision && !same(e.witness,last.witness))) return refuse();
    authenticateUpdateKeyPolicy(e.policy.envelope, { rootPublicKeyPem: contract.policyRootPublicKeyPem, issuer: contract.issuer,
      revision: e.policy.revision, sha256: e.policy.sha256 });
    last = e; return e;
  }
  function operation<T>(fn: () => T): T {
    if (poisoned) return refuse();
    try { return fn(); } catch { poisoned = true; return refuse(); }
  }
  // Only authenticated observations may advance the floors. Expired/future
  // policy is a per-operation refusal, never permission or a floor reset.
  const currentPolicy = (e: UpdateTrustEvidence) => {
    verifyUpdateKeyPolicy(e.policy.envelope, { rootPublicKeyPem: contract.policyRootPublicKeyPem, issuer: contract.issuer,
      revision: e.policy.revision, sha256: e.policy.sha256 }, e.time);
    return e;
  };
  const read = () => currentPolicy(operation(() => { const nonce = randomUUID(); return validate(readPort(nonce),nonce); }));
  const witness: UpdateLedgerWitness = Object.freeze({
    read: () => Object.freeze({ ...read().witness }),
    compareAndSwap(previous: UpdateWitnessState, next: UpdateWitnessState): boolean {
      operation(() => { if (!validUpdateWitness(previous) || !validUpdateWitness(next,false) || next.revision !== previous.revision + 1) return refuse(); });
      // Keep ordinary applicability refusals outside the poison boundary, both
      // before CAS and after its authenticated readback. Ambiguous CAS replies,
      // transport errors and rollback still permanently close this session.
      const before = read();
      if (!same(before.witness, previous)) return false;
      const result = operation(() => {
        const nonce = randomUUID(), reply = casPort(nonce, Object.freeze({...previous}), Object.freeze({...next}));
        if (!exactUpdateObject(reply,['committed','evidence']) || typeof reply.committed !== 'boolean') return refuse();
        const observed = validate(reply.evidence,nonce);
        if (reply.committed && !same(observed.witness,next) || !reply.committed && same(observed.witness,next)) return refuse();
        return { committed: reply.committed, observed };
      });
      currentPolicy(result.observed);
      return result.committed;
    },
  });
  const authorizeObserved = (e: UpdateTrustEvidence, claim: UpdateAuthorizationClaim) => {
    const policy = verifyUpdateKeyPolicy(e.policy.envelope,
      {rootPublicKeyPem:contract.policyRootPublicKeyPem,issuer:contract.issuer,revision:e.policy.revision,sha256:e.policy.sha256},e.time);
    authorizeUpdateKey(policy,claim,e.time); return true as const;
  };
  const client = Object.freeze({ contract, witness,
    // Lower bound prevents a statement from being accepted before issuedAt.
    // authorize() independently uses the upper bound for all expiry checks.
    clock: () => read().time.earliest,
    authorize: (claim: UpdateAuthorizationClaim) => authorizeObserved(read(), claim),
  });
  observationVerifiers.set(client, { poisoned:()=>poisoned, accept(raw, challenge, claim) {
    const observed = currentPolicy(operation(() => validate(raw, challenge)));
    if (claim) authorizeObserved(observed, claim);
    return observed;
  } });
  return client;
}
