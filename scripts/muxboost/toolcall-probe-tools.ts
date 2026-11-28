/** Conformance evaluation only. No application imports this module. */
import { keys, object, validateTool } from '../../apps/desktop/src/main/muxboost/tools.js';
import { validateLocalAction } from '../../apps/desktop/src/main/muxboost/local-action-authority.js';
export const READ = {type:'function',function:{name:'read_file_range',description:'Read exact lines of a project text file. These probe text files have one line.',parameters:{type:'object',properties:{path:{type:'string'},lineStart:{type:'integer',minimum:1},lineEnd:{type:'integer',minimum:1}},required:['path','lineStart','lineEnd'],additionalProperties:false}}};
export const WRITE = {type:'function',function:{name:'WRITE_FILE',description:'Replace one project text file with the complete content. A Host approval card must approve the change.',parameters:{type:'object',properties:{relativePath:{type:'string'},content:{type:'string'},reason:{type:'string'}},required:['relativePath','content','reason'],additionalProperties:false}}};
export function nativeIntent(message:unknown, allowed:string[]) {
  const m=object(message);
  if(m.tool_calls===undefined || (Array.isArray(m.tool_calls)&&m.tool_calls.length===0))return null;
  if(!Array.isArray(m.tool_calls)||m.tool_calls.length!==1)throw Error('ONE_TOOL_CALL_REQUIRED');
  const c=object(m.tool_calls[0]);keys(c,['type','id','index','function']);
  if(c.type!=='function'||typeof c.id!=='string'||! /^[\w-]{1,128}$/.test(c.id))throw Error('INVALID_TOOL_CALL');
  const fn=object(c.function);keys(fn,['name','arguments']);
  if(typeof fn.name!=='string'||!allowed.includes(fn.name))throw Error('UNKNOWN_TOOL');
  if(typeof fn.arguments!=='string'||Buffer.byteLength(fn.arguments)>40000)throw Error('ARGUMENT_BUDGET');
  const args=object(JSON.parse(fn.arguments));
  if(fn.name==='WRITE_FILE'){
    keys(args,['relativePath','content','reason']);
    return {id:c.id,tool:fn.name,arguments:args,action:validateLocalAction({action:'WRITE_FILE',...args})};
  }
  const intent=validateTool({tool:fn.name,arguments:args});
  return {id:c.id,...intent};
}
