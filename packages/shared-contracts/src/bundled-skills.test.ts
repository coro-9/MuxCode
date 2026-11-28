// MuxCode bundled skills contract: the 25 first-party
// definitions validate, hashes match, and ownership never leaks across
// providers. Chromium-free: node:test over the pure contract module.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BUNDLED_SKILLS,
  bundledSkillsFor,
  bundledSkillsManifest,
  extractSkillMentions,
  findBundledSkill,
  ownsBundledSkills,
  parseSkillFrontmatter,
  validateBundledSkills,
} from './bundled-skills.js';

const sha256 = (s: string): string =>
  createHash('sha256').update(s, 'utf8').digest('hex');

describe('bundled skills manifest', () => {
  it('ships exactly five per provider with valid schema', () => {
    assert.deepEqual(validateBundledSkills(), []);
    assert.equal(bundledSkillsFor('codex').length, 5);
    assert.equal(bundledSkillsFor('copilot').length, 5);
    assert.equal(bundledSkillsFor('muse').length, 5);
    assert.equal(BUNDLED_SKILLS.length, 25);
  });

  it('records byte-exact sha256 per definition', () => {
    for (const d of BUNDLED_SKILLS) {
      assert.equal(sha256(d.skmd), d.sha256, `${d.id} hash`);
      const entry = bundledSkillsManifest().find((m) => m.id === d.id);
      assert.equal(entry?.sha256, d.sha256, `${d.id} manifest hash`);
      assert.equal(entry?.source, 'MuxCode bundled');
      assert.ok(
        entry?.license.includes('MuxCode'),
        `${d.id} first-party license`,
      );
    }
  });

  it('keeps ids unique with no cross-provider overlap', () => {
    const ids = BUNDLED_SKILLS.map((d) => d.id);
    assert.equal(new Set(ids).size, 25);
    const codex = new Set(bundledSkillsFor('codex').map((d) => d.id));
    for (const d of bundledSkillsFor('copilot'))
      assert.ok(!codex.has(d.id), `no shared id ${d.id}`);
  });

  it('preserves the fifteen original Muse, Codex and Copilot ids', () => {
    const ids = new Set(BUNDLED_SKILLS.map((d) => d.id));
    for (const id of [
      'muse-repo-map',
      'muse-test-triage',
      'muse-focused-review',
      'muse-refactor-safety',
      'muse-release-readiness',
      'codex-repo-map',
      'codex-test-triage',
      'codex-focused-review',
      'codex-refactor-safety',
      'codex-release-readiness',
      'copilot-repo-map',
      'copilot-pr-review',
      'copilot-issue-to-plan',
      'copilot-test-failure-triage',
      'copilot-doc-sync',
    ])
      assert.ok(ids.has(id), `ships ${id}`);
  });

  it('never labels bundled skills as official vendor skills', () => {
    for (const d of BUNDLED_SKILLS) {
      assert.ok(!/official/i.test(d.skmd), `${d.id} no official claim`);
      assert.ok(
        !/openai|github/i.test(d.source),
        `${d.id} source is MuxCode`,
      );
    }
  });

  it('rejects tampered sets', () => {
    assert.ok(
      validateBundledSkills([
        ...BUNDLED_SKILLS,
        { ...BUNDLED_SKILLS[0]! },
      ]).some((e) => e.startsWith('duplicate id')),
      'duplicate detected',
    );
    assert.ok(
      validateBundledSkills(
        BUNDLED_SKILLS.filter((d) => d.provider === 'codex'),
      ).some((e) => e.includes('copilot')),
      'missing provider detected',
    );
  });
});

describe('skill frontmatter', () => {
  it('parses name and description from real definitions', () => {
    for (const d of BUNDLED_SKILLS) {
      const fm = parseSkillFrontmatter(d.skmd);
      assert.equal(fm?.name, d.id, `${d.id} name`);
      assert.ok(
        (fm?.description.length ?? 0) > 0,
        `${d.id} description`,
      );
    }
  });

  it('rejects malformed documents', () => {
    assert.equal(parseSkillFrontmatter('no fence'), null);
    assert.equal(
      parseSkillFrontmatter('---\nname: x\n---\nbody'),
      null,
      'missing description',
    );
    assert.equal(
      parseSkillFrontmatter('---\nname: x\ndescription: y\nextra: z\n---\n'),
      null,
      'unknown field',
    );
  });
});

describe('skill mentions and ownership', () => {
  it('extracts $mentions in order without duplicates', () => {
    assert.deepEqual(
      extractSkillMentions('try $codex-repo-map then $codex-repo-map and $copilot-pr-review'),
      ['codex-repo-map', 'copilot-pr-review'],
    );
    // The raw extractor is lexical; eligibility is enforced at the owning
    // dispatch boundary (resolveMentions drops anything not enabled). The
    // CANONICAL name grammar is [a-z][a-z0-9-]* — a `$`-token beginning with
    // a digit is currency, never a Skill reference (shorthand with a letter
    // like $87k needs the letter-START rule, not merely "contains a letter").
    for (const currency of [
      'plain text $5', 'plain text $5.00 and $84,575.42', '$84,575', '$1', '$0.25',
      'US$84,575', 'price is $84,575', 'cap: $10', 'fee < $0.05', '$1-$5', '$1 / order', '$10/day',
      'notional capped at $84,575 with fees < $0.05/order',
      '$87k', '$90k', '$78k', '$1k', '$1.5k', '$10K', '$2m', '$2.5M', '$3b', '$3.25B', '$1t',
      '$84.5k', '$87.2k', 'US$87k', 'US$1.2M', 'price near $87k', 'range $78k-$90k', 'cap $10/day',
      'price targets $87k and $90k with support at $78k',
    ]) assert.deepEqual(extractSkillMentions(currency), [], currency);
    assert.deepEqual(extractSkillMentions('USD 84,575 and 84,575 USD'), []);
    assert.deepEqual(extractSkillMentions('unknown skill $nonsense'), ['nonsense']);
    assert.deepEqual(extractSkillMentions(''), []);
  });

  it('finds skills by id only', () => {
    assert.equal(findBundledSkill('codex-repo-map')?.provider, 'codex');
    assert.equal(findBundledSkill('nope'), null);
  });

  it('owns bundled skills by provider, never by manufacturer name', () => {
    assert.equal(ownsBundledSkills('codex'), true);
    assert.equal(ownsBundledSkills('copilot'), true);
    assert.equal(ownsBundledSkills('muse'), true);
  });
});
