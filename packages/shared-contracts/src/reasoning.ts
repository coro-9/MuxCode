import type {ProviderScope} from './providers.js';
export type ReasoningSelection={readonly mode:'providerDefault'}|{readonly mode:'native';readonly nativeValue:string};
export interface ReasoningCapability {
  readonly status:'supported'|'unsupported'|'unknown'|'unavailable';
  readonly kind?:'effort'|'toggle';
  readonly options:readonly {readonly nativeValue:string;readonly label:string;readonly description?:string}[];
  readonly defaultNativeValue:string|null;
  readonly appliesTo:'nextTurn'|'sessionDefault';
  readonly source:'liveCatalog'|'installedSchemaAndOfficialModelDocs'|'localRuntime';
  readonly runtimeVersion:string;
  readonly reason?:string;
  readonly reset:'explicitDefault'|'perTurnOmission'|'unavailable';
}
export interface ScopedReasoningSelection {
  readonly providerId:ProviderScope['providerId']; readonly connectionId:string; readonly accountId?:string; readonly modelId:string; readonly selection:ReasoningSelection;
  /** No account identity is exposed by Muse; such selections expire with this runtime scope. */
  readonly runtimeId?:string; readonly generation?:number;
}
export interface ReasoningReceipt {
  readonly requested:ReasoningSelection; readonly sentNativeValue:string|null; readonly effectiveNativeValue:string|null;
  readonly acknowledged:boolean; readonly source:string; readonly scope:'turn'; readonly modelId:string;
}
export function cleanReasoning(value:unknown):ScopedReasoningSelection|undefined {
  if(!value||typeof value!=='object')return undefined;
  const v=value as Record<string,any>,s=v.selection;
  if(!['muse','codex','copilot','kimi','grok'].includes(v.providerId)||typeof v.connectionId!=='string'||!v.connectionId||v.connectionId.length>256||typeof v.modelId!=='string'||!v.modelId||v.modelId.length>256||!s||!['providerDefault','native'].includes(s.mode)||s.mode==='native'&&(typeof s.nativeValue!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(s.nativeValue)))return undefined;
  return {providerId:v.providerId,connectionId:v.connectionId,accountId:typeof v.accountId==='string'?v.accountId.slice(0,256):undefined,runtimeId:typeof v.runtimeId==='string'?v.runtimeId.slice(0,256):undefined,generation:Number.isSafeInteger(v.generation)?v.generation:undefined,modelId:v.modelId,selection:s.mode==='native'?{mode:'native',nativeValue:s.nativeValue}:{mode:'providerDefault'}};
}
export function reasoningFor(value:ScopedReasoningSelection|undefined,scope:ProviderScope,modelId:string):ReasoningSelection|undefined {
  return value&&value.providerId===scope.providerId&&value.connectionId===scope.connectionId&&value.accountId===scope.accountId&&(scope.accountId!==undefined||value.runtimeId===scope.runtimeId&&value.generation===scope.generation)&&value.modelId===modelId?value.selection:undefined;
}
/** The slider index never crosses this boundary. */
export function resolveReasoning(capability:ReasoningCapability|undefined,selection:ReasoningSelection):string|undefined {
  if(selection.mode==='native'){
    if(capability?.status!=='supported'||!capability.options.some(o=>o.nativeValue===selection.nativeValue))throw Error('This native reasoning level is no longer supported by the selected model. Select Provider default or a current level.');
    return selection.nativeValue;
  }
  if(selection.mode!=='providerDefault')throw Error('Invalid reasoning selection.');
  if(!capability||capability.status!=='supported')return undefined;
  if(capability.reset==='explicitDefault'&&capability.defaultNativeValue!==null)return capability.defaultNativeValue;
  if(capability.reset==='perTurnOmission')return undefined;
  throw Error('This connection cannot confirm a reset to Provider default.');
}
export function cleanReasoningReceipt(value:unknown):ReasoningReceipt|undefined {
  if(!value||typeof value!=='object')return undefined;
  const v=value as Record<string,any>,selected=cleanReasoning({providerId:'muse',connectionId:'receipt',modelId:v.modelId,selection:v.requested});
  const native=(n:unknown)=>n===null||typeof n==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(n);
  if(!selected||!native(v.sentNativeValue)||!native(v.effectiveNativeValue)||v.scope!=='turn'||typeof v.source!=='string')return undefined;
  return {requested:selected.selection,sentNativeValue:v.sentNativeValue,effectiveNativeValue:v.effectiveNativeValue,acknowledged:v.acknowledged===true,source:v.source.slice(0,256),scope:'turn',modelId:v.modelId};
}
