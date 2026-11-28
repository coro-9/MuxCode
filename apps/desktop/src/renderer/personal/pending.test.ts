import {test} from 'node:test';import assert from 'node:assert/strict';import {pendingMatch,pendingSettled} from './pending.js';
test('P0 pending reconciliation uses bot/request/turn identity, never equal text or another bot',()=>{
 const p:any={botId:'b',clientRequestId:'r',text:'same',status:'submitting'};
 const d:any={bot:{id:'b'},messages:[{id:'m',role:'user',text:'same',clientRequestId:'other'}],turns:[]};assert.equal(pendingMatch(p,d),undefined);
 d.messages[0].clientRequestId='r';assert.equal(pendingMatch(p,d)?.id,'m');assert.equal(pendingSettled(p,d),false);
 d.turns=[{id:'t',userMessageId:'m',finishedAt:'now'}];assert.equal(pendingSettled(p,d),true);d.bot.id='else';assert.equal(pendingSettled(p,d),false);
 d.bot.id='b';delete d.messages[0].clientRequestId;p.turnId='t';assert.equal(pendingMatch(p,d)?.id,'m');
});
