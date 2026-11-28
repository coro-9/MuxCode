import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// Card registration happens after Host validation awaits: poll, don't assume.
async function waitForCards(authority: MuxBoostLocalActionAuthority, n: number) {
  for (let i = 0; i < 200 && authority.approvals().length !== n; i++)
    await new Promise((r) => setImmediate(r));
  assert.equal(authority.approvals().length, n);
}

/** beta.12.8 TH-02: fixture roots must live outside production-protected
 * roots. The authority correctly refuses project roots under AppData, and
 * node:os tmpdir() is inside it on Windows, so fixtures anchor under the
 * user home directory instead of weakening the blocked-root rule. Each
 * test removes its fixture in finally. */
function project() {
  const root = mkdtempSync(join(homedir(), 'muxcode-test-approval-'));
  writeFileSync(join(root, 'note.txt'), 'line1\n');
  return root;
}

function scope(conversationId: string) {
  return {
    projectId: 'p',
    localConversationId: conversationId,
    runId: 'run',
    generation: 'gen',
  };
}

const editPatch = [
  '--- a/note.txt',
  '+++ b/note.txt',
  '@@ -1 +1 @@',
  '-line1',
  '+line2',
  '',
].join('\n');

describe('MU-1 unified approval modes (beta.12)', () => {
  it('ask raises the Approval Card and records a user allow', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      const pending = authority.request(
        {
          action: 'APPLY_PATCH',
          relativePath: 'note.txt',
          patch: editPatch,
          expectedOldHash: sha('line1\n'),
          reason: 'fixture edit',
        },
        scope('c-ask'),
        AbortSignal.timeout(5000),
        () => true,
      );
      await waitForCards(authority, 1);
      authority.decide(authority.approvals()[0].binding, 'approve');
      const result = await pending;
      assert.equal(result.status, 'OK');
      assert.equal(result.approvedBy, 'user');
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'line2\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('ask deny leaves bytes unchanged', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      const pending = authority.request(
        {
          action: 'APPLY_PATCH',
          relativePath: 'note.txt',
          patch: editPatch,
          expectedOldHash: sha('line1\n'),
          reason: 'fixture edit',
        },
        scope('c-deny'),
        AbortSignal.timeout(5000),
        () => true,
      );
      await waitForCards(authority, 1);
      authority.decide(authority.approvals()[0].binding, 'deny');
      const result = await pending;
      assert.equal(result.status, 'DENIED');
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'line1\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('approve-for-me auto-resolves eligible edits with no card', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      authority.setPolicy('c-auto', 'auto');
      const result = await authority.request(
        {
          action: 'APPLY_PATCH',
          relativePath: 'note.txt',
          patch: editPatch,
          expectedOldHash: sha('line1\n'),
          reason: 'fixture edit',
        },
        scope('c-auto'),
        AbortSignal.timeout(5000),
        () => true,
      );
      assert.equal(result.status, 'OK');
      assert.equal(result.approvedBy, 'muxcode');
      assert.equal(authority.approvals().length, 0);
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'line2\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('approve-for-me still cards new-file creation', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      authority.setPolicy('c-autonew', 'auto');
      const pending = authority.request(
        {
          action: 'WRITE_FILE',
          relativePath: 'created.txt',
          content: 'new\n',
          reason: 'fixture create',
        },
        scope('c-autonew'),
        AbortSignal.timeout(5000),
        () => true,
      );
      await waitForCards(authority, 1);
      authority.decide(authority.approvals()[0].binding, 'approve');
      const result = await pending;
      assert.equal(result.status, 'OK');
      assert.equal(result.approvedBy, 'user');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('full access applies without ordinary prompts', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      authority.setPolicy('c-full', 'full');
      const created = await authority.request(
        {
          action: 'WRITE_FILE',
          relativePath: 'created.txt',
          content: 'new\n',
          reason: 'fixture create',
        },
        scope('c-full'),
        AbortSignal.timeout(5000),
        () => true,
      );
      assert.equal(created.status, 'OK');
      assert.equal(created.approvedBy, 'muxcode');
      assert.equal(authority.approvals().length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('hard Host denials win in every auto mode', async () => {
    for (const policy of ['auto', 'full'] as const) {
      const root = project();
      try {
        const authority = new MuxBoostLocalActionAuthority(async () => root, []);
        authority.setPolicy('c-hard', policy);
        const escaped = await authority.request(
          {
            action: 'WRITE_FILE',
            relativePath: '../escape.txt',
            content: 'x\n',
            reason: 'path escape',
          },
          scope('c-hard'),
          AbortSignal.timeout(5000),
          () => true,
        );
        assert.notEqual(escaped.status, 'OK');
        assert.equal(authority.approvals().length, 0);
        const stale = await authority.request(
          {
            action: 'APPLY_PATCH',
            relativePath: 'note.txt',
            patch: editPatch,
            expectedOldHash: '0'.repeat(64),
            reason: 'stale base',
          },
          scope('c-hard'),
          AbortSignal.timeout(5000),
          () => true,
        );
        assert.notEqual(stale.status, 'OK');
        const secret = await authority.request(
          {
            action: 'WRITE_FILE',
            relativePath: 'auth.json',
            content: 'x\n',
            reason: 'credential-adjacent name',
          },
          scope('c-hard'),
          AbortSignal.timeout(5000),
          () => true,
        );
        assert.notEqual(secret.status, 'OK');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
  it('legacy readonly still denies without a card', async () => {
    const root = project();
    try {
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      authority.setPolicy('c-ro', 'readonly');
      const result = await authority.request(
        {
          action: 'WRITE_FILE',
          relativePath: 'note.txt',
          content: 'changed\n',
          expectedOldHash: sha('line1\n'),
          reason: 'blocked',
        },
        scope('c-ro'),
        AbortSignal.timeout(5000),
        () => true,
      );
      assert.equal(result.status, 'DENIED');
      assert.equal(result.error, 'READONLY_POLICY');
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'line1\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('still refuses project roots under protected AppData segments', async () => {
    // beta.12.8 TH-01/TH-05: production blocked-root protection is unchanged —
    // a root under an `appdata` path segment is denied even in full mode,
    // which is exactly why the fixtures above no longer live under tmpdir().
    const parent = mkdtempSync(join(homedir(), 'muxcode-test-protected-'));
    const root = join(parent, 'appdata', 'project');
    try {
      mkdirSync(root, { recursive: true });
      const authority = new MuxBoostLocalActionAuthority(async () => root, []);
      authority.setPolicy('c-protected', 'full');
      const result = await authority.request(
        {
          action: 'WRITE_FILE',
          relativePath: 'note.txt',
          content: 'x\n',
          reason: 'protected root',
        },
        scope('c-protected'),
        AbortSignal.timeout(5000),
        () => true,
      );
      assert.notEqual(result.status, 'OK');
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
