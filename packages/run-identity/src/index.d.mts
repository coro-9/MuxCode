import type * as fs from 'node:fs';
export interface RunIdentityReceipt {readonly __runIdentityReceipt?: never}
export interface RunIdentityFs {
  readSync:typeof fs.readSync;writeSync:typeof fs.writeSync;openSync:typeof fs.openSync;
  closeSync:typeof fs.closeSync;fsyncSync:typeof fs.fsyncSync;fstatSync:typeof fs.fstatSync;
  lstatSync:typeof fs.lstatSync;readFileSync:typeof fs.readFileSync;mkdirSync:typeof fs.mkdirSync;unlinkSync:typeof fs.unlinkSync;
}
export class RunIdentityError extends Error {readonly code:string;constructor(code:string,cause?:unknown)}
export class RunIdentityStore {
  readonly root:string;readonly file:string;readonly lock:string;readonly anchor:string;
  constructor(root:string,options?:{fs?:Partial<RunIdentityFs>});
  reserve(id:string):RunIdentityReceipt;
  inspect():{count:number;indexBytes:number;nodes:number;storeId:string};
}
export function configureRunIdentityRoot(resolveRoot:()=>string):void;
export function getDefaultRunIdentityStore():RunIdentityStore;
export function withRunIdentityReceipt<T>(receipt:RunIdentityReceipt,work:()=>T,binding?:{sessionId:string;owner:string}):T;
export function revokeRunIdentityReceipt(receipt:RunIdentityReceipt):void;
export function claimRunIdentity(id:string,fallbackStore?:RunIdentityStore,expectedSessionId?:string):RunIdentityReceipt;
