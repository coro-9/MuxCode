import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JevSettings, jevStatusText } from './jev-settings.js';
import type { JevSettingsApi, JevStatus } from '../../jev/contracts.js';

const status = (patch: Partial<JevStatus> = {}): JevStatus => ({
  revision: 'fixture-revision-a', configured: true, vault: 'protected',
  validation: 'locally-valid', connection: 'not-tested', ...patch,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function elements(tree: unknown): React.ReactElement[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!React.isValidElement(tree)) return [];
  return [tree, ...elements((tree.props as any).children)];
}

function text(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join('');
  return React.isValidElement(tree) ? text((tree.props as any).children) : '';
}

// Existing React 18 hook-harness convention: exercises the real component's
// callbacks/effects without Electron, jsdom, a customer profile, or network.
function mount(api: JevSettingsApi) {
  const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const states: any[] = [], refs: any[] = [], effects: any[] = [];
  let cursor = 0, tree!: React.ReactElement;
  const input = { value: '' };
  const dispatcher = {
    useState(initial: unknown) {
      const at = cursor++;
      if (!(at in states)) states[at] = initial;
      return [states[at], (value: unknown) => { states[at] = value; }];
    },
    useRef(initial: unknown) {
      const at = cursor++;
      return refs[at] ??= { current: initial };
    },
    useEffect(create: () => (() => void) | void, deps: unknown[]) {
      const at = cursor++;
      if (!effects[at] || deps.some((value, i) => value !== effects[at].deps[i])) effects[at] = { create, deps, pending: true };
    },
  };
  const render = () => {
    cursor = 0;
    const prior = internals.ReactCurrentDispatcher.current;
    internals.ReactCurrentDispatcher.current = dispatcher;
    try { tree = JevSettings({ bridge: api }); } finally { internals.ReactCurrentDispatcher.current = prior; }
    const field = elements(tree).find(node => node.type === 'input') as any;
    field.ref.current = input;
    for (const effect of effects) if (effect?.pending) { effect.pending = false; effect.cleanup = effect.create(); }
    return tree;
  };
  const tick = async () => { await new Promise<void>(resolve => setImmediate(resolve)); render(); };
  const button = (label: string) => {
    const node = elements(tree).find(item => (item.props as any).onClick && text((item.props as any).children) === label);
    assert.ok(node, `button exists: ${label}`);
    return node.props as any;
  };
  const click = (label: string) => { const node = button(label); assert.equal(Boolean(node.disabled), false); node.onClick(); render(); };
  const fill = (value: string) => { input.value = value; const node = elements(tree).find(item => item.type === 'input')!; (node.props as any).onChange({ target: input }); render(); };
  const save = () => { const form = elements(tree).find(item => item.type === 'form')!; (form.props as any).onSubmit({ preventDefault() {} }); render(); };
  render();
  return { tick, render, button, click, fill, save, input, states, text: () => text(tree), close: () => { for (const effect of effects) effect?.cleanup?.(); } };
}

test('Jev status distinguishes saved/local validation from remote success and bounded failures', () => {
  assert.match(jevStatusText(status()), /not tested.*local format/);
  const invalid = jevStatusText(status({ validation: 'invalid' }));
  assert.match(invalid, /invalid local format.*[Rr]eplace or delete/);
  assert.doesNotMatch(invalid, /not tested/);
  assert.match(jevStatusText(status({ configured: false, validation: 'missing' })), /No Jev key.*fallbacks/);
  assert.match(jevStatusText(status({ vault: 'unavailable' })), /cannot be saved or used/);
  for (const [connection, expected] of [
    ['verified', /test succeeded.*does not verify every/], ['invalid-key', /rejected/],
    ['payment-required', /payment required/], ['timeout', /timed out/],
    ['transport-error', /could not be reached/], ['cancelled', /cancelled/],
    ['invalid-response', /could not be verified/], ['http-error', /unsuccessful/],
  ] as const) assert.match(jevStatusText(status({ connection })), expected);
  assert.match(jevStatusText(status({ code: 'invalid-key-format' })), /local input validation.*No connection test/);
});

test('invalid stored key disables Test while replacement and deletion remain reachable', async () => {
  let current = status({ validation: 'invalid' });
  let tests = 0, saves = 0, removals = 0;
  const api: JevSettingsApi = {
    status: async () => current,
    save: async () => { saves++; return current = status({ revision: 'fixture-revision-b' }); },
    remove: async () => { removals++; return current = status({ configured: false, validation: 'missing' }); },
    test: async () => { tests++; return current; },
    cancel: async () => current,
  };
  const view = mount(api);
  try {
    await view.tick();
    assert.equal(view.button('Test connection').disabled, true);
    assert.equal(view.button('Delete / revoke key').disabled, false);
    assert.match(view.text(), /invalid local format.*[Rr]eplace or delete/);
    view.fill('synthetic-valid-replacement'); view.save(); await view.tick();
    assert.equal(saves, 1); assert.equal(tests, 0); assert.equal(view.input.value, '');
    assert.match(view.text(), /Connection not tested/);
    assert.doesNotMatch(view.text(), /invalid local format/);
    assert.equal(view.button('Test connection').disabled, false);
    view.click('Delete / revoke key'); await view.tick();
    assert.equal(removals, 1); assert.equal(tests, 0);
    assert.match(view.text(), /No Jev key saved/);
    assert.equal(view.button('Test connection').disabled, true);
  } finally { view.close(); }
});

test('loading, missing and unavailable vault states cannot offer a connection test', async () => {
  const pending = deferred<JevStatus>();
  let current = status({ configured: false, validation: 'missing' });
  let calls = 0;
  const api: JevSettingsApi = {
    status: () => pending.promise,
    save: async () => { calls++; return current = status(); },
    remove: async () => current, test: async () => { calls++; return current; },
    cancel: async () => current,
  };
  const view = mount(api);
  try {
    assert.match(view.text(), /Checking Jev settings/);
    assert.equal(view.button('Test connection').disabled, true);
    pending.resolve(current); await view.tick();
    assert.match(view.text(), /No Jev key saved/);
    assert.equal(view.button('Test connection').disabled, true);
    view.fill('synthetic-first-key'); view.save(); await view.tick();
    assert.equal(calls, 1); assert.equal(view.button('Test connection').disabled, false);
  } finally { view.close(); }
  for (const code of ['vault-unavailable', 'vault-error'] as const) {
    const unavailable = mount({ ...api, status: async () => status({ vault: 'unavailable', code, connection: 'unavailable' }) });
    try {
      await unavailable.tick();
      assert.match(unavailable.text(), /Protected credential storage/);
      assert.doesNotMatch(unavailable.text(), /invalid local format|Connection not tested/);
      assert.equal(unavailable.button('Test connection').disabled, true);
    } finally { unavailable.close(); }
  }
});

test('invalid-state guidance follows refresh and reopen without phantom saved-key state', async () => {
  let current = status({ validation: 'invalid' });
  const api: JevSettingsApi = {
    status: async () => current, save: async () => current, remove: async () => current,
    test: async () => { throw new Error('Connection test must not run implicitly'); }, cancel: async () => current,
  };
  const view = mount(api);
  try {
    await view.tick(); assert.match(view.text(), /invalid local format/);
    current = status(); view.click('Refresh status'); await view.tick();
    assert.match(view.text(), /Connection not tested/);
    assert.doesNotMatch(view.text(), /invalid local format/);
    current = status({ configured: false, validation: 'missing' });
    view.click('Refresh status'); await view.tick();
    assert.match(view.text(), /No Jev key saved/);
    assert.doesNotMatch(view.text(), /Key saved · hidden|invalid local format/);
  } finally { view.close(); }
  const reopened = mount(api);
  try {
    await reopened.tick(); assert.match(reopened.text(), /No Jev key saved/);
    assert.equal(reopened.button('Test connection').disabled, true);
  } finally { reopened.close(); }
});

test('replacement during Test prevents late success from verifying the new key', async () => {
  const reply = deferred<JevStatus>();
  const api: JevSettingsApi = {
    status: async () => status(), save: async () => status({ revision: 'fixture-revision-b' }),
    remove: async () => status(), test: () => reply.promise, cancel: async () => status({ connection: 'cancelled' }),
  };
  const view = mount(api);
  try {
    await view.tick(); view.click('Test connection');
    view.fill('synthetic-new-key'); view.save(); await view.tick();
    reply.resolve(status({ connection: 'verified' })); await view.tick();
    assert.match(view.text(), /Connection not tested/);
    assert.doesNotMatch(view.text(), /test succeeded/);
    assert.equal(view.input.value, '');
    assert.equal(view.button('Test connection').disabled, false);
  } finally { view.close(); }
});

test('a late reply from an unmounted view cannot overwrite a reopened view', async () => {
  const reply = deferred<JevStatus>(); let cancelled = 0;
  const api: JevSettingsApi = {
    status: async () => status(), save: async () => status(), remove: async () => status(),
    test: () => reply.promise,
    cancel: async () => { cancelled++; return status({ connection: 'cancelled' }); },
  };
  const old = mount(api);
  await old.tick(); old.click('Test connection'); old.close();
  const reopened = mount({ ...api, status: async () => status({ revision: 'fixture-revision-b', configured: false, validation: 'missing' }) });
  try {
    await reopened.tick(); reply.resolve(status({ connection: 'verified' })); await reopened.tick();
    assert.equal(cancelled, 1);
    assert.match(reopened.text(), /No Jev key saved/);
    assert.doesNotMatch(reopened.text(), /test succeeded/);
  } finally { reopened.close(); }
});

test('Jev card advertises dedicated customer decisions and no automatic connection test', () => {
  const html = renderToStaticMarkup(<JevSettings />);
  assert.match(html, /High Performance remains a free local model/);
  assert.match(html, /External model subscriptions are connected separately/);
  assert.match(html, /Saving alone makes no service call/);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /value="[^"]+"/);
});

