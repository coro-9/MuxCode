import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore, isPersistenceError, type PersistenceFs } from './store.js';

interface V2 { version: number; items: string[]; theme?: string }

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'store-')); });
afterEach(() => { dir = ''; });

describe('JsonStore', () => {
  it('parallel preferences and registry saves in the same millisecond cannot exchange temporary files',async()=>{
    const original=Date.now;Date.now=()=>1789000000000;
    try {
      const a=new JsonStore<V2>(join(dir,'prefs.json'),{version:2,items:[]}),b=new JsonStore<V2>(join(dir,'registry.json'),{version:2,items:[]});
      await Promise.all([a.save({version:2,items:['prefs']}),b.save({version:2,items:['registry']})]);
      assert.deepEqual((await a.load()).data.items,['prefs']);assert.deepEqual((await b.load()).data.items,['registry']);
    } finally {Date.now=original;}
  });
  it('returns defaults when missing', async () => {
    const s = new JsonStore<V2>(join(dir, 'a.json'), { version: 2, items: [] });
    const r = await s.load();
    assert.deepEqual(r.data, { version: 2, items: [] });
    assert.equal(r.recovered, false);
  });
  it('round-trips save/load', async () => {
    const s = new JsonStore<V2>(join(dir, 'a.json'), { version: 2, items: [] });
    await s.save({ version: 2, items: ['x'], theme: 'dark' });
    const r = await s.load();
    assert.deepEqual(r.data.items, ['x']);
  });
  it('migrates v1 -> v2', async () => {
    const s = new JsonStore<V2>(join(dir, 'a.json'), { version: 2, items: [] }, [
      { fromVersion: 1, toVersion: 2, migrate: (d) => ({ version: 2, items: [], theme: (d as { theme?: string }).theme }) },
    ]);
    await s.save({ version: 1, items: [] } as unknown as V2);
    const r = await s.load();
    assert.equal(r.data.version, 2);
  });
  it('loads files written with a UTF-8 BOM instead of quarantining them', async () => {
    const p = join(dir, 'a.json');
    await fs.writeFile(p, '﻿{"version":2,"items":["kept"]}', 'utf8');
    const s = new JsonStore<V2>(p, { version: 2, items: [] });
    const r = await s.load();
    assert.equal(r.recovered, false);
    assert.deepEqual(r.data.items, ['kept']);
  });
  it('quarantines corrupt payloads and recovers defaults', async () => {
    const p = join(dir, 'a.json');
    await fs.writeFile(p, '{not json', 'utf8');
    const s = new JsonStore<V2>(p, { version: 2, items: [] });
    const r = await s.load();
    assert.equal(r.recovered, true);
    assert.ok(r.quarantined);
  });
});

/** EPERM/EBUSY/EACCES fault injection at the atomic-replace boundary. */
const fault = (code: string) => Object.assign(new Error(`${code}: injected`), { code });
function flakyRename(failures: string[], calls: { n: number }): PersistenceFs['rename'] {
  const real = fs.rename.bind(fs);
  return (async (a: Parameters<typeof fs.rename>[0], b: Parameters<typeof fs.rename>[1]) => {
    calls.n += 1;
    if (failures.length > 0) throw fault(failures.shift()!);
    return real(a, b);
  }) as PersistenceFs['rename'];
}
const tmpFiles = async (d: string, name: string) =>
  (await fs.readdir(d)).filter((f) => f.startsWith(`.${name}.`) && f.endsWith('.tmp'));

