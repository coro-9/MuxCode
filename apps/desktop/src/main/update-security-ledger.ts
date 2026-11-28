import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { compareUpdateVersions, stableUpdateVersion } from './github-update-discovery.js';

export interface UpdateSecurityRecord { readonly revision: number; readonly binding: string; readonly version: string; readonly metadataSha256: string; readonly clock: number }
export interface UpdateSecurityLedger {
  read(): UpdateSecurityRecord;
  /** Atomic, serialized, durable, nonrollbackable compare-and-swap or throw. */
  commit(previous: UpdateSecurityRecord, next: Omit<UpdateSecurityRecord, 'revision'>): UpdateSecurityRecord;
}
/** Must be supplied by an independently protected monotonic store. Keeping this
 * witness beside the JSON file, in a profile, or in process memory is NOT safe.
 * No such production store or trusted clock is provisioned yet. */
export interface UpdateLedgerWitness { read(): { revision: number; sha256: string }; compareAndSwap(previous: { revision: number; sha256: string }, next: { revision: number; sha256: string }): boolean }
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const equal = (a: UpdateSecurityRecord, b: UpdateSecurityRecord) => a.revision === b.revision && a.binding === b.binding && a.version === b.version && a.metadataSha256 === b.metadataSha256 && a.clock === b.clock;
function validate(r: UpdateSecurityRecord): void {
  if (!r || Object.keys(r).sort().join(',') !== 'binding,clock,metadataSha256,revision,version' ||
      !Number.isSafeInteger(r.revision) || r.revision < 0 || !Number.isSafeInteger(r.clock) || r.clock < 0 ||
      !stableUpdateVersion(r.version) || typeof r.binding !== 'string' || !/^[a-f0-9]{64}$/.test(r.binding) || typeof r.metadataSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.metadataSha256)) throw Error('security-ledger-invalid');
}
function protectedWitness(witness: UpdateLedgerWitness): { revision: number; sha256: string } {
  try {
    const w = witness.read();
    if (!w || Object.keys(w).sort().join(',') !== 'revision,sha256' || !Number.isSafeInteger(w.revision) || w.revision < 0 || typeof w.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(w.sha256)) throw Error();
    return Object.freeze({ revision:w.revision, sha256:w.sha256 });
  } catch { throw Error('security-witness-unavailable'); }
}
/** Bounded same-handle read, with opened and named identity checked again. */
function readRecord(file: string): { record: UpdateSecurityRecord; bytes: Buffer } {
  const s=fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink!==1 || s.size<1 || s.size>2048) throw Error('security-file-invalid');
  const fd=fs.openSync(file,'r');
  try {
    const opened=fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino!==s.ino || opened.dev!==s.dev || opened.size!==s.size || opened.nlink!==1) throw Error('security-file-replaced');
    const bytes=Buffer.alloc(s.size+1);let count=0;
    while(count<bytes.length){const n=fs.readSync(fd,bytes,count,bytes.length-count,null);if(!n)break;count+=n;}
    const after=fs.fstatSync(fd),named=fs.lstatSync(file);
    if(count!==s.size || after.size!==s.size || after.mtimeMs!==s.mtimeMs || after.ctimeMs!==s.ctimeMs || named.isSymbolicLink() ||
      named.ino!==s.ino || named.dev!==s.dev || named.nlink!==1 || named.size!==s.size || named.mtimeMs!==s.mtimeMs || named.ctimeMs!==s.ctimeMs) throw Error('security-file-changed');
    const exact=bytes.subarray(0,count),record=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(exact));validate(record);
    return {record:Object.freeze(record),bytes:exact};
  } finally {fs.closeSync(fd);}
}
/** Explicit protected directory only. Never creates a missing ledger or resets
 * corrupt state. Initial provisioning belongs to the separately qualified owner
 * installer. File + witness crash disagreement intentionally fails closed. */
