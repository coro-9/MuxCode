import {resolveReasoning,sameProviderScope,type ReasoningCapability,type ProviderConnection,type ProviderModel,type ReasoningSelection,type ReasoningReceipt} from '@muse-code-desktop/shared-contracts';
import type {ProviderAdapter} from './core.js';
const labels:Record<string,string>={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'XHigh',max:'Max',ultra:'Ultra'};
export function catalogReasoning(connection:Pick<ProviderConnection,'version'>,options:unknown,defaultValue:unknown,supported?:boolean):ReasoningCapability {
  const values=Array.isArray(options)?options.map(o=>typeof o==='string'?{nativeValue:o}:o&&typeof o==='object'?{nativeValue:o.reasoningEffort,description:o.description}:null).filter(o=>o&&typeof o.nativeValue==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(o.nativeValue)).slice(0,32):[];
  const unique=[...new Map(values.map(o=>[o!.nativeValue,o!])).values()];
  const resolved=typeof defaultValue==='string'&&unique.some(o=>o.nativeValue===defaultValue)?defaultValue:null;
  return {status:supported===false?'unsupported':unique.length?'supported':'unknown',kind:unique.length?'effort':undefined,options:supported===false?[]:unique.map(o=>({nativeValue:o.nativeValue,label:labels[o.nativeValue]??o.nativeValue,description:typeof o.description==='string'?o.description.slice(0,500):undefined})),defaultNativeValue:resolved,appliesTo:'nextTurn',source:'liveCatalog',runtimeVersion:connection.version??'unknown',reset:resolved?'explicitDefault':'unavailable',reason:supported===false?'The connected model reports no configurable reasoning effort.':unique.length?undefined:'The connected catalog did not publish reasoning options.'};
}
/** Stable Muse 1.3.0 wire vocabulary intersected with official model restrictions.
 * Max is effort, never a substitute model id or a claim of Wonder Full access. */
