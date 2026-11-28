import * as nativeFs from 'node:fs';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';

const HEADER = 128, NODE = 96, MAX_DEPTH = 256;
const HEADER_MAGIC = Buffer.from('MUXRID01'), NODE_MAGIC = Buffer.from('RIDNODE1');
const receipts = new WeakMap(), receiptScope = new AsyncLocalStorage();
const hash = (...parts) => {const h=createHash('sha256');for(const p of parts)h.update(p);return h.digest();};
const equal = (a,b) => Buffer.compare(a,b)===0;
const safeNumber = n => {if(n>BigInt(Number.MAX_SAFE_INTEGER))throw failure('RUN_ID_STORE_CORRUPT');return Number(n);};
const codeOf = error => error && typeof error==='object' ? error.code : undefined;

export class RunIdentityError extends Error {
  constructor(code, cause) {super(code, cause===undefined?undefined:{cause});this.name='RunIdentityError';this.code=code;}
}
const failure = (code,cause) => new RunIdentityError(code,cause);
function keyOf(id) {
  // UTF-16 preserves exact JS string identity, including lone surrogates. No
  // filename, locale, Unicode normalization or case folding participates.
  if(typeof id!=='string'||!id.length||id.length>1024)throw failure('RUN_ID_INVALID');
  return hash('muxcode/run-identity/v1\0',Buffer.from(id,'utf16le'));
}
function priority(key) {return hash('priority\0',key);}
function receiptFor(store,id) {
  const receipt=Object.freeze({});receipts.set(receipt,{store,id,claimed:false,entered:false,revoked:false});return receipt;
}

/**
 * A profile-wide, append-only copy-on-write treap. The live root is the disk
 * index; no lifetime key Set/cache exists. Acknowledgement follows two actual
 * fsyncSync calls: appended immutable nodes, then the checksummed root header.
 * Interrupted commits and abandoned locks are deliberately never repaired by
 * truncation or volatile fallback. See ../README.md for the durability limits.
 */
