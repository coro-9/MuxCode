import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { canonicalPath, checkedPath, createPackagePolicy, sourceCopyDecision, validateSourceInputs, forgeIgnore, walkChecked } from './package-input-policy.mjs';
import { archiveEntries, installedEntryPolicy, nupkgEntryPolicy } from './validate-package-inputs.mjs';
import { buildForgeConfig } from './forge-config.mjs';

const policy=createPackagePolicy({rendererChunks:['renderer/chunks/diagram-ABCD1234.js'],pdfFiles:['cmaps/Identity-H.bcmap'],dependencyNames:['pdfjs-dist','@napi-rs/canvas','koffi'],
  providerFiles:['codex/0.163.0/bin/codex.exe','process-owner/node_modules/koffi/build/koffi.node'],
  muxboostFiles:['runtimes/cpu-b10809/ggml.dll','runtimes/cpu-b10809/manifest.json','THIRD_PARTY_NOTICES.md']});
const allowed=['package.json','dist/main/index.js','dist/preload/preload.cjs','dist/renderer/app.js','dist/renderer/chunks/diagram-ABCD1234.js','dist/pdf/cmaps/Identity-H.bcmap',
  'assets/fonts/inter/regular.ttf','assets/fonts/inter/OFL.txt','assets/runtime/manifest.json','assets/runtime/copilot-sdk-manifest.json','assets/skills/precision-search/SKILL.md',
  'assets/legal/elkjs/LICENSE.md','assets/legal/elkjs/NOTICE.md','assets/legal/elkjs/source-provenance.json','node_modules/pdfjs-dist/build/pdf.mjs','node_modules/koffi/lib/cache.js'];
const rejected=['dist-test-coding.cjs','dist-test-studio-reports.cjs','dist-test-other.cjs','QA/report.json','private/local.json','profile/state.json','profiles/owner.json','user-data/config.json',
  'evidence/report.json','.env','.env.production','.codex/auth.json','auth.json','credential.json','dist/main/index.js.map','dist/renderer/extra.json','dist/renderer/chunks/unlisted-ABCD1234.js',
  'assets/runtime/local-profile.json','assets/legal/private/state.json','assets/fonts/inter/token.json','node_modules/not-approved/index.js','node_modules/pdfjs-dist/.env',
  'node_modules/pdfjs-dist/private/state.json','node_modules/pdfjs-dist/state/config.json','node_modules/pdfjs-dist/Local Storage/data',
  'node_modules/pdfjs-dist/test.test.cjs','node_modules/.cache/data.json','node_modules/private.json'];

