// Offline Shell integration tests. All projects, authority responses and bodies
// are synthetic; deferred delivery models an IPC reply already issued by MAIN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Shell } from './shell.js';
import { en } from './locales/en.js';
import { defaultPreferences } from '@muse-code-desktop/domain/preferences';
import { addProject, addConversation, blankRegistry, PROJECTLESS_PROJECT_ID } from '@muse-code-desktop/domain/projects';
import type { PreloadApi, TrustedConversationContent, ChatMessage } from '@muse-code-desktop/shared-contracts';

const noop = () => {};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
type Reply = { gate?: ReturnType<typeof deferred>; consent?: ReturnType<typeof deferred>; error?: string; malformed?: 'null' | 'shape' | 'identity' | 'project'; empty?: boolean; body?: string };

async function fixture() {
  const { JSDOM } = createRequire(`${process.cwd()}/package.json`)('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><main></main></body></html>', { url: 'http://synthetic.invalid/', pretendToBeVisual: true });
  const style = dom.window.document.createElement('style');
  style.textContent = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
  dom.window.document.head.append(style);
  dom.window.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
  dom.window.ResizeObserver = class { observe() {} disconnect() {} };
  dom.window.HTMLElement.prototype.scrollIntoView = noop;
  const keys = ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLButtonElement','Element','Node','Event','MouseEvent','KeyboardEvent','CustomEvent','MutationObserver','ResizeObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'] as const;
  const prior = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] });

  // Control only the UI's 30-second deadline. React/JSDOM short scheduling
  // remains real, so assertions exercise mounted DOM and actual CSS rules.
  const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
  let clock = 0, sequence = 0;
  const deadlines = new Map<object, { at: number; run: () => void }>();
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === 30_000) { const token = { sequence: ++sequence }; deadlines.set(token, { at: clock + ms, run: () => fn(...args as []) }); return token; }
    return realSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((token: unknown) => { if (!deadlines.delete(token as object)) realClearTimeout(token as ReturnType<typeof setTimeout>); }) as typeof clearTimeout;

  const a = addProject(blankRegistry(), 'D:\\synthetic-hydration-A', 'Synthetic Project A');
  const b = addProject(a.registry, 'D:\\synthetic-hydration-B', 'Synthetic Project B');
  const ca = addConversation(b.registry, a.project.id, 'Synthetic Alpha');
  const ca2 = addConversation(ca.registry, a.project.id, 'Synthetic Alpha Two');
  const cb = addConversation(ca2.registry, b.project.id, 'Synthetic Beta');
  const global = addConversation(cb.registry, PROJECTLESS_PROJECT_ID, 'Synthetic Global');
  const seed = { a: a.project.id, b: b.project.id, ca: ca.conversation.id, ca2: ca2.conversation.id, cb: cb.conversation.id, global: global.conversation.id };
  const metadata = { ...global.registry, conversations: global.registry.conversations.map(c => ({ ...c, messages: [], attachments: [] })), drafts: {}, draftRevisions: {} };
  const originalMetadata = JSON.stringify(metadata);
  const plans: Reply[] = [], calls: { method: string; id?: string; navigate?: boolean }[] = [];
  let selected: { conversationId: string | null; projectId: string | null; epoch: string; expiresAt: number } | null = null;
  let epoch = 0;
  const bridge = {
    onEvent: () => noop, providerList: async () => [],
    listRecent: async () => { calls.push({ method: 'metadata' }); return metadata; },
    trustedNewDraft: async (id: string | null) => {
      calls.push({ method: 'draft', id: id ?? undefined });
      selected = { conversationId: null, projectId: id, epoch: `synthetic-${++epoch}`, expiresAt: Date.now() + 60_000 }; return selected;
    },
    trustedConversation: async (id: string, navigate = true) => {
      calls.push({ method: 'trustedConversation', id, navigate });
      const plan = plans.shift() ?? {};
      // A pending native gate is a dependency, never a renderer grant.
      if (plan.consent) await plan.consent.promise;
      if (selected?.conversationId !== id) {
        if (!navigate) return null;
        const row = metadata.conversations.find(c => c.id === id);
        if (!row) throw Error('CONVERSATION_UNKNOWN');
        selected = { conversationId: id, projectId: row.projectId === PROJECTLESS_PROJECT_ID ? null : row.projectId, epoch: `synthetic-${++epoch}`, expiresAt: Date.now() + 60_000 };
      }
      if (plan.error) { if (plan.gate) await plan.gate.promise; throw Error(plan.error); }
      const row = metadata.conversations.find(c => c.id === id)!;
      assert.equal(selected.conversationId, id, 'synthetic MAIN content assertion');
      const message: ChatMessage = { id: `synthetic-${id}`, role: 'user', state: 'completed', text: plan.body ?? `SYNTHETIC BODY ${row.title}`, at: '2026-01-01T00:00:00.000Z' };
      // Snapshot at MAIN reply time; delay delivery to the renderer. This
      // does not authorize a fresh MAIN read after another selection wins.
      const content: TrustedConversationContent = { selection: { ...selected }, conversation: { ...row, messages: plan.empty ? [] : [message] }, draft: '', draftRevision: 0 };
      if (plan.gate) await plan.gate.promise;
      if (plan.malformed === 'null') return null;
      if (plan.malformed === 'shape') return { ...content, conversation: { ...content.conversation, messages: null } };
      if (plan.malformed === 'identity') return { ...content, conversation: { ...content.conversation, id: seed.cb } };
      if (plan.malformed === 'project') return { ...content, selection: { ...content.selection, projectId: seed.b } };
      return content;
    },
    attachmentView: async () => null,
    conversationWriteEpoch: (id: string) => selected?.conversationId === id ? selected.epoch : undefined,
    resumeSession: async () => { calls.push({ method: 'resume-stub' }); return { ok: true, sessionId: 'synthetic-session' }; },
    modelCatalog: async () => ({ effectiveModelId: 'synthetic', models: [] }),
    permissionState: async () => ({ effectiveMode: 'ask' }),
    setPermission: async () => { calls.push({ method: 'permission-write' }); throw Error('SYNTHETIC_PERMISSION_WRITE_FORBIDDEN'); },
    providerApprovalGet: async () => ({ effectiveMode: 'ask' }),
    providerApprovalSet: async () => { calls.push({ method: 'permission-write' }); throw Error('SYNTHETIC_PERMISSION_WRITE_FORBIDDEN'); },
    museActivity: async () => undefined, terminalTasks: async () => [], startupMark: async () => undefined,
    suspendConversationAuthority: async () => { selected = null; }, searchConversationMetadata: async () => [],
    saveDraft: async () => { calls.push({ method: 'data-write' }); throw Error('SYNTHETIC_WRITE_FORBIDDEN'); },
    updateConversation: async () => { calls.push({ method: 'data-write' }); throw Error('SYNTHETIC_WRITE_FORBIDDEN'); },
  } as unknown as PreloadApi;
  const root = createRoot(document.querySelector('main')!);
  const tick = async (fn = noop) => { flushSync(fn); await new Promise<void>(resolve => realSetTimeout(resolve, 0)); };
  const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
  const props = { api: () => bridge, t: en, dir: 'ltr' as const, prefs: defaultPreferences(), savePrefs: async () => undefined, initialSnap: metadata, initialProjectId: seed.a,
    runtime: null, refreshStatus: async () => undefined, auth: null, appVersion: 'synthetic', onSignOut: async () => undefined, onBounceToSignin: noop, onModeChange: noop };
  const mount = async (key = 0, initialConversationId?: string, appMode: 'muxcode' | 'muxbot' = 'muxcode') => tick(() => root.render(<Shell key={key} {...props} initialConversationId={initialConversationId} appMode={appMode} />));
  const click = async (selector: string) => { const el = document.querySelector<HTMLElement>(selector); assert.ok(el, selector); await tick(() => el.click()); };
  const open = (id = seed.ca) => click(`[data-row-id="conv-${id}"]`);
  const title = () => document.querySelector('.conv-head .conv-title-center')?.textContent ?? null;
  const body = () => document.querySelector('.timeline')?.textContent ?? '';
  const visible = (selector: string) => { let node = document.querySelector<HTMLElement>(selector); if (!node) return false; while (node) { if (getComputedStyle(node).display === 'none' || node.hidden) return false; node = node.parentElement; } return true; };
  const pending = () => { assert.ok(visible('[data-state="conversation-opening"]'), 'visible pending cue before trusted content settles'); assert.equal(document.querySelector('[data-state="conversation-opening"]')?.getAttribute('aria-busy'), 'true'); };
  const advance = async (ms: number) => { clock += ms; await tick(() => { for (const [token, entry] of deadlines) if (entry.at <= clock) { deadlines.delete(token); entry.run(); } }); await settle(); };
  let unmounted = false;
  const unmount = () => { flushSync(() => root.unmount()); unmounted = true; };
  const close = () => { if (!unmounted) unmount(); globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout; dom.window.close(); for (const key of keys) { const desc = prior.get(key); if (desc) Object.defineProperty(globalThis, key, desc); else Reflect.deleteProperty(globalThis, key); } assert.equal(JSON.stringify(metadata), originalMetadata, 'synthetic metadata remains unmodified'); assert.equal(calls.filter(c => c.method === 'data-write' || c.method === 'permission-write').length, 0); };
  await mount();
  return { seed, plans, calls, tick, settle, mount, click, open, title, body, visible, pending, advance, deadlines, unmount, close, selected: () => selected, requests: () => calls.filter(c => c.method === 'trustedConversation') };
}

