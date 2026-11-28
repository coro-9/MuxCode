import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { expectedProviderDelivery, validateProviderDelivery, createPackagePolicy, loadPackagePolicy,
  validateSourceInputs, validateResourceInputs, resourceEntryWithContent, PROVIDER_DELIVERY_PATH, MAX_DELIVERY_BYTES } from './package-input-policy.mjs';
import { installedEntryPolicy, nupkgEntryPolicy, boundedDeliveryContent } from './validate-package-inputs.mjs';
import { buildForgeConfig } from './forge-config.mjs';

const file=(path,size)=>({path,size,sha256:'a'.repeat(64)});
const runtime={version:1,artifacts:[
  {id:'codex',version:'0.163.0',sha256:'1'.repeat(64),files:[file('bin/codex.exe',3)]},
  {id:'powershell',version:'7.4.13',sha256:'2'.repeat(64),files:[file('pwsh.exe',4),file('readme.txt',2)]},
  {id:'kimi',version:'2.0.2',sha256:'3'.repeat(64),delivery:'managed-private-download',redistributionStatus:'BLOCKED_TERMS_OR_DISTRIBUTION'},
]};
const sdk={version:1,sdkVersion:'1.0.13',runtimeVersion:'1.0.83',sha256:'4'.repeat(64),files:[file('runtime.exe',5)]};
const owner={version:1,files:[file('runtime-supervisor.cjs',6)],dependencies:[{name:'koffi',version:'3.2.1',sha256:'5'.repeat(64),files:[file('native.node',7)]}]};
const powershell={version:'7.4.13',sha256:'2'.repeat(64),files:[file('pwsh.exe',4)],omittedDocumentation:[file('readme.txt',2)]};
const selected={runtime,sdk,owner,powershell};
const expected={version:1,delivery:'mixed',managedPrivateDownloads:[{id:'kimi',version:'2.0.2',sha256:'3'.repeat(64),redistributionStatus:'BLOCKED_TERMS_OR_DISTRIBUTION'}],sdkVersion:'1.0.13',artifacts:[
  {id:'codex',version:'0.163.0',archiveSha256:'1'.repeat(64),archiveFiles:1,files:1,expandedBytes:3},
  {id:'powershell',version:'7.4.13',archiveSha256:'2'.repeat(64),archiveFiles:2,files:1,expandedBytes:4},
  {id:'copilot-sdk',version:'1.0.83',archiveSha256:'4'.repeat(64),archiveFiles:1,files:1,expandedBytes:5},
  {id:'koffi',version:'3.2.1',archiveSha256:'5'.repeat(64),archiveFiles:1,files:1,expandedBytes:7},
]};
const encode=value=>JSON.stringify(value,null,2),good=encode(expected);
const policy=createPackagePolicy({providerDelivery:expected,providerFiles:['codex/0.163.0/bin/codex.exe']});
function fixture(t) {
  const base=resolve(process.env.REL004_TEST_TMP??tmpdir());
  const dir=mkdtempSync(join(base,'rel004-delivery-'));
  t.after(()=>{assert.ok(resolve(dir).startsWith(base+sep));rmSync(dir,{recursive:true,force:true});});
  for(const rel of ['app/provider-engines','app/muxboost-assets','copied/resources/provider-engines','copied/resources/muxboost-assets'])mkdirSync(join(dir,rel),{recursive:true});
  writeFileSync(join(dir,'app/package.json'),'{}');
  const put=content=>{for(const base of ['app','copied/resources'])writeFileSync(join(dir,base,PROVIDER_DELIVERY_PATH),content);};
  const check=()=>{validateSourceInputs(join(dir,'app'),policy);validateResourceInputs(join(dir,'copied/resources'),policy);};
  return {dir,put,check};
}

test('version-1 delivery contract matches the real generator and independent expected identities',()=>{
  assert.deepEqual(expectedProviderDelivery(selected),expected);
  const source=readFileSync(fileURLToPath(new URL('../../apps/desktop/scripts/prepare-provider-engines.mjs',import.meta.url)),'utf8');
  // Evaluate only the exact pure object passed to the real generator's JSON
  // writer. Never import its acquisition, filesystem staging or provider code.
  const match=source.match(/writeFileSync\(join\(stage,'delivery\.json'\),JSON\.stringify\((\{version:1,[^\r\n]+\}),null,2\)\);/);
  assert.ok(match,'review generator schema changes explicitly');
  const generated=Function('artifacts','sdk','inventory',`return (${match[1]})`)(runtime.artifacts,sdk,expected.artifacts);
  assert.equal(encode(generated),good);
  assert.equal(validateProviderDelivery(good,expected),true);
  assert.throws(()=>expectedProviderDelivery({...selected,runtime:{...runtime,version:2}}),/manifest version/);
  assert.throws(()=>expectedProviderDelivery({...selected,powershell:{...powershell,version:'old'}}),/PowerShell delivery profile/);
});

