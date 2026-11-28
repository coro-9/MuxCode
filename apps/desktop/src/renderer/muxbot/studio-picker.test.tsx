// Part B — internal-only engines must not appear in the NORMAL Studio
// worker picker. Jev stays for coordinator seats; MU-1 stays Personal-only.
// Hidden engines that ARE the bot's current engine render as a disabled
// echo so the picker never lies about stored state.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EnginePicker } from './inspector.js';
import type { MuxBotCatalog, MuxBotEngineOption } from '../../muxbot/contracts.js';

const PROVIDER: MuxBotEngineOption = {
  engineKind: 'provider',
  providerId: 'codex',
  connectionId: 'conn-1',
  accountId: 'acct-1',
  label: 'OpenAI Codex',
  runtimeLabel: 'codex',
  accountLabel: 'user@example.com',
  connected: true,
  usageSource: 'subscription',
  unavailableReason: null,
  auth: { provenance: 'subscription' },
  models: [{ modelId: 'gpt-6', displayName: 'GPT-6', isDefault: true, connectionId: 'conn-1', accountId: 'acct-1' }],
  capabilities: {
    canChat: 'yes',
    canCancel: 'yes',
    canUseLocalFiles: 'yes',
    canRunTests: 'yes',
    canEnforcePermissions: 'yes',
    supportsOwnedSession: 'yes',
    supportsResume: 'yes',
    runtimePlatform: 'win32',
  },
} as unknown as MuxBotEngineOption;

const CATALOG: MuxBotCatalog = {
  fetchedAt: '2025-06-01T00:00:00Z',
  providers: [PROVIDER],
  local: { ...PROVIDER, engineKind: 'local', providerId: null, label: 'MU-1', connected: true },
  jev: { configured: true, usageSource: 'subscription', note: '' },
  workspaces: [],
} as unknown as MuxBotCatalog;

const MODEL_REF = { providerId: 'codex', connectionId: 'conn-1', accountId: 'acct-1', modelId: 'gpt-6' };
const noop = () => {};

describe('Part B — normal Studio worker picker hides internal engines', () => {
  it('normal seat shows subscription rows only — no Jev, no MU-1, no empty headings', () => {
    const html = renderToStaticMarkup(
      h(EnginePicker, { catalog: CATALOG, engineKind: 'provider', modelRef: MODEL_REF, coordinatorSeat: false, onChange: noop }),
    );
    assert.ok(html.includes('SUBSCRIPTION'), 'subscription group present');
    assert.ok(html.includes('OpenAI Codex · GPT-6'), 'provider model row present');
    assert.ok(!html.includes('COORDINATION'), 'no coordination heading on a worker seat');
    assert.ok(!html.includes('ADVANCED'), 'no advanced/on-device heading on a worker seat');
    assert.ok(!html.includes('Jev'), 'Jev hidden from the worker picker');
    assert.ok(!html.includes('MU-1'), 'MU-1 hidden from the worker picker');
  });

  it('coordinator seat keeps Jev; MU-1 still hidden', () => {
    const html = renderToStaticMarkup(
      h(EnginePicker, { catalog: CATALOG, engineKind: 'provider', modelRef: MODEL_REF, coordinatorSeat: true, onChange: noop }),
    );
    assert.ok(html.includes('COORDINATION SERVICE'), 'coordinator group renders on a coordinator seat');
    assert.ok(html.includes('Jev — bounded routing decisions'), 'Jev option available');
    assert.ok(!html.includes('MU-1'), 'MU-1 is never a Studio seat choice');
  });

  it('a stored local engine echoes as a disabled current value, never a choice', () => {
    const html = renderToStaticMarkup(
      h(EnginePicker, { catalog: CATALOG, engineKind: 'local', modelRef: { providerId: null, connectionId: null, accountId: null, modelId: null }, coordinatorSeat: false, onChange: noop }),
    );
    assert.ok(html.includes('MU-1 — On-device · Personal MuxBot only (current)'), 'truthful echo of the stored engine');
    assert.ok(/MU-1[^<]*\(current\)[^<]*<\/option>/.test(html), 'echo row exists');
    assert.ok(/<option[^>]*disabled[^>]*>MU-1/.test(html), 'echo row is disabled — not pickable');
    assert.ok(!html.includes('COORDINATION'), 'no coordination heading');
  });

  it('a stored coordinator engine on a non-coordinator seat echoes disabled', () => {
    const html = renderToStaticMarkup(
      h(EnginePicker, { catalog: CATALOG, engineKind: 'coordinator', modelRef: { providerId: null, connectionId: null, accountId: null, modelId: null }, coordinatorSeat: false, onChange: noop }),
    );
    assert.ok(html.includes('Jev — coordinator seats only (current)'), 'truthful echo');
    assert.ok(/<option[^>]*disabled[^>]*>Jev/.test(html), 'echo row is disabled');
    assert.ok(!html.includes('COORDINATION SERVICE'), 'no group heading');
  });

  it('new-bot form cannot silently create an internal-engine seat', () => {
    const src = require('node:fs').readFileSync('apps/desktop/src/renderer/muxbot/inspector.tsx', 'utf8');
    assert.ok(
      src.includes("engine.engineKind !== 'provider' && !(coordinatorSeat && engine.engineKind === 'coordinator')"),
      'Assign is blocked while a new seat sits on a hidden engine',
    );
  });
});
