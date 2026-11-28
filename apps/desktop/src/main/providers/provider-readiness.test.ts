import { it } from 'node:test';
import assert from 'node:assert/strict';
import { AcpProvider, KIMI_SPEC, GROK_SPEC } from './acp.js';
import { ProviderFault } from './core.js';

for (const spec of [KIMI_SPEC, GROK_SPEC]) {
  it(`${spec.id}: startup inspection preserves missing managed runtime and setup consent`, async () => {
    let calls = 0;
    const provider = new AcpProvider(async () => {
      calls++;
      provider.setSetup({ providerId: spec.id, phase: 'consent', downloadBytes: 123 });
      throw new ProviderFault('setup-required', 'Setup required: download the verified official runtime.');
    }, 'synthetic-readiness', spec);
    try {
      const state = await provider.inspect();
      assert.equal(state.state, 'not-installed');
      assert.equal(state.runtimeHealth, 'stopped');
      assert.equal(state.setup?.phase, 'consent');
      assert.match(state.detail ?? '', /^Setup required:/);
      assert.doesNotMatch(state.detail ?? '', /bundled|could not start/i);
      assert.equal(calls, 1);
    } finally { await provider.dispose(); }
  });
}
it('an actual launch fault remains an error with bounded generic detail', async () => {
  const provider = new AcpProvider(async () => { throw Error('private diagnostic must not escape'); }, 'synthetic-failure', GROK_SPEC);
  try {
    const state = await provider.inspect();
    assert.equal(state.state, 'error');
    assert.equal(state.runtimeHealth, 'failed');
    assert.doesNotMatch(state.detail ?? '', /private diagnostic/);
    assert.match(state.detail ?? '', /could not start/);
  } finally { await provider.dispose(); }
});
