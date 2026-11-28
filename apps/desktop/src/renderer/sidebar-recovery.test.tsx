// DEV-OBS-02: mount the actual Shell with synthetic metadata and no Electron.
// Reuse an existing jsdom via NODE_PATH; bundle with the repository esbuild,
// then run node --test. No owner profile, provider runtime or network is used.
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
import { addProject, addConversation, blankRegistry } from '@muse-code-desktop/domain/projects';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';

const noop = () => {};
function seeded() {
  const a = addProject(blankRegistry(), 'D:\\synthetic-sidebar-A', 'Synthetic A');
  const b = addProject(a.registry, 'D:\\synthetic-sidebar-B', 'Synthetic B');
  const ca = addConversation(b.registry, a.project.id, 'Synthetic A chat');
  const cb = addConversation(ca.registry, b.project.id, 'Synthetic B chat');
  return { registry: cb.registry, a: a.project.id, b: b.project.id, ca: ca.conversation.id, cb: cb.conversation.id };
}

async function fixture(options: { empty?: boolean; denyProject?: boolean; delayedHistory?: boolean; failedHistory?: boolean; theme?: string; width?: number } = {}) {
  const { JSDOM } = createRequire(`${process.cwd()}/package.json`)('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><main></main></body></html>', { url: 'http://synthetic.invalid/', pretendToBeVisual: true });
  // JSDOM checks actual display rules and mounted state, not native geometry.
  const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
  const sheet = dom.window.document.createElement('style'); sheet.textContent = css; dom.window.document.head.append(sheet);
  dom.window.document.documentElement.dataset.theme = options.theme ?? 'dark';
  dom.window.innerWidth = options.width ?? 1280;
  dom.window.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
  dom.window.ResizeObserver = class { observe() {} disconnect() {} };
  dom.window.HTMLElement.prototype.scrollIntoView = noop;
  const keys = ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLButtonElement','Element','Node','Event','MouseEvent','KeyboardEvent','CustomEvent','MutationObserver','ResizeObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'] as const;
  const prior = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] });
  const seed = seeded();
  const snap = options.empty ? { ...seed.registry, conversations: [] } : seed.registry;
  const calls: string[] = [];
  let settleHistory!: () => void;
  const pendingHistory = new Promise<void>(resolve => { settleHistory = resolve; });
  if (options.delayedHistory || options.failedHistory) dom.window.muxBoost = {
    onEvent: () => noop, snapshot: async () => null,
    importLocalChats: () => options.failedHistory ? Promise.reject(Error('SYNTHETIC_HISTORY_DENIED')) : pendingHistory,
  };
  const bridge = {
    onEvent: () => noop, providerList: async () => [],
    listRecent: async () => { calls.push('metadata'); return snap; },
    trustedNewDraft: async (id: string | null) => { calls.push('project-selection'); if (options.denyProject) throw Error('PROJECT_NOT_AUTHORIZED'); return { projectId: id, conversationId: null }; },
    attachmentView: async () => null,
    trustedConversation: async () => { calls.push('body-denied'); throw Error('CONVERSATION_NOT_AUTHORIZED'); },
  } as unknown as PreloadApi;
  const root = createRoot(document.querySelector('main')!);
  const tick = async (fn = noop) => { flushSync(fn); await new Promise(resolve => setTimeout(resolve, 0)); };
  const props = { api: () => bridge, t: en, dir: 'ltr' as const, prefs: defaultPreferences(),
    savePrefs: async () => undefined, initialSnap: options.delayedHistory ? { ...snap, conversations: [] } : snap, initialProjectId: seed.a,
    runtime: null, refreshStatus: async () => undefined, auth: null, appVersion: 'synthetic', onSignOut: async () => undefined, onBounceToSignin: noop, onModeChange: noop };
  const mount = async (key = 0) => tick(() => root.render(<Shell key={key} {...props} />));
  const click = async (selector: string) => { const button = document.querySelector<HTMLElement>(selector); assert.ok(button !== null, selector); await tick(() => button!.click()); };
  const key = async (code: string, shiftKey = false) => tick(() => window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { code, key: code.slice(3).toLowerCase(), ctrlKey: true, shiftKey, bubbles: true })));
  const visible = (selector: string) => { let node = document.querySelector<HTMLElement>(selector); if (!node) return false; while (node) { if (getComputedStyle(node).display === 'none' || node.hidden) return false; node = node.parentElement; } return true; };
  const toggle = '[data-trigger-key="sidebar-collapse-trigger"] button';
  const aList = `#project-chats-${seed.a}`;
  const close = () => { flushSync(() => root.unmount()); dom.window.close(); for (const key of keys) { const desc = prior.get(key); if (desc) Object.defineProperty(globalThis, key, desc); else Reflect.deleteProperty(globalThis, key); } };
  try { await mount(); } catch (error) { close(); throw error; }
  return { seed, calls, tick, mount, click, key, visible, toggle, aList, close, settleHistory };
}

test('header recovers a menu-hidden sidebar and its seeded project list', async () => {
  const f = await fixture(); try {
    assert.equal(f.visible(f.aList), true);
    await f.key('KeyB'); assert.equal(f.visible('.rail'), false);
    await f.click(f.toggle);
    assert.equal(f.visible(f.aList), true, 'header must reveal the hidden rail and project conversations');
    assert.equal(document.querySelector('.rail')?.getAttribute('aria-hidden'), 'false');
    assert.equal(document.querySelector(f.toggle)?.getAttribute('aria-label'), en.collapseSidebar);
    assert.ok(document.querySelector(f.aList)?.textContent?.includes('Synthetic A chat'));
    assert.ok(!document.querySelector(f.aList)?.textContent?.includes('Synthetic B chat'));
    assert.deepEqual(f.calls, [], 'visibility must not fetch bodies or change authority');
  } finally { f.close(); }
});