test('pre-copy and copied-resource hook delegates accept only legitimate generated delivery metadata',t=>{
  const f=fixture(t);f.put(good);assert.doesNotThrow(f.check);
  const contentEntry=resourceEntryWithContent(join(f.dir,'copied'),{path:'resources/'+PROVIDER_DELIVERY_PATH,kind:'file'},'resources/');
  assert.doesNotThrow(()=>installedEntryPolicy(policy)(contentEntry));
  assert.doesNotThrow(()=>nupkgEntryPolicy(installedEntryPolicy(policy))({fileName:'lib/net45/resources/'+PROVIDER_DELIVERY_PATH,content:Buffer.from(good)}));
  const hooks=buildForgeConfig().packagerConfig;
  assert.equal(hooks.afterCopyExtraResources.length,1);
  assert.match(String(hooks.beforeCopy[0]),/validateSourceInputs\(APP_DIR\)/);
  assert.match(String(hooks.afterCopyExtraResources[0]),/validateResourceInputs\(resolve\(buildPath,'resources'\),inputPolicy\)/);
});

test('actual Forge hook bodies propagate source and copied delivery failures through their callbacks',t=>{
  const f=fixture(t);f.put(good);
  const config=buildForgeConfig().packagerConfig,secondaryGates=[];
  // Isolate the existing callbacks' closure around a synthetic app. The real
  // policy executes; the separate notice/bundle checks are recorded stubs, so
  // neither a product bundle nor any provider/resource preparation can run.
  const hooks=Function('APP_DIR','validateSourceInputs','validateResourceInputs','verifyThirdPartyNotices','execFileSync','resolve',
    `let inputPolicy; return {before:${config.beforeCopy[0]},after:${config.afterCopyExtraResources[0]}};`)(
    join(f.dir,'app'),app=>validateSourceInputs(app,policy),validateResourceInputs,
    ()=>secondaryGates.push('notices'),()=>secondaryGates.push('bundle'),resolve);
  const invoke=hook=>{let called=0,result;hook(join(f.dir,'copied'),'fixture','win32','x64',error=>{called++;result=error;});assert.equal(called,1);return result;};
  assert.match(invoke(hooks.after).message,/missing pre-copy policy/);
  assert.equal(invoke(hooks.before),undefined);assert.deepEqual(secondaryGates,['notices','bundle']);
  assert.equal(invoke(hooks.after),undefined);
  writeFileSync(join(f.dir,'copied/resources',PROVIDER_DELIVERY_PATH),'{}');
  assert.match(invoke(hooks.after).message,/differs from selected/);
  writeFileSync(join(f.dir,'app',PROVIDER_DELIVERY_PATH),'{}');
  assert.match(invoke(hooks.before).message,/differs from selected/);
  assert.deepEqual(secondaryGates,['notices','bundle'],'failed source policy must stop subsequent gates');
});

test('both filesystem boundaries reject missing, malformed, oversized and forged metadata',t=>{
  const f=fixture(t);
  assert.throws(()=>validateSourceInputs(join(f.dir,'app'),policy),/delivery metadata missing/);
  assert.throws(()=>validateResourceInputs(join(f.dir,'copied/resources'),policy),/delivery metadata missing/);
  const mutations=[v=>v.version=2,v=>v.delivery='bundled',v=>v.sdkVersion='0.0.0',v=>v.extra='unexpected',
    v=>v.artifacts[0].version='0.158.0',v=>v.artifacts[0].id='forged',v=>v.artifacts[0].archiveSha256='f'.repeat(64),
    v=>v.artifacts[0].files++,v=>v.artifacts[0].archiveFiles++,v=>v.artifacts[0].expandedBytes++,
    v=>v.artifacts[0].path='../private',v=>v.artifacts.pop(),v=>v.artifacts.push(v.artifacts[0]),
    v=>v.managedPrivateDownloads[0].redistributionStatus='GRANTED',v=>v.managedPrivateDownloads[0].sha256='f'.repeat(64),
    v=>v.managedPrivateDownloads[0].version='wrong-revision'];
  const bad=['{broken',good.replace('"version": 1','"version": 0, "version": 1'),' '.repeat(MAX_DELIVERY_BYTES+1),
    ...mutations.map(change=>{const v=structuredClone(expected);change(v);return encode(v);})];
  for(const content of bad){
    f.put(content);
    assert.throws(()=>validateSourceInputs(join(f.dir,'app'),policy),/PACKAGE_INPUT/);
    assert.throws(()=>validateResourceInputs(join(f.dir,'copied/resources'),policy),/PACKAGE_INPUT/);
    assert.throws(()=>installedEntryPolicy(policy)({path:'resources/'+PROVIDER_DELIVERY_PATH,content}),/PACKAGE_INPUT/);
    assert.throws(()=>nupkgEntryPolicy(installedEntryPolicy(policy))({fileName:'lib/net45/resources/'+PROVIDER_DELIVERY_PATH,content}),/PACKAGE_INPUT/);
  }
  assert.throws(()=>policy.assertEntry({path:PROVIDER_DELIVERY_PATH},'resources'),/content is required/);
});

