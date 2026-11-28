import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { addProject, addConversation, blankRegistry, updateProject, removeProject, validateRegistry } from '@muse-code-desktop/domain/projects';
import { findProjectByPath, canonicalProjectPath, isProjectlessConversation, visibleConversations } from '@muse-code-desktop/domain/registry-views';
import { defaultPreferences } from '@muse-code-desktop/domain/preferences';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';
import { ChatDisclosure, ModeSelector } from './sidebar-controls.js';
import { disclosureMore } from './disclosure.js';
import { Shell } from './shell.js';
import { en } from './locales/en.js';

const noop = (): void => undefined;
const disclosure = (total: number, visible: number): string => renderToStaticMarkup(h(ChatDisclosure, {
  total, visible, controls: 'owned-list', moreLabel: 'Show more', lessLabel: 'Show less', onChange: noop,
}));

describe('SBP project ownership and persistence', () => {
  it('SBP-01/02/48/51: registration creates one stable entity and no conversation; normalized duplicates preserve identity', () => {
    const first = addProject(blankRegistry(), ' d:/Temp Project A/./ ', 'Project A');
    const registry = updateProject(first.registry, first.project.id, { iconId: 'git', colorToken: '#EF4444' });
    const duplicate = addProject(registry, 'D:\\Temp Project A\\', 'Changed name');
    assert.equal(registry.projects.length, 1);
    assert.equal(registry.conversations.length, 0);
    assert.equal(duplicate.registry, registry);
    assert.equal(duplicate.project.id, first.project.id);
    assert.equal(duplicate.project.label, 'Project A');
    assert.equal(duplicate.project.iconId, 'git');
    assert.equal(duplicate.project.colorToken, '#EF4444');
    assert.equal(duplicate.project.windowsPath, 'D:\\Temp Project A');
    assert.equal(findProjectByPath(registry, 'd:/Temp Project A/')?.id, first.project.id);
    assert.equal(canonicalProjectPath('D:/'), 'D:\\');
    assert.notEqual(canonicalProjectPath('/Linux/A'), canonicalProjectPath('/Linux/a'));
  });

  it('SBP-11/12/13/14/52/53: round-trip persisted global and exact project owners have disjoint homes', () => {
    const a = addProject(blankRegistry(), 'D:\\A');
    const b = addProject(a.registry, 'D:\\B');
    const ca = addConversation(b.registry, a.project.id, 'A chat');
    const cb = addConversation(ca.registry, b.project.id, 'B chat');
    const cg = addConversation(cb.registry, 'no-project', 'Global chat');
    const restored = validateRegistry(JSON.parse(JSON.stringify(cg.registry)));
    assert.deepEqual(restored.conversations.filter(isProjectlessConversation).map(c => c.id), [cg.conversation.id]);
    assert.deepEqual(visibleConversations(restored, a.project.id).map(c => c.id), [ca.conversation.id]);
    assert.deepEqual(visibleConversations(restored, b.project.id).map(c => c.id), [cb.conversation.id]);
    assert.equal(restored.projects.length, 2);
    assert.throws(() => addConversation(restored, 'missing-owner'), /PROJECT_UNKNOWN/);
  });

  it('SBP-49/50: metadata editing and removal retain unrelated ownership', () => {
    const a = addProject(blankRegistry(), 'D:\\A');
    const b = addProject(a.registry, 'D:\\B');
    const chat = addConversation(b.registry, b.project.id);
    const edited = updateProject(chat.registry, a.project.id, { label: 'Edited', iconId: 'terminal', colorToken: '#3B82F6' });
    const restored = validateRegistry(JSON.parse(JSON.stringify(edited)));
    assert.equal(restored.projects[0]?.id, a.project.id);
    assert.equal(restored.projects[0]?.label, 'Edited');
    const removed = removeProject(restored, a.project.id);
    assert.equal(removed.registry.projects.length, 1);
    assert.equal(removed.registry.conversations[0]?.projectId, b.project.id);
  });
});

