import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { redactSecrets } from '@muse-code-desktop/shared-contracts/safety';
const deferred=new WeakSet<Function>();
const transactions=new WeakMap<object,(channel:string,work:()=>Promise<any>)=>Promise<any>>();
export function deferRegistry<T extends Function>(handler:T):T{deferred.add(handler);return handler;}
export function registryCommit<T>(ipc:object,channel:string,work:()=>Promise<T>):Promise<T>{return transactions.get(ipc)?.(channel,work)??work();}
/** Validate the actual main frame centrally; serialize registry read-modify-write handlers. */
export function secureIpc(
  ipc: IpcMain,
  valid: (event: IpcMainInvokeEvent) => boolean,
  before?: (channel: string) => Promise<void> | void,
  admission?: { enterIpc(channel: string): () => void },
): IpcMain {
  let registryTail: Promise<unknown> = Promise.resolve();
  const registryMutations = new Set([
    'project:add',
    'project:listRecent',
    'settings:get',
    'project:update',
    'project:remove',
    'conv:add',
    'conv:update',
    'authority:saveRun',
    'attach:commitDraft',
    'attach:stageText',
    'attach:stageFile',
    'attach:stageBytes',
    'attach:remove',
    'attach:purge',
    'conv:reasoning',
    'conv:responseRating',
    'persistence:flushed',
    'settings:set',
    'native:setLoginItem',
    'conv:remove',
    'conv:bulkArchive',
    'session:new',
    'provider:conversationNew',
  ]);
  const commit=async(channel:string,work:()=>Promise<any>)=>{
    if(!registryMutations.has(channel))return work();
    const result=registryTail.then(work,work);registryTail=result.catch(()=>undefined);return result;
  };
  const guarded={
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: any[]) => any,
    ) => {
      ipc.handle(channel, async (event, ...args) => {
        if (!valid(event)) throw new Error('IPC_SENDER');
        const run = async (): Promise<unknown> => {
          try {
            // Registry serialization and startup gates can outlive the sender's
            // main frame. Revalidate at dispatch, including after an async gate.
            if (!valid(event)) throw new Error('IPC_SENDER');
            await before?.(channel);
            if (!valid(event)) throw new Error('IPC_SENDER');
            const leave = admission?.enterIpc(channel);
            try { return await listener(event, ...args); }
            finally { leave?.(); }
          } catch (e) {
            throw new Error(
              redactSecrets(
                e instanceof Error ? e.message : 'The request failed.',
              ),
            );
          }
        };
        return deferred.has(listener)?run():commit(channel,run);
      });
    },
  } as IpcMain;
  transactions.set(guarded,commit);return guarded;
}
