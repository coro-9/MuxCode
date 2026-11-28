import {
  sameProviderScope,
  type ProviderEvent,
  type ProviderSessionBinding,
  type TurnEvent,
} from '@muse-code-desktop/shared-contracts';
/** Display normalization only; this never changes run or provider authority. */
export function turnFailureMessage(error:unknown,fallback:string):string{
  if(!(error instanceof Error)||!error.message)return fallback;
  return error.message.replace(/^Error invoking remote method '(?:turn:send|provider:send)': (?:Error: )?/,'');
}
/** Normalize display events only after exact provider/session/run ownership checks. */
export function providerTurnReceiver(
  binding: ProviderSessionBinding,
  runId: string,
  receive: (event: TurnEvent) => void,
  onApproval?: () => void,
): (raw: unknown) => void {
  let sequence = 0,
    terminal = false;
  return (raw) => {
    const e = raw as ProviderEvent;
    if (
      !e ||
      !('binding' in e) ||
      terminal ||
      e.runId !== runId ||
      e.binding.sessionId !== binding.sessionId ||
      e.binding.runtimeSessionId !== binding.runtimeSessionId ||
      !sameProviderScope(e.binding, binding)
    )
      return;
    if (typeof e.sequence !== 'number' || e.sequence <= sequence) return;
    sequence = e.sequence;
    const sessionId = binding.sessionId;
    if(e.type==='approval')onApproval?.();
    if (e.type === 'delta') receive({ type: 'delta', sessionId, text: e.text });
    else if (e.type === 'tool') receive({ type: 'tool', sessionId, activity: e.activity });
    else if (e.type === 'reasoning') receive({type:'reasoning',sessionId,receipt:e.receipt});
    else if (e.type === 'eco' && e.event.parentRunId === runId && e.event.type !== 'eco.reachability') receive({type:'tool',sessionId,activity:{invocationId:`eco:${e.event.delegationId}`,kind:'generic',title:`Eco · ${e.event.operationClass}`,state:e.event.type==='eco.completed'?'completed':e.event.type==='eco.failed'?'failed':e.event.type==='eco.cancelled'?'stopped':'running',output:e.event.detail,provenance:'host-event'}});
    else if (e.type === 'completed') {
      terminal = true;
      receive(
        e.stopped
          ? { type: 'stopped', sessionId, turnId: runId }
          : { type: 'done', sessionId, turnId: runId, text: e.text },
      );
    } else if (e.type === 'failed') {
      terminal = true;
      receive({
        type: 'failed',
        sessionId,
        code: e.error.code,
        message: e.error.message,
      });
    }
  };
}
