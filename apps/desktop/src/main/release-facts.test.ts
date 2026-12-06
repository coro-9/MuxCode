import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inspectReleaseFacts } from './release-facts.js';

// Synthetic package shapes only; no file IO, no app startup.
const pkg = (config: unknown) => ({ name: 'muse-code-desktop', config });
const facts = (v: unknown) => inspectReleaseFacts(v).supportContact;

describe('REL-002/REL-003 release facts composition', () => {
  it('reports unconfigured when package has no config or no supportContact', () => {
    for (const v of [undefined, null, {}, pkg(undefined), pkg({}), pkg({ muxcodeForge: {} }), 'x', 42])
      assert.equal(facts(v).state, 'unconfigured', JSON.stringify(v));
  });

  it('passes a valid configured contact through validated', () => {
    assert.deepEqual(facts(pkg({ supportContact: 'mailto:security@example.test' })),
      { state: 'configured', kind: 'mailto', display: 'mailto:security@example.test' });
    assert.equal(facts(pkg({ supportContact: 'https://support.example.test/x' })).state, 'configured');
  });

  it('fails closed on invalid configured values instead of surfacing them', () => {
    for (const v of ['mailto:a%0d%0ab@c.test', 'http://x.test', 42, { url: 'https://x.test' }])
      assert.equal(facts(pkg({ supportContact: v })).state, 'invalid', JSON.stringify(v));
  });

  it('leaves Windows enrollment and update status to the live observer', () => {
    const u = inspectReleaseFacts(pkg({ supportContact: 'mailto:a@b.test' })).updateAvailability;
    assert.equal(u.state, 'unknown');
    assert.equal(u.reason, 'live-update-status-required');
    assert.equal(Object.isFrozen(u), true);
  });
});
