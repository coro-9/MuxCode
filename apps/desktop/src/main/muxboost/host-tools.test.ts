import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  RepoTools,
  parseFindFiles,
  parseQueryLines,
  parseSqliteRows,
  validateReadonlyQuery,
  validateTool,
} from './tools.js';
import { gitFileAtHead, gitLogEntries, validateGitPath } from './git-reads.js';

describe('host tool validation (beta.11)', () => {
  it('accepts the six new tools with bounded arguments', () => {
    assert.equal(validateTool({ tool: 'find_files', arguments: { pattern: 'app\\.ts' } }).tool, 'find_files');
    assert.equal(validateTool({ tool: 'query_json', arguments: { path: 'a.json', filter: '.x' } }).tool, 'query_json');
    assert.equal(validateTool({ tool: 'query_yaml', arguments: { path: 'a.yaml', filter: '.x' } }).tool, 'query_yaml');
    assert.equal(validateTool({ tool: 'query_sqlite', arguments: { path: 'a.db', query: 'SELECT 1' } }).tool, 'query_sqlite');
    assert.equal(validateTool({ tool: 'git_log', arguments: {} }).tool, 'git_log');
    assert.equal(validateTool({ tool: 'git_file_at', arguments: { path: 'a.txt' } }).tool, 'git_file_at');
  });
  it('rejects flag-like patterns and filters', () => {
    assert.throws(() => validateTool({ tool: 'find_files', arguments: { pattern: '--help' } }), /PATTERN_FLAG_DENIED/);
    assert.throws(() => validateTool({ tool: 'query_json', arguments: { path: 'a.json', filter: '-e' } }), /FILTER_FLAG_DENIED/);
  });
  it('rejects non-readonly sqlite statements', () => {
    for (const q of ['DELETE FROM t', 'DROP TABLE t', 'INSERT INTO t VALUES (1)', 'SELECT 1; SELECT 2', 'UPDATE t SET a=1', 'ATTACH DATABASE \'x\' AS y', 'PRAGMA journal_mode=WAL']) {
      assert.throws(() => validateTool({ tool: 'query_sqlite', arguments: { path: 'a.db', query: q } }), /SQLITE/, q);
    }
  });
  it('accepts a trailing semicolon but nothing stacked', () => {
    assert.equal(validateReadonlyQuery('SELECT 1;'), 'SELECT 1');
    assert.equal(validateReadonlyQuery('  with x as (select 1) select * from x  ' ).toLowerCase().startsWith('with'), true);
  });
  it('rejects escaping git paths', () => {
    for (const p of ['../x', '/abs', '.git/config', 'a/../../b', '', 'a:.txt']) {
      assert.throws(() => validateGitPath(p), /GIT_PATH_DENIED/, String(p));
    }
    assert.equal(validateGitPath('src/a.txt'), 'src/a.txt');
  });
});

describe('host tool output parsing', () => {
  it('splits null-separated finder output with a limit', () => {
    assert.deepEqual(parseFindFiles('a\0b\0c\0', 2), { files: ['a', 'b'], truncated: true });
    assert.deepEqual(parseFindFiles('a\0', 5), { files: ['a'], truncated: false });
  });
  it('redacts secrets in query lines', () => {
    const out = parseQueryLines('"ok"\n"password=supersecretvalue123"\n', 10);
    assert.equal(out.results.length, 2);
    assert.ok(!out.results[1].includes('supersecretvalue123'));
  });
  it('bounds sqlite rows and output size', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ i, v: 'z'.repeat(2000) }));
    const out = parseSqliteRows(JSON.stringify(many), 200);
    assert.equal(out.truncated, true);
    assert.ok(out.rows.length < many.length);
    assert.ok(JSON.stringify(out.rows).length <= 100000);
    const few = parseSqliteRows(JSON.stringify([{ a: 1 }, { b: 2 }]), 10);
    assert.deepEqual(few, { rows: [{ a: 1 }, { b: 2 }], truncated: false });
    assert.throws(() => parseSqliteRows('not json', 10), /SQLITE_OUTPUT_PARSE_FAILED/);
  });
});