test('save clears input before IPC; secret is absent from React state and thrown error UI', async () => {
  const save = deferred<JevStatus>();
  let received = false, tests = 0;
  let view!: ReturnType<typeof mount>;
  const fakeKey = 'synthetic-customer-key-ui-only';
  const api: JevSettingsApi = {
    status: async () => status({ configured: false, validation: 'missing' }),
    save: request => {
      assert.equal(view.input.value, '', 'password input clears before invoking bridge');
      assert.equal(request.key, fakeKey);
      assert.match(request.requestId, /^[0-9a-f-]{36}$/);
      received = true; return save.promise;
    },
    test: async () => { tests++; return status({ connection: 'verified' }); },
    remove: async () => status({ configured: false }), cancel: async () => status({ connection: 'cancelled' }),
  };
  view = mount(api);
  try {
    await view.tick(); view.fill(fakeKey); view.save();
    assert.equal(received, true); assert.equal(tests, 0);
    assert.ok(!JSON.stringify(view.states).includes(fakeKey));
    save.reject(new Error(fakeKey)); await view.tick();
    assert.doesNotMatch(view.text(), new RegExp(fakeKey));
    assert.match(view.text(), /request could not be completed/);
  } finally { view.close(); }
});

test('delete during in-flight test fences late success in the Settings view', async () => {
  const testReply = deferred<JevStatus>(); let deleted = 0;
  const api: JevSettingsApi = {
    status: async () => status(), save: async () => status(),
    test: () => testReply.promise,
    remove: async request => { assert.equal(request.revision, 'fixture-revision-a'); deleted++; return status({ revision: 'fixture-revision-b', configured: false, validation: 'missing' }); },
    cancel: async () => status({ connection: 'cancelled' }),
  };
  const view = mount(api);
  try {
    await view.tick(); view.click('Test connection');
    view.click('Delete / revoke key'); await view.tick();
    assert.equal(deleted, 1); assert.match(view.text(), /No Jev key saved/);
    testReply.resolve(status({ connection: 'verified' })); await view.tick();
    assert.match(view.text(), /No Jev key saved/);
    assert.doesNotMatch(view.text(), /test succeeded/);
  } finally { view.close(); }
});

