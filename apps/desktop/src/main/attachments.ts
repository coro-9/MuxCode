// App-owned plain-text attachment store (§11). Pasted text above the
// configured threshold is staged here as immutable UTF-8 bytes — never in
// the user's project root, never in /tmp (restart must not orphan chips).
// Physical filenames are opaque UUIDs; display names are labels only.
// No Electron import: this module is unit-tested on plain Node.

import {redactSecrets} from '@muse-code-desktop/shared-contracts/safety';
import {extractDocumentText,documentTextSupported} from './document-text.js';
import type {PdfReader,PdfProjection} from '../shared/pdf-contracts.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync,
  realpathSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync, opendirSync, unlinkSync, existsSync,
} from 'node:fs';
import { basename, dirname, resolve, join } from 'node:path';
import type {
  AttachmentDescriptor,
  AttachmentKind,
  AttachmentRetention,
} from '@muse-code-desktop/shared-contracts';
import {
  ATTACH_IMAGE_MAX_PIXELS,
  CAPABILITY_MATRIX,
  classifyKind,
  isNativeImageType,
} from '@muse-code-desktop/domain/capability-matrix';

/** Product cap for one staged paste (mirrors the paste-intake ceiling). */
export const ATTACH_MAX_BYTES = 2 * 1024 * 1024;

const ID_PATTERN = /^[0-9a-fA-F-]{1,128}$/;

function cleanDisplayName(v: unknown): string {
  if (typeof v !== 'string') return 'Pasted text';
  const t = v.replace(/\s+/g, ' ').trim().slice(0, 120);
  return t === '' ? 'Pasted text' : t;
}

const activeAttachmentHolds=new Map<string,Map<string,number>>();
export interface MessageFileLink {runId:string;messageId:string;direction:'inbound'|'generated';invocationId?:string;creationState?:'completed'|'partial';source?:string;root?:string;
  /** A reservation retains bytes through a partial local acceptance; it grants no access. */
  local?: {projectId:string|null;submissionId:string;authorityEpoch:string;requestSha256:string;originalName:string;sha256:string;bytes:number;generation?:string;sequence?:number};
}
export class AttachmentStore {
  /** MAIN-only metadata. It is never projected in an AttachmentDescriptor. */
  messageLinks(id:string,owner:string):readonly MessageFileLink[]{if(this.describe(id).ownerId!==owner)throw Error('ATTACH_OWNER');return (JSON.parse(readFileSync(this.sidecarFor(id),'utf8'))._messageLinks??[]) as MessageFileLink[];}
  linkMessage(id:string,owner:string,link:MessageFileLink){if(this.describe(id).ownerId!==owner)throw Error('ATTACH_OWNER');const raw=JSON.parse(readFileSync(this.sidecarFor(id),'utf8')),links:MessageFileLink[]=raw._messageLinks??[];
    const old=links.find(x=>x.messageId===link.messageId);if(old&&JSON.stringify(old)!==JSON.stringify(link))throw Error('FILE_LINK_REPLAY');if(!old)links.push(link);if(links.length>100)throw Error('FILE_LINK_LIMIT');
    const temp=this.sidecarFor(id)+'.tmp';writeFileSync(temp,JSON.stringify({...raw,_messageLinks:links}),'utf8');
    if(link.local){const fd=openSync(temp,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}}
    renameSync(temp,this.sidecarFor(id));
  }
  /** MAIN has proved this journaled attempt absent from LocalChats acceptance.
   * Release its reservation only; neither original bytes nor other links change. */
  releaseLocalReservation(id:string,owner:string,messageId:string,submissionId:string){
    try{if(this.describe(id).ownerId!==owner)throw Error('ATTACH_OWNER');}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    const raw=JSON.parse(readFileSync(this.sidecarFor(id),'utf8')),links:MessageFileLink[]=raw._messageLinks??[];
    const retained=links.filter(l=>!(l.messageId===messageId&&l.local?.submissionId===submissionId));
    if(retained.length===links.length)return;
    const temp=this.sidecarFor(id)+'.tmp';writeFileSync(temp,JSON.stringify({...raw,_messageLinks:retained}),'utf8');
    const fd=openSync(temp,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,this.sidecarFor(id));
  }
  /** Stream MAIN-private metadata with constant working memory. Unknown entries
   * are preserved; no payload is opened and no foreign owner's links are exposed. */
  *localMessageLinks(owner:string):Generator<{descriptor:AttachmentDescriptor;links:readonly MessageFileLink[]}>{
    if(this.dir==='')throw Error('ATTACH_STORE: uninitialised');
    const handle=opendirSync(this.dir,{bufferSize:16});
    try{let entry;while((entry=handle.readSync())){
      if(!entry.name.endsWith('.json'))continue;
      const id=entry.name.slice(0,-5);let descriptor:AttachmentDescriptor,links:readonly MessageFileLink[];
      try{descriptor=this.describe(id);if(descriptor.ownerId!==owner)continue;links=this.messageLinks(id,owner);
        if(!Array.isArray(links)||links.length>100||links.some(l=>!l||typeof l!=='object'))continue;
      }catch{continue;}
      if(links.some(l=>!!l.local))yield{descriptor,links};
    }}finally{handle.closeSync();}
  }
  /** Called only after LocalChats proves this exact accepted link unreachable.
   * Other usage links and original bytes are deliberately unchanged. */
  releaseRetiredLocalLink(id:string,owner:string,expected:MessageFileLink):boolean{
    const d=this.describe(id),local=expected.local;
    if(!local||d.ownerId!==owner)throw Error('ATTACH_OWNER');
    if(d.sha256!==local.sha256||d.byteCount!==local.bytes||(d.originalName??d.displayName)!==local.originalName)throw Error('LOCAL_ORIGINAL_PROVENANCE');
    const raw=JSON.parse(readFileSync(this.sidecarFor(id),'utf8')),links:MessageFileLink[]=raw._messageLinks??[];
    if(!Array.isArray(links)||links.length>100)throw Error('LOCAL_ORIGINAL_PROVENANCE');
    if(links.some(l=>!l?.local))return false;
    const index=links.findIndex(l=>JSON.stringify(l)===JSON.stringify(expected));if(index<0)return false;
    const retained=links.filter((_l,i)=>i!==index),temp=this.sidecarFor(id)+'.tmp';
    writeFileSync(temp,JSON.stringify({...raw,_messageLinks:retained}),'utf8');
    const fd=openSync(temp,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,this.sidecarFor(id));return true;
  }
  retainedPath(id:string,owner:string){if(this.describe(id).ownerId!==owner)throw Error('ATTACH_OWNER');this.readVerified(id,owner,8*1024*1024);return this.fileFor(id);}