export class RunIdentityStore {
  constructor(root, options={}) {
    if(typeof root!=='string'||!root.length)throw failure('RUN_ID_STORE_UNAVAILABLE');
    this.root=resolve(root);this.fs={...nativeFs,...options.fs};this.problem=undefined;this.verified=undefined;
    this.file=join(this.root,'index.rid');this.lock=join(this.root,'reserve.lock');
    // A sibling anchor prevents a missing/deleted index directory from being
    // mistaken for a new profile. It contains only a random format/store ID.
    this.anchor=this.root+'.anchor';
  }
  _read(fd,size,position) {
    const bytes=Buffer.alloc(size);let done=0;
    while(done<size){const n=this.fs.readSync(fd,bytes,done,size-done,position+done);if(!n)throw failure('RUN_ID_STORE_CORRUPT');done+=n;}
    return bytes;
  }
  _write(fd,bytes,position) {
    let done=0;while(done<bytes.length){const n=this.fs.writeSync(fd,bytes,done,bytes.length-done,position+done);if(!n)throw failure('RUN_ID_STORE_UNAVAILABLE');done+=n;}
  }
  _header(state) {
    const out=Buffer.alloc(HEADER);HEADER_MAGIC.copy(out);out.writeUInt32LE(1,8);out.writeUInt32LE(NODE,12);state.store.copy(out,16);
    for(const [at,value] of [[32,state.root],[40,state.count],[48,state.nodes],[56,state.end]])out.writeBigUInt64LE(BigInt(value),at);
    hash(out.subarray(0,96)).copy(out,96);return out;
  }
  _state(fd,anchor) {
    const raw=this._read(fd,HEADER,0);
    if(!equal(raw.subarray(0,8),HEADER_MAGIC)||raw.readUInt32LE(8)!==1||raw.readUInt32LE(12)!==NODE||!equal(raw.subarray(96),hash(raw.subarray(0,96)))||!equal(raw.subarray(16,32),anchor))throw failure('RUN_ID_STORE_CORRUPT');
    const state={store:raw.subarray(16,32),root:safeNumber(raw.readBigUInt64LE(32)),count:safeNumber(raw.readBigUInt64LE(40)),nodes:safeNumber(raw.readBigUInt64LE(48)),end:safeNumber(raw.readBigUInt64LE(56))};
    if(state.end!==HEADER+state.nodes*NODE||this.fs.fstatSync(fd).size!==state.end||(state.count===0)!==(state.root===0)||state.count>state.nodes)throw failure('RUN_ID_STORE_CORRUPT');
    return state;
  }
  _node(fd,offset,state) {
    if(!Number.isSafeInteger(offset)||offset<HEADER||(offset-HEADER)%NODE||offset+NODE>state.end)throw failure('RUN_ID_STORE_CORRUPT');
    const raw=this._read(fd,NODE,offset);
    if(!equal(raw.subarray(0,8),NODE_MAGIC)||!equal(raw.subarray(64),hash(state.store,raw.subarray(0,64))))throw failure('RUN_ID_STORE_CORRUPT');
    const node={key:raw.subarray(8,40),left:safeNumber(raw.readBigUInt64LE(40)),right:safeNumber(raw.readBigUInt64LE(48)),size:safeNumber(raw.readBigUInt64LE(56)),offset};
    if(node.size<1||node.size>state.count+1)throw failure('RUN_ID_STORE_CORRUPT');
    for(const child of [node.left,node.right])if(child&&(child<HEADER||(child-HEADER)%NODE||child>=offset))throw failure('RUN_ID_STORE_CORRUPT');
    return node;
  }
  _verify(fd,state) {
    if(this.verified===state.store.toString('hex')+':'+state.end)return;
    // Streaming validation covers all historical immutable records, not only
    // currently reachable nodes. Memory is independent of historical count.
    for(let offset=HEADER;offset<state.end;offset+=NODE)this._node(fd,offset,state);
    const visit=(offset,low,high,parentPriority,depth)=>{
      if(!offset)return 0;if(depth>MAX_DEPTH)throw failure('RUN_ID_STORE_CORRUPT');
      const n=this._node(fd,offset,state),p=priority(n.key);
      if((low&&Buffer.compare(n.key,low)<=0)||(high&&Buffer.compare(n.key,high)>=0)||(parentPriority&&Buffer.compare(p,parentPriority)<0))throw failure('RUN_ID_STORE_CORRUPT');
      const size=1+visit(n.left,low,n.key,p,depth+1)+visit(n.right,n.key,high,p,depth+1);
      if(size!==n.size)throw failure('RUN_ID_STORE_CORRUPT');return size;
    };
    if(visit(state.root,undefined,undefined,undefined,0)!==state.count)throw failure('RUN_ID_STORE_CORRUPT');
    this.verified=state.store.toString('hex')+':'+state.end;
  }
  _open() {
    const fs=this.fs;let anchor,first=false,anchorFd;
    try {
      const st=fs.lstatSync(this.anchor);if(!st.isFile()||st.isSymbolicLink()||st.size!==16)throw failure('RUN_ID_STORE_CORRUPT');
      anchor=fs.readFileSync(this.anchor);if(anchor.length!==16)throw failure('RUN_ID_STORE_CORRUPT');
    } catch(error) {
      if(codeOf(error)!=='ENOENT')throw error;
      // Missing root is first-use only if no initialization anchor exists.
      try {fs.lstatSync(this.root);throw failure('RUN_ID_STORE_CORRUPT');}catch(rootError){if(codeOf(rootError)!=='ENOENT')throw rootError;}
      fs.mkdirSync(dirname(this.root),{recursive:true});anchor=randomBytes(16);
      anchorFd=fs.openSync(this.anchor,'wx',0o600);
      try{this._write(anchorFd,anchor,0);fs.fsyncSync(anchorFd);}finally{fs.closeSync(anchorFd);}
      first=true;fs.mkdirSync(this.root);
    }
    const rootStat=fs.lstatSync(this.root);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw failure('RUN_ID_STORE_CORRUPT');
    let lockFd;
    try{lockFd=fs.openSync(this.lock,'wx',0o600);}catch(error){if(codeOf(error)==='EEXIST')throw failure('RUN_ID_STORE_BUSY',error);throw error;}
    let fd;
    try {
      this._write(lockFd,Buffer.from(JSON.stringify({pid:process.pid,nonce:randomUUID()})),0);fs.fsyncSync(lockFd);fs.closeSync(lockFd);lockFd=undefined;
      if(first){fd=fs.openSync(this.file,'wx+',0o600);this._write(fd,this._header({store:anchor,root:0,count:0,nodes:0,end:HEADER}),0);fs.fsyncSync(fd);}
      else{const st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink())throw failure('RUN_ID_STORE_CORRUPT');fd=fs.openSync(this.file,'r+');}
      const state=this._state(fd,anchor);this._verify(fd,state);return{fd,state};
    }catch(error){if(fd!==undefined)try{fs.closeSync(fd);}catch{}if(lockFd!==undefined)try{fs.closeSync(lockFd);}catch{}throw error;}
  }
  _transaction(work) {
    if(this.problem)throw this.problem;
    let opened,success=false;
    try{opened=this._open();const result=work(opened.fd,opened.state);success=true;return result;}
    catch(error){
      if(error instanceof RunIdentityError&&(error.code==='RUN_ID_REPLAY'||error.code==='RUN_ID_INVALID'||error.code==='RUN_ID_STORE_BUSY'))throw error;
      this.problem=error instanceof RunIdentityError?error:failure('RUN_ID_STORE_UNAVAILABLE',error);throw this.problem;
    } finally {
      if(opened){const workSucceeded=success;try{this.fs.closeSync(opened.fd);}catch(error){this.problem=failure('RUN_ID_STORE_UNAVAILABLE',error);success=false;}
        // Replay is a read-only denial, and may release its owned lock. Any
        // storage error retains the lock for explicit offline inspection.
        if(success||!this.problem)try{this.fs.unlinkSync(this.lock);}catch(error){this.problem=failure('RUN_ID_STORE_UNAVAILABLE',error);}
        if(this.problem&&workSucceeded)throw this.problem;
      }
    }
  }
  reserve(id) {
    const key=keyOf(id);
    return this._transaction((fd,state)=>{
      const path=[];let offset=state.root;
      while(offset){if(path.length>=MAX_DEPTH)throw failure('RUN_ID_STORE_CORRUPT');const n=this._node(fd,offset,state),cmp=Buffer.compare(key,n.key);if(!cmp)throw failure('RUN_ID_REPLAY');path.push({node:n,left:cmp<0});offset=cmp<0?n.left:n.right;}
      const append=(k,left,right)=>{
        const position=state.end,out=Buffer.alloc(NODE);NODE_MAGIC.copy(out);k.copy(out,8);
        out.writeBigUInt64LE(BigInt(left?.offset??0),40);out.writeBigUInt64LE(BigInt(right?.offset??0),48);
        const size=1+(left?.size??0)+(right?.size??0);out.writeBigUInt64LE(BigInt(size),56);hash(state.store,out.subarray(0,64)).copy(out,64);
        this._write(fd,out,position);state.end+=NODE;state.nodes++;return{key:k,left:left?.offset??0,right:right?.offset??0,size,offset:position};
      };
      const read=at=>at?this._node(fd,at,{...state,count:state.count+1}):undefined;
      let child=append(key,undefined,undefined);
      while(path.length){const{node:n,left}=path.pop();
        if(Buffer.compare(priority(child.key),priority(n.key))<0){
          if(left){const parent=append(n.key,read(child.right),read(n.right));child=append(child.key,read(child.left),parent);}
          else{const parent=append(n.key,read(n.left),read(child.left));child=append(child.key,parent,read(child.right));}
        }else child=left?append(n.key,child,read(n.right)):append(n.key,read(n.left),child);
      }
      // Nodes are durable before a root can reference them. A torn or orphan
      // write leaves a retained lock / size mismatch; reopening never truncates.
      this.fs.fsyncSync(fd);state.root=child.offset;state.count++;this._write(fd,this._header(state),0);this.fs.fsyncSync(fd);
      this.verified=state.store.toString('hex')+':'+state.end;return receiptFor(this,id);
    });
  }
  inspect() {return this._transaction((_fd,state)=>({count:state.count,indexBytes:state.end,nodes:state.nodes,storeId:state.store.toString('hex')}));}
}

