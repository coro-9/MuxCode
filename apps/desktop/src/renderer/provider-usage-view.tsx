import * as React from 'react';
import {
  type PreloadApi,
  type ProviderConnection,
  type ProviderId,
} from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import { UsageDiagnostics, UsageSummary } from './connections.js';
import { useProviderVisibility } from './provider-visibility.js';
import { Meter } from './primitives.js';
import {useProviderConnection,useProviderQuota} from './provider-telemetry.js';

type T = typeof en;

/**
 * Minimal connection view shared by Settings consumers (structural
 * typing: accepts the authoritative provider rows without shell state).
 */
export interface ProviderStatusRow {
  readonly descriptor: { readonly id: ProviderId };
  readonly connection: { readonly state: string };
}

/** Full connection row for consumers that read account/version/detail. */
export interface ProviderUsageRow extends ProviderStatusRow {
  readonly descriptor: { readonly id: ProviderId };
  readonly connection: ProviderConnection;
}

const DASHBOARD_ORDER: readonly ProviderId[] = ['muse', 'codex', 'copilot', 'kimi', 'grok'];

const PROVIDER_NAMES: Record<ProviderId, string> = {
  muse: 'Meta Muse',
  codex: 'OpenAI Codex',
  copilot: 'GitHub Copilot',
  kimi: 'Kimi Code',
  grok: 'Grok Build',
};

/**
 * Provider usage dashboard (MUX-04 §07): one compact card per CONNECTED
 * provider with real allowance data when the official runtime exposes it.
 * Authenticated-but-unavailable keeps its card (never rendered as
 * signed-out). Session/context tokens stay in the conversation inspector;
 * this page is subscription allowance only. Meters render ONLY for known
 * bounded values (see Meter); unknown states are concise text.
 */
export function UsageDashboard({
  api,
  t,
  connections,
  onConnections,
}: {
  api: () => PreloadApi;
  t: T;
  connections: readonly ProviderUsageRow[];
  onConnections?: () => void;
}): React.ReactElement {
  const connected = DASHBOARD_ORDER.filter((id) =>
    connections.some(
      (r) => r.descriptor.id === id && r.connection.state === 'connected',
    ),
  );
  if (connected.length === 0) {
    return (
      <section className="panel" aria-label={t.usageBilling}>
        <h3>{t.usageBilling}</h3>
        <p className="muted">{t.usageEmpty}</p>
        <p className="muted">{t.usageEmptyHint}</p>
        <div className="row">
          {onConnections !== undefined && (
            <button onClick={onConnections}>{t.openConnections}</button>
          )}
        </div>
      </section>
    );
  }
  return (
    <section className="panel" aria-label={t.usageBilling}>
      <h3>{t.usageBilling}</h3>
      {connected.map((id) => {
        const row = connections.find((r) => r.descriptor.id === id);
        if (!row) return null;
        return <UsageCard key={JSON.stringify([id,row.connection.connectionId,row.connection.accountId,row.connection.runtimeId,row.connection.generation])} api={api} t={t} row={row} />;
      })}
    </section>
  );
}

function UsageCard({
  api,
  t,
  row,
}: {
  api: () => PreloadApi;
  t: T;
  row: ProviderUsageRow;
}): React.ReactElement {
  const id = row.descriptor.id;
  const c = row.connection;
  const {usage,refresh,loading}=useProviderQuota(api,c);
  const error=usage?.state==='error'?t.usageUnavailableRuntime:null;
  useProviderVisibility(api);

  const stale = usage !== null && usage.state === 'stale';
  return (
    <article className="usage-card" aria-label={PROVIDER_NAMES[id]}>
      <div className="row">
        <strong>{PROVIDER_NAMES[id]}</strong>
        <span className="muted small" role="status">
          {t.connected}
        </span>
      </div>
      {c.accountLabel && (
        <p>
          {c.accountLabel}
          {c.plan ? ` · ${c.plan}` : ''}
        </p>
      )}
      <div className="row">
        <button disabled={loading} onClick={() => void refresh()}>
          {t.refresh}
        </button>
        {usage !== null && usage.buckets.length > 0 && (
          <span className="muted small" title={usage.observedAt??usage.receivedAt??usage.fetchedAt}>
            {stale ? t.usageStale : usage.observedAt ? 'As of' : 'Received'}:{' '}
            {new Date(usage.observedAt??usage.receivedAt??usage.fetchedAt).toLocaleString()}
            {usage.freshness==='unknown'?' · Measurement time unknown':''}
          </span>
        )}
      </div>
      {loading && <p role="status">{t.checking}</p>}
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
      {usage !== null &&
        (usage.state === 'unavailable' || usage.state === 'error') && (
          <div className="unavailable" role="note">
            <p>
              <strong>{id === 'muse' ? (usage.state === 'error' ? 'Muse usage could not be read.' : usage.unavailableReason === 'not-observed' ? 'Not yet observed by this Muse host.' : 'Muse usage is unavailable from this connection.') : t.usageUnavailableRuntime}</strong>
            </p>
          </div>
        )}
      {usage !== null &&
        (usage.state === 'available' ||
          usage.state === 'partial' ||
          usage.state === 'stale' ||
          usage.state === 'unlimited') && (
          <div>
            {usage.buckets.map((b) =>
              b.unlimited ? (
                <p key={b.id}>
                  {b.label}: {t.usageUnlimited}
                </p>
              ) : typeof b.remainingPercent === 'number' &&
                Number.isFinite(b.remainingPercent) ? (
                <div key={b.id}>
                  <Meter
                    label={b.label}
                    trailing={`${Math.round(b.remainingPercent)}% ${t.usageRemaining}`}
                    value={b.remainingPercent}
                  />
                  {b.overQuota&&<small>{b.measuredPercent}% used (over allowance)</small>}
                  {b.overageAllowed===true?<small>Provider reports overage allowed; it may be billable.</small>:b.usageAllowedWithExhaustedQuota===true?<small>Provider reports usage allowed after this allowance is exhausted.</small>:null}
                  {(b.windowMinutes !== undefined || b.resetsAt !== undefined) && (
                    <p className="muted small">
                      {b.windowMinutes !== undefined
                        ? `${b.windowMinutes} ${t.usageMinutes}`
                        : ''}
                      {b.windowMinutes !== undefined &&
                      b.resetsAt !== undefined
                        ? ' · '
                        : ''}
                      {b.resetsAt !== undefined
                        ? `${t.usageResets}: ${new Date(b.resetsAt).toLocaleString()}`
                        : ''}
                    </p>
                  )}
                </div>
              ) : (
                <p key={b.id} className="muted">
                  {b.label}: {t.usageUnknown}
                </p>
              ),
            )}
          </div>
        )}
      {usage !== null && <UsageDiagnostics usage={usage} />}
    </article>
  );
}
export function ProviderUsageView({
  api,
  providerId,
  rtl,
}: {
  api: () => PreloadApi;
  providerId: ProviderId;
  rtl: boolean;
}): React.ReactElement {
  const connection = useProviderConnection(api, providerId);
  const {usage} = useProviderQuota(api, connection);
  useProviderVisibility(api);
  return (
    <section className="panel">
      <p>
        {PROVIDER_NAMES[providerId]}
      </p>
      <h3>{rtl ? 'استخدام الاشتراك' : 'Subscription usage'}</h3>
      <UsageSummary usage={usage??undefined} rtl={rtl} />
    </section>
  );
}
