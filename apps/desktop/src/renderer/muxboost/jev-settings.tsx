import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../primitives.js';
import type { JevConnectionState, JevSettingsApi, JevStatus, JevStatusCode } from '../../jev/contracts.js';

const connectionText: Record<JevConnectionState, string> = {
  'not-tested': 'Connection not tested. Saving a key only validates its local format.',
  testing: 'Connection test in progress.',
  verified: 'Connection test succeeded for the saved key. This does not verify every decision interface or provider subscription.',
  'invalid-key': 'TypeSafe rejected the saved key. Replace it with a valid customer key.',
  'payment-required': 'TypeSafe reported payment required. Check your TypeSafe account.',
  timeout: 'The TypeSafe connection test timed out.',
  'transport-error': 'The TypeSafe service could not be reached.',
  'http-error': 'TypeSafe returned an unsuccessful service response.',
  'invalid-response': 'TypeSafe returned a response that could not be verified.',
  cancelled: 'Connection test cancelled. No successful test result was retained.',
  unavailable: 'Jev connection testing is unavailable.',
};

const errorText: Record<JevStatusCode, string> = {
  'invalid-request': 'The request was not accepted. Refresh the status and try again.',
  'stale-request': 'The saved key changed. The old request was not applied.',
  'permission-denied': 'This window is not authorized to change Jev settings.',
  'invalid-key-format': 'The key did not pass local input validation. No connection test was performed.',
  'vault-unavailable': 'Protected credential storage is unavailable. The key was not saved.',
  'vault-error': 'Protected credential storage could not complete the request.',
  'invalid-response': 'The service response could not be verified.',
  busy: 'Another credential operation is in progress. Refresh the status and try again.',
};

export function jevStatusText(status: JevStatus): string {
  if (status.code) return errorText[status.code];
  if (status.vault !== 'protected') return 'Protected credential storage is unavailable. Keys cannot be saved or used.';
  if (!status.configured) return 'No Jev key saved. Existing local and deterministic fallbacks remain available.';
  if (status.validation === 'invalid') return 'The saved key has an invalid local format. Replace or delete it before testing or using Jev.';
  return connectionText[status.connection];
}

