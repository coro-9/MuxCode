import type { ContextSnapshot, ProviderScope } from '@muse-code-desktop/shared-contracts';
export function contextSnapshot(scope:ProviderScope,sessionId:string,modelId:string,source:string,used:unknown,capacity:unknown,observedAt=new Date().toISOString(),runId?:string):ContextSnapshot {
  const count=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
  const usedTokens=count(used)?used:undefined, capacityTokens=count(capacity)&&capacity>0?capacity:undefined;
  return {...scope,sessionId,modelId,source,observedAt,runId,state:usedTokens===undefined?'unavailable':capacityTokens===undefined?'partial':'available',usedTokens,capacityTokens};
}
