import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { matchesWorkspaceRelease, matchesRestrictedWorkspaceRelease, inspectRestrictedPackage, requireWorkspaceReleaseApproval, workspaceFlows } from './workspace-release-approval.mjs';

const asar = createRequire(import.meta.url)('@electron/asar');
const manifest = { version:'1.0.3', config:{ publisherOAuth:{
  githubClientId:'a'.repeat(20),googleDesktopClientId:'123-muxcode.apps.googleusercontent.com',
}}};
const fingerprint = 'a'.repeat(64), today = 1800000000000;
const mode = 'existing-grants-and-web';
const officialId = '895495946972-epmebsqi1jp60eh418d3gdvsi0rlot3n.apps.googleusercontent.com';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function review() {
  return { version:'1.0.3',googleDesktopClientId:manifest.config.publisherOAuth.googleDesktopClientId,
    asarSha256:fingerprint,reviewUntil:today+86400000,verificationSha256:'b'.repeat(64),
    flows:Object.fromEntries(workspaceFlows.map(name=>[name,{disposition:'host-only',evidenceSha256:'c'.repeat(64)}])) };
}
test('every recorded Google path must have an exact reviewed destination and evidence',()=>{
  assert.ok(matchesWorkspaceRelease(review(),manifest,fingerprint,today));
  for(const name of workspaceFlows) {
    const missing=review();delete missing.flows[name];
    assert.equal(matchesWorkspaceRelease(missing,manifest,fingerprint,today),false,name);
    for(const invalid of [{disposition:'user-selected'},{disposition:'*'},{evidenceSha256:''}]) {
      const changed=review();Object.assign(changed.flows[name],invalid);
      assert.equal(matchesWorkspaceRelease(changed,manifest,fingerprint,today),false,name);
    }
  }
  for(const invalid of [{version:'9.9.9'},{googleDesktopClientId:'123-other.apps.googleusercontent.com'},
    {reviewUntil:today},{verificationSha256:''},{asarSha256:'e'.repeat(64)}])
    assert.equal(matchesWorkspaceRelease({...review(),...invalid},manifest,fingerprint,today),false);
});
test('real packaged 1.0.3 cannot promote itself with public IDs, embedded receipts, or unsigned claims',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mux-workspace-release-'));
  try {
    const folder=join(dir,'input');await mkdir(folder);
    const app={...manifest,config:{...manifest.config,googleWorkspaceApproved:true,workspaceReview:review()}};
    await writeFile(join(folder,'package.json'),JSON.stringify(app));
    const archive=join(dir,'app.asar');await asar.createPackage(folder,archive);
    await assert.rejects(requireWorkspaceReleaseApproval(archive),/WORKSPACE_RELEASE: publisher approval/);
    await assert.rejects(requireWorkspaceReleaseApproval(archive,'1.0.3'),/WORKSPACE_RELEASE: publisher approval/);
    await writeFile(join(folder,'package.json'),JSON.stringify({...app,version:'1.0.2'}));
    const old=join(dir,'historical.asar');await asar.createPackage(folder,old);
    await requireWorkspaceReleaseApproval(old);
    await assert.rejects(requireWorkspaceReleaseApproval(old,'1.0.3'),/packaged version differs/);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('limited Google enrollment binds the actual executable, ASAR integrity and all seven evidence records',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mux-restricted-workspace-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,'input'), resources=join(dir,'resources');
  await mkdir(join(source,'dist','main'),{recursive:true});await mkdir(resources);
  const app={version:'1.0.3',config:{googleWorkspaceAccess:mode,publisherOAuth:{googleDesktopClientId:officialId}}};
  await writeFile(join(source,'package.json'),JSON.stringify(app));
  await writeFile(join(source,'dist','main','index.js'),'// synthetic main\n');
  const archive=join(resources,'app.asar'),exe=join(dir,'muxcode.exe');
  await asar.createPackage(source,archive);
  const ed=await createRequire(import.meta.url)('resedit/cjs').load();
  async function executable(value){
    const pe=ed.NtExecutable.createEmpty(),res=ed.NtExecutableResource.from(pe);
    const data=JSON.stringify([{file:'resources/app.asar',alg:'SHA256',value}]);
    res.entries.push({type:'INTEGRITY',id:'ELECTRONASAR',lang:1033,codepage:0,bin:Uint8Array.from(Buffer.from(data)).buffer});
    res.outputResource(pe);await writeFile(exe,Buffer.from(pe.generate()));
  }
  const header=sha(asar.getRawHeader(archive).headerString);
  await executable(header);
  const binding=await inspectRestrictedPackage(archive);
  const row={accessMode:mode,version:'1.0.3',sourceCommit:'f'.repeat(40),googleDesktopClientId:officialId,
    ...binding,modeEvidenceSha256:'d'.repeat(64),flows:review().flows};
  assert.ok(matchesRestrictedWorkspaceRelease(row,app,binding));
  for(const key of Object.keys(binding)) assert.equal(matchesRestrictedWorkspaceRelease(row,app,{...binding,[key]:'1'.repeat(64)}),false);
  for(const key of workspaceFlows){
    const flows={...row.flows};delete flows[key];
    assert.equal(matchesRestrictedWorkspaceRelease({...row,flows},app,binding),false);
  }
  for(const access of [undefined,'reviewer-consent','typo'])
    assert.equal(matchesRestrictedWorkspaceRelease(row,{...app,config:{...app.config,googleWorkspaceAccess:access}},binding),false);
  assert.equal(matchesWorkspaceRelease(review(),app,fingerprint,today),false);
  await assert.rejects(requireWorkspaceReleaseApproval(archive,'1.0.3'),/exact reviewed application/);
  const policyPath=new URL('./workspace-release-approval.mjs',import.meta.url);
  const policy=await readFile(policyPath,'utf8'),literal='const reviewedWorkspaceReleases = Object.freeze(';
  const start=policy.indexOf(literal)+literal.length,close=policy.indexOf(');',start);
  const existing=JSON.parse(policy.slice(start,close));
  const testModule=join(dir,'enrolled.mjs');
  await writeFile(testModule,policy.slice(0,start)+JSON.stringify([...existing,row])+policy.slice(close));
  const run=()=>spawnSync(process.execPath,['--input-type=module','-e',
    'const {requireWorkspaceReleaseApproval}=await import(process.argv[1]);await requireWorkspaceReleaseApproval(process.argv[2],"1.0.3")',
    pathToFileURL(testModule).href,archive],{encoding:'utf8',env:{...process.env,NODE_PATH:fileURLToPath(new URL('../../node_modules/',import.meta.url))}});
  const ok=run();assert.equal(ok.status,0,ok.stderr);
  await executable('0'.repeat(64));
  await assert.rejects(inspectRestrictedPackage(archive),/integrity differs/);
  assert.notEqual(run().status,0);
});
