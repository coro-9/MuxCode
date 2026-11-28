import { it } from 'node:test';
import assert from 'node:assert/strict';
import { codexQuota, copilotQuota, mergeQuota, museQuota } from './quota.js';
import { ProviderUsage } from './usage.js';
import { ProviderFault } from './core.js';
import type { ProviderConnection, ProviderEvent, ProviderUsageSnapshot } from '@muse-code-desktop/shared-contracts';
const scope: ProviderConnection = { providerId: 'codex', connectionId: 'fixture', runtimeId: 'runtime', generation: 1, accountId: 'a', state: 'connected' };
const snapshot = (s = scope, used = 10) => codexQuota(s, { rateLimits: { limitId: 'account', primary: { usedPercent: used, windowDurationMins: 300 } } });
it('sparse Codex notification preserves other pools and weekly window, with explicit model mapping', () => {
  const before = codexQuota(scope, { rateLimitsByLimitId: { main: { normalModelSlug: 'exact-model', primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 20, windowDurationMins: 10080 } }, other: { primary: { usedPercent: 30 } } } });
  const incoming = codexQuota(scope, { rateLimits: { limitId: 'main', primary: { usedPercent: 40 } } }, 'patch');
  const result = mergeQuota(before, incoming);
  assert.equal(result.buckets.length, 3); assert.equal(result.buckets[0]?.remainingPercent, 60);
  assert.equal(result.buckets[0]?.modelId, 'exact-model'); assert.equal(result.buckets[0]?.windowMinutes, 300);
  assert.equal(result.buckets[1]?.remainingPercent, 80); assert.equal(result.buckets[2]?.remainingPercent, 70);
  assert.equal(mergeQuota(before, { ...incoming, accountId: 'other' }).buckets.length, 1);
});
it('provider-specific units, malformed values, explicit unlimited and overage remain distinct', () => {
  const c = copilotQuota({ ...scope, providerId: 'copilot' }, { quotaSnapshots: { premium: { remainingPercentage: -1, resetDate: 1800000000, usedRequests: 8, entitlementRequests: 10, overageAllowedWithExhaustedQuota: true }, chat: { entitlementRequests: -1 } } });
  assert.equal(c.state, 'partial'); assert.equal(c.buckets[0]?.remainingPercent, undefined); assert.equal(c.buckets[0]?.resetsAt, undefined);
  assert.equal(c.buckets[0]?.overageAllowed, true); assert.equal(c.buckets[1]?.unlimited, true); assert.equal(c.freshness, 'unknown');
  const m = museQuota({ ...scope, providerId: 'muse' }, { observedAtMs: 1800000000000, tier: 'verbatim', window: { usedPercent: 140, windowDurationMins: 300, resetsAtMs: 1800000100000 }, weekly: { usedPercent: 0, resetsAtMs: 1800000200000 } });
  assert.equal(m.observedAt, new Date(1800000000000).toISOString()); assert.equal(m.freshness, 'last-observed');
  assert.equal(m.buckets[0]?.measuredPercent, 140); assert.equal(m.buckets[0]?.remainingPercent, 0); assert.equal(m.buckets[0]?.overQuota, true);
  assert.equal(m.buckets[0]?.period, '5h'); assert.equal(museQuota(scope, undefined).state, 'unavailable');
  for (const usedPercent of [-1, 101, NaN, Infinity, '10', null, 1.5]) assert.equal(codexQuota(scope, { rateLimits: { primary: { usedPercent } } }).buckets[0]?.remainingPercent, undefined);
});
function fixture() {
  let current = { ...scope }, calls = 0, listener!: (e: ProviderEvent) => void;
  let read: () => Promise<ProviderUsageSnapshot> = async () => snapshot(current);
  const adapter = { connection: () => current, usage: () => { calls++; return read(); } };
  const coordinator = { adapter: () => adapter, list: () => [{ descriptor: { id: 'codex' }, connection: current }], subscribe: (fn: typeof listener) => { listener = fn; return () => {}; } };
  const emitted: ProviderUsageSnapshot[] = [], monitor = new ProviderUsage(coordinator as any, u => emitted.push(u));
  return { monitor, emitted, calls: () => calls, setRead: (fn: typeof read) => { read = fn; }, event: (e: ProviderEvent) => listener(e), change: () => { current = { ...current, accountId: 'b', generation: 2 }; listener({ type: 'connection', connection: current }); } };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
it('terminal quota errors stop automatic reads until a new account epoch', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:0});
  try { for(const code of ['auth-required','unsupported','method-not-found']){
    const f=fixture();try{
      f.setRead(async()=>{throw new ProviderFault(code);});await f.monitor.read('codex');
      f.monitor.visible('quota',true);t.mock.timers.tick(3600000);await flush();await f.monitor.read('codex');assert.equal(f.calls(),1,code);
      f.event({type:'completed',binding:{providerId:'codex'}} as any);t.mock.timers.tick(100000);await flush();assert.equal(f.calls(),1,code);
      f.setRead(async()=>snapshot({...scope,accountId:'b',generation:2}));f.change();await flush();assert.equal(f.calls(),2,code);assert.equal(f.emitted.at(-1)?.accountId,'b');
    }finally{f.monitor.dispose();}
  }} finally{t.mock.timers.reset();}
});
it('account change waits for physical settle then immediately reads the new scope',async()=>{
  const f=fixture();let finish!:(v:ProviderUsageSnapshot)=>void;
  try{
    f.setRead(()=>new Promise(r=>{finish=r;}));const pending=f.monitor.read('codex');f.change();assert.equal(f.calls(),1);
    f.setRead(async()=>snapshot({...scope,accountId:'b',generation:2},55));finish(snapshot());await pending;await flush();
    assert.equal(f.calls(),2);assert.equal(f.emitted.length,1);assert.equal(f.emitted[0]?.accountId,'b');assert.equal(f.emitted[0]?.buckets[0]?.remainingPercent,45);
  }finally{f.monitor.dispose();}
});
it('timed-out physical RPC remains single-flight beyond backoff; late response cannot replace newer push', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 }); const f = fixture();
  try {
    let finish!: (v: ProviderUsageSnapshot) => void; f.setRead(() => new Promise(r => { finish = r; }));
    const pending = f.monitor.read('codex'); t.mock.timers.tick(12000); assert.equal((await pending).state, 'error');
    t.mock.timers.tick(1000000); f.monitor.visible('visible', true); await f.monitor.read('codex'); assert.equal(f.calls(), 1);
    f.event({ type: 'usage', usage: snapshot(scope, 40) }); finish(snapshot(scope, 10)); await flush();
    assert.equal(f.emitted.at(-1)?.buckets[0]?.remainingPercent, 60);
    f.setRead(async () => snapshot(scope, 50)); t.mock.timers.tick(60001); await f.monitor.read('codex'); assert.equal(f.calls(), 2);
  } finally { f.monitor.dispose(); t.mock.timers.reset(); }
});
it('hidden usage has no repeating timer; unchanged reads do not emit and foreign pushes are ignored', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 }); const f = fixture();
  try {
    await f.monitor.read('codex'); t.mock.timers.tick(1200000); await flush(); assert.equal(f.calls(), 1);
    await f.monitor.read('codex'); assert.equal(f.calls(), 2); assert.equal(f.emitted.length, 1);
    f.event({ type: 'usage', usage: snapshot({ ...scope, accountId: 'foreign' }, 90) }); assert.equal(f.emitted.length, 1);
    f.monitor.visible('visible', true); t.mock.timers.tick(60000); await flush(); assert.equal(f.calls(), 3);
    f.monitor.visible('visible', false); t.mock.timers.tick(1200000); await flush(); assert.equal(f.calls(), 3);
    f.monitor.dispose(); f.event({ type: 'usage', usage: snapshot(scope, 99) }); assert.equal(f.emitted.length, 1);
  } finally { f.monitor.dispose(); t.mock.timers.reset(); }
});
