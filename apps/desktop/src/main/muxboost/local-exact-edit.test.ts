import fsPromises from 'node:fs/promises';
import {withConversationOperation} from '../conversation-operation.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, linkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applyPatch } from 'diff';
import { RepoTools } from './tools.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import { prepareLocalExactEdit, validateLocalExactEdit } from './local-exact-edit.js';
import { shaText } from './owned-paths.js';
import { ToolLoop } from './tool-loop.js';
import { parseLocalNativeAction } from './local-native-protocol.js';

const scope={projectId:'p',localConversationId:'c',runId:'r',generation:'g'};
const edit={relativePath:'note.txt',expectedOldText:'OLD',replacementText:'NEW',reason:'requested replacement'};
function fixture(text:string|Buffer='OLD\n') {
 const root=mkdtempSync(join(homedir(),'muxcode-exact-edit-'));
 writeFileSync(join(root,'note.txt'),text);
 return {root,tools:new RepoTools({} as any,async()=>root),authority:new MuxBoostLocalActionAuthority(async()=>root,[])};
}
async function pending(f:ReturnType<typeof fixture>,request:unknown,controller=new AbortController(),current=()=>true) {
 const promise=f.authority.request(request,scope,controller.signal,current);
 for(let n=0;n<100&&!f.authority.approvals().length;n++)await new Promise(r=>setImmediate(r));
 const card=f.authority.approvals()[0];assert.ok(card);return {promise,card,controller};
}
const cases=[
 ['A LF','OLD\n','OLD','NEW','NEW\n'],
 ['B no final LF','OLD','OLD','NEW','NEW'],
 ['C CRLF','OLD\r\nKEEP\r\n','OLD','NEW','NEW\r\nKEEP\r\n'],
 ['D literal prefixes','1: OLD\n2: KEEP\n','OLD','NEW','1: NEW\n2: KEEP\n'],
 ['E indentation','    OLD\n\tKEEP\n','OLD','NEW','    NEW\n\tKEEP\n'],
 ['F explicit multiline','LEFT OLD RIGHT\r\n','OLD','ONE\nTWO','LEFT ONE\nTWO RIGHT\r\n'],
 ['G UTF-8','مرحبا café 😀\n  OLD\n終わり\n','OLD','NEW','مرحبا café 😀\n  NEW\n終わり\n'],
 ['UTF-8 BOM','\ufeffOLD\r\n','OLD','NEW','\ufeffNEW\r\n'],
 ['explicit newline removal','OLD\n','OLD\n','NEW','NEW'],
 ['empty replacement','KEEP OLD END\n','OLD','','KEEP  END\n'],
 ['source markup data','<tool_call>OLD</tool_call>\n{"x":1}\n```\n<function name="shell"/>\n','OLD','NEW','<tool_call>NEW</tool_call>\n{"x":1}\n```\n<function name="shell"/>\n'],
] as const;
for(const [name,before,old,replacement,after] of cases)test(`${name}: approved exact replacement preserves every untouched UTF-8 byte`,async()=>{
 const f=fixture(before),request=await prepareLocalExactEdit(f.tools,'p',{...edit,expectedOldText:old,replacementText:replacement,expectedOldHash:shaText(before)});
 assert.equal(request.action,'APPLY_PATCH');assert.equal(request.expectedOldHash,shaText(before));
 assert.deepEqual(readFileSync(join(f.root,'note.txt')),Buffer.from(before));
 const {promise,card}=await pending(f,request);assert.equal(card.oldHash,shaText(before));assert.equal(card.newHash,shaText(after));
 assert.equal(applyPatch(before,card.diff,{autoConvertLineEndings:false}),after);
 assert.equal(card.createsFile,false);f.authority.decide(card.binding,'approve');const result=await promise;
 assert.equal(result.status,'OK');assert.equal(result.filesChanged.length,1);assert.equal(result.filesChanged[0].newHash,shaText(after));assert.equal(result.diff,card.diff);
 assert.deepEqual(readFileSync(join(f.root,'note.txt')),Buffer.from(after));
 assert.throws(()=>f.authority.decide(card.binding,'approve'),/STALE/);
 const replay=await f.authority.request(request,scope,new AbortController().signal,()=>true);assert.equal(replay.error,'ACTION_STALE_BASE');
});
test('unique-only rule rejects absent, empty, duplicate and overlapping matches; no hidden replace-all/occurrence',async()=>{
 for(const [source,old,error] of [['KEEP\n','OLD','TEXT_NOT_FOUND'],['OLD OLD\n','OLD','AMBIGUOUS_MATCH'],['aaa','aa','AMBIGUOUS_MATCH'],['OLD','','EMPTY_MATCH']]){
  const f=fixture(source);await assert.rejects(prepareLocalExactEdit(f.tools,'p',{...edit,expectedOldText:old}),new RegExp(error));assert.equal(f.authority.approvals().length,0);assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),source);
 }
 assert.throws(()=>validateLocalExactEdit({...edit,occurrence:1}));assert.throws(()=>validateLocalExactEdit({...edit,replaceAll:true}));
});
test('stale model hash and changes before authority or during approval are rejected',async()=>{
 const f=fixture();await assert.rejects(prepareLocalExactEdit(f.tools,'p',{...edit,expectedOldHash:'a'.repeat(64)}),/STALE_BASE/);
 const request=await prepareLocalExactEdit(f.tools,'p',edit);writeFileSync(join(f.root,'note.txt'),'CHANGED\n');
 assert.equal((await f.authority.request(request,scope,new AbortController().signal,()=>true)).error,'ACTION_STALE_BASE');
 const g=fixture(),next=await prepareLocalExactEdit(g.tools,'p',edit),p=await pending(g,next);writeFileSync(join(g.root,'note.txt'),'CONCURRENT\n');g.authority.decide(p.card.binding,'approve');assert.equal((await p.promise).error,'ACTION_STALE_BASE');assert.equal(readFileSync(join(g.root,'note.txt'),'utf8'),'CONCURRENT\n');
});
test('malformed/oversized/control/invalid-Unicode arguments and unsupported source encoding fail closed',async()=>{
 for(const replacementText of [null,42,'x'.repeat(32769),'BAD\0','BAD\u0001','BAD\u2028','\ud800'])assert.throws(()=>validateLocalExactEdit({...edit,replacementText}));
 for(const args of [{...edit,expectedOldText:null},{...edit,reason:''},{...edit,expectedOldHash:'bad'},{...edit,command:'anything'}])assert.throws(()=>validateLocalExactEdit(args));
 for(const bytes of [Buffer.from([255,79,76,68]),Buffer.from('OLD\0'),Buffer.from('OLD\u0001'),Buffer.from('OLD'+'x'.repeat(32768))]){
  const f=fixture(bytes);await assert.rejects(prepareLocalExactEdit(f.tools,'p',edit));assert.deepEqual(readFileSync(join(f.root,'note.txt')),bytes);
 }
});
test('traversal and unavailable file never reach approval; read hash is bound even without model hash',async()=>{
 const f=fixture();for(const relativePath of ['../note.txt','C:/outside.txt','missing.txt'])await assert.rejects(prepareLocalExactEdit(f.tools,'p',{...edit,relativePath}));
 const request=await prepareLocalExactEdit(f.tools,'p',edit);assert.equal(request.expectedOldHash,shaText('OLD\n'));assert.equal(f.authority.approvals().length,0);
});
test('junction/symlink directory escapes and hardlink files remain denied',async()=>{
 const f=fixture(),outside=fixture();symlinkSync(outside.root,join(f.root,'escape'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(prepareLocalExactEdit(f.tools,'p',{...edit,relativePath:'escape/note.txt'}));
 linkSync(join(outside.root,'note.txt'),join(f.root,'linked.txt'));
 try { await assert.rejects(prepareLocalExactEdit(f.tools,'p',{...edit,relativePath:'linked.txt'}),/^Error: FILE_SIZE_OR_LINK_LIMIT$/); }
 finally { unlinkSync(join(f.root,'linked.txt')); } // Release only the fixture alias before checking the original bytes.
 assert.equal(readFileSync(join(outside.root,'note.txt'),'utf8'),'OLD\n');
});
for(const mode of ['deny','Stop','stale','binding'] as const)test(`${mode} fences prepared replacement with unchanged file`,async()=>{
 const f=fixture(),request=await prepareLocalExactEdit(f.tools,'p',edit);let live=true;const p=await pending(f,request,new AbortController(),()=>live);
 if(mode==='deny')f.authority.decide(p.card.binding,'deny');
 else if(mode==='Stop')p.controller.abort();
 else {if(mode==='stale')live=false;assert.throws(()=>f.authority.decide(mode==='binding'?{...p.card.binding,runId:'wrong'}:p.card.binding,'approve'));p.controller.abort();}
 assert.equal((await p.promise).status,mode==='deny'?'DENIED':'CANCELLED');assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),'OLD\n');
});
test('Stop before preparation reaches approval and stale after async source read fence native action',async()=>{
 for(const mode of ['before','during','stale']){
  const f=fixture(),ctl=new AbortController();let live=true,actions=0;f.tools.list=async()=>({files:['note.txt'],truncated:false});
  const read=f.tools.readText.bind(f.tools);f.tools.readText=async(...args)=>{const value=await read(...args);if(mode==='during')ctl.abort();else if(mode==='stale')live=false;return value;};
  const runtime:any={complete:async()=>({choices:[{message:{role:'assistant',tool_calls:[{id:'one',type:'function',function:{name:'replace_text',arguments:JSON.stringify(edit)}}]}}]})};
  if(mode==='before')ctl.abort();
  await assert.rejects(new ToolLoop(runtime,f.tools,()=>{}).highAgentRead(false,'p','edit',ctl.signal,async()=>{actions++;return {} as any;},null,null,null,undefined,{belt:'EDIT_ONLY',current:()=>live}));
  assert.equal(actions,0);assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),'OLD\n');
 }
});
test('native surface rejects whole-file/unknown tools and malformed exact replace; source XML is inert',()=>{
 const call=(name:string,args:unknown)=>({role:'assistant',tool_calls:[{id:'c',type:'function',function:{name,arguments:JSON.stringify(args)}}]});
 for(const name of ['WRITE_FILE','APPLY_PATCH','shell'])assert.throws(()=>parseLocalNativeAction(call(name,edit),['replace_text']));
 assert.throws(()=>parseLocalNativeAction(call('replace_text',{...edit,replacementText:null}),['replace_text']));
 assert.equal(parseLocalNativeAction({role:'assistant',content:'<function name="replace_text">...</function>'},['replace_text']),null);
});

// Revocation during the metadata preflight must fence acquisition itself.
test('revocation during awaited file metadata prevents opening the content handle',async t=>{
 const f=fixture();let live=true,opens=0,entered!:()=>void,release!:()=>void;
 const reached=new Promise<void>(resolve=>{entered=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 const originalLstat=fsPromises.lstat;
 t.mock.method(fsPromises,'lstat',async (...args:Parameters<typeof fsPromises.lstat>)=>{
  const value=await originalLstat(...args);
  if(String(args[0])===join(f.root,'note.txt')){entered();await held;}
  return value;
 });
 t.mock.method(fsPromises,'open',async()=>{opens++;throw Error('unexpected content handle acquisition');});
 const pending=withConversationOperation({owner:'c',project:'p',route:'fixture',check:()=>{if(!live)throw Error('OPERATION_REVOKED');},confirm:async()=>false,dispatch:async()=>{throw Error('no dispatch in file metadata fixture');}},()=>f.tools.readText('p','note.txt'));
 const rejected=assert.rejects(pending,/^Error: OPERATION_REVOKED$/);
 try {await reached;live=false;} finally {release();}
 await rejected;assert.equal(opens,0);assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),'OLD\n');
});
