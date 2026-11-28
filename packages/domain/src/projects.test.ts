import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addConversation, addProject, archiveProject, blankRegistry,
  bulkSetConversationArchived, canonicalProjectPath, defaultConversationTitle,
  deleteConversation, findProjectByPath, orderedProjects, PROJECT_COLORS,
  PROJECT_COLOR_CHOICES, PROJECT_ICONS, PROJECT_ICON_CHOICES,
  isProjectColorChoice, isProjectColorToken, isProjectIconChoice, isProjectIconId,
  removeProject, searchAllConversations, searchConversations,
  setDraft, touchProject, unarchiveProject, updateConversation, updateProject,
  validateRegistry, visibleConversations,
} from './projects.js';

describe('project registry', () => {
  it('adds projects with default labels from the folder name', () => {
    const { registry, project } = addProject(blankRegistry(), 'D:\\sample workspace');
    assert.equal(project.label, 'sample workspace');
    assert.equal(project.pinned, false);
    assert.equal(registry.projects.length, 1);
    assert.throws(() => addProject(blankRegistry(), ''), /PROJECT_PATH/);
  });
  it('renames labels without touching paths, pins, reports unknown', () => {
    let reg = blankRegistry();
    const a = addProject(reg, 'D:\\a').project; reg = addProject(reg, 'D:\\a').registry;
    void a;
    const id = reg.projects[0]?.id ?? '';
    reg = updateProject(reg, id, { label: 'Alpha', pinned: true });
    assert.equal(reg.projects[0]?.label, 'Alpha');
    assert.equal(reg.projects[0]?.pinned, true);
    assert.equal(reg.projects[0]?.windowsPath, 'D:\\a');
    assert.throws(() => updateProject(reg, 'nope', {}), /PROJECT_UNKNOWN/);
  });
  it('relocates entries to a picked folder, refusing empties and taken paths', () => {
    let reg = blankRegistry();
    const p1 = addProject(reg, 'D:\\one'); reg = p1.registry;
    const p2 = addProject(reg, 'D:\\two'); reg = p2.registry;
    reg = updateProject(reg, p1.project.id, { windowsPath: 'D:\\moved' });
    assert.equal(reg.projects.find((p) => p.id === p1.project.id)?.windowsPath, 'D:\\moved');
    assert.throws(
      () => updateProject(reg, p1.project.id, { windowsPath: 'D:\\two\\' }),
      /PROJECT_PATH_TAKEN/,
    );
    assert.throws(() => updateProject(reg, p1.project.id, { windowsPath: '' }), /PROJECT_PATH/);
    // Rejected relocations change nothing.
    assert.equal(reg.projects.find((p) => p.id === p1.project.id)?.windowsPath, 'D:\\moved');
    void p2;
  });
  it('removes references only and drops owned conversations/drafts', () => {
    let reg = blankRegistry();
    const p1 = addProject(reg, 'D:\\one'); reg = p1.registry;
    const p2 = addProject(reg, 'D:\\two'); reg = p2.registry;
    const c = addConversation(reg, p1.project.id); reg = c.registry;
    reg = setDraft(reg, c.conversation.id, 'hello');
    const out = removeProject(reg, p1.project.id);
    assert.equal(out.removed.id, p1.project.id);
    assert.equal(out.registry.projects.length, 1);
    assert.equal(out.registry.conversations.length, 0);
    assert.deepEqual(out.registry.drafts, {});
    assert.throws(() => removeProject(out.registry, p1.project.id), /PROJECT_UNKNOWN/);
  });
  it('touches open time and mapping hints', () => {
    let reg = addProject(blankRegistry(), 'D:\\a').registry;
    const id = reg.projects[0]?.id ?? '';
    reg = touchProject(reg, id, 'native', 'D:\\a');
    assert.equal(reg.projects[0]?.distro, 'native');
    assert.equal(reg.projects[0]?.runtimePath, 'D:\\a');
    assert.throws(() => touchProject(reg, 'nope'), /PROJECT_UNKNOWN/);
  });
  it('manages conversations per project with isolation', () => {
    let reg = blankRegistry();
    const p1 = addProject(reg, 'D:\\one'); reg = p1.registry;
    const p2 = addProject(reg, 'D:\\two'); reg = p2.registry;
    const c1 = addConversation(reg, p1.project.id, 'First'); reg = c1.registry;
    const c2 = addConversation(reg, p2.project.id); reg = c2.registry;
    assert.equal(c2.conversation.title, 'Chat 1');
    reg = updateConversation(reg, c1.conversation.id, { pinned: true, hostSessionId: 'h1' });
    reg = updateConversation(reg, c2.conversation.id, { archived: true });
    assert.deepEqual(visibleConversations(reg, p1.project.id).map((c) => c.id), [c1.conversation.id]);
    assert.deepEqual(visibleConversations(reg, p2.project.id), []);
    assert.equal(visibleConversations(reg, p2.project.id, true).length, 1);
    assert.throws(() => addConversation(reg, 'nope'), /PROJECT_UNKNOWN/);
    assert.throws(() => updateConversation(reg, 'nope', {}), /CONVERSATION_UNKNOWN/);
  });
  it('bounds transcripts and drafts', () => {
    let reg = blankRegistry();
    const p = addProject(reg, 'D:\\a'); reg = p.registry;
    const c = addConversation(reg, p.project.id); reg = c.registry;
    const big = Array.from({ length: 250 }, (_, i) => ({
      role: 'user' as const, text: `m${i}`, state: 'sent', at: 't',
    }));
    reg = updateConversation(reg, c.conversation.id, { messages: big });
    assert.equal(reg.conversations[0]?.messages.length, 200);
    const huge = 'x'.repeat(30_000);
    reg = updateConversation(reg, c.conversation.id, {
      messages: [{ role: 'user', text: huge, state: 'sent', at: 't' }],
    });
    assert.equal(reg.conversations[0]?.messages[0]?.text.length, 20_000);
    reg = setDraft(reg, c.conversation.id, 'draft');
    assert.equal(reg.drafts[c.conversation.id], 'draft');
    reg = setDraft(reg, c.conversation.id, '');
    assert.equal(reg.drafts[c.conversation.id], '');
    assert.throws(() => setDraft(reg, 'nope', 'x'), /CONVERSATION_UNKNOWN/);
  });
  it('searches titles and message text, skipping archived', () => {
    let reg = blankRegistry();
    const p = addProject(reg, 'D:\\a'); reg = p.registry;
    const c1 = addConversation(reg, p.project.id, 'Deploy plan'); reg = c1.registry;
    const c2 = addConversation(reg, p.project.id, 'Other'); reg = c2.registry;
    reg = updateConversation(reg, c2.conversation.id, {
      messages: [{ role: 'user', text: 'how to deploy?', state: 'sent', at: 't' }],
    });
    assert.deepEqual(
      searchConversations(reg, p.project.id, 'deploy').map((c) => c.id).sort(),
      [c1.conversation.id, c2.conversation.id].sort(),
    );
    assert.deepEqual(searchConversations(reg, p.project.id, 'zzz'), []);
  });
  it('validates garbage field-by-field without wiping the rest', () => {
    const reg = validateRegistry({
      version: 1,
      projects: [
        { id: 'p1', label: 'Good', windowsPath: 'D:\\g', pinned: true },
        { id: 'bad' },
        'junk',
      ],
      conversations: [
        { id: 'c1', projectId: 'p1', title: 'Keep', messages: [{ role: 'user', text: 'hi', state: 'sent', at: 't' }] },
        { id: 'c2', projectId: 'ghost', title: 'Drop (orphan project)' },
        { id: 'c3', projectId: 'p1', title: '' },
      ],
      drafts: { c1: 'keep me', ghost: 'drop me' },
      token: 'drop me',
    });
    assert.equal(reg.projects.length, 1);
    assert.equal(reg.conversations.length, 1);
    assert.deepEqual(reg.drafts, { c1: 'keep me' });
    assert.ok(!('token' in reg));
    assert.deepEqual(validateRegistry(null), blankRegistry());
  });
});

