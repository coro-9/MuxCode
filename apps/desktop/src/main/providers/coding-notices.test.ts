import { RunIdentityStore } from '../../../../../packages/run-identity/src/index.mjs';
import { AttachmentStore } from '../attachments.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { addProject, blankRegistry, PROJECTLESS_PROJECT_ID, validateRegistry } from '@muse-code-desktop/domain/projects';
import type { ProviderConnection, ProviderEvent, ProviderModel } from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, type ProviderAdapter, type AdapterTurn } from './core.js';
import { ProviderConversations } from './conversations.js';

test('coding notice source validates saved project binding and send observer precedes adapter execution', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mux-coding-notice-'));
  const projectPath = join(root, 'project');
  mkdirSync(projectPath);
  let reg = addProject(blankRegistry(), projectPath, 'Notice Project').registry;
  let scope: ProviderConnection = {providerId:'codex',connectionId:'notice-connection',runtimeId:'notice-runtime',generation:1,accountId:'notice-account',state:'connected'};
  const listeners = new Set<(event:ProviderEvent)=>void>();
  const model = ():ProviderModel => ({...scope,modelId:'notice-model',displayName:'Notice model',isDefault:true,capabilities:{images:false}});
  const yes = {state:'supported' as const};
  const adapter:ProviderAdapter = {
    descriptor:{id:'codex',name:'Fixture',runtime:'Fixture',capabilities:{resume:yes,modelChange:yes,cancellation:yes,approvals:yes,usage:yes,images:yes,files:yes,commands:yes}},
    connection:()=>scope, inspect:async()=>scope, connect:async()=>scope, disconnect:async()=>{},
    models:async()=>[model()], create:async()=>({id:randomUUID(),modelId:'notice-model'}),
    send:async(_runtimeId,_input,sink)=>{ await onSend(sink); return {text:'done',stopped:false}; },
    subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);}, dispose:async()=>{},
  };
  const coordinator = new ProviderCoordinator(new RunIdentityStore(join(root, 'run-identities')));
  const attachmentStore = new AttachmentStore();
  attachmentStore.init(join(root, 'attachments'));
  coordinator.register(adapter);
  let onSend: (sink:AdapterTurn)=>Promise<void> = async()=>undefined;
  const service = new ProviderConversations(coordinator,async()=>reg,async next=>{reg=validateRegistry(next);},()=>attachmentStore);
  try {
    const conversation = await service.create(reg.projects[0]!.id,model());
    const binding = await service.open(conversation.id);
    assert.deepEqual(await service.noticeSource(conversation.id,binding.sessionId),{
      conversationId:conversation.id,projectId:conversation.projectId,title:conversation.title,projectName:'Notice Project',
    });

    const order:string[]=[];
    const runId = randomUUID();
    let observedApprovalId = '';
    coordinator.subscribe(event=>{if(event.type==='approval')observedApprovalId=event.approval.id;});
    service.setNoticeObserver(context=>{
      order.push('observer');
      assert.deepEqual(context,{conversationId:conversation.id,projectId:conversation.projectId,sessionId:binding.sessionId,runId});
      throw new Error('observer failures are isolated');
    });
    onSend = async sink=>{
      order.push('adapter-send');
      sink.approval('native-approval','Confirm','Sensitive details stay local',[{id:'approve',label:'Approve'}]);
      assert.ok(observedApprovalId);
      assert.equal(coordinator.hasPendingApproval(binding.sessionId,runId,observedApprovalId),true);
      assert.equal(coordinator.hasPendingApproval(binding.sessionId,randomUUID(),observedApprovalId),false);
      assert.equal(await service.pendingNotice(conversation.id,runId,observedApprovalId),true);
    };
    await service.send(conversation.id,binding.sessionId,runId,'Synthetic coding task',[]);
    assert.deepEqual(order,['observer','adapter-send']);
    assert.equal(coordinator.hasPendingApproval(binding.sessionId,runId,observedApprovalId),false,'settled run has no pending approval');
    assert.equal(await service.pendingNotice(conversation.id,runId,observedApprovalId),false);

    // A run accepted without a route cannot acquire a later recipient because
    // a duplicate request fails before the coordinator acceptance callback.
    service.setNoticeObserver(null);
    let accepted!:()=>void, release!:()=>void;
    const acceptedRun = new Promise<void>(resolve=>{accepted=resolve;});
    const releaseRun = new Promise<void>(resolve=>{release=resolve;});
    const secondRunId = randomUUID();
    onSend = async()=>{accepted();await releaseRun;};
    const firstSend = service.send(conversation.id,binding.sessionId,secondRunId,'Run started without route',[]);
    await acceptedRun;
    let lateObserverCalls=0;
    service.setNoticeObserver(()=>{lateObserverCalls++;});
    await assert.rejects(()=>service.send(conversation.id,binding.sessionId,secondRunId,'Duplicate request',[]),/busy/);
    assert.equal(lateObserverCalls,0,'busy sends cannot create a route lease');
    release();
    await firstSend;
    await assert.rejects(()=>service.send(conversation.id,binding.sessionId,randomUUID(),'   ',[]),/invalid-input/);
    assert.equal(lateObserverCalls,0,'enabling observer after accepted send does not retroactively attach it');

    const archived = {...reg,projects:reg.projects.map(project=>({...project,archivedAt:'2026-10-09T00:00:00.000Z'}))};
    reg = validateRegistry(archived);
    assert.equal(await service.noticeSource(conversation.id,binding.sessionId),null,'archived project cannot source a Coding notice');
    reg = validateRegistry({...reg,
      projects:reg.projects.map(project=>({...project,archivedAt:null})),
      conversations:reg.conversations.map(item=>item.id===conversation.id?{...item,projectId:PROJECTLESS_PROJECT_ID}:item),
    });
    assert.equal(await service.noticeSource(conversation.id,binding.sessionId),null,'projectless conversations are never Coding notice sources');
  } finally {
    await coordinator.dispose();
    rmSync(root,{recursive:true,force:true});
  }
});