test('unknown siblings, path/case aliases and existing app-root refusals stay closed',t=>{
  const f=fixture(t);f.put(good);
  for(const path of ['provider-engines/other.json','provider-engines/DELIVERY.json','provider-engines/./delivery.json',
    'provider-engines/../delivery.json','provider-engines/delivery.json.','provider-engines/delivery.json:stream',
    'provider-engines/%64elivery.json','provider-engines/DELIVE~1.JSON','provider-engines/private/delivery.json']){
    assert.throws(()=>policy.assertEntry({path,content:good},'resources'),/PACKAGE_INPUT/);
    assert.throws(()=>installedEntryPolicy(policy)({path:'resources/'+path,content:good}),/PACKAGE_INPUT/);
  }
  for(const path of ['dist-test-coding.cjs','dist-test-studio-reports.cjs','profile/state.json','nul'])
    assert.throws(()=>policy.assertEntry({path}),/PACKAGE_INPUT/);
  writeFileSync(join(f.dir,'app/provider-engines/other.json'),'{}');
  assert.throws(()=>validateSourceInputs(join(f.dir,'app'),policy),/unapproved resources/);
});

test('source and copied delivery metadata reject junction ancestors without reading targets',t=>{
  const f=fixture(t);f.put(good);
  const target=join(f.dir,'synthetic-untrusted');mkdirSync(target);writeFileSync(join(target,'delivery.json'),good);
  for(const base of ['app','copied/resources']) {
    const link=join(f.dir,base,'provider-engines');
    // Both the directory and target are fresh task fixtures verified above.
    assert.ok(resolve(link).startsWith(resolve(f.dir)+sep));rmSync(link,{recursive:true});
    symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
  }
  assert.throws(()=>validateSourceInputs(join(f.dir,'app'),policy),/junction|linked/);
  assert.throws(()=>validateResourceInputs(join(f.dir,'copied/resources'),policy),/junction|linked/);
});

test('archive metadata streams are bounded before schema validation without creating an archive',async()=>{
  const bytes=Buffer.from(good),content=await boundedDeliveryContent(Readable.from([bytes.subarray(0,8),bytes.subarray(8)]),bytes.length);
  assert.equal(validateProviderDelivery(content,expected),true);
  for(const size of [0,-1,MAX_DELIVERY_BYTES+1])await assert.rejects(()=>boundedDeliveryContent(Readable.from([]),size),/invalid\/oversized/);
  await assert.rejects(()=>boundedDeliveryContent(Readable.from([bytes]),bytes.length-1),/size mismatch/);
  await assert.rejects(()=>boundedDeliveryContent(Readable.from([bytes.subarray(1)]),bytes.length),/size mismatch/);
});

test('current selected manifests admit matching metadata but retain the reviewed stale-file refusal',()=>{
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const read=rel=>JSON.parse(readFileSync(join(root,'apps/desktop/assets/runtime',rel),'utf8'));
  const current=expectedProviderDelivery({runtime:read('manifest.json'),sdk:read('copilot-sdk-manifest.json'),owner:read('process-owner-manifest.json'),powershell:read('powershell-bundled-manifest.json')});
  const currentPolicy=loadPackagePolicy({chunks:[]});
  assert.doesNotThrow(()=>currentPolicy.assertEntry({path:PROVIDER_DELIVERY_PATH,content:encode(current)},'resources'));
  const stale=structuredClone(current);stale.artifacts.find(a=>a.id==='codex').version='0.158.0';
  assert.throws(()=>currentPolicy.assertEntry({path:PROVIDER_DELIVERY_PATH,content:encode(stale)},'resources'),/differs from selected/);
  // Actual existing generated file is intentionally not rewritten by tests.
});