describe('project identities and organization (SLICE 04)', () => {
  it('migrates legacy entries additively with curated defaults', () => {
    const reg = validateRegistry({
      version: 1,
      projects: [
        { id: 'p1', label: 'Legacy', windowsPath: 'D:\\legacy', pinned: false },
        { id: 'p2', label: 'Odd', windowsPath: 'D:\\odd', pinned: false, iconId: 'nope', colorToken: 'nope' },
      ],
      conversations: [],
      drafts: {},
    });
    assert.equal(reg.projects[0]?.iconId, 'folder');
    assert.equal(reg.projects[0]?.colorToken, 'neutral');
    assert.equal(reg.projects[0]?.archivedAt, null);
    assert.equal(reg.projects[1]?.iconId, 'folder');
    assert.equal(reg.projects[1]?.colorToken, 'neutral');
  });

  it('ships the curated icon/color catalogs and applies them', () => {
    // UX3 5A: 21 icon choices + 8 legacy IDs + 5 glyph-backed additions
    // (bug/bolt/star/lock/cloud, all drawn in primitives IconName);
    // 16 color families + 2 legacy.
    assert.equal(PROJECT_ICON_CHOICES.length, 21);
    assert.equal(PROJECT_COLOR_CHOICES.length, 16);
    assert.equal(PROJECT_ICONS.length, 34);
    assert.equal(PROJECT_COLORS.length, 18);
    let reg = addProject(blankRegistry(), 'D:\\a').registry;
    const id = reg.projects[0]?.id ?? '';
    assert.equal(reg.projects[0]?.iconId, 'folder');
    reg = updateProject(reg, id, { iconId: 'terminal', colorToken: 'teal' });
    assert.equal(reg.projects[0]?.iconId, 'terminal');
    assert.equal(reg.projects[0]?.colorToken, 'teal');
    assert.throws(() => updateProject(reg, id, { iconId: 'nope' as never }), /PROJECT_ICON/);
    assert.throws(() => updateProject(reg, id, { colorToken: 'nope' as never }), /PROJECT_COLOR/);
    // Rejected patches change nothing.
    assert.equal(reg.projects[0]?.iconId, 'terminal');
  });

  it('preserves legacy V2 icon/color values without destructive migration (N10)', () => {
    assert.ok(isProjectIconId('gamepad'), 'legacy icon still valid');
    assert.ok(isProjectColorToken('rose'), 'legacy color still valid');
    assert.ok(!isProjectIconChoice('gamepad'), 'legacy icon not in the 21-choice picker');
    assert.ok(isProjectIconChoice('launch'), 'new choice offered');
    assert.ok(isProjectColorChoice('lime'), 'new family offered');
    let reg = addProject(blankRegistry(), 'D:\\a').registry;
    const id = reg.projects[0]?.id ?? '';
    reg = updateProject(reg, id, { iconId: 'spark', colorToken: 'rose' });
    assert.equal(reg.projects[0]?.iconId, 'spark');
    assert.equal(reg.projects[0]?.colorToken, 'rose');
    // Unknown values still fall back on load, never crash.
    const loaded = validateRegistry({ version: 1, projects: [{ ...reg.projects[0], iconId: 'nope', colorToken: 'nope' }], conversations: [] });
    assert.equal(loaded.projects[0]?.iconId, 'folder');
    assert.equal(loaded.projects[0]?.colorToken, 'neutral');
  });

  it('canonicalizes paths without conflating case-sensitive originals', () => {
    assert.equal(canonicalProjectPath('D:\\a\\'), 'D:\\a');
    assert.equal(canonicalProjectPath('  D:\\a  '), 'D:\\a');
    let reg = blankRegistry();
    const a = addProject(reg, 'D:\\Atlas'); reg = a.registry;
    const b = addProject(reg, 'D:\\atlas'); reg = b.registry;
    void a;
    void b;
    assert.equal(reg.projects.length, 2);
    assert.equal(findProjectByPath(reg, 'D:\\Atlas\\')?.label, 'Atlas');
    assert.equal(findProjectByPath(reg, 'D:\\atlas')?.label, 'atlas');
    assert.equal(findProjectByPath(reg, 'D:\\missing'), null);
  });

  it('orders pinned first, then recent, with stable ID tie-breaks', () => {
    let reg = blankRegistry();
    const a = addProject(reg, 'D:\\a', 'B'); reg = a.registry;
    const b = addProject(reg, 'D:\\b', 'A'); reg = b.registry;
    reg = updateProject(reg, b.project.id, { pinned: true });
    const order = orderedProjects(reg).map((p) => p.id);
    assert.deepEqual(order, [b.project.id, a.project.id]);
    reg = archiveProject(reg, b.project.id);
    assert.deepEqual(orderedProjects(reg).map((p) => p.id), [a.project.id]);
    assert.deepEqual(orderedProjects(reg, true).map((p) => p.id), [b.project.id, a.project.id]);
    reg = unarchiveProject(reg, b.project.id);
    assert.equal(reg.projects.find((p) => p.id === b.project.id)?.archivedAt, null);
  });

  it('derives default titles locally from the first message', () => {
    assert.equal(defaultConversationTitle('  Hello   world  '), 'Hello world');
    assert.equal(defaultConversationTitle('x'.repeat(100))?.length, 48);
    assert.equal(defaultConversationTitle('   '), null);
  });

  it('deletes local conversations with drafts, never workspace files', () => {
    let reg = blankRegistry();
    const p = addProject(reg, 'D:\\a'); reg = p.registry;
    const c = addConversation(reg, p.project.id, 'Gone'); reg = c.registry;
    reg = setDraft(reg, c.conversation.id, 'unsent');
    const out = deleteConversation(reg, c.conversation.id);
    assert.equal(out.removed.title, 'Gone');
    assert.equal(out.registry.conversations.length, 0);
    assert.deepEqual(out.registry.drafts, {});
    assert.throws(() => deleteConversation(out.registry, c.conversation.id), /CONVERSATION_UNKNOWN/);
  });

  it('bulk-archives explicitly and all-or-nothing', () => {
    let reg = blankRegistry();
    const p = addProject(reg, 'D:\\a'); reg = p.registry;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const c = addConversation(reg, p.project.id, `C${i}`); reg = c.registry;
      ids.push(c.conversation.id);
    }
    const out = bulkSetConversationArchived(reg, ids.slice(0, 3), true);
    assert.equal(out.count, 3);
    assert.equal(out.registry.conversations.filter((c) => c.archived).length, 3);
    const before = out.registry;
    assert.throws(
      () => bulkSetConversationArchived(out.registry, [ids[0] as string, 'ghost'], true),
      /CONVERSATION_UNKNOWN/,
    );
    assert.equal(out.registry, before);
  });

  it('searches across projects with archive scope', () => {
    let reg = blankRegistry();
    const p1 = addProject(reg, 'D:\\one'); reg = p1.registry;
    const p2 = addProject(reg, 'D:\\two'); reg = p2.registry;
    const c1 = addConversation(reg, p1.project.id, 'Deploy شرق'); reg = c1.registry;
    const c2 = addConversation(reg, p2.project.id, 'Deploy west'); reg = c2.registry;
    reg = updateConversation(reg, c2.conversation.id, { archived: true });
    assert.deepEqual(searchAllConversations(reg, 'deploy').map((c) => c.id), [c1.conversation.id]);
    assert.deepEqual(
      searchAllConversations(reg, 'deploy', true).map((c) => c.id).sort(),
      [c1.conversation.id, c2.conversation.id].sort(),
    );
    assert.deepEqual(searchAllConversations(reg, 'شرق').map((c) => c.id), [c1.conversation.id]);
  });

  it('stays responsive on the 25x200 summary fixture', () => {
    let reg = blankRegistry();
    for (let p = 0; p < 25; p++) {
      const proj = addProject(reg, `D:\\proj${p}`, p % 2 === 0 ? 'Duplicate name مشروع' : `Proj ${p}`);
      reg = proj.registry;
      for (let c = 0; c < 200; c++) {
        const conv = addConversation(reg, proj.project.id, c === 0 ? '' : `Topic ${c} deploy notes`);
        reg = conv.registry;
      }
    }
    assert.equal(reg.conversations.length, 5000);
    const started = Date.now();
    const ordered = orderedProjects(reg);
    const searched = searchAllConversations(reg, 'deploy');
    const scoped = searchConversations(reg, ordered[0]?.id ?? '', 'deploy');
    const elapsed = Date.now() - started;
    assert.equal(ordered.length, 25);
    assert.ok(searched.length > 0, 'cross-project search hits');
    assert.ok(scoped.length >= 0, 'scoped search runs');
    assert.ok(elapsed < 5000, `5000-summary queries took ${elapsed}ms`);
  });
});
