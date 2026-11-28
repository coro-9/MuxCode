import {createHash} from 'node:crypto';
export type CrossDestination={providerId:string;sessionId:string;modelId:string;connectionId?:string;accountId?:string;runtimeSessionId?:string;runtimeId?:string;generation?:number|string;sessionGeneration?:string};
const fields=['providerId','connectionId','accountId','sessionId','runtimeSessionId','runtimeId','generation','sessionGeneration','modelId'] as const;
/** MAIN semantic identity only. Project paths, configuration, entitlement/UI metadata never enter a recipient key. */
export function canonicalDestination(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('DISCLOSURE_DESTINATION_INVALID');
 const v=value as Record<string,unknown>;
 for(const k of ['providerId','sessionId','modelId'])if(typeof v[k]!=='string'||!(v[k] as string).length)throw Error('DISCLOSURE_DESTINATION_INVALID');
 return fields.map(k=>{const x=v[k];if(x===undefined)return[k,false];if((typeof x!=='string'&&typeof x!=='number')||(typeof x==='number'&&!Number.isSafeInteger(x))||(typeof x==='string'&&(!x.length||x.length>512)))throw Error('DISCLOSURE_DESTINATION_INVALID');return[k,true,x];});
}
export const destinationFingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(canonicalDestination(value))).digest('hex');
export const sameCrossDestination=(a:unknown,b:unknown)=>{try{return destinationFingerprint(a)===destinationFingerprint(b);}catch{return false;}};