test('C01/C13: metadata names alone contain no bodies; selected authority fetch renders title, selection and body', async () => {
  const f = await fixture(); try {
    assert.ok(document.body.textContent?.includes('Synthetic Alpha'));
    assert.equal(f.requests().length, 0); assert.ok(!document.body.textContent?.includes('SYNTHETIC BODY'));
    await f.open(); await f.settle();
    assert.equal(f.title(), 'Synthetic Alpha'); assert.ok(f.body().includes('SYNTHETIC BODY Synthetic Alpha'));
    assert.ok(document.querySelector(`[data-row-id="conv-${f.seed.ca}"]`)?.closest('li')?.classList.contains('active'));
    assert.equal(f.selected()?.conversationId, f.seed.ca); assert.equal(f.requests().length, 1);
  } finally { f.close(); }
});

test('C02: deferred success shows visible pending before content and clears after authorized bodies render', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate }); await f.open(); f.pending(); assert.ok(!f.body().includes('SYNTHETIC BODY'));
    await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha'); assert.ok(f.body().includes('SYNTHETIC BODY'));
    assert.equal(document.querySelector('[data-state="conversation-opening"]'), null); assert.equal(f.deadlines.size, 0);
  } finally { gate.resolve(); f.close(); }
});

test('C03/E10: never-resolving content reaches bounded error, then explicit retry renders a NEW authorized response', async () => {
  const f = await fixture(); try {
    f.plans.push({ gate: deferred() }); await f.open(); f.pending(); await f.advance(29_999); f.pending();
    await f.advance(1); assert.ok(f.visible('[data-state="conversation-open-error"][role="alert"]'));
    assert.match(document.querySelector('[data-state="conversation-open-error"]')!.textContent!, /timed out/i);
    f.plans.push({ body: 'SYNTHETIC RETRY ONLY' }); await f.click('[data-action="retry-conversation-open"]'); await f.settle();
    assert.equal(f.title(), 'Synthetic Alpha'); assert.ok(f.body().includes('SYNTHETIC RETRY ONLY')); assert.equal(f.requests().length, 2); assert.equal(f.deadlines.size, 0);
  } finally { f.close(); }
});

