import * as React from 'react';
/** Bounded, in-memory settings drafts. Never copied between entities/revisions or persisted. */
const drafts=new Map<string,Map<string,unknown>>();
export function hasSettingsDraft(key:string,field:string):boolean { return drafts.get(key)?.has(field)??false; }
export function clearSettingsDraft(key:string):void { drafts.delete(key); }
export function useSettingsDraft<T>(key:string,field:string,initial:T):[T,React.Dispatch<React.SetStateAction<T>>] {
  const [value,setValue]=React.useState<T>(()=>drafts.get(key)?.has(field)?drafts.get(key)!.get(field) as T:initial);
  const set:React.Dispatch<React.SetStateAction<T>>=React.useCallback(next=>setValue(previous=>{
    const result=typeof next==='function'?(next as (v:T)=>T)(previous):next;
    let entry=drafts.get(key);if(!entry){entry=new Map();drafts.set(key,entry);while(drafts.size>64)drafts.delete(drafts.keys().next().value!);}
    entry.set(field,result);return result;
  }),[key,field]);
  return [value,set];
}