/** Dedicated customer credential card inside the existing MuxBoost settings. */
export function JevSettings({ bridge }: { bridge?: JevSettingsApi }) {
  const api = bridge ?? (typeof window === 'undefined' ? undefined : window.muxJev);
  const [status, setStatus] = useState<JevStatus | null>(null);
  const [operation, setOperation] = useState<'save' | 'remove' | 'test' | 'cancel' | null>(null);
  const [hasInput, setHasInput] = useState(false);
  const [error, setError] = useState('');
  const keyInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const sequence = useRef(0);
  const activeTest = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    const input = keyInput.current;
    const current = ++sequence.current;
    if (api) void api.status().then(value => {
      if (mounted.current && sequence.current === current) setStatus(value);
    }).catch(() => {
      if (mounted.current && sequence.current === current) setError('Jev settings could not be read. Try reopening Settings.');
    });
    return () => {
      mounted.current = false;
      ++sequence.current;
      if (input) input.value = '';
      const requestId = activeTest.current;
      activeTest.current = null;
      if (api && requestId) void api.cancel({ requestId }).catch(() => undefined);
    };
  }, [api]);

  const settle = (promise: Promise<JevStatus>, current: number) => {
    void promise.then(value => {
      if (mounted.current && current === sequence.current) setStatus(value);
    }).catch(() => {
      // Never render exception text: an underlying transport could echo input.
      if (mounted.current && current === sequence.current) setError('The Jev request could not be completed. Refresh the status before retrying.');
    }).finally(() => {
      if (mounted.current && current === sequence.current) {
        activeTest.current = null;
        setOperation(null);
      }
    });
  };

  const run = (kind: 'save' | 'remove' | 'test' | 'cancel') => {
    if (!api || !status) return;
    const current = ++sequence.current;
    setError('');
    setOperation(kind);
    const requestId = kind === 'cancel' ? activeTest.current : crypto.randomUUID();
    if (!requestId) { setOperation(null); return; }
    const request = { requestId, revision: status.revision };
    let secret = '';
    if (kind === 'save') {
      secret = keyInput.current?.value ?? '';
      if (keyInput.current) keyInput.current.value = '';
      setHasInput(false);
    }
    // Keep a pending test's identity until replacement/deletion settles, so
    // closing this view can still cancel it if the mutation is rejected.
    if (kind === 'test') activeTest.current = requestId;
    try {
      const promise = kind === 'save' ? api.save({ ...request, key: secret })
        : kind === 'remove' ? api.remove(request)
          : kind === 'test' ? api.test(request) : api.cancel({ requestId });
      settle(promise, current);
    } catch {
      setOperation(null);
      activeTest.current = null;
      setError('The Jev request could not be completed. Refresh the status before retrying.');
    } finally {
      secret = '';
    }
  };

  const refresh = () => {
    if (!api || operation) return;
    setError('');
    settle(api.status(), ++sequence.current);
  };
  const mutationBusy = operation !== null && operation !== 'test';
  const protectedVault = status?.vault === 'protected';
  const testing = operation === 'test';
  return <section className="mb-card" aria-label="Jev / TypeSafe decision engine">
    <h3>Jev / TypeSafe decision engine</h3>
    <p className="muted">Use your own TypeSafe key for the existing Jev decisions. High Performance remains a free local model. External model subscriptions are connected separately.</p>
    <p className="muted">Keys are stored through protected system storage. A saved key is never displayed or included in settings exports.</p>
    <p className="muted">Your TypeSafe account pays any external costs and must permit this use. MuxCode supplies no shared or developer-paid Jev key. Jev chooses bounded decisions; it does not answer as a model or grant Host permission.</p>
    <details>
      <summary>What Jev sends to TypeSafe</summary>
      <p>Enabled decisions can send up to 4,000 characters of the initial request for capability selection, or up to 800 request characters plus outcome facts for local review selection. Local amplification and deliberation send structured facts, not request text or source code.</p>
      <p>MuxBot choices can send up to 4,000 objective characters, a 1,000-character question and up to eight options with 400 characters of label/description each. Do not include secrets in these inputs. Calls use your customer quota; not every turn uses every decision.</p>
    </details>
    <p className="muted">Delete / revoke key removes MuxCode's saved key and cancels its current credential use. It does not revoke the key in your TypeSafe account or erase requests already received there.</p>
    <p role="status" aria-live="polite">{!api ? 'Jev settings are unavailable in this window.' : status ? jevStatusText(status) : 'Checking Jev settings…'}</p>
    {status?.configured && <p className="muted">Key saved · hidden</p>}
    {error && <p className="mb-error" role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); if (hasInput && protectedVault && !mutationBusy) run('save'); }}>
      <label className="mb-compute"><span>{status?.configured ? 'Replacement TypeSafe key' : 'TypeSafe key'}</span>
        <input ref={keyInput} type="password" name="jev-customer-key" aria-label="TypeSafe key" autoComplete="new-password" spellCheck={false} maxLength={8192} disabled={!api || !protectedVault || mutationBusy} onChange={event => setHasInput(event.target.value.length > 0)} />
      </label>
      <div className="row">
        <Button type="submit" disabled={!hasInput || !protectedVault || mutationBusy}>{operation === 'save' ? 'Saving…' : status?.configured ? 'Replace key' : 'Save key'}</Button>
        <Button type="button" disabled={!status?.configured || mutationBusy} onClick={() => run('remove')}>{operation === 'remove' ? 'Deleting…' : 'Delete / revoke key'}</Button>
      </div>
    </form>
    <p className="muted">Test connection sends one fixed sample decision to TypeSafe using your saved key. It sends no project or chat content and may use your TypeSafe quota. Saving alone makes no service call.</p>
    <div className="row">
      <Button type="button" disabled={!status?.configured || status.validation !== 'locally-valid' || !protectedVault || operation !== null} onClick={() => run('test')}>Test connection</Button>
      {testing && <Button type="button" onClick={() => run('cancel')}>Stop test</Button>}
      <Button type="button" disabled={!api || operation !== null} onClick={refresh}>Refresh status</Button>
    </div>
    {testing && <p role="status">Testing the saved key…</p>}
  </section>;
}
