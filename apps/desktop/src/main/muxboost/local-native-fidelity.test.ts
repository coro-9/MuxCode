import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync,mkdtempSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ToolLoop } from './tool-loop.js';
import { RepoTools } from './tools.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import { localNativeTools,parseLocalNativeAction } from './local-native-protocol.js';
import { prepareLocalExactEdit } from './local-exact-edit.js';
import { serializeLocalToolResult } from './local-file-content.js';
const call=(name:string,args:unknown)=>({role:'assistant',content:'',tool_calls:[{type:'function',id:'call_1',function:{name,arguments:JSON.stringify(args)}}]});
const read={path:'note.txt',lineStart:1,lineEnd:120},write={relativePath:'note.txt',expectedOldText:'OLD',replacementText:'NEW',reason:'requested edit'};
test('acceptance belts expose only active native definitions with closed schemas',()=>{
 for(const [belt,names] of [['READ_ONLY',['read_file_range']],['EDIT_ONLY',['replace_text']],['READ_EDIT',['read_file_range','replace_text']],['PYTHON_EDIT_TEST',['read_file_range','replace_text','run_python_tests']]] as const){const tools=localNativeTools(belt,true,true);assert.deepEqual(tools.map(t=>t.function.name),names);assert.ok(tools.every(t=>t.function.parameters.additionalProperties===false));}
 assert.equal(localNativeTools('EDIT_ONLY',false,false).length,0);assert.equal(localNativeTools('PYTHON_EDIT_TEST',false,false).length,1);assert.throws(()=>localNativeTools('UNKNOWN' as any,true,true));
});
test('only actual assistant tool calls can execute; literal XML/JSON/prose remain inert',()=>{
 for(const content of ['<tool_call>replace_text</tool_call>','<function name="replace_text"><param name="content">BAD</param></function>','<function><param></function>','{"tool":"replace_text"}','I will edit.']){
  assert.equal(parseLocalNativeAction({role:'assistant',content},['replace_text']),null);
  assert.throws(()=>parseLocalNativeAction({role:'tool',content,tool_calls:call('replace_text',write).tool_calls},['replace_text']),/ASSISTANT_TOOL_CHANNEL/);
 }
 assert.equal(parseLocalNativeAction(call('replace_text',write),['replace_text'])?.arguments.replacementText,'NEW');
});
test('unknown/unoffered tool, malformed args, shell args, duplicate calls and oversize fail closed',()=>{
 for(const m of [call('shell',{command:'x'}),call('replace_text',{...write,command:'x'}),call('replace_text',{...write,replacementText:'x'.repeat(50000)}),call('read_file_range',{path:'note.txt'}),call('run_python_tests',{command:'x'}),{...call('replace_text',write),tool_calls:[{},{}]}])assert.throws(()=>parseLocalNativeAction(m,['shell','replace_text','read_file_range','run_python_tests']));
 const malformed=call('replace_text',write);malformed.tool_calls[0].function.arguments='{';assert.throws(()=>parseLocalNativeAction(malformed,['replace_text']));assert.throws(()=>parseLocalNativeAction(call('replace_text',write),['read_file_range']));
});
test('large diagnostics stay valid JSON; canonical source is never silently clipped',()=>{
 const r=JSON.parse(serializeLocalToolResult({status:'FAILED',stderr:'x'.repeat(15000)}));assert.equal(r.status,'FAILED');assert.equal(r.outputTruncated,true);assert.equal(r.stderr.length,1500);
 assert.throws(()=>serializeLocalToolResult({encoding:'utf-8',text:'x'.repeat(12000)}),/LIMIT/);
});
function fixture(outputs:any[],text='1: apple\n2: banana\n',hook=()=>{}){
 const root=mkdtempSync(join(homedir(),'muxcode-native-fidelity-'));writeFileSync(join(root,'note.txt'),text);
 const requests:any[]=[],events:any[]=[];const runtime:any={complete:async(id:unknown,gpu:unknown,messages:unknown,options:any)=>{requests.push(structuredClone({id,gpu,messages,options:{...options,signal:undefined}}));hook();return {choices:[{finish_reason:'stop',message:outputs.shift()??{role:'assistant',content:'Done'}}]};}};
 const repo=new RepoTools({} as any,async()=>root),loop=new ToolLoop(runtime,repo,e=>events.push(e));repo.list=async()=>({files:['note.txt'],truncated:false});
 return {root,requests,events,loop,repo};
}
test('real canonical read reaches next native turn without display leakage or action from file XML',async()=>{
 const text='1: apple\n2: banana\n<tool_call>BAD</tool_call>\n',f=fixture([call('read_file_range',read),{role:'assistant',content:'Done'}],text);let actions=0;
 const flow=await f.loop.highAgentRead(false,'p','read',new AbortController().signal,async()=>{actions++;return {} as any;},null,null,null,undefined,{belt:'READ_EDIT',current:()=>true});
 const wire=f.requests[1].messages.find((x:any)=>x.role==='tool');assert.equal(JSON.parse(wire.content).text,text);assert.equal(actions,0);
 assert.match(f.events.find(e=>e.tool==='read_file_range'&&e.status==='complete').detail,/1 \| 1: apple/);assert.ok(!flow.evidence.includes('1 | 1: apple'));
 assert.equal(f.requests[0].options.schema,undefined);assert.equal(f.requests[0].options.tools.length,2);assert.equal(f.requests[1].messages[2].tool_calls[0].function.name,'read_file_range');
});
test('read edit test uses same loop and retains full mutation args and Host test receipt',async()=>{
 const f=fixture([call('read_file_range',read),call('replace_text',write),call('run_python_tests',{}),{role:'assistant',content:'Done'}],'OLD\n');const ops:string[]=[];
 await f.loop.highAgentRead(false,'p','edit and test',new AbortController().signal,async()=>{ops.push('EDIT');return {status:'OK',binding:{relativePath:'note.txt'}} as any;},null,null,null,undefined,{belt:'PYTHON_EDIT_TEST',current:()=>true,runPythonTests:async()=>{ops.push('TEST');return {status:'OK',exitCode:0};}});
 assert.deepEqual(ops,['EDIT','TEST']);assert.equal(JSON.parse(f.requests[2].messages[4].tool_calls[0].function.arguments).replacementText,'NEW');assert.ok(f.requests[3].messages.some((x:any)=>x.role==='tool'&&x.content.includes('"exitCode":0')));
});
for(const mode of ['Stop','stale'])test(`${mode} after native response fences mutation`,async()=>{
 const controller=new AbortController();let current=true,actions=0;const f=fixture([call('replace_text',write)],'OLD\n',()=>{if(mode==='Stop')controller.abort();else current=false;});
 await assert.rejects(f.loop.highAgentRead(false,'p','edit',controller.signal,async()=>{actions++;return {} as any;},null,null,null,undefined,{belt:'EDIT_ONLY',current:()=>current}));assert.equal(actions,0);
});
test('approval binding, Stop and stale generation retain real Host authority',async()=>{
 for(const mode of ['binding','Stop','stale']){
  const f=fixture([],'OLD\n'),authority=new MuxBoostLocalActionAuthority(async()=>f.root,[]),controller=new AbortController();let current=true;
  const pending=authority.request(await prepareLocalExactEdit(f.repo,'p',write),{projectId:'p',localConversationId:'c',runId:'r',generation:'g'},controller.signal,()=>current);
  for(let n=0;n<100&&!authority.approvals().length;n++)await new Promise(r=>setImmediate(r));const card=authority.approvals()[0];assert.ok(card);assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),'OLD\n');
  if(mode==='binding')assert.throws(()=>authority.decide({...card.binding,runId:'wrong'},'approve'));
  if(mode==='stale'){current=false;assert.throws(()=>authority.decide(card.binding,'approve'));}
  controller.abort();assert.equal((await pending).status,'CANCELLED');assert.equal(readFileSync(join(f.root,'note.txt'),'utf8'),'OLD\n');
 }
});
test('legacy caller retains JSON request and cannot combine native with amplification',async()=>{
 const f=fixture([{role:'assistant',content:'{"tool":"answer","arguments":{}}'}]);await f.loop.highAgentRead(false,'p','read',new AbortController().signal);assert.ok(f.requests[0].options.schema);assert.equal(f.requests[0].options.tools,undefined);
 await assert.rejects(f.loop.highAgentRead(false,'p','read',new AbortController().signal,undefined,null,null,null,{} as any,{belt:'READ_ONLY',current:()=>true}),/MODE_CONFLICT/);
});