test('ordinary collapse/expand retains rows and View menu uses the same recovery command', async () => {
  const f = await fixture(); try {
    await f.click(f.toggle); assert.equal(f.visible(f.aList), false);
    await f.click(f.toggle); assert.equal(f.visible(f.aList), true);
    const menuToggle = async () => {
      await f.click('[data-menu="view"]');
      const item = Array.from(document.querySelectorAll<HTMLButtonElement>('.menu-item')).find(node => node.querySelector('.menu-item-label')?.textContent === en.menuToggleSidebar);
      assert.ok(item !== undefined);
      await f.tick(() => item!.click());
    };
    await menuToggle(); assert.equal(f.visible('.rail'), false);
    await menuToggle(); assert.equal(f.visible(f.aList), true);
    assert.deepEqual(f.calls, []);
  } finally { f.close(); }
});

test('header recovers focus-hidden and combined hidden/collapsed states', async () => {
  for (const combined of [false, true]) {
    const f = await fixture(); try {
      if (combined) { await f.click(f.toggle); await f.key('KeyB'); }
      await f.key('KeyF', true); assert.equal(f.visible('.rail'), false);
      await f.click(f.toggle); assert.equal(f.visible(f.aList), true, 'focus must not keep an expanded rail invisible');
      assert.equal(document.querySelector('.shell')?.classList.contains('focus'), false);
      assert.deepEqual(f.calls, []);
    } finally { f.close(); }
  }
});

test('View command reveals a collapsed/focus-hidden list; repeated header toggles preserve project expansion', async () => {
  const f = await fixture(); try {
    await f.click(f.toggle); assert.equal(f.visible(f.aList), false);
    await f.key('KeyB'); assert.equal(f.visible(f.aList), true, 'View toggle must open a collapsed list');
    await f.key('KeyF', true); await f.key('KeyB'); assert.equal(f.visible(f.aList), true);
    for (let i = 0; i < 2; i++) { await f.click(f.toggle); assert.equal(f.visible(f.aList), false); await f.click(f.toggle); assert.equal(f.visible(f.aList), true); }
  } finally { f.close(); }
});

test('project navigation preserves scope, disclosure and recovery; remount uses existing expanded defaults', async () => {
  const f = await fixture(); try {
    await f.click(`[data-row-id="project-${f.seed.b}"]`);
    const bList = `#project-chats-${f.seed.b}`;
    assert.equal(f.visible(bList), true);
    assert.ok(document.querySelector(bList)?.textContent?.includes('Synthetic B chat'));
    assert.ok(!document.querySelector(bList)?.textContent?.includes('Synthetic A chat'));
    await f.key('KeyB'); await f.click(f.toggle); assert.equal(f.visible(bList), true);
    await f.click(`[data-row-id="project-${f.seed.a}"]`); assert.equal(f.visible(f.aList), true);
    await f.click(f.toggle); await f.mount(1); assert.equal(f.visible(f.aList), true, 'hide/collapse state is session memory, not saved profile data');
    assert.ok(!f.calls.includes('body-denied'));
  } finally { f.close(); }
});

test('empty and denied project/content states never require expanded history access', async () => {
  const f = await fixture({ empty: true, denyProject: true }); try {
    await f.key('KeyB'); await f.click(f.toggle);
    assert.equal(f.visible(f.aList), true); assert.equal(document.querySelector(f.aList)?.children.length, 0);
    await f.click(`[data-row-id="project-${f.seed.b}"]`);
    assert.ok(document.body.textContent?.includes('PROJECT_NOT_AUTHORIZED'));
    assert.equal(document.querySelectorAll('.conv-row').length, 0);
    assert.ok(!f.calls.includes('body-denied'));
  } finally { f.close(); }
  const denied = await fixture(); try {
    await denied.click(`[data-row-id="conv-${denied.seed.ca}"]`);
    assert.ok(document.body.textContent?.includes('CONVERSATION_NOT_AUTHORIZED'));
    assert.equal(denied.visible(denied.aList), true);
    assert.deepEqual(denied.calls, ['body-denied']);
  } finally { denied.close(); }
});

test('delayed synthetic history shows rows after metadata hydration; failed import retains seeded rows', async () => {
  const delayed = await fixture({ delayedHistory: true }); try {
    assert.equal(document.querySelector(delayed.aList)?.children.length, 0);
    await delayed.tick(delayed.settleHistory);
    assert.ok(document.querySelector(delayed.aList)?.textContent?.includes('Synthetic A chat'));
    assert.deepEqual(delayed.calls, ['metadata']);
  } finally { delayed.close(); }
  const failed = await fixture({ failedHistory: true }); try {
    assert.ok(document.body.textContent?.includes('Some local history could not be loaded'));
    assert.equal(failed.visible(failed.aList), true);
    assert.ok(document.querySelector(failed.aList)?.textContent?.includes('Synthetic A chat'));
  } finally { failed.close(); }
});

test('recovery remains effective across synthetic theme and viewport settings', async () => {
  for (const [theme, width] of [['dark', 1280], ['light', 640], ['hc-dark', 1920]] as const) {
    const f = await fixture({ theme, width }); try {
      await f.key('KeyB'); await f.click(f.toggle); assert.equal(f.visible(f.aList), true, theme);
    } finally { f.close(); }
  }
});
