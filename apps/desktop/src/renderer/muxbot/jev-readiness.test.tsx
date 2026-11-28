// F-02: actual inspector render output must distinguish unknown Jev readiness
// from configured and unavailable states. These are SSR UI checks, not native
// renderer interaction or a substitute for the MAIN mutation gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EnginePicker, Inspector } from './inspector.js';
import type { MuxBotCatalog, MuxBotDetail, MuxBotEngineKind } from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';

const ref = { providerId: null, connectionId: null, accountId: null, modelId: null };
const catalog = (configured: boolean): MuxBotCatalog => ({
  fetchedAt: '2026-10-31T00:00:00Z', providers: [], local: null,
  jev: { configured, usageSource: configured ? 'jev-service' : 'unavailable', note: '' },
  workspaces: [],
} as unknown as MuxBotCatalog);

const states = [
  { name: 'unknown', value: null, disabled: true, text: 'availability not yet known' },
  { name: 'unconfigured', value: catalog(false), disabled: true, text: 'service not configured' },
  { name: 'configured', value: catalog(true), disabled: false, text: 'Jev — bounded routing decisions' },
];

for (const state of states) test(`F02 Jev option is truthful and ${state.disabled ? 'disabled' : 'enabled'} when ${state.name}`, () => {
  const html = renderToStaticMarkup(<EnginePicker catalog={state.value} engineKind="coordinator"
    modelRef={ref} coordinatorSeat onChange={() => { throw Error('Unexpected render mutation'); }} />);
  const option = html.match(/<option\b[^>]*value="coordinator"[^>]*>[^<]*<\/option>/)?.[0];
  assert.ok(option, 'coordinator option is rendered');
  assert.equal(/\bdisabled=/.test(option), state.disabled);
  assert.ok(option.includes(state.text));
  if (state.name === 'unknown') assert.ok(!option.includes('service not configured'));
  if (state.name === 'configured') assert.ok(!option.includes('not yet known'));
});

let fixtureId = 0;
function renderSavedBot(engineKind: MuxBotEngineKind, readiness: MuxBotCatalog | null): string {
  const projectId = `synthetic-jev-form-${++fixtureId}`;
  const detail = {
    project: { id: projectId, name: 'Synthetic readiness fixture' },
    offices: [{ id: 'office', projectId, type: 'management', name: 'Synthetic', revision: 1,
      slots: { coordinator: 'bot' }, enabled: true }],
    bots: [{ id: 'bot', projectId, officeId: 'office', slotKey: 'coordinator', roleId: 'coordinator',
      seatRole: 'coordinator', name: 'Synthetic bot', engineKind, ...ref, revision: 7,
      reasoning: { mode: 'providerDefault' }, specialization: null, instructions: '',
      permissionPolicy: 'ask', workspaceBinding: { kind: 'inherit' }, enabled: true }],
    jobs: [], invocations: [], events: [], artifacts: [], links: [],
  } as unknown as MuxBotDetail;
  const state = { catalog: readiness, error: null, call: () => { throw Error('Unexpected render mutation'); } } as unknown as MuxBotState;
  return renderToStaticMarkup(<Inspector state={state} detail={detail}
    selected={{ kind: 'seat', officeId: 'office', slotKey: 'coordinator' }} onSelect={() => {}} bare />);
}

function saveButton(html: string): string {
  const button = html.match(/<button\b[^>]*>Save<\/button>/)?.[0];
  assert.ok(button, 'existing bot Save button is rendered');
  return button;
}

for (const state of states) test(`F02 existing coordinator Save is ${state.disabled ? 'disabled' : 'enabled'} when ${state.name}`, () => {
  const html = renderSavedBot('coordinator', state.value);
  assert.equal(/\bdisabled=/.test(saveButton(html)), state.disabled);
});

for (const engine of ['provider', 'local'] as const) test(`F02 unknown Jev readiness does not block existing ${engine} bot Save`, () => {
  assert.equal(/\bdisabled=/.test(saveButton(renderSavedBot(engine, null))), false);
});