export function openUpdateSecurityLedger(directory: string, witness: UpdateLedgerWitness): UpdateSecurityLedger {
  if (!path.isAbsolute(directory)) throw Error('security-path-invalid');
  const root = path.resolve(directory);
  const confined = () => {
    for (let p = root;; p = path.dirname(p)) {
      const s = fs.lstatSync(p); if (!s.isDirectory() || s.isSymbolicLink()) throw Error('security-path-invalid');
      if (p === path.dirname(p)) break;
    }
  };
  const file = path.join(root, 'update-security.json'), lock = path.join(root, 'update-security.lock');
  const read = (): UpdateSecurityRecord => {
    confined(); const {bytes,record:r}=readRecord(file);
    const w = protectedWitness(witness); if (w.revision !== r.revision || w.sha256 !== digest(bytes)) throw Error('security-ledger-rollback');
    return Object.freeze(r);
  };
  return { read, commit(previous, value) {
    confined(); const fd = fs.openSync(lock, 'wx', 0o600);
    try {
      validate(previous);const current = read(); if (!equal(current, previous)) throw Error('security-ledger-race');
      const next = { ...value, revision: current.revision + 1 }; validate(next);
      if (next.binding !== current.binding || next.clock < current.clock || compareUpdateVersions(next.version, current.version) < 0 ||
          next.version === current.version && next.metadataSha256 !== current.metadataSha256) throw Error('security-ledger-regression');
      const original=readRecord(file),oldWitness=protectedWitness(witness);
      if(!equal(original.record,current) || oldWitness.revision!==current.revision || oldWitness.sha256!==digest(original.bytes)) throw Error('security-witness-conflict');
      const bytes = Buffer.from(JSON.stringify(next)), temp = path.join(root, 'update-security.pending');
      // A crash leaves an explicit recovery gate, never an automatic rollback.
      const out = fs.openSync(temp, 'wx', 0o600);
      try { fs.writeFileSync(out, bytes); fs.fsyncSync(out); } finally { fs.closeSync(out); }
      fs.renameSync(temp, file);
      let committed:boolean;try{committed=witness.compareAndSwap(oldWitness,{revision:next.revision,sha256:digest(bytes)});}catch{throw Error('security-witness-unavailable');}
      if (committed!==true) throw Error('security-witness-conflict');
      const result=read();if(!equal(result,next))throw Error('security-witness-conflict');return result;
    } finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  } };
}

/** Read-only crash diagnosis; never clears a lock, changes a witness or repairs
 * owner files. A native installer-owned recovery lease is still required for
 * interrupted transactions. A matching pending file is evidence, not permission. */
export function inspectUpdateLedgerRecovery(directory:string,witness:UpdateLedgerWitness):{
  readonly state:'consistent'|'uncommitted-pending'|'committed-pending'|'native-recovery-required';readonly lockPresent:boolean;readonly installable:false;
}{
  let lockPresent=false;
  try{
    if(!path.isAbsolute(directory))throw Error();
    for(let p=path.resolve(directory);;p=path.dirname(p)){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error();if(p===path.dirname(p))break;}
    lockPresent=fs.existsSync(path.join(directory,'update-security.lock'));
    const current=readRecord(path.join(directory,'update-security.json')),w=protectedWitness(witness),pendingFile=path.join(directory,'update-security.pending');
    const pending=fs.existsSync(pendingFile)?readRecord(pendingFile):undefined;
    const matches=(v:typeof current)=>v.record.revision===w.revision&&digest(v.bytes)===w.sha256;
    if(!pending&&matches(current)&&!lockPresent)return{state:'consistent',lockPresent,installable:false};
    if(pending&&pending.record.binding===current.record.binding&&pending.record.revision===current.record.revision+1&&pending.record.clock>=current.record.clock&&
      compareUpdateVersions(pending.record.version,current.record.version)>=0&&(pending.record.version!==current.record.version||pending.record.metadataSha256===current.record.metadataSha256)){
      if(matches(current))return{state:'uncommitted-pending',lockPresent,installable:false};
      if(matches(pending))return{state:'committed-pending',lockPresent,installable:false};
    }
  }catch{/* Deliberately no provider/path/error details. */}
  return{state:'native-recovery-required',lockPresent,installable:false};
}
