// Connect-flow contract: every cloud connector declares exactly one
// official connect spec (device grant or PKCE loopback), endpoints are
// https-only provider hosts, scopes stay connector-specific, and product
// client ids come only from env/config — nothing is embedded.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PLUGIN_BROWSER_FLOWS, PLUGIN_DEVICE_FLOWS, PLUGIN_CONNECT_PROVIDER } from './local-tool-setup.js';
import { PLUGIN_CONNECTORS, pluginConnector } from './plugin-connectors.js';

const HTTPS = /^https:\/\/[^/?\s]+/;

describe('plugin connect flows', () => {
  it('every cloud connector has exactly one declared flow', () => {
    for (const c of PLUGIN_CONNECTORS) {
      if (c.kind !== 'cloud') {
        assert.equal(PLUGIN_DEVICE_FLOWS[c.id], undefined, c.id);
        assert.equal(PLUGIN_BROWSER_FLOWS[c.id], undefined, c.id);
        continue;
      }
      const device = PLUGIN_DEVICE_FLOWS[c.id] !== undefined;
      const browser = PLUGIN_BROWSER_FLOWS[c.id] !== undefined;
      assert.equal(device !== browser, true, `${c.id} must declare exactly one flow`);
    }
  });

  it('device specs: https endpoints, declared verification hosts, env client ids', () => {
    for (const [id, spec] of Object.entries(PLUGIN_DEVICE_FLOWS)) {
      assert.ok(HTTPS.test(spec.deviceCodeUrl), `${id} deviceCodeUrl`);
      assert.ok(HTTPS.test(spec.tokenUrl), `${id} tokenUrl`);
      assert.ok(spec.verificationHosts.length >= 1, `${id} verificationHosts`);
      assert.ok(spec.clientIdEnvs.length >= 1, `${id} clientIdEnvs`);
      for (const e of spec.clientIdEnvs) assert.match(e, /^MUXCODE_[A-Z0-9_]+$/);
    }
  });

  it('browser specs: PKCE loopback only, fixed or ephemeral redirect, env client ids', () => {
    for (const [id, spec] of Object.entries(PLUGIN_BROWSER_FLOWS)) {
      assert.ok(HTTPS.test(spec.authorizeUrl), `${id} authorizeUrl`);
      assert.ok(HTTPS.test(spec.tokenUrl), `${id} tokenUrl`);
      assert.ok(spec.authorizeHosts.length >= 1, `${id} authorizeHosts`);
      assert.ok(spec.clientIdEnvs.length >= 1, `${id} clientIdEnvs`);
      assert.ok(
        spec.redirectHost === '127.0.0.1' || spec.redirectHost === 'localhost',
        `${id} redirectHost is loopback`,
      );
      assert.ok(spec.callbackPath.startsWith('/'), `${id} callbackPath`);
      const auth = new URL(spec.authorizeUrl);
      assert.ok(
        spec.authorizeHosts.includes(auth.hostname.toLowerCase()),
        `${id} authorizeUrl host declared`,
      );
    }
  });

  it('scope isolation: Gmail is readonly mail; Drive is its own scope', () => {
    assert.equal(
      PLUGIN_BROWSER_FLOWS.gmail?.scope,
      'https://www.googleapis.com/auth/gmail.readonly',
    );
    assert.equal(
      PLUGIN_BROWSER_FLOWS.drive?.scope,
      'https://www.googleapis.com/auth/drive.readonly',
    );
    // A Gmail grant never contains Drive scope and vice versa.
    assert.ok(!PLUGIN_BROWSER_FLOWS.gmail?.scope.includes('drive'));
    assert.ok(!PLUGIN_BROWSER_FLOWS.drive?.scope.includes('gmail'));
  });

  it('Microsoft connectors share one registration but keep separate scopes', () => {
    for (const id of ['outlook', 'onedrive', 'excel'] as const) {
      assert.equal(
        PLUGIN_DEVICE_FLOWS[id]?.clientIdEnvs[0],
        'MUXCODE_MICROSOFT_CLIENT_ID',
        `${id} shares the Microsoft registration`,
      );
    }
    assert.ok(PLUGIN_DEVICE_FLOWS.outlook?.scope.includes('Mail.Read'));
    assert.ok(PLUGIN_DEVICE_FLOWS.onedrive?.scope.includes('Files.Read'));
    assert.ok(!PLUGIN_DEVICE_FLOWS.onedrive?.scope.includes('Mail.'));
    assert.ok(!PLUGIN_DEVICE_FLOWS.outlook?.scope.includes('Files.'));
    assert.ok(PLUGIN_DEVICE_FLOWS.excel?.scope.includes('Files.ReadWrite'));
  });

  it('flow specs embed no secrets', () => {
    const json = JSON.stringify({ PLUGIN_BROWSER_FLOWS, PLUGIN_DEVICE_FLOWS });
    assert.ok(!/"(client_secret|access_token|refresh_token|private_key)":/.test(json));
    assert.ok(!/[A-Za-z0-9_-]{24,}\.apps\.googleusercontent\.com/.test(json));
  });

  it('provider labels exist for every OAuth connector', () => {
    for (const c of PLUGIN_CONNECTORS) {
      if (c.kind !== 'cloud') continue;
      assert.ok(
        PLUGIN_CONNECT_PROVIDER[c.id] !== undefined,
        `${c.id} needs a Connect-with label`,
      );
    }
  });

  it('excel declares its hybrid local desktop side', () => {
    const excel = pluginConnector('excel');
    assert.equal(excel.kind, 'cloud');
    assert.ok(excel.local !== undefined);
    assert.equal(excel.local?.detectMode, 'path_exists');
    assert.ok(
      (excel.localTools ?? []).some((t) => t.name === 'open_workbook' && t.readOnly),
    );
  });
});
