import type { Source } from '../../muxboost/contracts.js';

/** A decoded UTF-8 source range. `text` is data, never presentation. */
export type CanonicalFileRead = Source & { text:string; truncated:boolean; encoding:'utf-8' };
export const CANONICAL_READ_MAX_BYTES = 4000;

/** Preserve each original LF/CRLF terminator, including the absence of one at EOF. */
export function sourceLines(text:string):string[] {
  const lines:string[]=[];let start=0;
  for(let end=text.indexOf('\n',start);end!==-1;end=text.indexOf('\n',start)){
    lines.push(text.slice(start,end+1));start=end+1;
  }
  if(start<text.length)lines.push(text.slice(start));
  return lines.length?lines:[''];
}

/** UI-only derivation. Never serialize this display string back to the model. */
export function displayCanonicalRead(value:CanonicalFileRead):string {
  return `${value.path}:${value.lineStart}-${value.lineEnd}${value.truncated?' (range truncated)':''}\n`+
    sourceLines(value.text).map((line,i)=>`${value.lineStart+i} | ${line.replace(/\r?\n$/,'')}`).join('\n');
}

/** Keep the JSON envelope whole. Canonical source is never clipped or decorated.
 * Large diagnostic/diff fields may be shortened with an explicit flag. */
export function serializeLocalToolResult(value:unknown):string {
  let serialized=JSON.stringify(value);
  if(serialized.length<=10000)return serialized;
  if(!value||typeof value!=='object'||(value as CanonicalFileRead).encoding==='utf-8')throw Error('LOCAL_TOOL_RESULT_LIMIT');
  const bounded:Record<string,unknown>={...value as Record<string,unknown>,outputTruncated:true};
  for(const key of ['stdout','stderr','diff'])if(typeof bounded[key]==='string')bounded[key]=(bounded[key] as string).slice(0,1500);
  serialized=JSON.stringify(bounded);
  if(serialized.length>10000)throw Error('LOCAL_TOOL_RESULT_LIMIT');
  return serialized;
}
