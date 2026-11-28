import * as React from 'react';
import type {ToolActivity} from '@muse-code-desktop/shared-contracts';
import type {LocalMessage,LocalEvent,LocalThread} from '../../muxboost/contracts.js';
import {ToolTimeline} from '../tool-timeline.js';
import {VerificationDetails} from './verification-details.js';

export function localTurns(thread:LocalThread) {
  return thread.messages.map(m=>({id:m.id,role:m.role,text:m.text,at:m.at,
    state:m.role==='user'?'sent':m.role==='status'?(m.text==='Stopped'?'stopped':'failed'):'completed',localMessage:m}));
}
export function localTools(message:LocalMessage):ToolActivity[] {
  const events:ToolActivity[]=[];
  for(const [i,e] of (message.toolEvents??[]).entries()) {
    if((message.actionResults??[]).some(r=>r.binding.action===e.tool))continue;
    const item:ToolActivity={invocationId:message.id+'-'+i,kind:'generic',state:e.status==='complete'?'completed':e.status==='error'?'failed':'running',title:e.tool,output:e.detail};
    let pending=-1;for(let n=events.length-1;n>=0;n--)if(events[n].title===e.tool&&events[n].state==='running'){pending=n;break;}
    if(e.status!=='running'&&pending>=0)events[pending]={...item,invocationId:events[pending].invocationId};else events.push(item);
  }
  if(message.text)for(let i=0;i<events.length;i++)if(events[i].state==='running')events[i]={...events[i],state:message.text==='Stopped'?'stopped':'unknown'};
  for(const r of message.actionResults??[])events.push({invocationId:r.binding.toolInvocationId,kind:'diff',state:r.status==='OK'?'completed':r.status==='CANCELLED'?'stopped':'failed',title:`${r.binding.action} · ${r.status} · ${r.binding.relativePath}`,diff:r.diff,diffState:r.status==='OK'?'applied':'read-only',provenance:'host-event',error:r.error,files:r.filesChanged.map(f=>f.path),changedFiles:r.status==='OK'?r.filesChanged.map(f=>({path:f.path,kind:f.oldHash===null?'added':'modified',added:f.added,removed:f.removed})):undefined,output:JSON.stringify(r.filesChanged,null,2)});
  return events;
}
export function LocalTurnTools({message,active=false}:{message:LocalMessage;active?:boolean}) {
  const events=localTools(message);
  return events.length?<ToolTimeline events={events} active={active} duration={null} conversationId={message.actionResults?.[0]?.binding.localConversationId}/>:null;
}
export {VerificationDetails};