export function museReasoning(modelId:string,runtimeVersion:string):ReasoningCapability {
  const qualified=runtimeVersion==='1.3.0';
  const known=qualified&&(/^muse-spark-1\.[123](?:-contributor)?$/.test(modelId)||modelId==='muse-wonder-1.0');
  const maximum=qualified&&(modelId==='muse-spark-1.3'||modelId==='muse-wonder-1.0');
  const levels=['minimal','low','medium','high','xhigh',...(maximum?['max']:[])];
  return {status:known?'supported':'unknown',kind:known?'effort':undefined,options:known?levels.map(nativeValue=>({nativeValue,label:labels[nativeValue]})):[],defaultNativeValue:null,appliesTo:'nextTurn',source:'installedSchemaAndOfficialModelDocs',runtimeVersion,reset:known?'perTurnOmission':'unavailable',reason:known?'Per-turn MSP override. Provider default omits the override; effective compute is not reported.':'This Muse runtime catalog does not publish verified reasoning controls for this exact model/profile. Provider default is used.'};
}
/** Exact 1.4.9 catalog contract. Omitted, unknown and explicitly empty remain distinct. */
export function museCatalogReasoning(row:Record<string,unknown>,fingerprint:string|undefined):ReasoningCapability {
  const base:ReasoningCapability={status:'unknown',options:[],defaultNativeValue:null,appliesTo:'nextTurn',source:'liveCatalog',runtimeVersion:'1.4.9',reset:'perTurnOmission',reason:'This model/profile did not publish verified reasoning variants. Provider default omits the override.'};
  if(!['sha256:5d3b43e5ccdb7dc4f5a32c380f5f2cde0f10e3059b93610afb2e73f73b1d914c','sha256:e8b3d24f3922af8e567838a9ebdf8a28b64e6e0ddb516689f1a760e46c2f7fa1'].includes(fingerprint??''))return{...base,reason:'The Muse schema has not been qualified for these catalog controls.'};
  if(typeof row.modelId!=='string'||!row.modelId||typeof row.providerId!=='string'||!(row.profileId===null||typeof row.profileId==='string'))return{...base,reason:'The catalog model/provider/profile identity is malformed.'};
  if(!Object.hasOwn(row,'variants'))return{...base,reason:'This exact model/profile omitted reasoning variants. Provider default is used.'};
  if(row.variants==='unknown')return{...base,reason:'The runtime explicitly reports unknown reasoning variants for this model/profile.'};
  const vocabulary=['none','minimal','low','medium','high','xhigh','max','ultra'];
  if(!Array.isArray(row.variants)||row.variants.length>8||row.variants.some(v=>typeof v!=='string'||!vocabulary.includes(v))||new Set(row.variants).size!==row.variants.length)return{...base,reason:'The runtime returned malformed reasoning variants; manual override is unavailable.'};
  const values=row.variants as string[],descriptions=new Map<string,string>();
  if(Object.hasOwn(row,'defaultReasoningEffort')&&(typeof row.defaultReasoningEffort!=='string'||!values.includes(row.defaultReasoningEffort)))return{...base,reason:'The catalog default does not belong to the declared variants.'};
  if(Object.hasOwn(row,'reasoningEffortVariants')){
    if(!Array.isArray(row.reasoningEffortVariants))return{...base,reason:'The described reasoning variants are malformed.'};
    let prior=-1;for(const item of row.reasoningEffortVariants){
      if(!item||typeof item!=='object'||typeof item.tier!=='string'||values.indexOf(item.tier)<=prior||!values.includes(item.tier)||('description'in item&&(typeof item.description!=='string'||item.description.length>500)))return{...base,reason:'The described tiers are not a valid ordered subset of the variants.'};
      prior=values.indexOf(item.tier);if(typeof item.description==='string')descriptions.set(item.tier,item.description);
    }
  }
  if(!values.length)return{...base,status:'unsupported',reason:'The runtime declares an empty effort list for this exact model/profile.'};
  return{...base,status:'supported',kind:'effort',options:values.map(nativeValue=>({nativeValue,label:labels[nativeValue],description:descriptions.get(nativeValue)})),defaultNativeValue:typeof row.defaultReasoningEffort==='string'?row.defaultReasoningEffort:null,reason:'Per-turn native override for this exact catalog row. Auto omits it; effective compute is not reported.'};
}
const catalogs=new WeakMap<object,{key:string;models:readonly ProviderModel[]}>();
function scopeKey(adapter:ProviderAdapter):string {const c=adapter.connection();return JSON.stringify([c.connectionId,c.accountId,c.runtimeId,c.generation,c.version]);}
export function forgetReasoningModels(adapter:ProviderAdapter):void {catalogs.delete(adapter);}
export function rememberReasoningModels(adapter:ProviderAdapter,models:readonly ProviderModel[]):readonly ProviderModel[] {catalogs.set(adapter,{key:scopeKey(adapter),models});return models;}
export async function prepareReasoning(adapter:ProviderAdapter,modelId:string,selection?:ReasoningSelection):Promise<{value?:string;receipt?:ReasoningReceipt}> {
  if(!selection)return {};
  const key=scopeKey(adapter),cached=catalogs.get(adapter);
  const models=cached?.key===key?cached.models:await adapter.models();
  if(scopeKey(adapter)!==key||adapter.connection().state!=='connected')throw Error('The reasoning connection changed before submission.');
  const model=models.find(m=>m.modelId===modelId&&sameProviderScope(m,adapter.connection()));if(!model)throw Error('The selected reasoning model is absent from the current catalog.');
  const value=resolveReasoning(model.reasoning,selection);
  return {value,receipt:{requested:selection,sentNativeValue:value??null,effectiveNativeValue:null,acknowledged:false,source:model.reasoning?.source??'unavailable',scope:'turn',modelId}};
}
