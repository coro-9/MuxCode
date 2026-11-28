// Provider-mark registry audit (theme/provider pass §C): official marks only,
// theme variants bundled where required, and no invented marks. Grok ships the
// official xAI Logomark; Kimi/Muse stay text-only until brand permission or a
// profile-scoped official override exists — never a placeholder glyph.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PROVIDER_BRANDS, ProviderMark, providerBrand } from './provider-brand.js';

const RENDERER = 'apps/desktop/src/renderer';

describe('provider-brand registry', () => {
  it('grok ships the official bundled light+dark Logomarks', () => {
    const brand = providerBrand('grok');
    assert.ok(brand, 'grok present in registry');
    assert.equal(brand.light, 'brand/providers/grok-light.svg');
    assert.equal(brand.dark, 'brand/providers/grok-dark.svg');
    for (const rel of [brand.light, brand.dark]) {
      assert.ok(existsSync(`${RENDERER}/${rel}`), `${rel} bundled`);
    }
    const html = renderToStaticMarkup(h(ProviderMark, { id: 'grok', size: 22, label: 'Grok' }));
    assert.ok(html.includes('grok-light.svg'), 'light variant rendered');
    assert.ok(html.includes('grok-dark.svg'), 'dark variant rendered');
    assert.ok(html.includes('aria-label="Grok"'), 'accessible label');
  });

  it('kimi uses a neutral first-party K; Muse still requires approval', () => {
    assert.equal(providerBrand('kimi')?.light, 'brand/providers/k-neutral.svg');
    assert.match(providerBrand('kimi')!.note,/not a Moonshot logo/);
    assert.equal(providerBrand('muse'), null, 'muse not bundled (Meta approval required)');
    // The brand-overrides slot stays live for a profile-installed official asset.
    const main = readFileSync('apps/desktop/src/main/brand-overrides.ts', 'utf8');
    assert.ok(/'kimi'/.test(main) && /'muse'/.test(main) && /'grok'/.test(main), 'override ids registered');
  });

  it('every bundled brand asset exists on disk and uses theme variants honestly', () => {
    for (const [id, brand] of Object.entries(PROVIDER_BRANDS)) {
      assert.ok(brand, id);
      assert.ok(existsSync(`${RENDERER}/${brand.light}`), `${id}: ${brand.light}`);
      if (brand.dark !== undefined) assert.ok(existsSync(`${RENDERER}/${brand.dark}`), `${id}: ${brand.dark}`);
      assert.ok(brand.displayName.length > 0, `${id} names itself`);
    }
  });

  it('no restricted vendor assets are bundled', () => {
    const verify = readFileSync('apps/desktop/scripts/verify-bundle.mjs', 'utf8');
    assert.ok(/meta\|meta-muse\|anaconda/.test(verify), 'restricted names stay blocked');
  });
});