describe('JsonStore — atomic commit resilience', () => {
  it('serializes concurrent saves on one instance; last write wins', async () => {
    const p = join(dir, 'a.json');
    const s = new JsonStore<V2>(p, { version: 2, items: [] });
    await Promise.all([s.save({ version: 2, items: ['A'] }), s.save({ version: 2, items: ['B'] })]);
    assert.deepEqual((await s.load()).data.items, ['B']);
  });

  it('a 40-save burst commits every mutation in order, none lost', async () => {
    const p = join(dir, 'a.json');
    const s = new JsonStore<V2>(p, { version: 2, items: [] });
    await Promise.all(Array.from({ length: 40 }, (_, i) => s.save({ version: 2, items: [`n${i}`] })));
    assert.deepEqual((await s.load()).data.items, ['n39']);
    assert.equal((await tmpFiles(dir, 'a.json')).length, 0, 'no temp orphans after burst');
  });

  it('transient EPERM at rename retries once and commits', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(['EPERM'], calls) } });
    await s.save({ version: 2, items: ['ok'] });
    assert.equal(calls.n, 2);
    assert.deepEqual((await s.load()).data.items, ['ok']);
  });

  it('transient EPERM x3 inside budget still commits the correct state', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(['EPERM', 'EPERM', 'EPERM'], calls) } });
    await s.save({ version: 2, items: ['ok3'] });
    assert.equal(calls.n, 4);
    assert.deepEqual((await s.load()).data.items, ['ok3']);
  });

  it('transient EPERM past the budget fails truthfully as persistence', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const never = Array.from({ length: 20 }, () => 'EPERM');
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(never, calls) } });
    await assert.rejects(
      s.save({ version: 2, items: ['x'] }),
      (e: unknown) => isPersistenceError(e) && e.errnoCode === 'EPERM' && e.code === 'persistence',
    );
    assert.equal(calls.n, 6, 'bounded: exactly RENAME_ATTEMPTS tries');
    assert.equal((await tmpFiles(dir, 'a.json')).length, 0, 'temp cleaned after final failure');
  });

  it('EBUSY and EACCES are in the same transient policy', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(['EBUSY', 'EACCES'], calls) } });
    await s.save({ version: 2, items: ['ok'] });
    assert.equal(calls.n, 3);
  });

  it('non-transient ENOENT is never retried', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(['ENOENT'], calls) } });
    await assert.rejects(s.save({ version: 2, items: ['x'] }), (e: unknown) => isPersistenceError(e) && e.errnoCode === 'ENOENT');
    assert.equal(calls.n, 1);
  });

  it('a failed commit leaves the previous destination valid', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const rename = flakyRename([], calls);
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename } });
    await s.save({ version: 2, items: ['good'] });
    // Break the rename permanently — the next save must fail but the file
    // on disk must remain the last good state.
    const broken = new JsonStore<V2>(p, { version: 2, items: [] }, [], {
      fs: { rename: (async () => { throw fault('EPERM'); }) as PersistenceFs['rename'] },
    });
    await assert.rejects(broken.save({ version: 2, items: ['BAD'] }), isPersistenceError);
    assert.deepEqual(JSON.parse(await fs.readFile(p, 'utf8')).items, ['good']);
    assert.equal((await tmpFiles(dir, 'a.json')).length, 0);
  });

  it('a queued save after a transient retry still lands the newest state', async () => {
    const p = join(dir, 'a.json');
    const calls = { n: 0 };
    const s = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: flakyRename(['EPERM', 'EPERM'], calls) } });
    const a = s.save({ version: 2, items: ['old'] });
    const b = s.save({ version: 2, items: ['new'] });
    await Promise.all([a, b]);
    assert.deepEqual((await s.load()).data.items, ['new']);
  });

  it('two store instances on one file can never overlap commits', async () => {
    const p = join(dir, 'a.json');
    let inCommit = false;
    const real = fs.rename.bind(fs);
    const guarded: PersistenceFs['rename'] = (async (a: string, b: string) => {
      assert.equal(inCommit, false, 'overlapping rename detected');
      inCommit = true;
      try {
        await new Promise((r) => setTimeout(r, 10));
        return await real(a, b);
      } finally {
        inCommit = false;
      }
    }) as PersistenceFs['rename'];
    const x = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: guarded } });
    const y = new JsonStore<V2>(p, { version: 2, items: [] }, [], { fs: { rename: guarded } });
    await Promise.all([x.save({ version: 2, items: ['x'] }), y.save({ version: 2, items: ['y'] })]);
    const items = JSON.parse(await fs.readFile(p, 'utf8')).items;
    assert.ok(JSON.stringify(items) === '["x"]' || JSON.stringify(items) === '["y"]', 'one coherent writer result');
  });

  it('startup sweeps only stale temp orphans, never young in-flight temps', async () => {
    const p = join(dir, 'a.json');
    const s = new JsonStore<V2>(p, { version: 2, items: [] });
    await s.save({ version: 2, items: ['base'] });
    const stale = join(dir, '.a.json.deadbeef.tmp');
    const fresh = join(dir, '.a.json.livebee.tmp');
    await fs.writeFile(stale, '{}', 'utf8');
    await fs.writeFile(fresh, '{}', 'utf8');
    const old = new Date(Date.now() - 120_000);
    await fs.utimes(stale, old, old);
    await s.load();
    assert.equal((await fs.stat(stale).then(() => true, () => false)), false, 'stale temp swept');
    assert.equal((await fs.stat(fresh).then(() => true, () => false)), true, 'young temp untouched');
    assert.deepEqual((await s.load()).data.items, ['base']);
  });
});
