import {it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import type {OwnedToolActivity,ProviderSessionBinding,TurnEvent} from '@muse-code-desktop/shared-contracts';
import {providerTurnReceiver} from './provider-turn.js';
import {mergeToolActivity,projectTurnActivity,ToolTimeline} from './tool-timeline.js';
import {CodingTaskProgress} from './coding-task-progress.js';
import {RunSection} from './shell.js';
import {groupRunSegments} from '@muse-code-desktop/domain/run-timeline';
import {en} from './locales/en.js';

const binding:ProviderSessionBinding={providerId:'codex',connectionId:'c',accountId:'a',runtimeId:'r',generation:1,sessionId:'local',runtimeSessionId:'remote',projectPath:'fixture',modelId:'m'};
const activity:OwnedToolActivity={providerId:'codex',conversationId:'chat-a',runId:'run-a',generation:1,invocationId:'tool-a',kind:'terminal',title:'Controlled work',state:'running',plan:[{text:'Inspect',state:'completed'},{text:'Edit',state:'running'},{text:'Verify',state:'pending'}]};

for(const beforeProgress of [false,true]) it(`accepted Stop ${beforeProgress?'before':'after'} progress is terminal across late events, reload and navigation`,()=>{
  let state='running';let work:readonly OwnedToolActivity[]=[];
  const types:string[]=[];
  const receive=providerTurnReceiver(binding,'run-a',(event:TurnEvent)=>{
    types.push(event.type);
    if(event.type==='tool')work=mergeToolActivity(work,{...activity,...event.activity});
    if(event.type==='stopped')state='stopped';
    if(event.type==='done')state='completed';
  });
  const tool={type:'tool',binding,runId:'run-a',sequence:1,activity};
  if(!beforeProgress)receive(tool);
  const stopped={type:'completed',binding,runId:'run-a',sequence:2,stopped:true,text:''};
  receive(stopped);receive(stopped);
  receive({...tool,sequence:1});receive({...tool,sequence:3});
  receive({...stopped,sequence:4,stopped:false,text:'late completion'});
  receive({...tool,sequence:5,runId:'other-run'});
  assert.equal(state,'stopped');assert.equal(types.filter(x=>x==='stopped').length,1);
  const raw=JSON.stringify(work);
  const projected=projectTurnActivity(work,state);
  assert.ok(projected.every(e=>e.state!=='running'));
  assert.equal(JSON.stringify(work),raw,'append-only provider record is unchanged');
  assert.deepEqual(projectTurnActivity(projected,state),projected,'projection is idempotent');
  const reload=JSON.parse(JSON.stringify({state,work}));
  assert.deepEqual(projectTurnActivity(reload.work,reload.state),projected);
  const other=[{...activity,conversationId:'chat-b',runId:'run-b'}];
  assert.equal(projectTurnActivity(other,'running'),other,'switching to another active conversation keeps its own activity');
  assert.equal(projectTurnActivity(work,'completed'),work,'successful turns are unchanged');
  assert.equal(projectTurnActivity(work,'failed'),work,'failed turns are unchanged');
  const html=renderToStaticMarkup(<ToolTimeline events={projected} active={false} duration={null}/>);
  assert.doesNotMatch(html,/aria-label="running"|>Running</);
  if(!beforeProgress){assert.match(html,/Work stopped/);assert.match(html,/Edit · stopped/);assert.match(html,/Verify · pending/);}
});

it('the real run section projects stopped activity while preserving other runs and explicit tool outcomes',()=>{
  const work=[activity,...(['completed','failed','stopped','unknown'] as const).map((state,i)=>({...activity,invocationId:`other-${i}`,state}))];
  const projected=projectTurnActivity(work,'stopped');
  assert.deepEqual(projected.map(e=>e.state),['stopped','completed','failed','stopped','unknown']);
  for(let i=1;i<work.length;i++)assert.equal(projected[i],work[i]);
  const turns=[{id:'u',role:'user' as const,state:'sent',text:''},{id:'a',role:'assistant' as const,state:'stopped',text:'Stopped',work:[activity]},
    {id:'u2',role:'user' as const,state:'sent',text:''},{id:'a2',role:'assistant' as const,state:'running',text:'',work:[{...activity,runId:'run-b'}]}];
  const segments=groupRunSegments(turns);
  const html=renderToStaticMarkup(<RunSection t={en} segment={segments[0]!} defaultOpen renderEntry={e=><span>{e.text}</span>}/>);
  assert.match(html,/data-run-state="stopped"/);assert.match(html,/Work stopped/);assert.doesNotMatch(html,/aria-label="running"/);
  assert.equal(segments[1]!.state,'running');assert.equal(turns[1]!.work![0]!.state,'running');
});

it('stopped plan marks only the active step stopped and does not fabricate verification',()=>{
  const plan=activity.plan!;
  const html=renderToStaticMarkup(<CodingTaskProgress steps={plan} turnState="stopped"/>);
  assert.match(html,/Turn stopped/);assert.match(html,/1 of 3 completed/);
  assert.match(html,/data-state="stopped"/);assert.match(html,/data-state="pending"/);
  assert.doesNotMatch(html,/In progress|data-state="running"/);
  assert.equal(plan[1]!.state,'running','provider plan remains raw evidence');
  assert.match(renderToStaticMarkup(<CodingTaskProgress steps={plan} turnState="failed"/>),/Turn failed/);
  assert.match(renderToStaticMarkup(<CodingTaskProgress steps={plan} turnState="completed"/>),/Turn ended with steps not marked complete/);
});