test('C04: repeated same-row clicks while pending issue exactly one trusted request', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate }); await f.open(); await f.open(); await f.open();
    assert.equal(f.requests().length, 1, 'repeat clicks must not start invisible parallel authority operations');
    f.pending(); await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha');
  } finally { gate.resolve(); f.close(); }
});

test('C03 deadline control: an unresolved selected request produces a recoverable timeout at 30 seconds', async () => {
  const f = await fixture(); try {
    f.plans.push({ gate: deferred() }); await f.open(); await f.advance(30_000);
    assert.ok(f.visible('[data-state="conversation-open-error"]'), 'never-resolving authority wait must end visibly');
    assert.ok(f.visible('[data-action="retry-conversation-open"]'));
  } finally { f.close(); }
});

test('C05: rapid A-to-B selection ignores a successfully issued but late A delivery', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC ABANDONED A' }); await f.open(); await f.open(f.seed.ca2); await f.settle();
    assert.equal(f.title(), 'Synthetic Alpha Two'); await f.tick(gate.resolve); await f.settle();
    assert.equal(f.title(), 'Synthetic Alpha Two'); assert.ok(!f.body().includes('ABANDONED')); assert.equal(f.selected()?.conversationId, f.seed.ca2); assert.equal(f.deadlines.size, 0);
  } finally { gate.resolve(); f.close(); }
});

