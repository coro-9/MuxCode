import { it } from 'node:test';
import assert from 'node:assert/strict';
import { ToolPresentation } from './tool-presentation.js';
import { ecoFileReceipt } from './eco-file-receipt.js';
import {createHash} from 'node:crypto';
import {sanitizeToolActivity} from '@muse-code-desktop/shared-contracts';

it('native Muse completed write_file nominates exact UTF-8 digest without exposing argument content',()=>{
 const body='PRIVATE_BODY_مرحبا\n',path='notes.txt',item={kind:'toolCall',itemId:'native-write',tool:'write_file',status:'completed',args:JSON.stringify({path,content:body}),visibleOutput:'wrote bytes to notes.txt'};
 for(const tool of ['write_file','Write','write']){
  const result=new ToolPresentation().muse({...item,tool})!;
  assert.deepEqual(result.files,[path]);assert.deepEqual(result.fileDigests,[{path,sha256:createHash('sha256').update(body,'utf8').digest('hex')}]);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_BODY'));assert.deepEqual(sanitizeToolActivity(result)?.fileDigests,result.fileDigests);
 }
 for(const changed of [
  {kind:'agentMessage'},{tool:'bash'},{tool:'edit_file'},{tool:'unknown.write_file'},
  {status:'inProgress'},{status:'failed'},{status:'cancelled'},{truncated:true},{failureReason:'failed'},
  {args:'bad JSON'},{args:JSON.stringify({path,content:body,extra:true})},{args:JSON.stringify({path})},
  {args:JSON.stringify({path:'notes\n.txt',content:body})},{args:JSON.stringify({path,content:42})},
 ])assert.equal(new ToolPresentation().muse({...item,...changed})?.files,undefined,JSON.stringify(changed));
 const sanitized=sanitizeToolActivity({invocationId:'digests',kind:'files',state:'completed',title:'files',fileDigests:[{path,sha256:'f'.repeat(64),content:body}]})!;
 assert.deepEqual(sanitized.fileDigests,[{path,sha256:'f'.repeat(64)}]);assert.ok(!JSON.stringify(sanitized).includes('PRIVATE_BODY'));
 for(const fileDigests of [null,{},'invalid',[{path,sha256:'invalid'}],[{path,sha256:'f'.repeat(64)},{path,sha256:'invalid'}]])assert.deepEqual(sanitizeToolActivity({...sanitized,fileDigests})?.fileDigests,[]);
});

it('nominates only complete known Eco mutation receipts, never ordinary tool prose or a read result', () => {
  const text='ECO_WRITE_OK path=notes with spaces.txt added=1 removed=0 newHash='+'a'.repeat(64);
  assert.deepEqual(ecoFileReceipt('eco_write_file',text),{path:'notes with spaces.txt',sha256:'a'.repeat(64)});
  const item={kind:'toolCall',itemId:'eco-write',tool:'eco_write_file',status:'completed',visibleOutput:text};
  assert.deepEqual(new ToolPresentation().muse(item)?.files,['notes with spaces.txt']);
  assert.deepEqual(new ToolPresentation().muse({...item,tool:'mcp__muxcode-eco__eco_write_file'})?.files,['notes with spaces.txt']);
  for(const changed of [
    {tool:'eco_read_file'}, {tool:'shell'}, {tool:'other-server.eco_write_file'},
    {status:'failed'}, {status:'cancelled'}, {status:'inProgress'}, {truncated:true},
    {visibleOutput:'Created notes with spaces.txt'}, {visibleOutput:text+'\nextra'},
    {visibleOutput:text.replace('WRITE','PATCH')}, {visibleOutput:text.replace(/a{64}$/,'null')},
  ]) assert.equal(new ToolPresentation().muse({...item,...changed})?.files,undefined,JSON.stringify(changed));
});

const update = (turnId: string, plan: readonly { step: string; status: string; id?: string }[]) => ({
  threadId: 'thread-1', turnId, plan,
});

it('keeps generated plan item IDs through unique-content reorder and additions', () => {
  const presentation = new ToolPresentation();
  const first = presentation.codex('turn/plan/updated', update('turn-1', [
    { step: 'Inspect source', status: 'inProgress' },
    { step: 'Implement fix', status: 'pending' },
  ]))!;
  const firstIds = new Map(first.plan!.map((step) => [step.text, step.id]));
  const next = presentation.codex('turn/plan/updated', update('turn-1', [
    { step: 'Implement fix', status: 'inProgress' },
    { step: 'Inspect source', status: 'completed' },
    { step: 'Run focused checks', status: 'pending' },
  ]))!;
  assert.equal(next.plan![0]!.id, firstIds.get('Implement fix'));
  assert.equal(next.plan![1]!.id, firstIds.get('Inspect source'));
  assert.notEqual(next.plan![2]!.id, firstIds.get('Inspect source'));
  assert.notEqual(next.plan![2]!.id, firstIds.get('Implement fix'));
  assert.deepEqual(next.plan!.map((step) => step.state), ['running', 'completed', 'pending']);
});

it('matches duplicate step content only when content and status identify one prior item', () => {
  const presentation = new ToolPresentation();
  const first = presentation.codex('turn/plan/updated', update('turn-2', [
    { step: 'Check files', status: 'pending' },
    { step: 'Check files', status: 'completed' },
  ]))!;
  const pendingId = first.plan!.find((step) => step.state === 'pending')!.id;
  const completeId = first.plan!.find((step) => step.state === 'completed')!.id;
  const next = presentation.codex('turn/plan/updated', update('turn-2', [
    { step: 'Check files', status: 'completed' },
    { step: 'Check files', status: 'pending' },
  ]))!;
  assert.equal(next.plan![0]!.id, completeId);
  assert.equal(next.plan![1]!.id, pendingId);
});

it('retains native IDs when available and ignores unknown status instead of implying completion', () => {
  const presentation = new ToolPresentation();
  const first = presentation.codex('turn/plan/updated', update('turn-3', [
    { id: 'native-step-a', step: 'Build', status: 'pending' },
  ]))!;
  assert.equal(first.plan![0]!.id, 'native:native-step-a');
  assert.equal(first.state, 'running');
  assert.equal(presentation.codex('turn/plan/updated', update('turn-3', [
    { id: 'native-step-a', step: 'Build', status: 'blocked' },
  ])), null);
});
