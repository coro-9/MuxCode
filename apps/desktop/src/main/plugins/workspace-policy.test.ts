import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConnectorTools, createConnectorReadAccess, type ConnectorToolHost } from '../connector-tools.js';
import { detectPersonalCapability, dispatchPersonalCapability, type PersonalCapabilityDeps } from '../personal/capabilities.js';
import { personalWorkspaceMail } from './workspace-policy.js';
import type { PersonalBot } from '../../personal/contracts.js';

const sensitive = 'workspace-only-fixture';
const host = {
  async list() {
    return (['drive','gmail','github'] as const).map(id => ({ id, name: id, kind: 'cloud', category:'cloud', status:'connected',
      hasToken:true, accountLabel: id === 'github' ? 'github-fixture' : sensitive, writeTools: id === 'drive' ? ['file_create'] : [], localTools: [] }));
  },
  async readTool(id: string) { assert.equal(id,'github'); return {data:'GitHub works',truncated:false}; },
  async requestWrite(id: string) {
    assert.equal(id,'drive');
    return { approvalId:'ap-1', connectorId:'drive',tool:'file_create',method:'POST',url:'https://www.googleapis.com/drive/v3/files',summary:'Create file'};
  },
} as unknown as ConnectorToolHost;

test('model list and reads on the dynamic Codex, Copilot and MCP surfaces protect Google identity and content, preserving Drive write approval', async () => {
  for (const providerId of ['codex','copilot','mcp']) {
    const defs = buildConnectorTools({host, binding:{providerId, conversationId:'c'}});
    const call = async (name: string, args: unknown) => {
      const result = await defs.find(d => d.name === name)!.handle(args);
      return JSON.parse((result.content[0] as {text: string}).text);
    };
    const listed = await call('plugin_list',{});
    assert.doesNotMatch(JSON.stringify(listed),new RegExp(sensitive));
    assert.match(JSON.stringify(listed),/github-fixture/);
    for (const [connector,tool] of [['drive','files_list'],['gmail','messages_list']]) {
      assert.deepEqual(listed.connectors.find((row: any) => row.id === connector).tools.read,[]);
      assert.equal((await call('plugin_read',{connector,tool})).error,'PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW');
    }
    const approval = await call('plugin_write',{connector:'drive',tool:'file_create',summary:'Create a file',args:{}});
    assert.equal(approval.status,'approval_required'); assert.equal(approval.approvalId,'ap-1');
    assert.equal((await call('plugin_read',{connector:'github',tool:'repo_get'})).data,'GitHub works');
  }
});

test('native MU-1/read bridge and optional review cannot receive any Workspace result', async () => {
  const access = createConnectorReadAccess(host);
  for(const [connector,tool] of [['drive','file_download'],['gmail','message_read']])
    await assert.rejects(access.read({connector,tool}),/PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW/);
  assert.deepEqual(await access.read({connector:'github',tool:'repo_get'}), {data:'GitHub works',truncated:false});
});

test('Personal mailbox probes withhold identity, direct and automatic Google reads stop before the host, other provider behavior survives', async () => {
  const actual = { connected: true, account: sensitive, generation: 3, connectionId: sensitive };
  let reads = 0;
  const mail = personalWorkspaceMail({
    status: async () => actual,
    search: async (provider,query) => { reads++;return {provider,query,account:sensitive,messages:[],truncated:false}; },
  });
  assert.deepEqual(await mail.status('gmail'),{connected:true,account:null});
  await assert.rejects(mail.search('gmail','q',1),/PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW/);
  assert.deepEqual(await mail.status('outlook'),actual);
  assert.equal((await mail.search('outlook','q',1)).account,sensitive);
  const deps = {googleLocalView:true, mail, files:null,web:null };
  const bot = {connectorIds:['gmail','drive']} as PersonalBot;
  for(const intent of [{kind:'mail', provider:'gmail',query:'a'},{kind:'mail',provider:'auto',query:'a'},{kind:'drive',op:'read',name:'a'},{kind:'drive',op:'list'}] as const)
    await assert.rejects(dispatchPersonalCapability(intent,bot,deps,{webEnabled:false,authorize:async()=>{}}),/PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW/);
  assert.equal(reads,1);
});