test('C06: late fulfillment after timeout cannot clear newer pending state or flash abandoned content', async () => {
  const f = await fixture(), old = deferred(), retry = deferred(); try {
    f.plans.push({ gate: old, body: 'SYNTHETIC ABANDONED OLD' }); await f.open(); await f.advance(30_000);
    f.plans.push({ gate: retry, body: 'SYNTHETIC NEW RETRY' }); await f.open(); f.pending();
    await f.tick(old.resolve); await f.settle(); f.pending(); assert.ok(!f.body().includes('ABANDONED'));
    await f.tick(retry.resolve); await f.settle(); assert.ok(f.body().includes('SYNTHETIC NEW RETRY')); assert.equal(f.deadlines.size, 0);
  } finally { old.resolve(); retry.resolve(); f.close(); }
});

test('C07: explicit denial stays denied, visible and retryable without permission changes', async () => {
  const f = await fixture(); try {
    f.plans.push({ error: 'CONVERSATION_NOT_AUTHORIZED' }); await f.open(); await f.settle();
    assert.match(document.body.textContent!, /CONVERSATION_NOT_AUTHORIZED/); assert.equal(f.title(), null); assert.ok(!f.body().includes('SYNTHETIC BODY'));
    assert.ok(f.visible('[data-action="retry-conversation-open"]')); assert.equal(f.deadlines.size, 0);
  } finally { f.close(); }
});

for (const malformed of ['null', 'shape', 'identity', 'project'] as const) test(`C08: ${malformed} authority response fails closed and permits retry`, async () => {
  const f = await fixture(); try {
    f.plans.push({ malformed }); await f.open(); await f.settle();
    assert.ok(f.visible('[data-state="conversation-open-error"]')); assert.equal(f.title(), null); assert.ok(!f.body().includes('SYNTHETIC BODY'));
    await f.click('[data-action="retry-conversation-open"]'); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha'); assert.equal(f.deadlines.size, 0);
  } finally { f.close(); }
});

test('C08: rejected transport promise cleans up and explicit retry succeeds', async () => {
  const f = await fixture(); try {
    f.plans.push({ error: 'SYNTHETIC_IPC_REJECTED' }); await f.open(); await f.settle();
    assert.ok(f.visible('[data-state="conversation-open-error"]')); assert.equal(f.deadlines.size, 0);
    await f.click('[data-action="retry-conversation-open"]'); await f.settle(); assert.ok(f.body().includes('SYNTHETIC BODY'));
  } finally { f.close(); }
});

test('C09: authorized empty-by-design conversation retains selected name and truthful empty state', async () => {
  const f = await fixture(); try {
    f.plans.push({ empty: true }); await f.open(); await f.settle();
    assert.equal(f.title(), 'Synthetic Alpha'); assert.match(f.body(), /Ask about your project/);
    assert.equal(document.querySelector('[data-state="conversation-open-error"]'), null); assert.equal(f.deadlines.size, 0);
  } finally { f.close(); }
});

test('C10: project change cancels renderer wait; no incidental B fetch or late A body crosses the boundary', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC PRIVATE A' }); await f.open();
    await f.click(`[data-row-id="project-${f.seed.b}"]`); assert.equal(f.requests().length, 1, 'project metadata navigation never preloads B bodies');
    await f.open(f.seed.cb); await f.settle(); await f.tick(gate.resolve); await f.settle();
    assert.equal(f.title(), 'Synthetic Beta'); assert.ok(f.body().includes('SYNTHETIC BODY Synthetic Beta')); assert.ok(!f.body().includes('PRIVATE A'));
    assert.equal(f.selected()?.projectId, f.seed.b); assert.equal(f.requests().length, 2);
  } finally { gate.resolve(); f.close(); }
});

test('C11/C14: pending status survives hidden/focus rail, keyboard navigation remains available', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate });
    const row = document.querySelector<HTMLElement>(`[data-row-id="conv-${f.seed.ca}"]`)!;
    assert.equal(row.tagName, 'BUTTON'); assert.equal(row.tabIndex, 0); row.focus();
    // JSDOM does not synthesize the browser's Enter -> click default action.
    await f.tick(() => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); row.click(); }); f.pending();
    await f.tick(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', key: 'b', ctrlKey: true, bubbles: true }))); f.pending();
    await f.tick(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f', ctrlKey: true, shiftKey: true, bubbles: true }))); f.pending();
    await f.click('[data-trigger-key="sidebar-collapse-trigger"] button'); assert.ok(f.visible('.rail')); f.pending();
    await f.click('[data-action="cancel-conversation-open"]'); await f.settle(); assert.equal(f.deadlines.size, 0);
    await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), null);
  } finally { gate.resolve(); f.close(); }
});