describe('git reads over a fixture repository', () => {
  // Hand-built loose-object store (node builtins only): no git binary and,
  // since beta.12, no isomorphic-git anywhere in the closure.
  async function storeObject(gitdir: string, type: string, body: Buffer): Promise<string> {
    const raw = Buffer.concat([Buffer.from(`${type} ${body.length}\0`, 'ascii'), body]);
    const oid = createHash('sha1').update(raw).digest('hex');
    await mkdir(join(gitdir, 'objects', oid.slice(0, 2)), { recursive: true });
    await writeFile(join(gitdir, 'objects', oid.slice(0, 2), oid.slice(2)), deflateSync(raw));
    return oid;
  }
  function treeBody(entries: Array<{ mode: string; name: string; oid: string }>): Buffer {
    const parts: Buffer[] = [];
    for (const e of entries) {
      parts.push(Buffer.from(`${e.mode} ${e.name}\0`, 'utf8'));
      parts.push(Buffer.from(e.oid, 'hex'));
    }
    return Buffer.concat(parts);
  }
  async function fixture(packedRef = false): Promise<{ dir: string; cleanup: () => Promise<void> }> {
    const dir = await mkdtemp(join(tmpdir(), 'mux-git-'));
    const gitdir = join(dir, '.git');
    await mkdir(join(gitdir, 'refs', 'heads'), { recursive: true });
    const hello = await storeObject(gitdir, 'blob', Buffer.from('line one\nline two\n'));
    const code = await storeObject(gitdir, 'blob', Buffer.from('export const x = 1;\n'));
    const sub = await storeObject(gitdir, 'tree', treeBody([{ mode: '100644', name: 'code.ts', oid: code }]));
    const root = await storeObject(
      gitdir,
      'tree',
      treeBody([
        { mode: '100644', name: 'hello.txt', oid: hello },
        { mode: '40000', name: 'sub', oid: sub },
      ]),
    );
    const commit = await storeObject(
      gitdir,
      'commit',
      Buffer.from(
        `tree ${root}\nauthor T <t@example.com> 1700000000 +0000\ncommitter T <t@example.com> 1700000000 +0000\n\nfirst\n\nbody\n`,
      ),
    );
    await writeFile(join(gitdir, 'HEAD'), 'ref: refs/heads/main\n');
    if (packedRef) {
      await writeFile(join(gitdir, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${commit} refs/heads/main\n`);
    } else {
      await writeFile(join(gitdir, 'refs', 'heads', 'main'), commit + '\n');
    }
    return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }
  it('lists commits newest-first with bounded messages', async () => {
    const { dir, cleanup } = await fixture();
    try {
      const { entries, truncated } = await gitLogEntries(dir, 20);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].author, 'T <t@example.com>');
      assert.ok(entries[0].oid.length >= 7);
      assert.ok(entries[0].message.startsWith('first'));
      assert.equal(truncated, false);
    } finally {
      await cleanup();
    }
  });
  it('reads a committed file at HEAD with a hash', async () => {
    const { dir, cleanup } = await fixture();
    try {
      const f = await gitFileAtHead(dir, 'sub/code.ts');
      assert.equal(f.text, 'export const x = 1;\n');
      assert.equal(f.truncated, false);
      assert.match(f.hash, /^[a-f0-9]{64}$/);
    } finally {
      await cleanup();
    }
  });
  it('reports missing repos and missing objects without host paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-nogit-'));
    try {
      await assert.rejects(gitLogEntries(dir, 5), /GIT_NOT_AVAILABLE/);
      await assert.rejects(gitFileAtHead(dir, 'x.txt'), /GIT_NOT_AVAILABLE/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const { dir: repo, cleanup } = await fixture();
    try {
      await assert.rejects(gitFileAtHead(repo, 'nope.txt'), /GIT_NOT_AVAILABLE/);
      await assert.rejects(gitFileAtHead(repo, '../escape.txt'), /GIT_PATH_DENIED/);
    } finally {
      await cleanup();
    }
  });
  it('dispatches git tools through RepoTools.execute', async () => {
    const { dir, cleanup } = await fixture();
    try {
      const tools = new RepoTools({} as never, async () => dir);
      const logged = (await tools.execute('p', { tool: 'git_log', arguments: { limit: 5 } })) as { entries: unknown[] };
      assert.equal(logged.entries.length, 1);
      const file = (await tools.execute('p', { tool: 'git_file_at', arguments: { path: 'hello.txt' } })) as { text: string };
      assert.ok(file.text.includes('line one'));
      await assert.rejects(tools.execute('p', { tool: 'find_files', arguments: { pattern: 'x' } }));
    } finally {
      await cleanup();
    }
  });
  it('resolves refs through packed-refs when no loose ref exists', async () => {
    const { dir, cleanup } = await fixture(true);
    try {
      const { entries } = await gitLogEntries(dir, 20);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].author, 'T <t@example.com>');
      assert.ok(entries[0].message.startsWith('first'));
      const f = await gitFileAtHead(dir, 'hello.txt');
      assert.ok(f.text.includes('line one'));
    } finally {
      await cleanup();
    }
  });
  it('reports packed-only histories as unavailable, never fabricated', async () => {
    const { dir, cleanup } = await fixture();
    try {
      // Simulate a fully-packed store: the commit object is gone.
      const { entries } = await gitLogEntries(dir, 20);
      const commitOid = entries[0].oid;
      const { rm: rmFile } = await import('node:fs/promises');
      await rmFile(join(dir, '.git', 'objects', commitOid.slice(0, 2), commitOid.slice(2)));
      await assert.rejects(gitLogEntries(dir, 20), /GIT_NOT_AVAILABLE/);
      await assert.rejects(gitFileAtHead(dir, 'hello.txt'), /GIT_NOT_AVAILABLE/);
    } finally {
      await cleanup();
    }
  });
});