test('blob append suggests a separate, named UTF-8 copy and never reads or replaces the source; native appends remain server-side', async () => {
  const bot = {connectorIds:['drive'],connectorPermissions:{drive:'edit'}} as unknown as PersonalBot;
  const writes:string[] = [], reads:string[] = [];
  let mime = 'text/plain';
  const deps:PersonalCapabilityDeps = {googleLocalView:true,mail:null,files:null,web:null,connectors:{
    status:async()=>({connected:true,account:sensitive}),
    readTool:async(_id,tool)=>{reads.push(tool); return {data:{files:[{id:'src',name:'original.txt',mimeType:mime}]},truncated:false};},
    writeTool:async(_id,_connector,tool)=>{writes.push(tool); return {status:'executed',result:{id:sensitive}};},
  }};
  const intent = {kind:'drive',op:'append',name:'original.txt',text:'new text'} as const;
  const options = {webEnabled:false,authorize:async()=>{}};
  const result = await dispatchPersonalCapability(intent,bot,deps,options);
  assert.deepEqual(result.data,{status:'copy-offered'}); assert.deepEqual(writes,[]); assert.deepEqual(reads,['files_search']);
  for (const command of ['Copy Google Drive "original.txt" as "edited.txt" and append: new text','انسخ من Google Drive "original.txt" باسم "edited.txt" وأضف: new text']) {
    const copy = detectPersonalCapability(command);
    assert.deepEqual(copy,{kind:'drive',op:'copy-append',name:'original.txt',newName:'edited.txt',text:'new text'});
    const saved=await dispatchPersonalCapability(copy!,bot,deps,options);
    assert.deepEqual(saved.data,{status:'copy-created'});
    assert.doesNotMatch(JSON.stringify(saved),new RegExp(sensitive));
  }
  for (mime of ['application/vnd.google-apps.document','application/vnd.google-apps.spreadsheet'])
    assert.deepEqual((await dispatchPersonalCapability(intent,bot,deps,options)).data,{status:'complete'});
  assert.deepEqual(writes,['file_copy_append','file_copy_append','doc_append','sheet_append']);
});

test('personal Drive mutation returns only a safe receipt after admitted writes; refusal and provider errors omit names and account', async () => {
  const bot = {connectorIds:['drive'],connectorPermissions:{drive:'edit'}} as unknown as PersonalBot;
  let writes = 0;
  const deps: PersonalCapabilityDeps = { googleLocalView:true, mail:null,files:null,web:null, connectors:{
    status:async () => ({connected:true,account:sensitive}),
    readTool: async () => ({data:{id:'doc',name:sensitive,mimeType:'text/plain',webViewLink:sensitive},truncated:false}),
    writeTool: async () => {writes++;return {status:'executed',result:{id:'doc',name:sensitive}};},
  }};
  const intent = {kind:'drive',op:'create',mime:'text/plain',name:'Requested'} as const;
  const denied=async()=>{throw Error('CAPABILITY_NOT_ADMITTED');};
  await assert.rejects(dispatchPersonalCapability(intent,bot,deps,{webEnabled:false,authorize:denied}),/CAPABILITY_NOT_ADMITTED/);
  assert.equal(writes,0);
  const result = await dispatchPersonalCapability(intent,bot,deps,{webEnabled:false,authorize:async()=>{}});
  assert.deepEqual(result.data,{status:'complete'});assert.deepEqual(result.receipts,[]);assert.equal(writes,1);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(sensitive));
  const failure = await dispatchPersonalCapability(intent,bot,{...deps,connectors:{...deps.connectors!,writeTool:async()=>{throw Error(sensitive);}}},{webEnabled:false,authorize:async()=>{}});
  assert.deepEqual(failure.data,{status:'failed'});assert.doesNotMatch(JSON.stringify(failure),new RegExp(sensitive));
});
