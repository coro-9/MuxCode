import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  type PreloadApi,
  type ProviderId,
  type ProviderUsageSnapshot,
  type ProviderEvent,
  type ProviderConnection,
} from '@muse-code-desktop/shared-contracts';
import {ProviderConnectionActions,providerCustomerState,type ConnectionAction} from './provider-connection-actions.js';
type Rows = Awaited<ReturnType<PreloadApi['providerList']>>;
import { useProviderVisibility } from './provider-visibility.js';
import { ProviderMark } from './provider-brand.js';
import {useProviderQuota} from './provider-telemetry.js';
export function Connections({
  api,
  rtl = false,
}: {
  api: () => PreloadApi;
  rtl?: boolean;
}): React.ReactElement {
  const [rows, setRows] = useState<Rows>([]),
    [busy, setBusy] = useState<ReadonlySet<ProviderId>>(new Set()),
    [error, setError] = useState('');
  const [challenge, setChallenge] = useState<{
    url: string;
    userCode: string;
  } | null>(null);
  const mounted = useRef(true),
    revision = useRef(0);
  const latest=useRef(new Map<ProviderId,ProviderConnection>());
  useProviderVisibility(api);
  const refresh = async (): Promise<void> => {
    const rev = ++revision.current;
    try {
      const snapshot = await api().providerList();
      const next=snapshot.map(r=>({...r,connection:latest.current.get(r.descriptor.id)??r.connection}));
      if (mounted.current && rev === revision.current) {
        setRows(next);
      }
    } catch {
      if (mounted.current)
        setError(
          rtl ? 'تعذر قراءة الاتصالات.' : 'Connections could not be read.',
        );
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const off = api().onEvent('provider:event', (raw) => {
      const e = raw as ProviderEvent;
      if (!mounted.current) return;
      if (e.type === 'connection') {
        latest.current.set(e.connection.providerId,e.connection);
        setRows(prev=>prev.map(r=>r.descriptor.id===e.connection.providerId?{...r,connection:e.connection}:r));
      }
    });
    const auth = api().onEvent('auth:event', (raw) => {
      const e = raw as {
        type: string;
        challenge?: { url: string; userCode: string };
      };
      if (!mounted.current) return;
      setChallenge(e.type === 'challenge' ? (e.challenge ?? null) : null);
      void refresh();
    });

    return () => {
      mounted.current = false;
      revision.current++;
      off();
      auth();

    };
  }, []);
  async function act(
    id: ProviderId,
    action: ConnectionAction,
  ): Promise<void> {
    setBusy(s=>new Set([...s,id]));
    setError('');
    try {
      if (action === 'connect' || action === 'device')
        await api().providerConnect(
          id,
          action === 'device' ? 'device' : 'browser',
        );
      else if (action === 'cancel') await api().providerCancelConnect(id);
      else if (action === 'signout') await api().providerSignOut(id);
      else if (action === 'setup' || action === 'consent' || action === 'cancel-setup') await api().providerSetup(id,action === 'setup'?'inspect':action === 'consent'?'consent':'cancel');
      else if (action === 'runtime') await api().providerRuntimePick(id);
      else await api().providerDisconnect(id);
      await refresh();
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : (
          rtl
            ? 'يحتاج الاتصال إلى انتباه. تحقق من المشغل الرسمي ثم أعد المحاولة.'
            : 'The connection needs attention. Check the official runtime and try again.'
        ));
    } finally {
      if (mounted.current) setBusy(s=>{const n=new Set(s);n.delete(id);return n;});
    }
  }
  const labels: Record<string, string> = rtl
    ? {
        available: 'متاح',
        'not-installed': 'غير مثبت',
        disconnected: 'غير متصل',
        connecting: 'جارٍ الاتصال',
        connected: 'متصل',
        attention: 'يتطلب الانتباه',
        unsupported: 'غير مدعوم',
        error: 'خطأ',
      }
    : {
        available: 'Available',
        'not-installed': 'Not installed',
        disconnected: 'Disconnected',
        connecting: 'Connecting',
        connected: 'Connected',
        attention: 'Attention required',
        unsupported: 'Unsupported',
        error: 'Error',
      };
  return (
    <section
      className="connections"
      dir={rtl ? 'rtl' : 'ltr'}
      aria-label={rtl ? 'الاتصالات' : 'Connections'}
    >
      <p className="muted">
        {rtl
          ? 'ملفك الشخصي محلي. سجّل الدخول لكل مزود على حدة.'
          : 'Your profile stays local. Connect each provider separately.'}
      </p>
      {error && <p role="alert">{error}</p>}
      {rows.map(({ descriptor: d, connection: c }) => (
        <article className="connection-card" key={d.id}>
          <div className="row">
            <strong>
              <ProviderMark id={d.id} size={24} /> {d.name}
            </strong>
            <span className="connection-state" role="status">
              {providerCustomerState(d.id,c,rtl)}
            </span>
          </div>
          {c.accountLabel && (
            <p>
              {c.accountLabel}
              {c.plan ? ' · ' + c.plan : ''}
            </p>
          )}
          {d.id==='muse'&&c.detail && <p className="muted small">{c.detail}</p>}
          {(c.login || (d.id === 'muse' && challenge)) && (
            <div className="connection-login">
              <p>
                {rtl
                  ? 'تابع تسجيل الدخول في المتصفح الرسمي.'
                  : 'Continue in the official sign-in browser.'}
              </p>
              <code>{c.login?.code ?? challenge?.userCode}</code>
              <button
                onClick={() => {
                  const work =
                    d.id === 'muse'
                      ? api().openExternal(challenge!.url)
                      : api().providerLoginOpen(d.id, c.login!.attemptId);
                  void work.catch(() =>
                    setError(
                      rtl
                        ? 'تعذر فتح تسجيل الدخول.'
                        : 'Sign-in could not be opened.',
                    ),
                  );
                }}
              >
                {rtl ? 'متابعة تسجيل الدخول' : 'Continue login'}
              </button>
            </div>
          )}
          <ProviderConnectionActions id={d.id} c={c} busy={busy.has(d.id)} rtl={rtl} act={act}/>
          <ConnectionUsage api={api} connection={c} rtl={rtl}/>
        </article>
      ))}
    </section>
  );
}
/** Read attempts and provider observations have different meanings. No account identifiers are needed here. */
export function UsageDiagnostics({usage}: {usage: ProviderUsageSnapshot}): React.ReactElement {
  return <details><summary>Technical details</summary><dl className="muted small">
    <dt>Source</dt><dd>{usage.source}</dd>
    <dt>Runtime</dt><dd>{usage.runtimeVersion ?? 'Unknown'}</dd>
    <dt>{usage.sourceMethod?.endsWith('/changed') ? 'Last event received' : 'Last attempted read'}</dt><dd>{usage.receivedAt ?? usage.fetchedAt}</dd>
    <dt>Last observation</dt><dd>{usage.observedAt ?? 'None returned'}</dd>
    <dt>Freshness</dt><dd>{usage.freshness ?? 'unknown'} · {usage.state}</dd>
    <dt>Availability / error class</dt><dd>{usage.unavailableReason ?? (usage.state === 'error' ? 'Read failed' : 'None reported')}</dd>
  </dl>{usage.detail && <p className="muted small">{usage.detail}</p>}</details>;
}
/** Hydrate from the shared cache on mount; unchanged data need not emit again. */
function ConnectionUsage({api,connection,rtl}:{api:()=>PreloadApi;connection:ProviderConnection;rtl:boolean}):React.ReactElement{
  const {usage}=useProviderQuota(api,connection);
  return <UsageSummary usage={usage??undefined} rtl={rtl}/>;
}
export function UsageSummary({
  usage,
  rtl = false,
}: {
  usage?: ProviderUsageSnapshot;
  rtl?: boolean;
}): React.ReactElement {
  if (!usage || usage.state === 'unavailable' || usage.state === 'error')
    return (
      <div className="provider-usage"><p className="muted small">
        {usage?.providerId === 'muse' ? (usage.state === 'error' ? 'Muse usage could not be read.' : usage.unavailableReason === 'not-observed' ? 'Not yet observed by this Muse host.' : 'Muse usage is unavailable from this connection.') :
          (rtl ? 'الاستخدام: غير متاح' : 'Usage: Unavailable')}
      </p>{usage && <UsageDiagnostics usage={usage} />}</div>
    );
  return (
    <div className="provider-usage">
      <span className="muted small">
        {usage.state === 'stale'
          ? rtl
            ? 'بيانات قديمة'
            : 'Stale'
          : rtl
            ? usage.observedAt ? 'آخر قياس مسجل' : 'تم الاستلام'
            : usage.observedAt ? 'As of' : 'Received'}{' '}
        · {new Date(usage.observedAt??usage.receivedAt??usage.fetchedAt).toLocaleString()}
        {usage.freshness==='unknown'?' · Measurement time unknown':''}
      </span>
      {usage.buckets.map((b) => (
        <div key={b.id}>
          <span>
            {b.label}:{' '}
            {b.unlimited
              ? rtl
                ? 'غير محدود'
                : 'Unlimited'
              : b.remainingPercent === undefined
                ? rtl
                  ? 'غير متاح'
                  : 'Unavailable'
                : Math.round(b.remainingPercent) +
                  '% ' +
                  (rtl ? 'متبقٍ' : 'remaining')}
          </span>
          {b.remainingPercent !== undefined && !b.unlimited && (
            <progress
              max={100}
              value={b.remainingPercent}
              aria-label={b.label}
            />
          )}
          <small>
            {b.overQuota ? ` · ${b.measuredPercent}% used (over allowance)` : ''}
            {b.anomaly ? ` · ${b.anomaly}` : ''}
            {b.overageAllowed===true ? ' · Provider reports overage allowed; it may be billable.' : b.usageAllowedWithExhaustedQuota===true ? ' · Provider reports usage allowed after this allowance is exhausted.' : ''}
            {b.windowMinutes ? ' ' + b.windowMinutes + ' min' : ''}
            {b.resetsAt ? ' · ' + new Date(b.resetsAt).toLocaleString() : ''}
          </small>
        </div>
      ))}
      <small>{usage.source}</small>{usage.detail&&<p className="muted small">{usage.detail}</p>}
      <details><summary>{rtl?'مصدر القياس':'Measurement source'}</summary><pre className="small">{JSON.stringify({providerId:usage.providerId,connectionId:usage.connectionId,accountId:usage.accountId,runtimeId:usage.runtimeId,generation:usage.generation,runtimeVersion:usage.runtimeVersion,sourceMethod:usage.sourceMethod,receivedAt:usage.receivedAt,observedAt:usage.observedAt,freshness:usage.freshness,buckets:usage.buckets},null,2)}</pre></details>
    </div>
  );
}
