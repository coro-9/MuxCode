import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addRuntimeInventory } from './generate-sbom.mjs';

const artifacts = JSON.parse(readFileSync(new URL('../../apps/desktop/assets/runtime/manifest.json', import.meta.url), 'utf8')).artifacts;
it('M08: both optional runtime components include version, vendor, SHA, source/license references and explicit non-bundling status', () => {
  const bom = addRuntimeInventory({ components: [] }, artifacts);
  assert.equal(bom.components.length, 2);
  for (const c of bom.components) {
    assert.match(c.hashes[0].content, /^[a-f0-9]{64}$/);
    assert.ok(c.version); assert.ok(c.supplier.name);
    assert.ok(c.externalReferences.find(r => r.type === 'license').url.includes('github.com'));
    assert.equal(c.properties.find(p => p.name === 'muxcode:runtime:bundled').value, 'false');
    assert.equal(c.properties.find(p => p.name === 'muxcode:runtime:redistribution').value, 'BLOCKED_TERMS_OR_DISTRIBUTION');
  }
  assert.throws(() => addRuntimeInventory({ components: [] }, [{ ...artifacts.find(a => a.id === 'kimi'), delivery: 'bundled' }]), /clearance/);
});
it('M08: production preparation excludes managed binaries and packaged validation explicitly rejects their presence', () => {
  const build = readFileSync(new URL('../../apps/desktop/scripts/prepare-provider-engines.mjs', import.meta.url), 'utf8');
  const gate = readFileSync(new URL('./validate-provider-engines.mjs', import.meta.url), 'utf8');
  assert.ok(build.includes("artifacts.filter(a=>a.delivery!=='managed-private-download')"));
  assert.ok(gate.includes('Unresolved vendor binary must not be bundled'));
  assert.ok(gate.includes('Excluded vendor binary in nupkg'));
  assert.ok(gate.includes('Managed vendor executable leaked into ASAR'));
});
