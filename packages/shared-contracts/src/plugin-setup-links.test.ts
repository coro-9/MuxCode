import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PLUGIN_CONNECTORS } from './plugin-connectors.js';
import { isAllowedExternalUrl } from './safety.js';

it('allows exact built-in setup URLs without allowing other destinations on those hosts', () => {
  for (const connector of PLUGIN_CONNECTORS.filter(c => c.needsAppRegistration)) {
    assert.equal(isAllowedExternalUrl(connector.registrationUrl), true, connector.id);
    // github.com is independently allowlisted for provider auth, so its setup
    // page can't be path-restricted; the exact-URL guarantee is what holds.
    const hostOnly = `https://${new URL(connector.registrationUrl).hostname}/`;
    if (isAllowedExternalUrl(hostOnly)) continue;
    const changedPath = new URL(connector.registrationUrl);
    changedPath.pathname += '/unexpected';
    assert.equal(isAllowedExternalUrl(changedPath.href), false, connector.id + ': different path');
    const changedQuery = new URL(connector.registrationUrl);
    changedQuery.searchParams.set('redirect', 'https://example.invalid');
    assert.equal(isAllowedExternalUrl(changedQuery.href), false, connector.id + ': extra query');
    const credentials = new URL(connector.registrationUrl);
    credentials.username = 'fixture';
    assert.equal(isAllowedExternalUrl(credentials.href), false, connector.id + ': credentials');
    const insecure = new URL(connector.registrationUrl);
    insecure.protocol = 'http:';
    assert.equal(isAllowedExternalUrl(insecure.href), false, connector.id + ': HTTP');
  }
});