test('Stop targets the pending test request and discards its late success', async () => {
  const reply = deferred<JevStatus>(); let pendingId = '', stoppedId = '';
  const api: JevSettingsApi = {
    status: async () => status(), save: async () => status(), remove: async () => status(),
    test: request => { pendingId = request.requestId; return reply.promise; },
    cancel: async request => { stoppedId = request.requestId; return status({ connection: 'cancelled' }); },
  };
  const view = mount(api);
  try {
    await view.tick(); view.click('Test connection'); view.click('Stop test'); await view.tick();
    assert.equal(stoppedId, pendingId); assert.notEqual(stoppedId, '');
    reply.resolve(status({ connection: 'verified' })); await view.tick();
    assert.match(view.text(), /test cancelled/); assert.doesNotMatch(view.text(), /test succeeded/);
  } finally { view.close(); }
});

test('closing Settings clears unsaved key input and cancels its pending test', async () => {
  const reply = deferred<JevStatus>(); let pendingId = '', stoppedId = '';
  const api: JevSettingsApi = {
    status: async () => status(), save: async () => status(), remove: async () => status(),
    test: request => { pendingId = request.requestId; return reply.promise; },
    cancel: async request => { stoppedId = request.requestId; return status({ connection: 'cancelled' }); },
  };
  const view = mount(api);
  await view.tick(); view.click('Test connection'); view.fill('synthetic-unsaved-key'); view.close();
  assert.equal(view.input.value, ''); assert.equal(stoppedId, pendingId);
  reply.resolve(status({ connection: 'verified' })); await view.tick();
  assert.doesNotMatch(view.text(), /test succeeded/);
});
