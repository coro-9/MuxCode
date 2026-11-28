import {AsyncLocalStorage} from 'node:async_hooks';
/** MAIN-only call context. Never accepted from an IPC argument or exposed by preload. */
export interface ConversationOperation {
 readonly fileOutputs?:(scope:{conversationId:string;taskId:string;projectPath:string;startedAt?:string},receipt:import('@muse-code-desktop/shared-contracts').ToolActivity,baseline:ReadonlyMap<string,import('./message-files.js').OutputStamp>,complete:boolean)=>Promise<void>;
 readonly recoverFiles?:()=>Promise<void>;
 readonly owner:string|null;readonly project:string|null;readonly route:string;
 readonly check:()=>void;
 readonly foreignText?:()=>string;
 readonly durable?:(turn?:{user:{text:string};assistant:{text:string}})=>Promise<void>;
 readonly certifyMemoryRequest?:(payload:unknown)=>Promise<void>;
 readonly memoryPayload?:(turn:{user:{text:string};assistant:{text:string}},payload:unknown)=>Promise<void>;
 readonly acknowledged?:(destination:unknown,text?:string,receipt?:string)=>Promise<void>;
 readonly commit?:<T>(work:()=>Promise<T>)=>Promise<T>;
 readonly review?:(destination:import('./trusted-cross-files.js').CrossDestination,run:string,detail:string,verify:()=>Promise<void>,text?:string)=>Promise<string>;
 readonly confirm:(message:string,detail:string)=>Promise<boolean>;
 readonly dispatch:(destination:unknown,context?:{payload:unknown;stateless?:boolean;freshSession?:boolean})=>Promise<string|void>;
}
const operations=new AsyncLocalStorage<ConversationOperation>();
export function withConversationOperation<T>(operation:ConversationOperation,work:()=>T):T{return operations.run(operation,work);}
export function conversationOperation(){return operations.getStore();}
export function requireConversationOperation(){const scope=operations.getStore();if(!scope)throw Error('MAIN_OPERATION_REQUIRED');scope.check();return scope;}
export function conversationCommit<T>(work:()=>Promise<T>):Promise<T>{const scope=operations.getStore();return scope?.commit?scope.commit(work):work();}
export function checkOperationProject(project:string|null){const scope=operations.getStore();if(scope){scope.check();if(scope.project!==project)throw Error('PROJECT_NOT_AUTHORIZED');}}
export async function finalConversationDispatch(destination:unknown,context?:{payload:unknown;stateless?:boolean;freshSession?:boolean}){const scope=operations.getStore();if(scope){scope.check();const receipt=await scope.dispatch(destination,context);scope.check();return typeof receipt==='string'?receipt:undefined;}}
export async function acknowledgeConversationDispatch(destination:unknown,text?:string,receipt?:string){const scope=operations.getStore();if(scope)await scope.acknowledged?.(destination,text,receipt);}