test('source and archived boundaries allow required assets, declared chunks, modules and native files',()=>{
  for(const path of allowed) { assert.equal(sourceCopyDecision({path},policy),true,path);assert.doesNotThrow(()=>policy.assertEntries([{path}]),path); }
  assert.equal(canonicalPath('dist\\main\\index.js'),'dist/main/index.js');
  assert.doesNotThrow(()=>policy.assertEntry({path:'dist\\main\\index.js'}));
});
test('both boundaries fail closed on app-root bundles, protected state and unexpected nested files',()=>{
  for(const path of rejected) {
    assert.throws(()=>sourceCopyDecision({path},policy),/PACKAGE_INPUT/,path);
    assert.throws(()=>policy.assertEntries([{path}]),/PACKAGE_INPUT/,path);
  }
});
test('only known authoring/generated roots are excluded before copy; they are forbidden after copy',()=>{
  for(const path of ['src/main/index.ts','scripts/build.mjs','dist-dev/DEV_BUILD_MANIFEST.json','dist-dev.previous-synthetic/main/index.js','.tmp-tests/private/file','out/old/anything','provider-engines/codex/0.163.0/bin/codex.exe']) {
    assert.equal(sourceCopyDecision({path},policy),false,path);
    assert.throws(()=>policy.assertEntries([{path}]),/PACKAGE_INPUT/,path);
  }
});
test('traversal, drive/UNC, ADS, percent aliases, case aliases and nonrecursive masquerades are rejected',()=>{
  for(const path of ['../package.json','dist/../package.json','dist/./main/index.js','/package.json','C:\\private\\data','\\\\server\\private','//private','dist//main/index.js','dist/main/index.js:secret',
    'dist/%2e%2e/package.json','dist/main/index.js.','dist/main/index.js ','DIST/main/index.js','assets/runtime/MANIFEST.json','node_modules/PDFJS-DIST/build/pdf.mjs','dist/main/NUL.js','dist/main/INDEX~1.JS','dist/main/hidden\0.js'])
    for(const check of [e=>sourceCopyDecision(e,policy),e=>policy.assertEntries([e])]) assert.throws(()=>check({path}),/PACKAGE_INPUT/,path);
  assert.throws(()=>policy.assertEntries([{path:'dist/main/index.js'},{path:'dist\\main\\index.js'}]),/duplicate\/case alias/);
  assert.throws(()=>policy.assertEntry({path:'package.json',kind:'directory'}),/unapproved/);
  assert.throws(()=>policy.assertEntry({path:'assets',kind:'file'}),/unapproved/);
});
test('entire ASAR header is checked, including root entries and links, without extracting payloads',()=>{
  const header={files:{'package.json':{size:2},dist:{files:{main:{files:{'index.js':{size:1}}}}}}};
  assert.doesNotThrow(()=>policy.assertEntries(archiveEntries(header)));
  assert.throws(()=>policy.assertEntries(archiveEntries({files:{...header.files,'dist-test-coding.cjs':{size:1}}})),/PACKAGE_INPUT/);
  assert.throws(()=>archiveEntries({files:{dist:{link:'../synthetic-private'}}}),/link refused/);
  assert.throws(()=>archiveEntries({files:{'dist/../private':{size:1}}}),/invalid ASAR/);
});
test('loose and unpacked resources use exact declared inventories, including native modules',()=>{
  const check=installedEntryPolicy(policy,['node_modules/koffi/lib/cache.js','node_modules/@napi-rs/canvas/canvas.node']);
  for(const path of ['muxcode.exe','LICENSE','LICENSES.chromium.html','locales/en-US.pak','resources/app.asar',
    'resources/app.asar.unpacked/node_modules/koffi/lib/cache.js','resources/provider-engines/codex/0.163.0/bin/codex.exe',
    'resources/provider-engines/process-owner/node_modules/koffi/build/koffi.node','resources/muxboost-assets/runtimes/cpu-b10809/ggml.dll']) assert.doesNotThrow(()=>check({path}));
  for(const path of ['resources/app.asar.unpacked/node_modules/@napi-rs/canvas/canvas.node','debug.log','locales/private.pak/extra','resources/private/state.json','resources/provider-engines/codex/0.158.0/bin/codex.exe','resources/provider-engines/kimi/2.0.2/kimi.exe',
    'resources/provider-engines/process-owner/node_modules/koffi/private.txt','resources/muxboost-assets/models/high/model.gguf','resources/muxboost-assets/runtimes/cpu-b10809/unlisted.dll',
    'resources/app.asar.unpacked/node_modules/pdfjs-dist/build/pdf.mjs','resources/app.asar.unpacked/dist-test-coding.cjs']) assert.throws(()=>check({path}),/PACKAGE_INPUT/,path);
  assert.throws(()=>check({path:'resources',kind:'link'}),/link\/special/);
});
test('filesystem preflight and Forge ignore reject nested surprises without following junctions',t=>{
  const fixture=mkdtempSync(join(process.env.REL004_TEST_TMP??tmpdir(),'rel004-policy-'));
  t.after(()=>{
    const base=resolve(process.env.REL004_TEST_TMP??tmpdir())+sep,target=resolve(fixture);
    assert.ok(target.startsWith(base)&&basename(target).startsWith('rel004-policy-'));
    rmSync(target,{recursive:true,force:true});
  });
  const app=join(fixture,'app');mkdirSync(app);
  for(const dir of ['dist/main','provider-engines','muxboost-assets','src'])mkdirSync(join(app,dir),{recursive:true});
  writeFileSync(join(app,'package.json'),'{}');writeFileSync(join(app,'dist/main/index.js'),'// synthetic');
  assert.doesNotThrow(()=>validateSourceInputs(app,policy));
  const ignore=forgeIgnore(app,()=>policy);
  assert.equal(ignore(''),false);assert.equal(ignore('/src'),true);assert.equal(ignore('/package.json'),false);
  assert.throws(()=>ignore('//package.json'),/invalid Forge/);
  writeFileSync(join(app,'dist/main/extra.cjs'),'// synthetic');
  assert.throws(()=>validateSourceInputs(app,policy),/unapproved app/);
  rmSync(join(app,'dist/main/extra.cjs'));
  const external=join(fixture,'synthetic-private');mkdirSync(external);writeFileSync(join(external,'sentinel.txt'),'SYNTHETIC_ONLY');
  symlinkSync(external,join(app,'assets'),process.platform==='win32'?'junction':'dir');
  const visited=[];
  assert.throws(()=>walkChecked(app,e=>{visited.push(e.path);policy.assertEntry(e);}),/links and nonregular/);
  assert.ok(!visited.some(p=>p.includes('sentinel')));
  assert.throws(()=>validateSourceInputs(app,policy),/links and nonregular/);
  assert.throws(()=>checkedPath(join(app,'assets'),'sentinel.txt'),/linked root\/ancestor/);
  assert.throws(()=>checkedPath(join(app,'assets','sentinel.txt')),/linked root\/ancestor/);
});
test('nupkg wrapper and payload namespaces reject aliases, link metadata and unexpected outer files',()=>{
  const create=()=>nupkgEntryPolicy(installedEntryPolicy(policy,[],{squirrel:true}));
  const check=create();
  for(const fileName of ['[Content_Types].xml','_rels/.rels','muse_code_desktop_windows.nuspec','lib/net45/muxcode.exe','lib/net45/squirrel.exe',
    'lib/net45/resources/app.asar','lib/net45/resources/provider-engines/codex/0.163.0/bin/codex.exe'])assert.doesNotThrow(()=>check({fileName}));
  for(const fileName of ['../escape','lib/net45/../private','lib/net45/resources/qa/report.json','lib/net45/dist-test-coding.cjs','lib/net45/resources/provider-engines/extra.txt','[Content_Types].xml/','other.nuspec','lib/net45/%2e%2e/private'])
    assert.throws(()=>create()({fileName}),/PACKAGE_INPUT/);
  assert.throws(()=>check({fileName:'lib/net45/MUXCODE.EXE'}),/duplicate\/case alias/);
  assert.throws(()=>create()({fileName:'lib/net45/muxcode.exe',externalFileAttributes:0xa000<<16}),/symlink/);
});
test('effective Forge and PowerShell validation wire the same policy, with symlink dereference disabled',()=>{
  const config=buildForgeConfig().packagerConfig;
  assert.equal(typeof config.ignore,'function');assert.equal(config.derefSymlinks,false);
  assert.equal(config.beforeCopy.length,1);assert.equal(config.afterCopy.length,1);
  const ps=readFileSync(fileURLToPath(new URL('./validate-packaged-app.ps1',import.meta.url)),'utf8');
  assert.match(ps,/validate-package-inputs\.mjs/);assert.match(ps,/if \(\$LASTEXITCODE -ne 0\).*Whole-package input policy failed/);
  const launcher=readFileSync(fileURLToPath(new URL('./forge-local.mjs',import.meta.url)),'utf8');
  assert.ok(launcher.indexOf('validateSourceInputs(dir)')<launcher.indexOf('await api.package(options)'));
  assert.ok(launcher.indexOf('validatePackagedInputs(resolve(outDir')<launcher.indexOf('await makeWindowsDistributables('));
});

test('optional native Node canvas stays outside distribution at every dependency nesting level',()=>{
  for(const path of ['node_modules/@napi-rs/canvas','node_modules/@napi-rs/canvas/index.js',
    'node_modules/pdfjs-dist/node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node',
    'node_modules/@napi-rs/canvas-win32-arm64-msvc/package.json']){
    assert.equal(sourceCopyDecision({path},policy),false,path);
    assert.throws(()=>policy.assertEntry({path}),/optional native PDF canvas/,path);
  }
});
