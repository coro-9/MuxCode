import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { openUpdateSecurityLedger, type UpdateLedgerWitness, type UpdateSecurityRecord } from './update-security-ledger.js';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-update-ledger-'));
  const file = path.join(directory,'update-security.json');
  const initial: UpdateSecurityRecord = { revision: 0, binding: 'a'.repeat(64), version: '1.0.0', metadataSha256: '0'.repeat(64), clock: 1000 };
  const bytes = Buffer.from(JSON.stringify(initial)); fs.writeFileSync(file,bytes);
  let pinned = { revision: initial.revision, sha256: hash(bytes) };
  const witness: UpdateLedgerWitness = { read: () => ({ ...pinned }), compareAndSwap(previous,next) { if (JSON.stringify(previous) !== JSON.stringify(pinned)) return false; pinned = { ...next }; return true; } };
  return { directory, file, bytes, initial, witness, ledger: openUpdateSecurityLedger(directory,witness) };
}
test('durable file survives reopen with independent witness and rejects byte-exact old snapshot', () => {
  const f = fixture(), next = f.ledger.commit(f.ledger.read(), { ...f.initial, version: '1.0.1', metadataSha256: 'b'.repeat(64), clock: 1001 });
  assert.equal(next.revision,1); assert.deepEqual(openUpdateSecurityLedger(f.directory,f.witness).read(),next);
  fs.writeFileSync(f.file,f.bytes); assert.throws(() => f.ledger.read(), /rollback/);
});
for (const [name, change] of [ ['clock',{ clock: 999 }],['version',{ version: '0.9.0' }],['binding',{ binding:'f'.repeat(64) }],['same-version-rebind',{ metadataSha256:'f'.repeat(64) }] ] as const) test('durable ledger refuses regression ' + name, () => {
  const f = fixture(); assert.throws(() => f.ledger.commit(f.initial,{ ...f.initial,...change }), /regression/); assert.deepEqual(f.ledger.read(),f.initial);
});
test('missing or corrupted ledger is never silently reset', () => {
  const f = fixture(); fs.writeFileSync(f.file,'{}'); assert.throws(() => f.ledger.read()); fs.unlinkSync(f.file); assert.throws(() => f.ledger.read()); assert.equal(fs.existsSync(f.file),false);
});
test('stale concurrent snapshot cannot overwrite accepted high water', () => {
  const f = fixture(); f.ledger.commit(f.initial,{ ...f.initial,version:'1.0.1',metadataSha256:'b'.repeat(64) });
  assert.throws(() => f.ledger.commit(f.initial,{ ...f.initial,version:'1.0.2',metadataSha256:'c'.repeat(64) }), /race/);
});
test('orphan lock/pending and witness disagreement are fail-closed crash gates', () => {
  const f = fixture(); fs.writeFileSync(path.join(f.directory,'update-security.lock'),'');
  assert.throws(() => f.ledger.commit(f.initial,f.initial)); fs.unlinkSync(path.join(f.directory,'update-security.lock'));
  fs.writeFileSync(path.join(f.directory,'update-security.pending'),''); assert.throws(() => f.ledger.commit(f.initial,f.initial));
  fs.unlinkSync(path.join(f.directory,'update-security.pending'));
  const ledger = openUpdateSecurityLedger(f.directory,{ read: f.witness.read, compareAndSwap: () => false });
  assert.throws(() => ledger.commit(f.initial,{ ...f.initial,version:'1.0.1',metadataSha256:'b'.repeat(64) }), /witness-conflict/); assert.throws(() => ledger.read(), /rollback/);
});
test('directory junction and hardlinked security file rejected', () => {
  const f = fixture(), link = path.join(f.directory,'junction'); fs.symlinkSync(f.directory,link,'junction');
  assert.throws(() => openUpdateSecurityLedger(link,f.witness).read(), /path-invalid/);
  fs.linkSync(f.file,path.join(f.directory,'extra.json')); assert.throws(() => f.ledger.read(), /file-invalid/);
});
