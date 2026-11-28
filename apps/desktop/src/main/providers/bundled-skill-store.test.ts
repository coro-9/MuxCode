// Bundled skill staging under test (MUX-04 §06/§10): enablement is a
// MuxCode-managed directory, never user globals; tampered content reads
// as disabled; cross-provider and unknown ids fault. Chromium-free.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BundledSkillStore,
  CODEX_DISPATCH,
  COPILOT_DISPATCH,
} from './bundled-skill-store.js';
import { ProviderFault } from './core.js';

const root = (): string => mkdtempSync(join(tmpdir(), 'mux-skills-'));

describe('bundled skill store', () => {
  it('starts with all bundled skills disabled and honest dispatch states', () => {
    const store = new BundledSkillStore(root());
    for (const provider of ['codex', 'copilot', 'kimi', 'grok'] as const) {
      const report = store.list(provider);
      assert.equal(report.skills.length, 5, `${provider} count`);
      assert.ok(
        report.skills.every((s) => s.enabled === false),
        `${provider} starts disabled`,
      );
      assert.ok(
        report.skills.every((s) => s.source === 'MuxCode bundled'),
        `${provider} labeled bundled`,
      );
    }
    assert.equal(store.list('codex').dispatch, CODEX_DISPATCH.state);
    assert.equal(store.list('copilot').dispatch, COPILOT_DISPATCH.state);
    assert.equal(COPILOT_DISPATCH.state, 'supported');
    assert.match(COPILOT_DISPATCH.detail,/Live skill use requires/);
  });

  it('enables by materializing the exact manifest bytes', () => {
    const store = new BundledSkillStore(root());
    const before = store.list('codex');
    assert.ok(
      before.skills.every((s) => s.enabled === false),
      'precondition',
    );
    const after = store.setEnabled('codex', 'codex-repo-map', true);
    const row = after.skills.find((s) => s.id === 'codex-repo-map');
    assert.equal(row?.enabled, true);
    assert.ok(
      after.skills
        .filter((s) => s.id !== 'codex-repo-map')
        .every((s) => s.enabled === false),
      'only the named skill flips',
    );
    const path = store.enabledPath('codex', 'codex-repo-map');
    assert.ok(path !== null && path.endsWith('SKILL.md'), 'staged path');
  });

  it('disables by removing staged files', () => {
    const store = new BundledSkillStore(root());
    store.setEnabled('copilot', 'copilot-pr-review', true);
    assert.equal(
      store.list('copilot').skills.find((s) => s.id === 'copilot-pr-review')
        ?.enabled,
      true,
    );
    store.setEnabled('copilot', 'copilot-pr-review', false);
    assert.equal(
      store.list('copilot').skills.find((s) => s.id === 'copilot-pr-review')
        ?.enabled,
      false,
    );
    assert.equal(store.enabledPath('copilot', 'copilot-pr-review'), null);
  });

  it('treats tampered staged content as disabled', () => {
    const dir = root();
    const store = new BundledSkillStore(dir);
    store.setEnabled('codex', 'codex-test-triage', true);
    assert.notEqual(store.enabledPath('codex', 'codex-test-triage'), null);
    writeFileSync(
      join(dir, 'muxcode-skills', 'codex', 'codex-test-triage', 'SKILL.md'),
      'tampered',
    );
    assert.equal(store.enabledPath('codex', 'codex-test-triage'), null);
    assert.equal(
      store
        .list('codex')
        .skills.find((s) => s.id === 'codex-test-triage')?.enabled,
      false,
    );
  });

  it('rejects unknown and cross-provider ids', () => {
    const store = new BundledSkillStore(root());
    assert.throws(
      () => store.setEnabled('codex', 'nope', true),
      (err: unknown) =>
        err instanceof ProviderFault && err.code === 'invalid-input',
    );
    assert.throws(
      () => store.setEnabled('codex', 'copilot-pr-review', true),
      (err: unknown) =>
        err instanceof ProviderFault && err.code === 'invalid-input',
      'copilot skill cannot stage under codex',
    );
    assert.equal(store.enabledPath('codex', 'copilot-pr-review'), null);
  });

  it('resolves mentions against enabled skills only', () => {
    const store = new BundledSkillStore(root());
    store.setEnabled('codex', 'codex-repo-map', true);
    assert.deepEqual(
      store.resolveMentions('codex', [
        'codex-repo-map',
        'codex-test-triage',
        '5',
      ]),
      ['codex-repo-map'],
    );
    assert.deepEqual(store.resolveMentions('copilot', ['codex-repo-map']), []);
  });

  it('prunes orphaned and foreign staged content', () => {
    const dir = root();
    const store = new BundledSkillStore(dir);
    store.setEnabled('codex', 'codex-repo-map', true);
    const foreign = join(dir, 'muxcode-skills', 'codex', 'intruder');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'SKILL.md'), 'x');
    store.prune('codex');
    assert.notEqual(store.enabledPath('codex', 'codex-repo-map'), null);
    assert.equal(store.enabledPath('codex', 'intruder'), null);
  });
});