let defaultResolver,defaultStore,defaultRoot;
export function configureRunIdentityRoot(resolveRoot) {
  if(typeof resolveRoot!=='function')throw failure('RUN_ID_STORE_UNAVAILABLE');
  defaultResolver=resolveRoot;defaultStore=undefined;defaultRoot=undefined;
}
export function getDefaultRunIdentityStore() {
  const root=resolve(defaultResolver?defaultResolver():join(createRequire(typeof __filename==='string'?__filename:import.meta.url)('electron').app.getPath('userData'),'run-identity-v1'));
  if(!defaultStore||defaultRoot!==root){defaultRoot=root;defaultStore=new RunIdentityStore(root);}return defaultStore;
}
export function revokeRunIdentityReceipt(receipt) {const row=receipts.get(receipt);if(row)row.revoked=true;}
export function withRunIdentityReceipt(receipt,work,binding) {
  const row=receipts.get(receipt);
  if(!row||row.revoked||row.entered||typeof work!=='function'||(binding&&(typeof binding.sessionId!=='string'||typeof binding.owner!=='string')))throw failure('RUN_ID_RECEIPT_INVALID');
  row.entered=true;const scope={row,binding:binding?{...binding}:undefined,active:true};
  return receiptScope.run(scope,()=>{
    let result;try{result=work();}catch(error){scope.active=false;throw error;}
    if(result&&typeof result.then==='function')return Promise.resolve(result).finally(()=>{scope.active=false;});
    scope.active=false;return result;
  });
}
export function claimRunIdentity(id,fallbackStore,expectedSessionId) {
  keyOf(id);const scope=receiptScope.getStore();
  // Detached callbacks retain AsyncLocalStorage, so an expired/revoked outer
  // scope must not mint independent IDs through the fallback branch either.
  if(scope&&(!scope.active||scope.row.revoked))throw failure('RUN_ID_RECEIPT_INVALID');
  if(scope?.row.id===id){const row=scope.row;
    if(!scope.active||row.revoked||row.claimed||(scope.binding&&scope.binding.sessionId!==expectedSessionId))throw failure('RUN_ID_RECEIPT_INVALID');
    row.claimed=true;return Object.freeze({});
  }
  return(fallbackStore??getDefaultRunIdentityStore()).reserve(id);
}
