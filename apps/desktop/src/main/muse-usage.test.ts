import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { Connection } from '@muse-code/sdk';
import { MuseUsageObserver, observeConnection, subscriptionUsage, supportsSubscriptionUsage } from './muse-usage.js';
const usage = (stamp = 100, used = 30) => ({ observedAtMs: stamp, tier: 'provider-tier', window: { usedPercent: used, resetsAtMs: 9999999999999, windowDurationMins: 300 }, weekly: { usedPercent: 40, resetsAtMs: 9999999999999 } });
it('usage is qualified by exact installed schema, not the version label',()=>{
  assert.equal(supportsSubscriptionUsage('sha256:ab69549a7ebb423fce94068762da0b5ff3cdec1f8fc263dcc17248eda117f852'),true);
  assert.equal(supportsSubscriptionUsage('sha256:03312c213efd14277a0e0a102f70adeae497a469ca4edf7242f479953ed758b7'),false);
  assert.equal(supportsSubscriptionUsage(undefined),false);
});
class SingleSlot {
  #marker = 9;
  handler: (n: any) => void = () => {};
  responder: () => Promise<any> = async () => ({});
  calls = 0;
  get marker(): number { return this.#marker; }
  onNotification(fn: typeof this.handler): void { this.handler = fn; }
  async request(method: string): Promise<any> { assert.equal(this.#marker, 9); assert.equal(method, 'usage/read'); this.calls++; return this.responder(); }
  wire(): Connection { return this as unknown as Connection; }
}
it('one SDK registration keeps session routing and private receivers; observer failure is isolated', async () => {
  const c = new SingleSlot(), routed: string[] = [], seen: string[] = [];
  const wrapped = observeConnection(c.wire(), n => { seen.push(n.method); throw Error('observer failure'); });
  wrapped.onNotification(n => routed.push(n.method));
  c.handler({ method: 'session/updated', params: {} }); c.handler({ method: 'usage/changed', params: usage() });
  assert.deepEqual(routed, ['session/updated', 'usage/changed']); assert.deepEqual(seen, routed);
  assert.equal((wrapped as any).marker, 9); await wrapped.request('usage/read', {}); assert.equal(c.calls, 1);
});
it('cached reads never infer and notification wins an older read; no stamp-only emission', async () => {
  const c = new SingleSlot(), emitted: any[] = [], reader = new MuseUsageObserver(u => emitted.push(u));
  reader.attach(c.wire()).onNotification(() => {});
  assert.equal(await reader.read(), undefined);
  let finish!: (v: any) => void; c.responder = () => new Promise(r => { finish = r; });
  const pending = reader.read(); const duplicate = reader.read(); assert.equal(c.calls, 2);
  c.handler({ method: 'usage/changed', params: usage(200, 140) }); finish({ usage: usage(100, 10) });
  assert.equal((await pending)?.window.usedPercent, 140); assert.equal((await duplicate)?.observedAtMs, 200);
  c.handler({ method: 'usage/changed', params: usage(300, 140) }); assert.equal(emitted.length, 1);
  c.handler({ method: 'session/updated', params: usage(400, 10) }); assert.equal(emitted.length, 1);
});
it('old host notifications and late reads cannot populate replacement or cleared scope', async () => {
  const a = new SingleSlot(), b = new SingleSlot(), emitted: any[] = [], reader = new MuseUsageObserver(u => emitted.push(u));
  reader.attach(a.wire()).onNotification(() => {});
  let finish!: (v: any) => void; a.responder = () => new Promise(r => { finish = r; });
  const pending = reader.read(); reader.detach(); reader.attach(b.wire()).onNotification(() => {});
  a.handler({ method: 'usage/changed', params: usage() }); finish({ usage: usage() });
  assert.equal(await pending, undefined); assert.equal(await reader.read(), undefined); assert.equal(emitted.length, 0);
  let clearFinish!: (v: any) => void; b.responder = () => new Promise(r => { clearFinish = r; });
  const clearing = reader.read(); reader.clear(); clearFinish({ usage: usage() }); assert.equal(await clearing, undefined);
});
it('installed schema fields are required and copied, with valid over-quota values retained', () => {
  const raw = { ...usage(100, 140), secret: 'fixture-not-retained' }, parsed = subscriptionUsage(raw)!;
  assert.equal(parsed.window.usedPercent, 140); assert.equal('secret' in parsed, false);
  raw.window.usedPercent = 90; assert.equal(parsed.window.usedPercent, 140);
  for (const value of [null, {}, { ...usage(), observedAtMs: NaN }, { ...usage(), weekly: {} }, { ...usage(), window: { ...usage().window, windowDurationMins: 0 } }]) assert.equal(subscriptionUsage(value), undefined);
});
it('explicit reads keep their provenance and never impersonate a provider notification',async()=>{
  const c=new SingleSlot(),emitted:unknown[]=[],reader=new MuseUsageObserver(u=>emitted.push(u));
  reader.attach(c.wire()).onNotification(()=>{});c.responder=async()=>({usage:usage()});
  assert.equal((await reader.read())?.observedAtMs,100);assert.equal(emitted.length,0);
});
