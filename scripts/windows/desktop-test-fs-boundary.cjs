'use strict';
// Curated-test accidental acquisition guard. Not a hostile-code or OS sandbox.
const nativeFs=require('node:fs'),path=require('node:path'),{fileURLToPath}=require('node:url');
const nativePromises=nativeFs.promises;
function capture(value){return Object.fromEntries(Object.keys(value).filter(k=>typeof value[k]==='function').map(k=>[k,value[k].bind(value)]));}
const original=capture(nativeFs),originalPromises=capture(nativePromises);
function createBoundary(policy,options={}){
 const io=options.io||original,pio=options.promises||originalPromises,onRefuse=options.onRefuse||(()=>{}),descriptors=new Map();
 function refused(reason){onRefuse(reason);const e=new Error('DESKTOP_TEST_FS_BOUNDARY_REFUSED: '+reason);e.code='DESKTOP_TEST_FS_BOUNDARY_REFUSED';throw e;}
 function canonical(value){
  if(value instanceof URL){if(value.protocol!=='file:')return refused('non-file URL');value=fileURLToPath(value);}
  if(Buffer.isBuffer(value)){try{value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value);}catch{return refused('invalid UTF8 path');}}
  if(typeof value!=='string'||!value||value.includes('\0')||/^(?:\\\\|\/\/|[a-z]:[^\\/])/i.test(value))return refused('path form');
  for(const part of value.split(/[\\/]/)){if(part===''||part==='.'||part==='..'||/^[a-z]:$/i.test(part))continue;if(/[ .]$/.test(part)||part.includes('~')||/^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part))return refused('device or ambiguous filename');}
  const p=path.resolve(value);
  if(/^[a-z]:[\\/]+Users(?:[\\/]|$)/i.test(p)||/(?:^|[\\/])(?:\.\.?)(?:[ .]+)(?:[\\/]|$)/.test(value)||p.slice(path.parse(p).root.length).includes(':'))return refused('private or device path');
  return p;
 }
 const within=(root,p)=>{const r=path.relative(root,p);return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
 if(policy?.schema!==1||!Array.isArray(policy.readRoots)||!Array.isArray(policy.readFiles)||!Array.isArray(policy.metadataOnly)||!Array.isArray(policy.forbiddenRoots))throw Error('Invalid test boundary policy');
 const writeRoot=canonical(policy.writeRoot),readRoots=policy.readRoots.map(canonical),readFiles=policy.readFiles.map(canonical),metadataOnly=policy.metadataOnly.map(canonical),forbidden=policy.forbiddenRoots.map(canonical),protectedFiles=(policy.protectedFiles||[]).map(canonical);
 const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 function allowed(p,mode){
  if(forbidden.some(r=>within(r,p)))return false;
  if(mode==='write'&&protectedFiles.some(f=>within(p,f)))return false;
  if(within(writeRoot,p))return true;
  if(mode==='write')return false;
  return readRoots.some(r=>within(r,p))||readFiles.some(f=>equal(f,p))||(mode==='meta'&&metadataOnly.some(f=>equal(f,p)));
 }
 function check(value,mode='read',followFinal=true,depth=0,entryOnly=false){
  if(typeof value==='number')return fd(value,mode);
  const p=canonical(value);if(!allowed(p,mode))return refused(mode+' outside selected roots');
  if(depth>32)return refused('link loop');
  const parsed=path.parse(p);let cursor=parsed.root;const parts=p.slice(cursor.length).split(path.sep).filter(Boolean);
  for(let i=0;i<parts.length;i++){
   cursor=path.join(cursor,parts[i]);let s;try{s=io.lstatSync(cursor);}catch(e){if(e.code==='ENOENT')return p;throw e;}
   if(s.isSymbolicLink()){
    if(i===parts.length-1&&!followFinal)return p;
    const target=canonical(path.resolve(path.dirname(cursor),io.readlinkSync(cursor))),rest=parts.slice(i+1);
    if(!allowed(target,mode)||!allowed(path.join(target,...rest),mode))return refused('physical link escape');
    return check(path.join(target,...rest),mode,true,depth+1,entryOnly);
   }
   if(i===parts.length-1&&mode!=='meta'&&!entryOnly&&s.isFile()&&s.nlink!==1)return refused('linked file content');
  }
  return p;
 }
 function fd(number,mode){if(!Number.isInteger(number))return refused('descriptor shape');if(number===0&&mode==='read')return number;if((number===1||number===2)&&mode==='write')return number;const pin=descriptors.get(number);if(!pin||mode==='write'&&!pin.write)return refused('unowned descriptor');check(pin.path,mode);const s=io.fstatSync(number);if(s.dev!==pin.dev||s.ino!==pin.ino||s.nlink!==1)return refused('descriptor identity');return number;}
 const writeFlags=flags=>typeof flags==='number'?(flags&(nativeFs.constants.O_WRONLY|nativeFs.constants.O_RDWR|nativeFs.constants.O_CREAT|nativeFs.constants.O_TRUNC|nativeFs.constants.O_APPEND))!==0:/[wa+]/.test(String(flags??'r'));
 function acquired(number,p,write){try{check(p,write?'write':'read');const s=io.fstatSync(number),n=io.lstatSync(p);if(!s.isFile()||s.nlink!==1||n.isSymbolicLink()||n.dev!==s.dev||n.ino!==s.ino)return refused('opened descriptor identity');descriptors.set(number,{path:p,write,dev:s.dev,ino:s.ino});return number;}catch(e){try{io.closeSync(number);}catch{}throw e;}}
 const api={},promises={};
 api.openSync=(p,flags,...rest)=>{const write=writeFlags(flags),q=check(p,write?'write':'read');return acquired(io.openSync(q,flags,...rest),q,write);};
 api.open=(p,flags,...rest)=>{const callback=rest.pop();if(typeof callback!=='function')throw new TypeError('Callback required');let q,write;try{write=writeFlags(flags);q=check(p,write?'write':'read');}catch(e){queueMicrotask(()=>callback(e));return;}return io.open(q,flags,...rest,(error,number)=>{if(error)return callback(error);try{acquired(number,q,write);}catch(e){return callback(e);}callback(null,number);});};
 promises.open=async(p,flags,...rest)=>{const write=writeFlags(flags),q=check(p,write?'write':'read'),handle=await pio.open(q,flags,...rest);acquired(handle.fd,q,write);for(const name of ['read','readv','readFile','stat','createReadStream','write','writev','writeFile','appendFile','truncate','chmod','chown','utimes','createWriteStream'])if(typeof handle[name]==='function'){const method=handle[name].bind(handle);handle[name]=(...args)=>{fd(handle.fd,/^(write|append|truncate|chmod|chown|utimes|createWrite)/.test(name)?'write':'read');return method(...args);};}const close=handle.close.bind(handle),number=handle.fd;handle.close=async()=>{try{return await close();}finally{descriptors.delete(number);}};return handle;};
 api.closeSync=number=>{try{return io.closeSync(number);}finally{descriptors.delete(number);}};
 api.close=(number,callback)=>io.close(number,error=>{descriptors.delete(number);callback(error);});
 // readFile opens/pins the descriptor before reading, so an aliased path never
 // becomes content authority just because it passed an earlier pathname check.
 api.readFileSync=(p,opts)=>{if(typeof p==='number'){fd(p,'read');return io.readFileSync(p,opts);}const flags=typeof opts==='object'&&opts?.flag!==undefined?opts.flag:'r',number=api.openSync(p,flags);try{fd(number,'read');return io.readFileSync(number,opts);}finally{api.closeSync(number);}};
 api.readFile=(p,opts,callback)=>{if(typeof opts==='function'){callback=opts;opts=undefined;}if(typeof callback!=='function')throw new TypeError('Callback required');if(typeof p==='number'){try{fd(p,'read');}catch(e){queueMicrotask(()=>callback(e));return;}return io.readFile(p,opts,callback);}const flags=typeof opts==='object'&&opts?.flag!==undefined?opts.flag:'r';api.open(p,flags,(error,number)=>{if(error)return callback(error);io.readFile(number,opts,(e,data)=>{try{fd(number,'read');}catch(x){e=x;data=undefined;}api.close(number,closeError=>callback(e||closeError,data));});});};
 promises.readFile=(p,opts)=>new Promise((yes,no)=>api.readFile(p,opts,(e,data)=>e?no(e):yes(data)));
 const specs={
  read:['readlink','readdir','opendir','glob'],meta:['stat','lstat','statfs','access','exists','realpath'],
  write:['writeFile','appendFile','mkdir','mkdtemp','rm','rmdir','unlink','truncate','chmod','chown','lchmod','lchown','utimes','lutimes'],
  descriptorRead:['read','readv','fstat'],descriptorWrite:['write','writev','ftruncate','fchmod','fchown','futimes','fsync','fdatasync']
 };
 function modeFor(name,mode,args){if(mode==='meta'&&name==='access'&&((args[1]||0)&nativeFs.constants.W_OK))return 'write';return mode;}
 // unlink removes only the selected directory entry; it never reads or mutates
 // the linked inode. Keep write-root/control/physical-ancestor checks, and keep
 // hardlink content refusal for every content operation.
 function validate(name,args,mode){const final=!['lstat','readlink','rm','rmdir','unlink'].includes(name);check(args[0],modeFor(name,mode,args),final,0,name==='unlink');if(name==='glob'&&args[1]?.cwd)check(args[1].cwd,'read');if(['readdir','opendir'].includes(name)&&args[1]?.recursive)tree(args[0]);}
 for(const [category,names]of Object.entries(specs))for(const name of names){const mode=category==='descriptorRead'?'read':category==='descriptorWrite'?'write':category;for(const suffix of ['', 'Sync']){const key=name+suffix;if(!io[key]||api[key])continue;api[key]=(...args)=>{try{validate(name,args,mode);}catch(e){const cb=args.at(-1);if(suffix===''&&typeof cb==='function'){queueMicrotask(()=>cb(e));return;}throw e;}return io[key](...args);};}if(pio[name])promises[name]=async(...args)=>{validate(name,args,mode);return pio[name](...args);};}
 function tree(p,state={count:0},depth=0){if(++state.count>20000||depth>64)return refused('recursive tree bound');check(p,'read');const s=io.lstatSync(p);if(s.isSymbolicLink())return refused('recursive source link');if(s.isDirectory())for(const name of io.readdirSync(p))tree(path.join(p,name),state,depth+1);}
 function copyPlan(source,destination){let count=0;
  const existing=(p,depth=0)=>{if(++count>20000||depth>64)return refused('copy destination bound');check(p,'write');let s;try{s=io.lstatSync(p);}catch(e){if(e.code==='ENOENT')return;throw e;}if(s.isSymbolicLink())return refused('recursive destination link');if(s.isDirectory())for(const name of io.readdirSync(p))existing(path.join(p,name),depth+1);};
  existing(destination);
  const mapped=(src,dst,depth=0)=>{if(++count>40000||depth>64)return refused('copy mapping bound');check(src,'read');check(dst,'write');const s=io.lstatSync(src);if(s.isSymbolicLink())return refused('recursive source link');if(s.isDirectory())for(const name of io.readdirSync(src))mapped(path.join(src,name),path.join(dst,name),depth+1);};
  mapped(source,destination);
 }
 for(const name of ['copyFile','cp','rename','link','symlink']){const two=args=>{if(name==='symlink'){const dest=check(args[1],'write',false),target=path.resolve(path.dirname(dest),String(args[0]));check(target,'write',false);return;}check(args[0],name==='rename'||name==='link'?'write':'read',name!=='rename');check(args[1],'write',name==='cp'||name==='copyFile');if(name==='cp')copyPlan(args[0],args[1]);};for(const suffix of['','Sync'])if(io[name+suffix])api[name+suffix]=(...args)=>{try{two(args);}catch(e){const cb=args.at(-1);if(!suffix&&typeof cb==='function'){queueMicrotask(()=>cb(e));return;}throw e;}return io[name+suffix](...args);};if(pio[name])promises[name]=async(...args)=>{two(args);return pio[name](...args);};}
 for(const [name,mode,defaultFlag]of [['createReadStream','read','r'],['createWriteStream','write','w']])api[name]=(p,opts={})=>{if(opts.fs)refused('alternate stream filesystem');const flags=opts.flags??defaultFlag,number=opts.fd===undefined?api.openSync(p,flags):fd(opts.fd,mode);if(p!==undefined&&p!==null)check(p,writeFlags(flags)?'write':mode);const stream=io[name](p,{...opts,fd:number});stream.once('close',()=>descriptors.delete(number));return stream;};
 for(const name of ['watch','watchFile','unwatchFile'])if(io[name])api[name]=(...args)=>{check(args[0],'read');return io[name](...args);};
 if(pio.watch)promises.watch=(p,...rest)=>{check(p,'read');return pio.watch(p,...rest);};
 if(io.openAsBlob)api.openAsBlob=()=>refused('unreviewed lazy blob acquisition');
 for(const name of ['realpathSync','realpath'])if(api[name]&&io[name])api[name].native=api[name];
 return {api,promises,check,within,canonical,refused,descriptors,writeRoot,policy};
}
function installBoundary(policy,options={}){const b=createBoundary(policy,options);for(const [k,v]of Object.entries(b.api))nativeFs[k]=v;for(const[k,v]of Object.entries(b.promises))nativePromises[k]=v;require('node:module').syncBuiltinESMExports();return b;}
module.exports={createBoundary,installBoundary,original,originalPromises};