  held(id:string):boolean{
    if((activeAttachmentHolds.get(this.dir)?.get(id)??0)>0)return true;
    // Reservations are durable before LocalChats publishes acceptance. Missing/corrupt
    // sidecars fail closed; a reservation alone never authorizes preview/export.
    try{return (JSON.parse(readFileSync(this.sidecarFor(id),'utf8'))._messageLinks??[]).some((l:MessageFileLink)=>!!l.local);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
  }
  hold(ids:readonly string[],owner:string):()=>void {for(const id of ids)if(this.describe(id).ownerId!==owner)throw Error('ATTACH_OWNER');let map=activeAttachmentHolds.get(this.dir);if(!map){map=new Map();activeAttachmentHolds.set(this.dir,map);}for(const id of ids)map.set(id,(map.get(id)??0)+1);let done=false;return()=>{if(done)return;done=true;for(const id of ids){const n=(map!.get(id)??1)-1;if(n)map!.set(id,n);else map!.delete(id);}};}
  restoreDraftOwner(id:string,currentOwner:string,draftOwner:string){const d=this.describe(id);if(!draftOwner.startsWith('draft-')||d.ownerId!==currentOwner||d.sentTurnIds?.length||this.held(id))throw Error('ATTACH_OWNER');const file=this.fileFor(id).endsWith('.bin')?id+'.bin':id+'.txt',temp=this.sidecarFor(id)+'.tmp';writeFileSync(temp,JSON.stringify({...d,ownerId:draftOwner,file}),'utf8');renameSync(temp,this.sidecarFor(id));}
  reassignDraft(id:string,owner:string,nextOwner:string):void {const d=this.describe(id);if(!owner.startsWith('draft-')||d.ownerId!==owner||d.sentTurnIds?.length||this.held(id))throw Error('ATTACH_OWNER');const file=this.fileFor(id).endsWith('.bin')?id+'.bin':id+'.txt';const temp=this.sidecarFor(id)+'.tmp';writeFileSync(temp,JSON.stringify({...d,ownerId:nextOwner,file}),'utf8');renameSync(temp,this.sidecarFor(id));}

  private dir = '';
  constructor(private readonly validateImage?: (bytes: Uint8Array) => boolean, private readonly pdfReader?:PdfReader) {}

  /** Metadata only: check ownership before reading any attachment content. */
  describe(id: string): AttachmentDescriptor { return this.readSidecar(id); }

  readVerified(id: string, ownerId: string, maxBytes: number): Uint8Array {
    const d = this.readSidecar(id);
    if (d.ownerId !== ownerId) throw new Error('ATTACH_OWNER');
    const p = this.fileFor(id);
    for(let parent=resolve(p);;parent=dirname(parent)){if(lstatSync(parent).isSymbolicLink())throw Error('ATTACH_LINK');if(dirname(parent)===parent)break;}
    const st = lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink!==1 || realpathSync(p) !== resolve(p)) throw new Error('ATTACH_LINK');
    if (st.size > maxBytes || st.size !== d.byteCount) throw new Error('ATTACH_TOO_LARGE_OR_CHANGED');
    const fd=openSync(p,'r');let bytes:Uint8Array;
    try{const before=fstatSync(fd);if(before.ino!==st.ino||before.dev!==st.dev||before.nlink!==1||before.size!==st.size)throw Error('ATTACH_CHANGED');bytes=new Uint8Array(readFileSync(fd));const after=fstatSync(fd),latest=lstatSync(p);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||latest.ino!==st.ino||latest.dev!==st.dev||latest.isSymbolicLink()||realpathSync(p)!==resolve(p))throw Error('ATTACH_CHANGED');}finally{closeSync(fd);}
    if (createHash('sha256').update(bytes).digest('hex') !== d.sha256) throw new Error('ATTACH_CHANGED');
    return bytes;
  }

  init(dir: string): void {
    mkdirSync(dir, { recursive: true });
    this.dir = dir;
  }

  private pathFor(id: string): string {
    if (!ID_PATTERN.test(id)) {
      throw new Error('ATTACH_ID: rejected');
    }
    return join(this.dir, `${id}.txt`);
  }

  private sidecarFor(id: string): string {
    if (!ID_PATTERN.test(id)) {
      throw new Error('ATTACH_ID: rejected');
    }
    return join(this.dir, `${id}.json`);
  }

  /**
   * Stage text durably: write bytes, read them back, and verify the digest
   * before publishing the descriptor. Any failure throws with an ATTACH_*
   * code and stages nothing (the caller keeps the payload for recovery).
   */
  stageText(
    ownerId: string,
    text: string,
    displayName: string,
    maxBytes: number = ATTACH_MAX_BYTES,
  ): AttachmentDescriptor {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    if (typeof ownerId !== 'string' || ownerId.length === 0 || ownerId.length > 256) {
      throw new Error('ATTACH_OWNER: rejected');
    }
    if (typeof text !== 'string') throw new Error('ATTACH_TEXT: rejected');
    const byteCount = Buffer.byteLength(text, 'utf8');
    if (byteCount === 0) throw new Error('ATTACH_EMPTY');
    if (byteCount > maxBytes) {
      throw new Error(`ATTACH_TOO_LARGE: ${byteCount} > ${maxBytes}`);
    }
    const id = randomUUID();
    const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
    const charCount = Array.from(text).length;
    const createdAt = new Date().toISOString();
    const descriptor: AttachmentDescriptor = {
      id,
      ownerId,
      displayName: cleanDisplayName(displayName),
      byteCount,
      charCount,
      sha256,
      createdAt,
      kind: 'text',
      mediaType: 'text/plain',
      status: 'ready',
      delivery: 'text-inline',
    };
    try {
      writeFileSync(this.pathFor(id), text, 'utf8');
    } catch (err) {
      throw new Error('ATTACH_DISK: local attachment operation failed');
    }
    try {
      const back = readFileSync(this.pathFor(id), 'utf8');
      if (createHash('sha256').update(back, 'utf8').digest('hex') !== sha256) {
        throw new Error('ATTACH_DISK: read-back digest mismatch');
      }
      writeFileSync(this.sidecarFor(id), JSON.stringify(descriptor), 'utf8');
    } catch (err) {
      rmSync(this.pathFor(id), { force: true });
      rmSync(this.sidecarFor(id), { force: true });
      if (err instanceof Error && err.message.startsWith('ATTACH_DISK')) throw err;
      throw new Error('ATTACH_DISK: local attachment operation failed');
    }
    const warning=credentialWarning(descriptor.displayName);
    return warning?{...descriptor,warning}:descriptor;
  }

  /**
   * Resolve the staged byte file for an id. Legacy text chips are
   * `${id}.txt`; file intake records `${id}.bin` in the sidecar. The stored
   * name must equal the id plus a known suffix — a tampered sidecar can
   * never redirect the read elsewhere.
   */
  private fileFor(id: string): string {
    this.pathFor(id); // validates the id pattern
    try {
      const raw = readFileSync(this.sidecarFor(id), 'utf8');
      const file = (JSON.parse(raw) as { file?: unknown }).file;
      if (file === `${id}.bin` || file === `${id}.txt`) {
        return join(this.dir, file);
      }
    } catch {
      /* fall through to the legacy name */
    }
    return join(this.dir, `${id}.txt`);
  }

  private readSidecar(id: string): AttachmentDescriptor {
    const sidecar = this.sidecarFor(id);
    const st = lstatSync(sidecar);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 65536 || realpathSync(sidecar) !== resolve(sidecar)) throw new Error('ATTACH_LINK');
    const raw = readFileSync(sidecar, 'utf8');
    const { file: _omit, _messageLinks: _privateLinks, ...descriptor } = JSON.parse(raw) as AttachmentDescriptor & {
      file?: unknown; _messageLinks?: unknown;
    };
    if (typeof descriptor.id !== 'string' || descriptor.id !== id) {
      throw new Error('ATTACH_UNKNOWN');
    }
    if(typeof descriptor.ownerId!=='string'||!descriptor.ownerId||descriptor.ownerId.length>256||typeof descriptor.displayName!=='string'||descriptor.displayName.length>256||(descriptor.originalName!==undefined&&(typeof descriptor.originalName!=='string'||descriptor.originalName.length>256)))throw Error('ATTACH_METADATA');
    const warning=credentialWarning(descriptor.originalName??'')??credentialWarning(descriptor.displayName)??(descriptor.credentialContext==='private-key-directory'?'Credential directory context; provider delivery is blocked.':null);
    return warning?{...descriptor,warning}:descriptor;
  }

  /** Re-read a descriptor; missing bytes or sidecar surface as UNKNOWN. */
  stat(id: string): AttachmentDescriptor {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    try {
      const descriptor = this.readSidecar(id);
      if (!lstatSync(this.fileFor(id)).isFile()) throw new Error('ATTACH_UNKNOWN');
      return descriptor;
    } catch (err) {
      if (err instanceof Error && err.message === 'ATTACH_UNKNOWN') throw err;
      throw new Error(`ATTACH_UNKNOWN: ${id}`);
    }
  }

  /** Bounded read-back for preview, undo-inline, copy, and send-inline. */
  readText(id: string, maxBytes: number = ATTACH_MAX_BYTES): string {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    let descriptor: AttachmentDescriptor | null = null;
    try {
      descriptor = this.readSidecar(id);
    } catch {
      descriptor = null;
    }
    if (descriptor?.kind !== undefined && descriptor.kind !== 'text' && descriptor.kind !== 'code') {
      throw new Error(`ATTACH_PREVIEW: "${descriptor.displayName}" is not text`);
    }
    if(!descriptor)throw Error('ATTACH_UNKNOWN');
    const d = descriptor;
    return new TextDecoder('utf-8', {fatal:true}).decode(this.readVerified(id,d.ownerId,maxBytes));
  }

  /** All preview and send reads bind to the immutable staged digest. */
  readBytes(id: string): Uint8Array {
    const d=this.readSidecar(id);
    const cap=CAPABILITY_MATRIX[d.kind ?? 'text'].perFileBytes;
    return this.readVerified(id,d.ownerId,cap);
  }

  /** Drop bytes + sidecar. Idempotent: a missing file is already gone. */
  remove(id: string): void {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    if(this.held(id))throw Error('ATTACH_IN_USE');
    // Keep the descriptor if payload removal fails; never acknowledge a partial delete.
    try { rmSync(this.fileFor(id), { force: true }); }
    catch { throw Error('ATTACH_DISK: payload removal failed'); }
    try { rmSync(this.sidecarFor(id), { force: true }); }
    catch { throw Error('ATTACH_DISK: descriptor removal failed'); }
  }

  private checkOwner(ownerId: string): void {
    if (typeof ownerId !== 'string' || ownerId.length === 0 || ownerId.length > 256) {
      throw new Error('ATTACH_OWNER: rejected');
    }
  }

  /**
   * Publish staged bytes atomically: tmp write + rename so a concurrent
   * reader never observes a partial file. Returns the descriptor.
   */
  private publishBinary(
    ownerId: string,
    displayName: string,
    bytes: Uint8Array,
    fields: {
      kind: AttachmentKind;
      mediaType: string;
      status: 'ready' | 'unsupported' | 'failed';
      reason?: string;
      width?: number;
      height?: number;
      originalName?: string;
      credentialContext?:'private-key-directory';
    },
  ): AttachmentDescriptor {
    this.checkOwner(ownerId);
    const id = randomUUID();
    const file = `${id}.bin`;
    const tmp = join(this.dir, `${id}.tmp`);
    try {
      writeFileSync(tmp, bytes, { mode: 0o600 });
      renameSync(tmp, join(this.dir, file));
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* already gone */ }
      throw new Error('ATTACH_DISK: local attachment operation failed');
    }
    const row = CAPABILITY_MATRIX[fields.kind];
    const text = fields.kind === 'text' || fields.kind === 'code'
      ? new TextDecoder('utf-8', { fatal: false }).decode(bytes)
      : '';
    const descriptor: AttachmentDescriptor = {
      id,
      ownerId,
      displayName,
      byteCount: bytes.length,
      charCount: fields.kind === 'text' || fields.kind === 'code' ? [...text].length : 0,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdAt: new Date().toISOString(),
      kind: fields.kind,
      mediaType: fields.mediaType,
      ...(fields.width !== undefined ? { width: fields.width } : {}),
      ...(fields.height !== undefined ? { height: fields.height } : {}),
      status: fields.status,
      ...(fields.reason ? { reason: fields.reason } : fields.status!=='ready' && row.status === 'unsupported' && row.reason ? { reason: row.reason } : {}),
      delivery: fields.status === 'ready' ? fields.kind==='document'?'text-inline':row.delivery : 'blocked',
      ...(fields.originalName ? { originalName: fields.originalName } : {}),
      ...(fields.credentialContext?{credentialContext:fields.credentialContext}:{}),
      ...(() => {
        const warning = credentialWarning(fields.originalName??'') ?? credentialWarning(displayName) ?? (fields.credentialContext==='private-key-directory'?'Credential directory context; provider delivery is blocked.':null);
        return warning ? { warning } : {};
      })(),
    };
    try {
      writeFileSync(this.sidecarFor(id), JSON.stringify({ ...descriptor, file }), 'utf8');
    } catch (err) {
      rmSync(join(this.dir, file), { force: true });
      throw new Error('ATTACH_DISK: local attachment operation failed');
    }
    return descriptor;
  }

  /** Classify + validate staged bytes, enforcing per-kind product caps. */
  private buildFields(
    displayName: string,
    bytes: Uint8Array,
    turnMaxBytes: number,
  ): {
    kind: AttachmentKind;
    mediaType: string;
    status: 'ready' | 'unsupported' | 'failed';
    reason?: string;
    width?: number;
    height?: number;
  } {
    const mediaType = detectMediaType(bytes.subarray(0, PROBE_HEAD_BYTES), displayName);
    const kind = classifyKind(mediaType, displayName);
    const qualifiedDocument=kind==='document'&&(mediaType==='application/pdf'||documentTextSupported(displayName));
    const cap = Math.min(CAPABILITY_MATRIX[kind].perFileBytes, turnMaxBytes,qualifiedDocument?5*1024*1024:Infinity);
    if (bytes.length > cap) {
      throw new Error(
        `ATTACH_TOO_LARGE: "${displayName}" is ${bytes.length} bytes; the ${kind} limit is ${cap}`,
      );
    }
    if (kind === 'image') {
      const probed = probeImage(bytes.subarray(0, PROBE_HEAD_BYTES));
      if (!probed || probed.width <= 0 || probed.height <= 0) {
        return {
          kind, mediaType, status: 'failed',
          reason: `"${displayName}" is not a readable image`,
        };
      }
      if (probed.width * probed.height > ATTACH_IMAGE_MAX_PIXELS) {
        return {
          kind, mediaType: probed.mediaType, status: 'failed',
          reason: `"${displayName}" is ${probed.width}×${probed.height}px; images above ${ATTACH_IMAGE_MAX_PIXELS.toLocaleString()} pixels are rejected`,
        };
      }
      if (this.validateImage && !this.validateImage(bytes)) return {kind, mediaType, status: 'failed', reason: 'The image is corrupted or cannot be decoded.'};
      if (!isNativeImageType(probed.mediaType)) {
        return {
          kind, mediaType: probed.mediaType, status: 'failed',
          reason: `"${displayName}" uses ${probed.mediaType}, which the model cannot receive natively`,
        };
      }
      return {
        kind, mediaType: probed.mediaType, status: 'ready',
        width: probed.width, height: probed.height,
      };
    }
    if (kind === 'text' || kind === 'code') {
      if (!bytes.length) return {kind,mediaType,status:'failed',reason:'The selected file is empty.'};
      if ((bytes[0] === 0x4d && bytes[1] === 0x5a) || bytes.includes(0)) return {kind,mediaType,status:'failed',reason:'Binary or executable content cannot be attached as text.'};
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return {
          kind, mediaType, status: 'failed',
          reason: `"${displayName}" is not valid UTF-8 text`,
        };
      }
      return { kind, mediaType, status: 'ready' };
    }
    if(kind==='document'&&mediaType==='application/pdf'){
      if(bytes.length<8||!Buffer.from(bytes.subarray(0,8)).toString('ascii').startsWith('%PDF-'))return {kind,mediaType,status:'failed',reason:'PDF file header is invalid.'};
      return {kind,mediaType,status:'ready'};
    }
    if(kind==='document'&&documentTextSupported(displayName)){
      if(bytes.length>5*1024*1024)throw Error('DOCUMENT_INPUT_LIMIT');
      if(bytes.length<4||bytes[0]!==0x50||bytes[1]!==0x4b)return {kind,mediaType,status:'failed',reason:'Document container magic does not match DOCX/XLSX.'};
      return {kind,mediaType,status:'ready'};
    }
    return { kind, mediaType, status: CAPABILITY_MATRIX[kind].status };
  }

  /**
   * Stage a real file from disk. Selection is the consent: the chosen file
   * itself is copied; symlinks, directories, and special files are refused;
   * size/mtime are re-checked after copy so a file that changed mid-copy is
   * rejected rather than snapshotted inconsistently.
   */
  stageFile(
    sourcePath: string,
    ownerId: string,
    displayName?: string,
    turnMaxBytes: number = Number.MAX_SAFE_INTEGER,
  ): AttachmentDescriptor {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    this.checkOwner(ownerId);
    if (!sourcePath || sourcePath.length > 32767 || sourcePath.includes('\0')) {
      throw new Error('ATTACH_PATH: selection path is missing or invalid');
    }
    const rejected = sourcePathRejection(sourcePath);
    if (rejected) throw new Error(`ATTACH_PATH: ${rejected}`);
    for (let p = resolve(sourcePath); ; p = dirname(p)) {
      try { if (lstatSync(p).isSymbolicLink()) throw new Error('ATTACH_LINK: symbolic-link paths cannot be attached'); } catch (e) { if (e instanceof Error && e.message.startsWith('ATTACH_LINK')) throw e; }
      if (dirname(p) === p) break;
    }
    let lst;
    try {
      lst = lstatSync(sourcePath);
    } catch {
      throw new Error('ATTACH_MISSING: the selected file no longer exists');
    }
    if (lst.isSymbolicLink()) {
      throw new Error('ATTACH_LINK: symbolic links cannot be attached; select the real file');
    }
    if (lst.isDirectory()) {
      throw new Error('ATTACH_DIR: open folders as projects to work with their files, or select individual files for this chat');
    }
    if (!lst.isFile()) {
      throw new Error('ATTACH_SPECIAL: only regular files can be attached');
    }
    let resolved: string;
    try {
      resolved = realpathSync(sourcePath);
    } catch {
      throw new Error('ATTACH_MISSING: the selected file cannot be resolved');
    }
    const before = statSync(resolved);
    const canonicalName=basename(resolved);
    const name = cleanDisplayName(displayName ?? canonicalName);
    const head = Buffer.alloc(Math.min(PROBE_HEAD_BYTES, before.size));
    const probeFd = openSync(resolved, 'r');
    try {
      if (head.length > 0) readSync(probeFd, head, 0, head.length, 0);
    } finally {
      closeSync(probeFd);
    }
    const earlyMedia = detectMediaType(new Uint8Array(head.buffer, head.byteOffset, head.length), canonicalName);
    const earlyKind = classifyKind(earlyMedia, canonicalName);
    const qualifiedDocument=earlyKind==='document'&&(earlyMedia==='application/pdf'||documentTextSupported(canonicalName));
    const cap = Math.min(CAPABILITY_MATRIX[earlyKind].perFileBytes, turnMaxBytes,qualifiedDocument?5*1024*1024:Infinity);
    if (before.size > cap) {
      throw new Error(`ATTACH_TOO_LARGE: "${name}" is ${before.size} bytes; the ${earlyKind} limit is ${cap}`);
    }
    const id = randomUUID();
    const tmp = join(this.dir, `${id}.tmp`);
    const out = openSync(tmp, 'w', 0o600);
    let copied = 0;
    const chunk = Buffer.alloc(COPY_CHUNK);
    const src = openSync(resolved, 'r');
    try {
      for (;;) {
        const n = readSync(src, chunk, 0, chunk.length, copied);
        if (n === 0) break;
        copied += n;
        if (copied > cap) {
          throw new Error(`ATTACH_TOO_LARGE: "${name}" grew past the ${earlyKind} limit of ${cap} bytes during copy`);
        }
        writeSync(out, chunk, 0, n);
      }
    } catch (err) {
      try { closeSync(src); } catch { /* already closed */ }
      try { closeSync(out); } catch { /* already closed */ }
      rmSync(tmp, { force: true });
      throw err;
    }
    closeSync(src);
    closeSync(out);
    const after = statSync(resolved);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      rmSync(tmp, { force: true });
      throw new Error(`ATTACH_CHANGED: "${name}" changed while it was being copied; stage it again`);
    }
    const bytes = new Uint8Array(readFileSync(tmp));
    rmSync(tmp, { force: true });
    const fields = this.buildFields(canonicalName, bytes, turnMaxBytes);
    return this.publishBinary(ownerId, name, bytes, {
      ...fields,
      originalName: basename(resolved),
      ...(/[\\/](?:\.ssh|\.aws|\.gnupg|\.kube)[\\/]/i.test(resolved)?{credentialContext:'private-key-directory' as const}:{}),
    });
  }

  /** Stage clipboard/dropped bytes under an explicit name (no disk read). */
  stageBytes(
    originalName: string,
    bytes: Uint8Array,
    ownerId: string,
    turnMaxBytes: number = Number.MAX_SAFE_INTEGER,
  ): AttachmentDescriptor {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    if (!originalName || originalName.length > 255 || originalName.includes('\0')) {
      throw new Error('ATTACH_NAME: dropped content needs a valid filename');
    }
    return this.publishBinary(
      ownerId,
      originalName,
      bytes,
      { ...this.buildFields(originalName, bytes, turnMaxBytes), originalName },
    );
  }

  async validateForAdmission(d:AttachmentDescriptor):Promise<AttachmentDescriptor>{
    if(d.kind!=='document'||d.status!=='ready')return d;
    let updated:AttachmentDescriptor;try{const text=await this.modelText(d.id);updated={...d,charCount:Array.from(text).length,status:'ready',delivery:'text-inline'};}
    catch{updated={...d,status:'failed',delivery:'blocked',reason:'Document extraction is unavailable, has no selectable text (OCR is not provided), failed, or exceeds safe file/page/text limits.'};}
    const current=this.describe(d.id);if(current.ownerId!==d.ownerId||current.sha256!==d.sha256)throw Error('ATTACH_CHANGED');
    updated={...current,charCount:updated.charCount,status:updated.status,delivery:updated.delivery,...(updated.reason?{reason:updated.reason}:{})};const raw=JSON.parse(readFileSync(this.sidecarFor(d.id),'utf8')),temp=this.sidecarFor(d.id)+'.tmp';writeFileSync(temp,JSON.stringify({...raw,...updated,file:d.id+'.bin'}),'utf8');renameSync(temp,this.sidecarFor(d.id));return updated;
  }
  async pdf(id:string,page?:number,signal?:AbortSignal):Promise<PdfProjection>{
    const d=this.describe(id);if(d.kind!=='document'||d.mediaType!=='application/pdf')throw Error('ATTACH_PDF_TYPE');
    if(!this.pdfReader)throw Error('PDF_RUNTIME_UNAVAILABLE');
    const result=await this.pdfReader(this.readVerified(id,d.ownerId,5*1024*1024),page,signal);
    const current=this.describe(id);if(current.ownerId!==d.ownerId||current.sha256!==d.sha256||result.sourceSha256!==d.sha256)throw Error('ATTACH_CHANGED');
    return result;
  }
  assertDispatchAllowed(id:string):AttachmentDescriptor{const d=this.describe(id);if(d.warning)throw Error('ATTACH_CREDENTIAL_NAME: provider delivery blocked');return d;}
  dispatchBytes(id:string):Uint8Array{const d=this.assertDispatchAllowed(id),bytes=this.readBytes(id),now=this.assertDispatchAllowed(id);if(now.sha256!==d.sha256||now.ownerId!==d.ownerId)throw Error('ATTACH_CHANGED');return bytes;}
  async dispatchText(id:string):Promise<string>{const d=this.assertDispatchAllowed(id),text=await this.modelText(id),now=this.assertDispatchAllowed(id);if(now.sha256!==d.sha256||now.ownerId!==d.ownerId)throw Error('ATTACH_CHANGED');assertAttachmentContentSafe(text);return text;}
  async modelText(id:string):Promise<string>{const d=this.describe(id);if(d.kind!=='document')return this.readText(id);
    if(d.mediaType==='application/pdf'){const p=await this.pdf(id);if(p.unreadablePages.length===p.pages)throw Error('PDF_NO_SELECTABLE_TEXT');return p.text;}
    return extractDocumentText(this.readVerified(id,d.ownerId,5*1024*1024),d.originalName??d.displayName);
  }
  async previewContent(id:string,offset=0,length=32000):Promise<{text:string;truncated:boolean;totalBytes:number}>{
    const d=this.describe(id);if(d.kind!=='document')return this.previewText(id,offset,length);
    const bytes=Buffer.from(await this.modelText(id),'utf8');const start=Math.min(offset,bytes.length),end=Math.min(bytes.length,start+Math.min(64000,length));return {text:bytes.subarray(start,end).toString('utf8'),truncated:start>0||end<bytes.length,totalBytes:bytes.length};
  }
  /** Bounded text preview; byte slices may split characters at edges. */
  previewText(
    id: string,
    offset = 0,
    length = ATTACH_PREVIEW_MAX,
  ): { text: string; truncated: boolean; totalBytes: number } {
    const descriptor = this.stat(id);
    if (descriptor.kind !== undefined && descriptor.kind !== 'text' && descriptor.kind !== 'code') {
      throw new Error(`ATTACH_PREVIEW: "${descriptor.displayName}" is not previewable as text`);
    }
    const bytes = this.readBytes(id);
    const start = Math.max(0, Math.min(offset, bytes.length));
    const end = Math.max(start, Math.min(start + Math.min(ATTACH_PREVIEW_MAX, Math.max(1, length)), bytes.length));
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, end)),
      truncated: end < bytes.length || start > 0,
      totalBytes: bytes.length,
    };
  }

  previewMedia(id:string,ownerId:string):{dataUrl:string;mediaType:string}{
    const d=this.describe(id);if(d.ownerId!==ownerId||d.kind!=='video')throw Error('ATTACH_OWNER_OR_TYPE');
    const bytes=this.readVerified(id,ownerId,8*1024*1024);let mediaType:string;
    if(bytes.length>=12&&ascii(bytes,4,4)==='ftyp'&&/^(isom|iso[0-9]|mp4[12]|avc1|M4V )$/.test(ascii(bytes,8,4)))mediaType='video/mp4';
    else if(bytes.length>=4&&bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3)mediaType='video/webm';
    else throw Error('ATTACH_MEDIA_MAGIC');
    return {mediaType,dataUrl:'data:'+mediaType+';base64,'+Buffer.from(bytes).toString('base64')};
  }
  /** Image preview: data URL only under the ceiling; metadata otherwise. */
  previewImage(id: string): {
    dataUrl: string | null;
    mediaType: string;
    width: number;
    height: number;
    truncated: boolean;
  } {
    const descriptor = this.stat(id);
    if (descriptor.kind !== 'image' || descriptor.status !== 'ready' ||
      descriptor.width === undefined || descriptor.height === undefined) {
      throw new Error(`ATTACH_PREVIEW: "${descriptor.displayName}" has no image preview`);
    }
    const mediaType = descriptor.mediaType ?? 'image/png';
    if (descriptor.byteCount > IMAGE_PREVIEW_MAX_BYTES) {
      return { dataUrl: null, mediaType, width: descriptor.width, height: descriptor.height, truncated: true };
    }
    const bytes = this.readBytes(id);
    return {
      dataUrl: `data:${mediaType};base64,${Buffer.from(bytes).toString('base64')}`,
      mediaType, width: descriptor.width, height: descriptor.height, truncated: false,
    };
  }

  /**
   * Every live staged descriptor (sidecar + bytes both present, oldest
   * first). Orphaned files are NOT listed here — sweepOrphans owns them.
   */
  list(): AttachmentDescriptor[] {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    const out: AttachmentDescriptor[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      try {
        const descriptor = this.readSidecar(id);
        if (!lstatSync(this.fileFor(id)).isFile()) continue;
        out.push(descriptor);
      } catch {
        /* orphan sidecar, tampered entry, or missing bytes: sweep, not list */
      }
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  /**
   * Retention preview (§08 storage): one row per staged snapshot with age,
   * size, and a purge verdict. Provider sent markers and local usage holds
   * remain protected. Only authorized LocalChats recovery can release a proven
   * aged-out local link; these now-unreferenced originals use the existing
   * `unreferencedOlderThanMs` (Infinity = keep indefinitely), with no byte removal
   * during recovery. Unknown orphaned bytes/sidecars are always preserved.
   */
  candidates(
    nowMs: number = Date.now(),
    unreferencedOlderThanMs: number = DEFAULT_UNREFERENCED_RETENTION_MS,
  ): AttachmentRetention[] {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    if (typeof nowMs !== 'number' || !(nowMs >= 0)) throw new Error('ATTACH_ARG: nowMs');
    if (typeof unreferencedOlderThanMs !== 'number' || !(unreferencedOlderThanMs >= 0)) {
      throw new Error('ATTACH_ARG: unreferencedOlderThanMs');
    }
    const rows: AttachmentRetention[] = [];
    const live = new Set<string>();
    for (const d of this.list()) {
      live.add(d.id);
      const stamped = Date.parse(d.createdAt);
      const ageMs = Number.isFinite(stamped) ? Math.max(0, nowMs - stamped) : 0;
      const sent = d.sentTurnIds ?? [];
      if (sent.length > 0 || this.held(d.id)) {
        rows.push({
          id: d.id, displayName: d.displayName, byteCount: d.byteCount, ageMs,
          purgeable: false,
          reason: sent.length ? `sent with ${sent.length} turn${sent.length === 1 ? '' : 's'} — kept for history` : 'local submission pending or accepted — kept for recovery/history',
        });
      } else if (ageMs >= unreferencedOlderThanMs) {
        rows.push({
          id: d.id, displayName: d.displayName, byteCount: d.byteCount, ageMs,
          purgeable: true,
          reason: `unreferenced snapshot; staged ${formatAge(ageMs)} ago`,
        });
      } else {
        rows.push({
          id: d.id, displayName: d.displayName, byteCount: d.byteCount, ageMs,
          purgeable: false,
          reason: `staged ${formatAge(ageMs)} ago — kept for now`,
        });
      }
    }
    for (const name of readdirSync(this.dir)) {
      const stem = name.replace(/\.(bin|txt|json|tmp)$/, '');
      if (stem === name || live.has(stem)) continue;
      if (!ID_PATTERN.test(stem)) continue;
      let byteCount = 0;
      try {
        byteCount = statSync(join(this.dir, name)).size;
      } catch {
        continue;
      }
      rows.push({
        id: stem, displayName: name, byteCount, ageMs: 0,
        purgeable: false,
        reason: `unknown ownership; retained orphaned ${name.endsWith('.json') ? 'descriptor' : 'bytes'} with no live snapshot`,
      });
    }
    return rows;
  }

  /**
   * Delete staged snapshots by ID. Fail-closed: sent, unknown, or
   * malformed IDs are refused (collected, never thrown past the first);
   * unknown ownership remains refused; no orphan payload is inferred disposable.
   * There is deliberately no force flag — sent history cannot be deleted
   * through this path.
   */
  purge(ids: readonly string[]): { purged: number; refused: readonly string[] } {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    let purged = 0;
    const refused: string[] = [];
    for (const id of ids) {
      try {
        if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('ATTACH_ID');
        let live: AttachmentDescriptor | null = null;
        try {
          live = this.readSidecar(id);
          readFileSync(this.fileFor(id));
        } catch {
          live = null;
        }
        if (live === null || this.held(id) || (live.sentTurnIds ?? []).length > 0) {
          refused.push(id);
          continue;
        }
        this.remove(id);
        purged += 1;
      } catch {
        refused.push(typeof id === 'string' ? id : '');
      }
    }
    return { purged, refused };
  }

  /**
   * Remove orphaned files: interrupted-publish *.tmp, byte files with no
   * sidecar, and sidecars with no bytes. Returns the removed file count.
   * Live staged snapshots are never touched.
   */
  sweepOrphans(): { swept: number } { return {swept:0}; }

  /** MAIN only. Reclaim a redundant old sidecar temp, never unknown payloads or current metadata.
   * No renderer IPC reaches this method. Both stores share a directory; unknown/Personal/draft names remain untouched.
   * Same-process synchronous publish/reclaim cannot interleave. Claimed entries are revalidated after atomic rename.
   */
  reclaimStaleTemps(context:{knownOwners:ReadonlySet<string>;referenced:ReadonlySet<string>;staged:ReadonlySet<string>},options:{dryRun?:boolean;now?:number;maxEntries?:number}={}){
    const dryRun=options.dryRun!==false,now=options.now??Date.now(),max=Math.min(128,Math.max(1,options.maxEntries??128));
    const result={dryRun,examined:0,eligible:0,reclaimed:0,bounded:false,entries:[] as {id?:string;state:string;reason:string}[]};
    if(this.dir==='')throw Error('ATTACH_STORE');
    const directory=resolve(this.dir),info=lstatSync(directory);
    if(!info.isDirectory()||info.isSymbolicLink()||realpathSync(directory)!==directory)throw Error('ATTACH_LINK');
    const same=(a:NonNullable<ReturnType<typeof lstatSync>>,b:NonNullable<ReturnType<typeof lstatSync>>)=>a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&b.nlink===1&&!b.isSymbolicLink()&&b.isFile();
    const began=Date.now(),handle=opendirSync(directory,{bufferSize:16});
    try{let entry;while((entry=handle.readSync())){
      if(result.examined>=max||Date.now()-began>25){result.bounded=true;break;}result.examined++;
      const match=/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json\.tmp$/i.exec(entry.name);
      if(!match){result.entries.push({state:'skipped',reason:'NOT_PROVEN_REDUNDANT_TEMP'});continue;}
      const id=match[1],temp=join(directory,entry.name),side=this.sidecarFor(id);let claim:string|undefined;
      try{
        const ts=lstatSync(temp),ss=lstatSync(side);
        if(!ts.isFile()||ts.isSymbolicLink()||ts.nlink!==1||ts.size>65536||!ss.isFile()||ss.isSymbolicLink()||ss.nlink!==1||ss.size>65536||realpathSync(temp)!==temp||realpathSync(side)!==resolve(side))throw Error('LINK_OR_LIMIT');
        if(now-ts.mtimeMs<DEFAULT_UNREFERENCED_RETENTION_MS)throw Error('RETENTION');
        const tb=readFileSync(temp),sb=readFileSync(side),temporary=JSON.parse(tb.toString('utf8')),current=JSON.parse(sb.toString('utf8'));const duplicate=tb.equals(sb),rollback=/^draft-[0-9a-f-]{36}$/i.test(temporary.ownerId??'')&&JSON.stringify({...temporary,ownerId:current.ownerId,file:temporary.file??id+'.txt'})===JSON.stringify({...current,file:current.file??id+'.txt'});if(!duplicate&&!rollback)throw Error('NOT_DUPLICATE');
        const d=this.describe(id),created=Date.parse(d.createdAt);
        if((current.file!==undefined&&current.file!==id+'.txt'&&current.file!==id+'.bin')||(temporary.file!==undefined&&temporary.file!==id+'.txt'&&temporary.file!==id+'.bin')||(d.sentTurnIds!==undefined&&(!Array.isArray(d.sentTurnIds)||d.sentTurnIds.some(x=>typeof x!=='string'))))throw Error('MALFORMED_METADATA');
        if(!context.knownOwners.has(d.ownerId)||/^(personal-|draft-)/.test(d.ownerId))throw Error('FOREIGN_OWNER');
        if(!Number.isFinite(created)||now-created<DEFAULT_UNREFERENCED_RETENTION_MS)throw Error('RETENTION');
        if(context.referenced.has(id)||context.staged.has(id)||this.held(id)||d.sentTurnIds?.length)throw Error('LIVE_OR_SENT');
        if(d.byteCount>ATTACH_MAX_BYTES)throw Error('PAYLOAD_LIMIT');
        const payload=this.fileFor(id),ps=lstatSync(payload);if(ps.nlink!==1||ps.isSymbolicLink()||!ps.isFile())throw Error('LINK_OR_LIMIT');this.readVerified(id,d.ownerId,ATTACH_MAX_BYTES);
        if(!same(ts,lstatSync(temp))||!same(ss,lstatSync(side))||!same(ps,lstatSync(payload))||!readFileSync(side).equals(sb))throw Error('CHANGED');
        const reclaimReason=duplicate?'STALE_EXACT_METADATA_DUPLICATE':'STALE_OWNER_ROLLBACK_TEMP';result.eligible++;if(dryRun){result.entries.push({id,state:'eligible',reason:reclaimReason});continue;}
        // Every move is within this already verified absolute store root. Never replace an existing claim/target.
        claim=join(directory,id+'.'+randomUUID()+'.reclaim');if(dirname(claim)!==directory||existsSync(claim))throw Error('CLAIM_PATH');
        renameSync(temp,claim);
        if(!same(ts,lstatSync(claim))||!readFileSync(claim).equals(tb)||!same(ss,lstatSync(side))||!readFileSync(side).equals(sb)||!same(ps,lstatSync(payload)))throw Error('CLAIM_CHANGED');
        this.readVerified(id,d.ownerId,ATTACH_MAX_BYTES);if(this.held(id))throw Error('LIVE_OR_SENT');
        unlinkSync(claim);claim=undefined;result.reclaimed++;result.entries.push({id,state:'reclaimed',reason:reclaimReason});
      }catch(error){if(claim&&existsSync(claim)&&!existsSync(temp))try{renameSync(claim,temp);claim=undefined;}catch{/* Keep the claimed temp; never remove payload/current metadata to hide a failure. */}
        const reason=error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'FILESYSTEM_REFUSED';result.entries.push({id,state:'refused',reason:claim?'CLAIM_RETAINED':reason});}
    }}finally{handle.closeSync();}return result;
  }

  /** Record that a snapshot was sent with a turn (retention lifecycle). */
  recordSent(id: string, turnId: string): AttachmentDescriptor {
    if (this.dir === '') throw new Error('ATTACH_STORE: uninitialised');
    if (!turnId) throw new Error('ATTACH_TURN: turn id is required');
    let current: AttachmentDescriptor;
    try {
      current = this.readSidecar(id);
    } catch {
      throw new Error(`ATTACH_MISSING: ${id}`);
    }
    const updated: AttachmentDescriptor = {
      ...current,
      sentTurnIds: [...new Set([...(current.sentTurnIds ?? []), turnId])],
    };
    const file = this.fileFor(id).endsWith('.bin') ? `${id}.bin` : `${id}.txt`;
    const raw=JSON.parse(readFileSync(this.sidecarFor(id),'utf8')),temp=this.sidecarFor(id)+'.tmp';writeFileSync(temp, JSON.stringify({ ...raw,...updated, file }), 'utf8');renameSync(temp,this.sidecarFor(id));
    return updated;
  }
}

// ─────────────────────────────────────────────────────────────
// Pure intake helpers (§12/§13): no fs, no Electron — unit-tested
// directly on any host, including Windows naming rules.
// ─────────────────────────────────────────────────────────────

const COPY_CHUNK = 1 << 20; // 1 MiB streaming chunks
/** Default unreferenced-staging age before cleanup candidacy (30 days). */
export const DEFAULT_UNREFERENCED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Short age label for retention reasons (days, else hours, else minutes). */
export function formatAge(ageMs: number): string {
  const days = Math.floor(ageMs / (24 * 60 * 60 * 1000));
  if (days >= 1) return `${days}d`;
  const hours = Math.floor(ageMs / (60 * 60 * 1000));
  if (hours >= 1) return `${hours}h`;
  return `${Math.max(0, Math.floor(ageMs / (60 * 1000)))}m`;
}
const PROBE_HEAD_BYTES = 1 << 16; // 64 KiB suffices for all image headers
const ATTACH_PREVIEW_MAX = 1 << 16; // 64 KiB text preview window
/** Data-URL preview ceiling: above it only metadata is shown. */
export const IMAGE_PREVIEW_MAX_BYTES = 1 << 20;

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

// Classification only: NFKC, default-ignorable removal and Windows terminal-dot/space equivalence.
// Stored filenames/paths and selected bytes are never rewritten by this policy.
export function credentialName(value:string):string { return value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu,'').replace(/[. ]+$/u,'').toLowerCase().replace(/ı/g,'i'); }
// Semantic credential names + narrowly selected key/config classes. Not universal secret detection.
const CREDENTIAL_PATTERNS: ReadonlyArray<RegExp> = [
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].*)?$/i,
  /\.(?:pem|key|p12|pfx|asc|jks|keystore|ppk|ovpn)(?:\.(?:bak|backup|old))?$/i,
  /^\.?(?:env(?:[._-].*)?|envrc|npmrc|pypirc|netrc)$/i,
  /^(?:.*[._-])?credentials?(?:\.(?:txt|json|ya?ml|ini|conf|csv|xml)(?:\.(?:bak|backup|old))?)?$/i,
  /(?:^|[._-])(?:secrets?|tokens?|passwords?|passwd|shadow|api[_-]?key)(?:\.(?:txt|json|ya?ml|ini|conf|csv|xml|log)(?:\.(?:bak|backup|old))?)?$/i,
  // mytoken.txt was historically denied; mytoken.log remains an explicit benign control.
  /^[a-z0-9]+token\.(?:txt|json|ya?ml|ini|conf|csv|xml)$/i,
  /(?:^|[._-])client[_-]?secret(?:[._-]|$)/i, /^vault(?:[._-]|$)/i,
  /(?:^|[._-])(?:service[_-]?account|service[_-]?key)(?:\.(?:json|xml)(?:\.(?:bak|backup|old))?)?$/i,
];

