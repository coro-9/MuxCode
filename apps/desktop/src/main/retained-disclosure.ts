import {createHash,randomUUID} from 'node:crypto';
import {readJson,atomicJson} from './muxboost/owned-paths.js';
import {destinationFingerprint} from './disclosure-destination.js';
export const disclosureHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export type ContextOrigin={materials:string[];unknown:boolean};
type HistoricalExposure=ContextOrigin&{attempts:number;acknowledgements:number};
type Exposure=HistoricalExposure&{acknowledgedMaterials:string[];acknowledgedUnknown:boolean;pending:Record<string,ContextOrigin>};
type Owner={legacy:string[];historicalSessions:Record<string,HistoricalExposure>;sessions:Record<string,Exposure>;turns:Record<string,ContextOrigin>;textOrigins:Record<string,ContextOrigin>;cleanPayloads:string[];cleanParts:string[];cleanShapes:string[]};
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hashes=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=128&&v.every(hex);
const exact=(v:unknown,keys:string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&Object.keys(v).every(k=>keys.includes(k));
const record=(v:unknown,cap:number):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length<=cap&&Object.keys(v).every(hex);
const validOrigin=(v:any)=>exact(v,['materials','unknown'])&&hashes(v.materials)&&typeof v.unknown==='boolean';
const validHistorical=(v:any)=>exact(v,['materials','unknown','attempts','acknowledgements'])&&hashes(v.materials)&&typeof v.unknown==='boolean'&&Number.isSafeInteger(v.attempts)&&v.attempts>0&&Number.isSafeInteger(v.acknowledgements)&&v.acknowledgements>=0&&v.acknowledgements<=v.attempts;
const clean=():ContextOrigin=>({materials:[],unknown:false});
const merge=(...values:ContextOrigin[]):ContextOrigin=>{const materials=[...new Set(values.flatMap(v=>v.materials))];return{materials:materials.slice(0,128),unknown:materials.length>128||values.some(v=>v.unknown)};};
const empty=():Owner=>({legacy:[],historicalSessions:{},sessions:{},turns:{},textOrigins:{},cleanPayloads:[],cleanParts:[],cleanShapes:[]});
function parts(payload:unknown){const p=payload as any;if(!p||typeof p!=='object'||!Array.isArray(p.messages)||!p.messages.length||p.messages.length>128)return;const {messages,...shape}=p;return{shape:disclosureHash(shape),parts:messages.map((m:unknown)=>disclosureHash(m))};}
function textHashes(payload:unknown){const found:string[]=[];const walk=(v:unknown,depth:number)=>{if(depth>12||found.length>=256)return;if(typeof v==='string'){found.push(disclosureHash(v));return;}if(Array.isArray(v))for(const x of v)walk(x,depth+1);else if(v&&typeof v==='object')for(const x of Object.values(v))walk(x,depth+1);};walk(payload,0);return found;}
function hasHistory(o:Owner){return !!o.legacy.length||Object.keys(o.historicalSessions).length>0||Object.values(o.sessions).some(e=>e.unknown||e.materials.length);}
function provenClean(o:Owner,payload:unknown){const p=parts(payload);return o.cleanPayloads.includes(disclosureHash(payload))||!!(p&&o.cleanShapes.includes(p.shape)&&p.parts.every((h:string)=>o.cleanParts.includes(h)));}
/** Hash-only recipient accounting and separate outgoing provenance. v2 over-unioned rows are preserved, never re-attributed as verified delivery. */
export class RetainedDisclosure {
 private rows:Record<string,Owner>={};private ready?:Promise<void>;private tail:Promise<void>=Promise.resolve();
 constructor(private root?:string){}
 private load(){return this.ready??=(async()=>{if(!this.root)return;try{const v=await readJson(this.root,'authority-retained-disclosure.json',1024*1024) as any;
  if(!exact(v,['version','rows'])||![1,2,3].includes(v.version)||!record(v.rows,5000))throw Error('DISCLOSURE_LEDGER_INVALID');
  for(const [key,value]of Object.entries(v.rows)){
   if(v.version===1){if(!hashes(value))throw Error('DISCLOSURE_LEDGER_INVALID');this.rows[key]={...empty(),legacy:[...value]};continue;}
   const o=value as any,keys=v.version===2?['legacy','sessions','turns','cleanPayloads','cleanParts','cleanShapes']:['legacy','historicalSessions','sessions','turns','textOrigins','cleanPayloads','cleanParts','cleanShapes'];
   if(!exact(o,keys)||!hashes(o.legacy)||!hashes(o.cleanPayloads)||!hashes(o.cleanParts)||!hashes(o.cleanShapes)||!record(o.sessions,128)||!record(o.turns,256)||!Object.values(o.turns).every(validOrigin))throw Error('DISCLOSURE_LEDGER_INVALID');
   if(v.version===2){if(!Object.values(o.sessions).every(validHistorical))throw Error('DISCLOSURE_LEDGER_INVALID');this.rows[key]={...empty(),...o,historicalSessions:o.sessions,sessions:{}};continue;}
   if(!record(o.historicalSessions,128)||!Object.values(o.historicalSessions).every(validHistorical)||!record(o.textOrigins,256)||!Object.values(o.textOrigins).every(validOrigin))throw Error('DISCLOSURE_LEDGER_INVALID');
   for(const e of Object.values(o.sessions) as any[]){const {acknowledgedMaterials,acknowledgedUnknown,pending,...old}=e;if(!exact(e,['materials','unknown','attempts','acknowledgements','acknowledgedMaterials','acknowledgedUnknown','pending'])||!validHistorical(old)||!hashes(acknowledgedMaterials)||typeof acknowledgedUnknown!=='boolean'||!record(pending,128)||!Object.values(pending).every(validOrigin))throw Error('DISCLOSURE_LEDGER_INVALID');}
   this.rows[key]=o;
  }
 }catch(e){if((e as any).code!=='ENOENT')throw e;}})();}
 private async change<T>(owner:string,fn:(o:Owner)=>T){const job=this.tail.then(async()=>{await this.load();const next=structuredClone(this.rows),key=disclosureHash(owner),o=next[key]??empty(),result=fn(o);next[key]=o;
  if(Object.keys(next).length>5000||o.legacy.length>128||Object.keys(o.sessions).length>128)throw Error('DISCLOSURE_LEDGER_LIMIT');
  const body={version:3,rows:next};if(Buffer.byteLength(JSON.stringify(body,null,2))>900000)for(const value of Object.values(next)){value.turns={};value.textOrigins={};value.cleanPayloads=[];value.cleanParts=[];value.cleanShapes=[];}
  if(Buffer.byteLength(JSON.stringify(body,null,2))>900000)throw Error('DISCLOSURE_LEDGER_LIMIT');if(this.root)await atomicJson(this.root,'authority-retained-disclosure.json',body);this.rows=next;return result;});this.tail=job.then(()=>{},()=>{});return job;}
 async get(owner:string){await this.load();const o=this.rows[disclosureHash(owner)];return o?[...new Set([...o.legacy,...Object.values(o.historicalSessions).flatMap(e=>e.materials),...Object.values(o.sessions).flatMap(e=>e.materials)])]:[];}
 async mark(owner:string,materials:readonly string[]){if(!hashes(materials))throw Error('DISCLOSURE_LEDGER_INVALID');return this.change(owner,o=>{o.legacy=[...new Set([...o.legacy,...materials])];});}
 /** Exact recipient residue only. An unrelated recipient never inherits another row's material hashes or counters. */
 async origin(owner:string,destination:unknown,_payload?:unknown,_stateless=false):Promise<ContextOrigin>{await this.load();const o=this.rows[disclosureHash(owner)];if(!o)return clean();let key:string;try{key=destinationFingerprint(destination);}catch{return{materials:[],unknown:o.legacy.length>0||Object.keys(o.historicalSessions).length>0};}const e=o.sessions[key];return e?{materials:[...e.materials],unknown:e.unknown}:clean();}
 async recipient(owner:string,destination:unknown){await this.load();const o=this.rows[disclosureHash(owner)],e=o?.sessions[destinationFingerprint(destination)];return{attemptedMaterials:[...(e?.materials??[])],acknowledgedMaterials:[...(e?.acknowledgedMaterials??[])],unknownAttempted:e?.unknown??false,unknownAcknowledged:e?.acknowledgedUnknown??false,attempts:e?.attempts??0,acknowledgements:e?.acknowledgements??0,pending:e?Object.keys(e.pending).length:0,historicalAccountingUnverified:!!o&&(o.legacy.length>0||Object.keys(o.historicalSessions).length>0)};}
 /** Independent payload/session check. No recipient lookup alone certifies a new request clean. */
 async contextOrigin(owner:string,destination:unknown,payload?:unknown,stateless=false,freshSession=false):Promise<ContextOrigin>{await this.load();const o=this.rows[disclosureHash(owner)];if(!o)return clean();
  if(payload!==undefined&&(stateless||freshSession)&&provenClean(o,payload)&&textHashes(payload).every(h=>!o.textOrigins[h]?.unknown&&!o.textOrigins[h]?.materials.length))return clean();
  const session=stateless||freshSession?clean():await this.origin(owner,destination),known=payload===undefined?[]:textHashes(payload).map(h=>o.textOrigins[h]).filter((v):v is ContextOrigin=>!!v);
  const result=merge(session,...known);if(hasHistory(o)){result.unknown=true;}
  return result;
 }
 async attempt(owner:string,destination:unknown,origin:ContextOrigin){if(!validOrigin(origin))throw Error('DISCLOSURE_LEDGER_INVALID');const k=destinationFingerprint(destination),token=disclosureHash(randomUUID());return this.change(owner,o=>{const old=o.sessions[k];if(old&&Object.keys(old.pending).length>=128)throw Error('DISCLOSURE_LEDGER_LIMIT');if(new Set([...(old?.materials??[]),...origin.materials]).size>128)throw Error('DISCLOSURE_LEDGER_LIMIT');const context=merge(old??clean(),origin);o.sessions[k]={...context,attempts:(old?.attempts??0)+1,acknowledgements:old?.acknowledgements??0,acknowledgedMaterials:old?.acknowledgedMaterials??[],acknowledgedUnknown:old?.acknowledgedUnknown??false,pending:{...old?.pending,[token]:structuredClone(origin)}};return token;});}
 async acknowledge(owner:string,destination:unknown,token?:string){const k=destinationFingerprint(destination);return this.change(owner,o=>{const e=o.sessions[k];if(!e)throw Error('DISCLOSURE_ACK_WITHOUT_ATTEMPT');const keys=Object.keys(e.pending),id=token??(keys.length===1?keys[0]:undefined),origin=id?e.pending[id]:undefined;if(!id||!origin)throw Error('DISCLOSURE_ACK_WITHOUT_ATTEMPT');e.acknowledgements++;e.acknowledgedMaterials=[...new Set([...e.acknowledgedMaterials,...origin.materials])].slice(0,128);e.acknowledgedUnknown=e.acknowledgedUnknown||origin.unknown;delete e.pending[id];});}
 async output(owner:string,user:string,text:string,origin:ContextOrigin,payload?:unknown,_stateless=false){if(!validOrigin(origin))throw Error('DISCLOSURE_LEDGER_INVALID');return this.change(owner,o=>{const k=disclosureHash([user,text]);o.turns[k]=merge(o.turns[k]??clean(),origin);for(const s of [user,text]){const h=disclosureHash(s);o.textOrigins[h]=merge(o.textOrigins[h]??clean(),origin);}while(Object.keys(o.turns).length>256)delete o.turns[Object.keys(o.turns)[0]];while(Object.keys(o.textOrigins).length>256)delete o.textOrigins[Object.keys(o.textOrigins)[0]];
  if(payload!==undefined&&!origin.unknown&&!origin.materials.length){o.cleanPayloads=[...new Set([...o.cleanPayloads,disclosureHash(payload)])].slice(-128);const p=parts(payload);if(p){o.cleanParts=[...new Set([...o.cleanParts,...p.parts])].slice(-128) as string[];o.cleanShapes=[...new Set([...o.cleanShapes,p.shape])].slice(-128);}}
 });}
 async memoryOrigin(owner:string,user:string,assistant:string):Promise<ContextOrigin>{await this.load();const o=this.rows[disclosureHash(owner)],t=o?.turns[disclosureHash([user,assistant])];if(t)return structuredClone(t);if(!o||!hasHistory(o))return clean();return{materials:await this.get(owner),unknown:true};}
}
