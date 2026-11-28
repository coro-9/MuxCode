import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPersonal} from './ipc.js';

test('Coding notice IPC validates opaque scope and exposes no approval action', async () => {
  const handlers=new Map<string,(...args:any[])=>any>(),calls:unknown[]=[];
  const record=async(input:unknown)=>{calls.push(input);return {};};
  const registration=registerPersonal({handle:(name:string,fn:(...args:any[])=>any)=>handlers.set(name,fn)} as never,{
    store:{onChange:()=>()=>undefined},runtime:{},scheduler:{},providers:{subscribe:()=>()=>undefined},emit:()=>undefined,
    codingNotices:{codingRouteView:record,codingRoute:record,codingNoticeOpen:record},
  } as never);
  const invoke=(method:string,input:unknown)=>handlers.get('personal:'+method)!(null,input);
  try {
    for(const bad of [null,{conversationId:'../other'},{conversationId:'https://example.test'},{conversationId:17}]) assert.equal((await invoke('codingRouteView',bad)).ok,false);
    assert.equal((await invoke('codingRoute',{conversationId:'conv1'})).ok,false);
    assert.equal((await invoke('codingNoticeOpen',{botId:'bot1',messageId:'../foreign'})).ok,false);
    assert.equal(calls.length,0);
    assert.equal((await invoke('codingRoute',{conversationId:'conv1',botId:null,projectId:'forged'})).ok,true);
    assert.equal((await invoke('codingNoticeOpen',{botId:'bot1',messageId:'message1',approvalId:'forged',choice:'allow'})).ok,true);
    assert.deepEqual(calls,[{conversationId:'conv1',botId:null},{botId:'bot1',messageId:'message1'}]);
    assert.equal(handlers.has('personal:codingApprove'),false);
  } finally {registration.dispose();}
});