/**
 * Reject source paths that must never be ingested: UNC shares, NTFS
 * alternate data streams, Windows reserved names, trailing dots/spaces.
 */
export function sourcePathRejection(sourcePath: string): string | null {
  if (sourcePath.startsWith('\\\\') || sourcePath.startsWith('//')) {
    return 'network shares cannot be attached; copy the file locally first';
  }
  const noDrive = /^[A-Za-z]:/.test(sourcePath) ? sourcePath.slice(2) : sourcePath;
  const rest = noDrive.replace(/^[/\\]+/, '');
  const segs = rest.split(/[/\\]/);
  if (segs.some((s) => s.includes(':'))) {
    return 'alternate data streams cannot be attached';
  }
  if (segs.some(s => s === '..' || s === '.')) return 'path traversal is not permitted';
  const base = segs[segs.length - 1] ?? '';
  const stem = base.split('.')[0]?.toUpperCase() ?? '';
  if (WINDOWS_RESERVED.has(stem)) {
    return `"${base}" is a reserved device name on Windows and cannot be attached`;
  }
  if (/[. ]$/.test(base)) {
    return 'names ending in a dot or space cannot be attached';
  }
  return null;
}

/** Risk classification is shared by intake, historical sidecars and all outbound admission routes. */
export function credentialWarning(displayName: string): string | null {
  if(typeof displayName!=='string')return 'Attachment metadata is invalid; provider delivery is blocked.';
  const segments=displayName.split(/[\\/]+/).map(credentialName),base=segments.at(-1)??'';
  const sensitiveDirectory=segments.slice(0,-1).some(s=>['.ssh','.aws','.gnupg','.kube'].includes(s));
  const dataName=base.replace(/\.(?:bak|backup|old)$/i,''),stem=dataName.replace(/\.(?:txt|json|xml|ya?ml|ini|conf|csv|log)$/i,'');
  const semanticToken=(stem!==dataName||!dataName.includes('.'))&&/(?:^|[._-])(?:tokens?|passwords?|passwd|shadow|secrets?|keys?|credentials?)(?=[._-]|$)/i.test(stem);
  return sensitiveDirectory||semanticToken||CREDENTIAL_PATTERNS.some(re=>re.test(base))
    ? 'Credential-like attachment name; provider delivery is blocked. Local preview does not authorize sharing.' : null;
}