test('C12: unmount clears deadline and late delivery cannot poison a later mounted Shell', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC UNMOUNTED' }); await f.open();
    await f.mount(2); assert.equal(f.deadlines.size, 0); await f.tick(gate.resolve); await f.settle();
    assert.equal(f.title(), null); await f.open(f.seed.ca2); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha Two'); assert.ok(!f.body().includes('UNMOUNTED'));
  } finally { gate.resolve(); f.close(); }
});

test('C12: route change dismisses pending and late delivery cannot navigate back', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC WRONG ROUTE' }); await f.open();
    await f.click('.rail [data-nav="projects"]'); await f.settle();
    assert.equal(document.querySelector('[data-state="conversation-opening"]'), null); assert.equal(f.deadlines.size, 0);
    await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), null); assert.ok(!f.body().includes('WRONG ROUTE'));
  } finally { gate.resolve(); f.close(); }
});

test('C13: initial saved selection with metadata-only messages hydrates via the real mount path', async () => {
  const f = await fixture(); try {
    await f.mount(1, f.seed.ca); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha'); assert.ok(f.body().includes('SYNTHETIC BODY Synthetic Alpha'));
    assert.ok(f.requests().some(r => r.id === f.seed.ca && r.navigate === true));
  } finally { f.close(); }
});

test('C15: pending native authority gate is never auto-approved by timeout or cancellation', async () => {
  const f = await fixture(), consent = deferred(); try {
    f.plans.push({ consent, error: 'NATIVE_SELECTION_FAILED' }); await f.open(); f.pending();
    assert.match(document.querySelector('[data-state="conversation-opening"]')!.textContent!, /permission|native|approval/i);
    await f.advance(30_000); assert.equal(f.selected(), null); assert.equal(f.calls.filter(c => c.method === 'permission-write').length, 0);
    await f.tick(consent.resolve); await f.settle(); assert.equal(f.title(), null); assert.ok(f.visible('[data-state="conversation-open-error"]'));
  } finally { consent.resolve(); f.close(); }
});

test('C10 projectless: same-click project reset does not cancel a deferred global chat open', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate }); await f.open(f.seed.global); f.pending();
    await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), 'Synthetic Global');
    assert.ok(f.body().includes('SYNTHETIC BODY Synthetic Global')); assert.equal(f.selected()?.projectId, null);
  } finally { gate.resolve(); f.close(); }
});

test('C06 late rejection: abandoned A error cannot replace B status or content', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, error: 'SYNTHETIC_OLD_DENIAL' }); await f.open(); await f.open(f.seed.ca2); await f.settle();
    await f.tick(gate.resolve); await f.settle(); assert.equal(f.title(), 'Synthetic Alpha Two');
    assert.ok(!document.body.textContent?.includes('SYNTHETIC_OLD_DENIAL')); assert.equal(f.deadlines.size, 0);
  } finally { gate.resolve(); f.close(); }
});

test('C12 New Chat: keyboard draft navigation abandons the renderer wait without authorizing the old body', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC ABANDONED BEFORE DRAFT' }); await f.open();
    await f.tick(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: 'n', ctrlKey: true, bubbles: true }))); await f.settle();
    assert.equal(f.selected()?.conversationId, null); assert.equal(f.deadlines.size, 0);
    await f.tick(gate.resolve); await f.settle(); assert.ok(!f.body().includes('ABANDONED')); assert.notEqual(f.title(), 'Synthetic Alpha');
  } finally { gate.resolve(); f.close(); }
});

test('C12 mode switch: leaving coding mode abandons pending content without changing permission', async () => {
  const f = await fixture(), gate = deferred(); try {
    f.plans.push({ gate, body: 'SYNTHETIC ABANDONED MODE' }); await f.open();
    await f.mount(0, undefined, 'muxbot'); await f.settle(); assert.equal(f.deadlines.size, 0);
    await f.tick(gate.resolve); await f.settle(); assert.ok(!document.body.textContent?.includes('ABANDONED MODE'));
  } finally { gate.resolve(); f.close(); }
});
