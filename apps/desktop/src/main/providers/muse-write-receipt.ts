import {createHash} from 'node:crypto';

/** Pinned Muse 1.4.9's native WriteArgs is {path, content}, UTF-8 only.
 * Model arguments nominate bytes; only a completed host tool and MAIN's
 * independent root/run/change/digest checks can make them an artifact.
 * Never return the content to the renderer or interpret shell/code arguments.
 */
export function museWriteReceipt(item: Record<string,unknown>): {path:string;sha256:string} | null {
  if(item.kind!=='toolCall'||item.status!=='completed'||item.failureReason!==undefined||item.truncated===true||
    !['write_file','Write','write'].includes(String(item.tool))||typeof item.args!=='string'||item.args.length>8*1024*1024)return null;
  try {
    const args=JSON.parse(item.args);
    if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).length!==2||
      typeof args.path!=='string'||!args.path||args.path.length>512||/[\x00-\x1f]/.test(args.path)||
      typeof args.content!=='string'||Buffer.byteLength(args.content,'utf8')>8*1024*1024)return null;
    return{path:args.path,sha256:createHash('sha256').update(args.content,'utf8').digest('hex')};
  }catch{return null;}
}
