// Stable distributed JSON; actual execution time belongs to the external receipt.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex');
function need(ok,message){if(!ok)throw Error('RELEASE_MANIFEST: '+message);}
// This manifest uses JSON strings, booleans, null, and safe integer counts only.
// Parse explicitly so duplicate keys and lossy number tokens cannot be hidden by JSON.parse.
export function parseManifestJson(text){
 let at=0,count=0;const space=()=>{while(/[ \t\r\n]/.test(text[at]??'!'))at++;};
 const string=()=>{need(text[at]==='"','JSON string required');const start=at++;while(at<text.length){const c=text[at++];if(c==='"')return JSON.parse(text.slice(start,at));if(c==='\\')at++;}throw Error('RELEASE_MANIFEST: incomplete string');};
 const value=depth=>{need(depth<=40&&++count<=100000,'JSON structure limit');space();const c=text[at];
  if(c==='"')return string();
  if(c==='{'){at++;space();const result={},keys=new Set();if(text[at]==='}'){at++;return result;}while(true){space();const key=string();need(!keys.has(key),'duplicate JSON key');keys.add(key);space();need(text[at++]===':','JSON colon required');const v=value(depth+1);Object.defineProperty(result,key,{value:v,enumerable:true,writable:true,configurable:true});space();const delimiter=text[at++];if(delimiter==='}')return result;need(delimiter===',','JSON object separator required');}}
  if(c==='['){at++;space();const result=[];if(text[at]===']'){at++;return result;}while(true){result.push(value(depth+1));space();const delimiter=text[at++];if(delimiter===']')return result;need(delimiter===',','JSON array separator required');}}
  for(const [word,v]of [['true',true],['false',false],['null',null]])if(text.startsWith(word,at)){at+=word.length;return v;}
  const start=at;while(at<text.length&&!/[ \t\r\n,\]}]/.test(text[at]))at++;const token=text.slice(start,at);need(/^-?(0|[1-9][0-9]*)$/.test(token),'safe integer JSON token required');const n=Number(token);need(Number.isSafeInteger(n)&&!Object.is(n,-0),'lossy JSON number');return n;
 };
 const result=value(0);space();need(at===text.length,'trailing JSON content');return result;
}
export function stableReleaseJson(value){
 need(value&&Object.getPrototypeOf(value)===Object.prototype&&!Array.isArray(value),'plain object required');
 need(!Object.hasOwn(value,'buildTimestampUtc'),'execution timestamp must be recorded externally');
 const seen=new Set();let count=0;
 const visit=(v,depth)=>{
  need(depth<=40&&++count<=100000,'structure limit');
  if(v===null||typeof v==='string'||typeof v==='boolean')return JSON.stringify(v);
  if(typeof v==='number'){need(Number.isSafeInteger(v)&&!Object.is(v,-0),'safe integer required');return JSON.stringify(v);}
  need(v&&typeof v==='object'&&!seen.has(v),'unsupported value or cycle');seen.add(v);
  let result;
  if(Array.isArray(v)){need(Object.getPrototypeOf(v)===Array.prototype&&Reflect.ownKeys(v).length===v.length+1,'plain dense array required');const values=[];for(let i=0;i<v.length;i++){const d=Object.getOwnPropertyDescriptor(v,String(i));need(d&&d.enumerable&&Object.hasOwn(d,'value'),'array data index required');values.push(visit(d.value,depth+1));}result='['+values.join(',')+']';}
  else{need(Object.getPrototypeOf(v)===Object.prototype,'plain nested object required');need(Reflect.ownKeys(v).length===Object.keys(v).length,'enumerable string keys required');result='{'+Object.keys(v).sort().map(key=>{const d=Object.getOwnPropertyDescriptor(v,key);need(d&&Object.hasOwn(d,'value'),'data property required');return JSON.stringify(key)+':'+visit(d.value,depth+1);}).join(',')+'}';}
  seen.delete(v);return result;
 };
 const bytes=Buffer.from(visit(value,0)+'\n','utf8');need(bytes.length<=4*1024*1024,'byte limit');return bytes;
}
function physical(file,exists){need(path.isAbsolute(file)&&path.resolve(file)===file,'canonical absolute path required');const pins=[];let current=file,initial=null;while(true){if(current!==file||exists){const s=fs.lstatSync(current,{bigint:true});need(!s.isSymbolicLink(),'linked path');if(current===file){need(s.isFile()&&s.nlink===1n,'single physical file required');initial=s;}else{need(s.isDirectory(),'physical directory required');pins.push({path:current,dev:s.dev,ino:s.ino});}}const parent=path.dirname(current);if(parent===current)break;current=parent;}return {parents:pins,initial};}
function sameFile(a,b){return a.isFile()&&b.isFile()&&b.nlink===1n&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);}
function unchanged(io){for(const p of io.parents){const s=fs.lstatSync(p.path,{bigint:true});need(s.isDirectory()&&!s.isSymbolicLink()&&s.dev===p.dev&&s.ino===p.ino,'ancestor changed');}const named=fs.lstatSync(io.file,{bigint:true});need(!named.isSymbolicLink()&&sameFile(io.stat,named)&&sameFile(io.stat,fs.fstatSync(io.fd,{bigint:true})),'file identity changed');}
function bytesOf(io){unchanged(io);need(io.stat.size<=4n*1024n*1024n,'input byte limit');const bytes=Buffer.alloc(Number(io.stat.size));let at=0;while(at<bytes.length){const n=fs.readSync(io.fd,bytes,at,bytes.length-at,at);need(n>0,'short read');at+=n;}unchanged(io);return bytes;}
export function writeReleaseManifest({input,output,receipt}){
 const parents=new Map([input,output,receipt].map(p=>[p,physical(p,p===input)]));
 need(new Set([input,output,receipt]).size===3&&!fs.existsSync(output)&&!fs.existsSync(receipt),'fresh distinct outputs required');
 const handles=[];
 const open=(file,flags)=>{const fd=fs.openSync(file,flags),pin=parents.get(file),io={file,fd,parents:pin.parents,stat:pin.initial??fs.fstatSync(fd,{bigint:true})};handles.push(io);unchanged(io);return io;};
 const write=(file,bytes)=>{const io=open(file,'wx+');let at=0;while(at<bytes.length){const n=fs.writeSync(io.fd,bytes,at,bytes.length-at,at);need(n>0,'short write');at+=n;}fs.fsyncSync(io.fd);io.stat=fs.fstatSync(io.fd,{bigint:true});need(bytesOf(io).equals(bytes),'output readback mismatch');return io;};
 try{const source=open(input,'r'),raw=bytesOf(source),text=raw.toString('utf8');need(Buffer.from(text,'utf8').equals(raw),'UTF-8 required');const value=parseManifestJson(text.startsWith('\uFEFF')?text.slice(1):text),out=stableReleaseJson(value),written=write(output,out);
  const result={utc:new Date().toISOString(),scope:'EXTERNAL_MANIFEST_GENERATION_RECEIPT_NOT_DISTRIBUTED',inputSha256:sha(raw),outputSha256:sha(out),bytes:out.length,serialization:'UTF8_NO_BOM_ORDINAL_OBJECT_KEYS_ARRAY_ORDER_PRESERVED_ONE_LF',executionTimestampInDistributedManifest:false},record=Buffer.from(JSON.stringify(result,null,2)+'\n'),recorded=write(receipt,record);
  for(const [io,expected]of [[source,raw],[written,out],[recorded,record]])need(bytesOf(io).equals(expected),'final content changed');
  for(const io of handles)unchanged(io);return result;
 }finally{for(const io of handles.reverse())fs.closeSync(io.fd);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{need(process.argv.length===5,'usage: input output receipt');console.log(JSON.stringify(writeReleaseManifest({input:process.argv[2],output:process.argv[3],receipt:process.argv[4]})));}catch(error){console.error(String(error));process.exitCode=1;}}
