import { toolCallKey } from './chat-policy.js';
/** Only canonical, source-hash-validated reads; never commands, queries, or writes. */
export class SuccessfulCallCache {
  private entries=new Map<string,unknown>();
  hits=0;
  constructor(readonly generation:string){}
  key(tool:string,args:Record<string,unknown>,hash:string):string|null {
    if(tool!=='read_file_range'||!/^[a-f0-9]{64}$/.test(hash))return null;
    return this.generation+':'+hash+':'+toolCallKey(tool,{path:String(args.path).replace(/\\/g,'/'),lineStart:args.lineStart??1,lineEnd:args.lineEnd??Number(args.lineStart??1)+20});
  }
  get(key:string|null):unknown {if(key&&this.entries.has(key)){this.hits++;return structuredClone(this.entries.get(key));}return undefined;}
  put(key:string|null,value:unknown){if(!key)return;if(this.entries.size>=32)this.entries.delete(this.entries.keys().next().value!);this.entries.set(key,structuredClone(value));}
  invalidate(){this.entries.clear();}
}
