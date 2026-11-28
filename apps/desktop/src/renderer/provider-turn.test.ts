import { it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ProviderSessionBinding,
  TurnEvent,
} from '@muse-code-desktop/shared-contracts';
import { providerTurnReceiver } from './provider-turn.js';
import {turnFailureMessage} from './provider-turn.js';
it('native failure text removes only the IPC envelope, without changing its actual uncertainty',()=>{
 const message='Muse stopped unexpectedly. This turn may be incomplete. Reconnect, check its outcome, then decide whether to send again.';
 assert.equal(turnFailureMessage(Error("Error invoking remote method 'turn:send': Error: "+message),'fallback'),message);
 assert.equal(turnFailureMessage(Error("Error invoking remote method 'provider:send': Error: transport: "+message),'fallback'),'transport: '+message);
 assert.equal(turnFailureMessage(Error('An unrelated error remains explicit'),'fallback'),'An unrelated error remains explicit');assert.equal(turnFailureMessage(null,'fallback'),'fallback');
});
it('an interrupted original run accepts one terminal after scope loss and rejects cross-session or late progress',()=>{
 const binding:any={providerId:'muse',connectionId:'c',runtimeId:'r',generation:1,accountId:'old-account',sessionId:'A',runtimeSessionId:'durable-A',projectPath:'D:/A',modelId:'echo'},events:TurnEvent[]=[];
 const receive=providerTurnReceiver(binding,'run-A',e=>events.push(e)),failed:any={type:'failed',binding,runId:'run-A',sequence:3,error:{code:'transport',message:'Interrupted; check outcome before retry.',retryable:false}};
 receive({...failed,binding:{...binding,sessionId:'B'}});receive({...failed,runId:'run-B'});receive({...failed,binding:{...binding,generation:2}});receive(failed);receive({...failed,sequence:4});receive({type:'delta',binding,runId:'run-A',sequence:5,text:'late'});assert.equal(events.length,1);assert.equal(events[0]?.type,'failed');
});
it('accepts only originating provider/account/session/run and strictly ordered events', () => {
  const b: ProviderSessionBinding = {
    providerId: 'codex',
    connectionId: 'c',
    accountId: 'a',
    runtimeId: 'r',
    generation: 1,
    sessionId: 'local',
    runtimeSessionId: 'remote',
    projectPath: 'p',
    modelId: 'm',
  };
  const received: TurnEvent[] = [];
  const on = providerTurnReceiver(b, 'run', (e) => received.push(e));
  const delta = {
    type: 'delta',
    binding: b,
    runId: 'run',
    text: 'one',
    sequence: 2,
  };
  on({ ...delta, runId: 'old' });
  on({ ...delta, binding: { ...b, generation: 2 } });
  on({ ...delta, binding: { ...b, providerId: 'copilot' } });
  on(delta);
  on({ ...delta, text: 'duplicate' });
  on({ ...delta, sequence: 1, text: 'late' });
  on({
    type: 'completed',
    binding: b,
    runId: 'run',
    text: 'done',
    stopped: false,
    sequence: 3,
  });
  on({ ...delta, sequence: 4, text: 'after done' });
  assert.deepEqual(
    received.map((e) => e.type),
    ['delta', 'done'],
  );
  assert.equal((received[0] as any).text, 'one');
});