describe('SBP disclosure controls', () => {
  it('SBP-20: no controls for zero through four rows', () => {
    for (let n = 0; n <= 4; n++) assert.equal(disclosure(n, 4), '');
  });
  it('SBP-21/22/23/24/26: first expansion immediately exposes both exact labels and a collapse action', () => {
    assert.equal(disclosureMore(4, 14), 7);
    const initial = disclosure(14, 4);
    assert.ok(initial.includes('Show more'));
    assert.ok(!initial.includes('Show less'));
    assert.ok(initial.includes('aria-expanded="false"'));
    const partial = disclosure(14, 7);
    assert.ok(partial.includes('Show less'));
    assert.ok(partial.includes('Show more'));
    assert.equal((partial.match(/aria-expanded="true"/g) ?? []).length, 2);
    assert.equal(partial.replace(/<[^>]*>/g, ''), 'Show moreShow less');
    assert.ok(partial.includes('disclosure-toggle disclosure-less'));
    assert.equal((partial.match(/aria-controls="owned-list"/g) ?? []).length, 2);
  });
  it('SBP-25: five-row and fully expanded lists retain only Show less', () => {
    for (const total of [5, 7, 14]) {
      assert.equal(disclosure(total, total).replace(/<[^>]*>/g, ''), 'Show less');
    }
  });
});

describe('SBP sidebar composition', () => {
  it('SBP-15/36/40/41: independent sibling project groups, each with its own plus, and one brand selector', () => {
    const a = addProject(blankRegistry(), 'D:\\A', 'Project A');
    const b = addProject(a.registry, 'D:\\B', 'Project B');
    const html = renderToStaticMarkup(h(Shell, {
      api: () => ({}) as PreloadApi, t: en, dir: 'ltr', prefs: defaultPreferences(),
      savePrefs: async () => undefined, initialSnap: b.registry, initialProjectId: a.project.id,
      runtime: null, refreshStatus: async () => undefined, auth: null, appVersion: 'dev',
      onSignOut: async () => undefined, onBounceToSignin: noop, onModeChange: noop,
    }));
    assert.equal((html.match(/class="proj-group"/g) ?? []).length, 2);
    assert.ok(html.indexOf('</section>', html.indexOf('data-project-id=')) < html.lastIndexOf('data-project-id='));
    for (const name of ['Project A', 'Project B']) assert.ok(html.includes(`aria-label="${en.newChat}: ${name}"`));
    assert.equal((html.match(/data-trigger-key="mode-switch-trigger"/g) ?? []).length, 1);
    const footer = html.slice(html.indexOf('class="rail-footer"'), html.indexOf('</nav>'));
    assert.equal((footer.match(/<button/g) ?? []).length, 1);
    assert.ok(footer.includes('profile-trigger'));
    assert.ok(!footer.includes('mode-switch-trigger'));
    assert.ok(!html.includes('add-project-trigger'));
  });
  it('SBP-36/45: brand identifies current mode and the switch action in either mode', () => {
    for (const mode of ['muxcode', 'muxbot'] as const) {
      const html = renderToStaticMarkup(h(ModeSelector, { mode, onChange: noop }));
      assert.ok(html.includes(`${mode === 'muxcode' ? 'MuxCode' : 'MuxBot'}: Switch mode`));
      assert.ok(html.includes('aria-haspopup="menu"'));
      assert.ok(html.includes('aria-expanded="false"'));
      assert.ok(html.includes('brand/muxcode.png'));
    }
  });
  it('SBP-28/29/30/31: only the middle region owns vertical scrolling', () => {
    const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
    for (const selector of ['.rail', '.rail-chats', '.rail-projects', '.proj-groups', '.conv-list']) {
      const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.trim() === selector);
      assert.ok(blocks.every(m => !/overflow-y:\s*(auto|scroll)|max-height:/.test(m[2]!)), selector);
    }
    assert.match(css, /\.rail-middle\s*\{[^}]*overflow-y: auto/);
  });
});
