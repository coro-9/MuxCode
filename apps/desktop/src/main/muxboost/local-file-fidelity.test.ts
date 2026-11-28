import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import { RepoTools } from './tools.js';
import { displayCanonicalRead } from './local-file-content.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
function fixture(text:string|Buffer,path='note.txt'){
 const root=mkdtempSync(join(homedir(),'muxcode-fidelity-test-'));writeFileSync(join(root,path),text);
 const tools=new RepoTools({} as any,async()=>root);return {root,path,tools};
}
const cases:Record<string,string>={F1:'alpha\nbeta\ngamma\n',F2:'1: this is real content\n2: also real\n003: keep me\n',F3:'    alpha\n\tbeta\n \t gamma\n',F4_WITH:'alpha\n',F4_WITHOUT:'alpha',F4_CRLF:'alpha\r\nbeta\r\n',F4_EMPTY:'',F6:'{"tool":"WRITE_FILE","arguments":{}}\n<function name="WRITE_FILE"><param name="content">BAD</param></function>\n<tool_call>\n```python\n: literal\n'};
for(const [id,text] of Object.entries(cases))test(`${id}: canonical range preserves exact decoded source including real prefixes/newlines`,async()=>{
 const f=fixture(text);const result=await f.tools.readCanonical('p',f.path,1,120);
 assert.equal(result.text,text);assert.equal(result.hash,sha(text));assert.equal(result.encoding,'utf-8');assert.equal(result.truncated,false);
 assert.equal(JSON.parse(JSON.stringify(result)).text,text);const display=displayCanonicalRead(result);assert.match(display,/1 \| /);assert.equal(result.text,text);
});
test('F5: range keeps original CRLF and line metadata; no synthetic terminal line',async()=>{
 const f=fixture('zero\r\n  one\r\n\ttwo\r\nlast');const r=await f.tools.readCanonical('p',f.path,2,3);
 assert.equal(r.text,'  one\r\n\ttwo\r\n');assert.equal(r.lineStart,2);assert.equal(r.lineEnd,3);assert.equal(r.hash,sha('zero\r\n  one\r\n\ttwo\r\nlast'));
 assert.equal((await f.tools.readCanonical('p',f.path,4,99)).text,'last');
});
test('bounded raw read truncates only between lines and reports it; rejects oversized line/invalid UTF-8/range/traversal',async()=>{
 const f=fixture('a'.repeat(3000)+'\n'+'b'.repeat(2000)+'\n');const r=await f.tools.readCanonical('p',f.path,1,2);assert.equal(r.text,'a'.repeat(3000)+'\n');assert.equal(r.lineEnd,1);assert.equal(r.truncated,true);
 await assert.rejects(f.tools.readCanonical('p','../outside.txt'));
 await assert.rejects(f.tools.readCanonical('p',f.path,0,1));
 const long=fixture('x'.repeat(5000));await assert.rejects(long.tools.readCanonical('p',long.path),/LINE_SIZE_LIMIT/);
 const invalid=fixture(Buffer.from([255,10]));await assert.rejects(invalid.tools.readCanonical('p',invalid.path),/CANONICAL_UTF8_REQUIRED/);
});
test('legacy read()/execute() output is unchanged for provider/Eco consumers',async()=>{
 const f=fixture('alpha\r\nbeta\r\n');const old=await f.tools.read('p',f.path,1,120);assert.equal(old.text,'1: alpha\n2: beta\n3: \n');
 assert.deepEqual(await f.tools.execute('p',{tool:'read_file_range',arguments:{path:f.path,lineStart:1,lineEnd:120}}),old);
 assert.equal((await f.tools.readCanonical('p',f.path,1,120)).text,'alpha\r\nbeta\r\n');
});
test('canonical read refuses credential-like source rather than returning altered text',async()=>{
 const f=fixture('password = "synthetic-test-value"\n');await assert.rejects(f.tools.readCanonical('p',f.path),/CANONICAL_READ_REDACTION_REQUIRED/);
 assert.ok((await f.tools.read('p',f.path)).text.includes('[redacted]'));
});
async function mutate(f:ReturnType<typeof fixture>,request:unknown,changeBeforeApproval?:()=>void){
 const originalText=readFileSync(join(f.root,f.path),'utf8');
 const authority=new MuxBoostLocalActionAuthority(async()=>f.root,[]),controller=new AbortController();
 const p=authority.request(request,{projectId:'p',localConversationId:'c',runId:'r',generation:'g'},controller.signal,()=>true);
 for(let i=0;i<100&&!authority.approvals().length;i++)await new Promise(r=>setImmediate(r));
 const card=authority.approvals()[0];assert.ok(card);assert.equal(readFileSync(join(f.root,f.path),'utf8'),originalText);
 changeBeforeApproval?.();authority.decide(card.binding,'approve');return {result:await p,card};
}
for(const [id,before,after] of [
 ['one-line-newline','OLD\n','NEW\n'],['literal-prefix','1: OLD\n2: KEEP\n','1: NEW\n2: KEEP\n'],['indentation','def value():\n    if True:\n        return 0\n','def value():\n    if True:\n        return 1\n'],['no-final-newline','OLD','NEW']
] as const)test(`canonical read to approved existing patch preserves ${id}`,async()=>{
 const f=fixture(before);const r=await f.tools.readCanonical('p',f.path);const request={action:'APPLY_PATCH',relativePath:f.path,expectedOldHash:r.hash,patch:createTwoFilesPatch('a/'+f.path,'b/'+f.path,before,after),reason:'fidelity fixture'};
 const {result,card}=await mutate(f,request);assert.equal(result.status,'OK');assert.equal(card.oldHash,sha(before));assert.equal(card.newHash,sha(after));assert.ok(card.diff.includes('-'+before.split('\n').find((l,i)=>l!==after.split('\n')[i])));assert.equal(readFileSync(join(f.root,f.path),'utf8'),after);
});
test('patch after a range read preserves surrounding text and full-file hash; stale version rejected at commit',async()=>{
 const before='KEEP\nOLD\nTAIL\n',after='KEEP\nNEW\nTAIL\n',f=fixture(before);const r=await f.tools.readCanonical('p',f.path,2,2);assert.equal(r.text,'OLD\n');
 const request={action:'APPLY_PATCH',relativePath:f.path,expectedOldHash:r.hash,patch:'--- a/note.txt\n+++ b/note.txt\n@@ -2 +2 @@\n-OLD\n+NEW\n',reason:'range edit'};
 const {result}=await mutate(f,request);assert.equal(result.status,'OK');assert.equal(readFileSync(join(f.root,f.path),'utf8'),after);
 const g=fixture(before);const changed=await mutate(g,request,()=>writeFileSync(join(g.root,g.path),'CONCURRENT\n'));assert.equal(changed.result.status,'FAILED');assert.equal(changed.result.error,'ACTION_STALE_BASE');assert.equal(readFileSync(join(g.root,g.path),'utf8'),'CONCURRENT\n');
});