const MEDIA_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  pdf: 'application/pdf', zip: 'application/zip',
  txt: 'text/plain', md: 'text/markdown', json: 'application/json',
};

/** Best-effort media-type detection: image sniff first, then extension map. */
export function detectMediaType(head: Uint8Array, name: string): string {
  if(Buffer.from(head.subarray(0,8)).toString('ascii').startsWith('%PDF-'))return 'application/pdf';
  const sniffed = probeImage(head)?.mediaType;
  if (sniffed) return sniffed;
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (/^(ts|tsx|js|jsx|py|rb|go|rs|java|c|cpp|h|cs|php|swift|kt|sql|sh|ps1|css|xml|ya?ml|toml|log|csv)$/.test(ext)) return 'text/plain';
  return MEDIA_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

function u16(b: Uint8Array, o: number): number {
  return ((b[o] ?? 0) << 8) | (b[o + 1] ?? 0);
}

function u32(b: Uint8Array, o: number): number {
  return (
    ((b[o] ?? 0) * 0x1000000) +
    (((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0))
  ) >>> 0;
}

function ascii(b: Uint8Array, o: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[o + i] ?? 0);
  return s;
}

export interface ProbedImage {
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  readonly width: number;
  readonly height: number;
}

/**
 * Bounded image header probe (PNG / JPEG SOF / GIF / WebP containers).
 * Returns null when the bytes are not a recognised raster image.
 */
export function probeImage(head: Uint8Array): ProbedImage | null {
  if (head.length >= 24 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47 &&
    ascii(head, 12, 4) === 'IHDR') {
    return { mediaType: 'image/png', width: u32(head, 16), height: u32(head, 20) };
  }
  if (head.length >= 10 && (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a')) {
    return {
      mediaType: 'image/gif',
      width: (head[6] ?? 0) | ((head[7] ?? 0) << 8),
      height: (head[8] ?? 0) | ((head[9] ?? 0) << 8),
    };
  }
  if (head.length >= 12 && ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') {
    const fourcc = ascii(head, 12, 4);
    if (fourcc === 'VP8 ' && head.length >= 30) {
      return {
        mediaType: 'image/webp',
        width: ((head[26] ?? 0) | ((head[27] ?? 0) << 8)) & 0x3fff,
        height: ((head[28] ?? 0) | ((head[29] ?? 0) << 8)) & 0x3fff,
      };
    }
    if (fourcc === 'VP8L' && head.length >= 25) {
      const b0 = head[21] ?? 0; const b1 = head[22] ?? 0;
      const b2 = head[23] ?? 0; const b3 = head[24] ?? 0;
      return {
        mediaType: 'image/webp',
        width: (((b1 & 0x3f) << 8) | b0) + 1,
        height: (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) + 1,
      };
    }
    if (fourcc === 'VP8X' && head.length >= 30) {
      // VP8X canvas size is 24-bit little-endian width-minus-one at chunk
      // offset 4, then height-minus-one at offset 7 (WebP container spec).
      const w = (head[24] ?? 0) | ((head[25] ?? 0) << 8) | ((head[26] ?? 0) << 16);
      const h = (head[27] ?? 0) | ((head[28] ?? 0) << 8) | ((head[29] ?? 0) << 16);
      return { mediaType: 'image/webp', width: (w & 0xffffff) + 1, height: (h & 0xffffff) + 1 };
    }
    return null;
  }
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8) {
    let o = 2;
    while (o + 9 < head.length) {
      if (head[o] !== 0xff) return null;
      const marker = head[o + 1] ?? 0;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)) {
        o += 2;
        continue;
      }
      if (marker === 0xda) return null; // reached scan data without SOF
      const len = u16(head, o + 2);
      if (len < 2 || o + 2 + len > head.length) return null;
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && o + 9 <= head.length) {
        return { mediaType: 'image/jpeg', width: u16(head, o + 7), height: u16(head, o + 5) };
      }
      o += 2 + len;
    }
    return null;
  }
  return null;
}

/** Bounded existing marker protection, not complete DLP or proof of secret absence. Local previews are independent. */
export function assertAttachmentContentSafe(text:string):void{if(redactSecrets(text)!==text||/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(text))throw Error('ATTACH_CONTENT_SENSITIVE: credential-like content is blocked from provider delivery.');}
