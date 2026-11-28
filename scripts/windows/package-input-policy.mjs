// Build INPUT policy only, not a source-publication list. No copying or assembly.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function canonicalPath(raw) {
  if (typeof raw !== 'string' || !raw || /[\x00-\x1f\x7f:%]/.test(raw)) throw Error('PACKAGE_INPUT: invalid relative path');
  const p = raw.replaceAll('\\', '/');
  if (p.startsWith('/') || p.endsWith('/') || p.split('/').some(s => !s || s === '.' || s === '..' || /[ .]$|[<>"|?*~]/.test(s) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))
    throw Error('PACKAGE_INPUT: traversal, absolute path or Windows alias refused');
  if (p.normalize('NFC') !== p) throw Error('PACKAGE_INPUT: noncanonical Unicode path');
  return p;
}

function forbidden(p) {
  return /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.(?:git|aws|ssh|codex|muse|dev|cache|vite|vitest|state)|profiles?|private|user-data|userdata|state|local-state|Local Storage|Session Storage|IndexedDB|Cookies|Login Data|Web Data|conversations?|sessions?|credentials?(?:\.json)?|tokens?\.json|auth\.json|evidence|qa)(?:\/|$)/i.test(p)
    || /(?:^|\/)(?:dist-(?:test|dev|smoke)(?:[^/]*)|[^/]+\.test\.(?:cjs|mjs)|[^/]+\.(?:log|sqlite|db|pfx|p12|pem|key))(?:\/|$)/i.test(p);
}

const fonts = ['inter','notosansarabic','manrope','notokufiarabic','lato','tajawal','ibmplexsans','cairo','sourceserif4','notonaskharabic','librebaskerville','amiri','robotomono','ibmplexsansarabic'];
const assetFiles = [
  ...['16','32','48','256'].map(n => `icon-${n}.png`),
  'icon-manifest.json','icon.ico','icon.png','icon.svg','muxcode-app.png','muxcode-notification-48.png','muxcode-tray-32.png',
  ...['master.svg','master-positive.svg','master-negative.svg','muxcode.ico','tray-positive.png','tray-negative.png','app-tile.svg',...[16,24,32,48,64,128,256].map(n=>`app-tile-${n}.png`)].map(p=>'brand/'+p),
  ...fonts.flatMap(f=>['regular.ttf','OFL.txt'].map(p=>`fonts/${f}/${p}`)),
  ...['verify-review','debug-fix','code-trace','minimal-patch','precision-search'].map(s=>`skills/${s}/SKILL.md`),
  ...['manifest.json','copilot-sdk-manifest.json','powershell-bundled-manifest.json','process-owner-manifest.json','codex-LICENSE.txt','codex-NOTICE.txt','copilot-LICENSE.md','copilot-sdk-LICENSE.txt','pwsh-LICENSE.txt','ACP_RUNTIME_DISTRIBUTION.md'].map(p=>'runtime/'+p),
  ...['LICENSE','LICENSE-MIT-HISTORICAL','NOTICE','TRADEMARKS.md','THIRD_PARTY_NOTICES.md'].map(p=>'legal/muxcode/'+p),
  'legal/klinecharts/LICENSE','legal/klinecharts/NOTICE','legal/elkjs/LICENSE.md','legal/elkjs/NOTICE.md','legal/elkjs/source-provenance.json',
].map(p=>'assets/'+p);
const distFiles = [
  'muxboost-build.json','renderer-chunks.json','main/index.js','main/eco-mcp-server.js','preload/preload.cjs',
  ...['app.js','index.html','tokens.css','primitives.css','styles.css','thread.css','typography.css','wave1-visual.css','muxbot/approved-v2/character-v2.css','personal/personal.css'].map(p=>'renderer/'+p),
  ...fonts.flatMap(f=>['regular.ttf','OFL.txt'].map(p=>`renderer/fonts/${f}/${p}`)),
  ...['github.svg','gitlab.svg','drive.png','onedrive.svg','dropbox.svg','linear.svg','sentry.png','github-light.svg','github-dark.svg','sentry-light.svg','sentry-dark.svg','excel.svg','outlook.svg','gmail.svg','vscode.svg','godot.svg','conda.svg','swipl.svg','swipl.png','muxcode.png',
    ...['k-neutral.svg','copilot-light.svg','copilot-dark.svg','mu1.svg','mu1-dark.svg','openai-light.svg','openai-dark.svg','grok-light.svg','grok-dark.svg'].map(p=>'providers/'+p)].map(p=>'renderer/brand/'+p),
  ...['index.html','parser.js','pdf.worker.mjs','LICENSE'].map(p=>'pdf/'+p),
].map(p=>'dist/'+p);
export const EXCLUDED_SOURCE_ROOTS = new Set(['src','scripts','out','tmp','.tmp-tests','forge.config.js','tsconfig.json','RUNTIME_SKILLS.md','provider-engines','muxboost-assets']);
// PDF text extraction runs without the optional native Node canvas. Actual page images use Chromium canvas.
function excludedNativeCanvas(p) {
  return /(?:^|\/)node_modules\/@napi-rs\/canvas(?:-[a-z0-9-]+)?(?:\/|$)/i.test(p);
}
export function excludedSourcePath(p) {
  const normalized = canonicalPath(p);
  const first = normalized.split('/')[0];
  return excludedNativeCanvas(normalized) || EXCLUDED_SOURCE_ROOTS.has(first) || /^dist-(?:dev|smoke)(?:$|[.-])/.test(first);
}

function exactTree(files) {
  const leaves = new Set(), dirs = new Set();
  for (const raw of files) {
    const p = canonicalPath(raw);
    if (forbidden(p)) throw Error('PACKAGE_INPUT: protected path in declared inventory');
    leaves.add(p);
    const parts = p.split('/');
    for (let i=1; i<parts.length; i++) dirs.add(parts.slice(0,i).join('/'));
  }
  return (p, kind) => (kind === 'directory' ? dirs : leaves).has(p);
}

export const PROVIDER_DELIVERY_PATH = 'provider-engines/delivery.json';
export const MAX_DELIVERY_BYTES = 65536;

// Mirrors prepare-provider-engines.mjs's version-1 output, using selected
// manifests only. Never imports/runs that acquisition and staging script.
export function expectedProviderDelivery({ runtime, sdk, owner, powershell }) {
  for (const manifest of [runtime, sdk, owner])
    if (manifest.version !== 1) throw Error('PACKAGE_INPUT: unsupported provider manifest version');
  const artifacts = runtime.artifacts;
  const ps = artifacts.find(a=>a.id==='powershell');
  if(!ps || powershell.version!==ps.version || powershell.sha256!==ps.sha256)
    throw Error('PACKAGE_INPUT: PowerShell delivery profile differs from selected runtime');
  const shippedPs=ps.files.filter(f=>!powershell.omittedDocumentation.some(d=>d.path===f.path));
  if(shippedPs.length!==powershell.files.length || shippedPs.some(f=>!powershell.files.some(p=>p.path===f.path && p.size===f.size && p.sha256===f.sha256)))
    throw Error('PACKAGE_INPUT: PowerShell delivery file inventory differs from selected runtime');
  const plan = [...artifacts.filter(a => a.delivery !== 'managed-private-download'),
    { ...sdk, id: 'copilot-sdk', version: sdk.runtimeVersion },
    ...owner.dependencies.map(d => ({ ...d, id: d.name }))];
  const ids = new Set();
  const inventory = plan.map(a => {
    if (ids.has(a.id)) throw Error('PACKAGE_INPUT: duplicate selected provider identity');
    ids.add(a.id);
    const shipped = a.id === 'powershell' ? powershell.files : a.files;
    return { id: a.id, version: a.version, archiveSha256: a.sha256,
      archiveFiles: a.files.length, files: shipped.length,
      expandedBytes: shipped.reduce((n, f) => n + f.size, 0) };
  });
  return { version: 1, delivery: 'mixed',
    managedPrivateDownloads: artifacts.filter(a => a.delivery === 'managed-private-download')
      .map(a => ({ id: a.id, version: a.version, sha256: a.sha256, redistributionStatus: a.redistributionStatus })),
    sdkVersion: sdk.sdkVersion, artifacts: inventory };
}

export function validateProviderDelivery(content, expected) {
  if (!expected || !(typeof content === 'string' || Buffer.isBuffer(content)))
    throw Error('PACKAGE_INPUT: provider delivery metadata content is required');
  if (Buffer.byteLength(content) > MAX_DELIVERY_BYTES) throw Error('PACKAGE_INPUT: oversized provider delivery metadata');
  const text = content.toString('utf8');
  let value;
  try { value = JSON.parse(text); } catch { throw Error('PACKAGE_INPUT: malformed provider delivery metadata'); }
  // The generator emits this exact JSON encoding. Requiring it also rejects
  // duplicate keys, hidden aliases and unreviewed schema/extra-key changes.
  if (text !== JSON.stringify(value, null, 2) || text !== JSON.stringify(expected, null, 2))
    throw Error('PACKAGE_INPUT: provider delivery metadata differs from selected version-1 manifests; regenerate with the approved build step');
  return true;
}

export function createPackagePolicy({ rendererChunks = [], pdfFiles = [], dependencyNames = [], providerFiles = [], muxboostFiles = [], providerDelivery } = {}) {
  if (rendererChunks.length > 100 || rendererChunks.some(p=>typeof p!=='string'||!/^renderer[\\/]chunks[\\/][a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*-[A-Z0-9]{8}\.js$/.test(p)))
    throw Error('PACKAGE_INPUT: invalid renderer chunk manifest');
  const appTree = exactTree(['package.json',...assetFiles,...distFiles,...rendererChunks.map(p=>'dist/'+p),...pdfFiles.map(p=>'dist/pdf/'+p)]);
  // Snapshot the expected contract so later caller mutation cannot relax it.
  const delivery = providerDelivery && JSON.parse(JSON.stringify(providerDelivery));
  const resourcesTree = exactTree([...providerFiles.map(p=>'provider-engines/'+p),...muxboostFiles.map(p=>'muxboost-assets/'+p),...(delivery?[PROVIDER_DELIVERY_PATH]:[])]);
  const packages = new Set(dependencyNames);
  const moduleAllowed = (p, kind) => {
    const parts=p.split('/'); let i=0;
    while (parts[i] === 'node_modules') {
      i++;
      if (i===parts.length) return kind==='directory';
      let name=parts[i++];
      if(name.startsWith('@')) {
        if(i===parts.length) return kind==='directory' && [...packages].some(p=>p.startsWith(name+'/'));
        name+='/'+parts[i++];
      }
      if(!packages.has(name)) return false;
      if(i===parts.length) return kind==='directory';
      const nested=parts.indexOf('node_modules',i);
      if(nested<0) return true;
      i=nested;
    }
    return false;
  };
  const assertEntry = (entry, boundary = 'app') => {
    const p=canonicalPath(entry.path), kind=entry.kind ?? 'file';
    if(!['file','directory'].includes(kind)) throw Error('PACKAGE_INPUT: links and nonregular inputs are refused');
    if(excludedNativeCanvas(p)) throw Error('PACKAGE_INPUT: optional native PDF canvas is excluded from delivery');
    if(forbidden(p)) throw Error(`PACKAGE_INPUT: protected/generated/test entry refused (${p}); retain owner data outside package inputs`);
    const ok = boundary==='app' ? appTree(p,kind) || moduleAllowed(p,kind) : boundary==='resources' ? resourcesTree(p,kind) : false;
    if(!ok) throw Error(`PACKAGE_INPUT: unapproved ${boundary} entry (${p}); review the input policy before adding a required asset`);
    if(boundary==='resources' && p===PROVIDER_DELIVERY_PATH) validateProviderDelivery(entry.content,delivery);
    return p;
  };
  return { requiresProviderDelivery: !!delivery, assertEntry, assertEntries(entries,boundary='app') {
    const seen=new Set();
    for(const entry of entries) {const p=assertEntry(entry,boundary),key=p.toLowerCase();if(seen.has(key))throw Error('PACKAGE_INPUT: duplicate/case alias refused: '+p);seen.add(key);}
    return entries.length;
  } };
}

// lstat each ancestor before any read/enumeration. Never follow a junction/link.
export function checkedPath(base, rel = '') {
  const absolute=resolve(base),anchor=parse(absolute).root;
  let p=anchor;
  for(const part of absolute.slice(anchor.length).split(/[\\/]/).filter(Boolean)) {
    p=join(p,part);
    if(lstatSync(p).isSymbolicLink()) throw Error('PACKAGE_INPUT: linked root/ancestor refused');
  }
  if(rel) for(const part of canonicalPath(rel).split('/')) {
    p=join(p,part);
    if(lstatSync(p).isSymbolicLink()) throw Error('PACKAGE_INPUT: symlink/junction refused: '+rel);
  }
  return p;
}

export function walkChecked(base, visit, rel = '') {
  const p=checkedPath(base,rel);
  for(const e of readdirSync(p,{withFileTypes:true})) {
    const name=rel?rel+'/'+e.name:e.name;
    const kind=e.isSymbolicLink()?'link':e.isDirectory()?'directory':e.isFile()?'file':'special';
    const descend=visit({path:name,kind});
    if(kind==='directory' && descend!==false) walkChecked(base,visit,name);
  }
}

export function sourceCopyDecision(entry, policy) {
  // Known authoring/output roots are excluded without descending or reading them.
  if(excludedSourcePath(entry.path)) return false;
  policy.assertEntry(entry,'app');
  return true;
}

export function loadPackagePolicy({ root = ROOT, chunks } = {}) {
  const app=join(root,'apps/desktop');
  const readJson=rel=>JSON.parse(readFileSync(checkedPath(root,rel),'utf8'));
  const lock=readJson('package-lock.json');
  const dependencyNames=[...new Set(Object.entries(lock.packages??{}).filter(([p,m])=>p.includes('node_modules/') && !m.dev && !m.link).map(([p])=>p.slice(p.lastIndexOf('node_modules/')+13)))];
  const pdfFiles=[];
  for(const dir of ['cmaps','standard_fonts']) {
    // pdfjs-dist is workspace-local in this checkout; use its selected manifest resolution.
    const pdfRoot=dirname(require.resolve('pdfjs-dist/package.json',{paths:[app]}));
    walkChecked(join(pdfRoot,dir),e=>{if(e.kind!=='file'||e.path.includes('/'))throw Error('PACKAGE_INPUT: unexpected PDF asset layout');pdfFiles.push(dir+'/'+e.path);});
  }
  const runtime=readJson('apps/desktop/assets/runtime/manifest.json');
  const sdk=readJson('apps/desktop/assets/runtime/copilot-sdk-manifest.json');
  const owner=readJson('apps/desktop/assets/runtime/process-owner-manifest.json');
  const ps=readJson('apps/desktop/assets/runtime/powershell-bundled-manifest.json');
  const providerFiles=[...runtime.artifacts.filter(a=>a.delivery!=='managed-private-download').flatMap(a=>(a.id==='powershell'?ps.files:a.files).map(f=>`${a.id==='copilot'?'copilot-login':a.id}/${a.version}/${f.path}`)),
    ...sdk.files.map(f=>`copilot/${sdk.runtimeVersion}/${f.path}`),...owner.files.map(f=>`process-owner/${f.path}`),...owner.dependencies.flatMap(d=>d.files.map(f=>`process-owner/${d.directory}/${f.path}`))];
  // Compile only the existing declarative TS pin module in memory. No product
  // bundle, filesystem output, runtime acquisition or provider execution occurs.
  const ts=require('typescript'), pinExports={};
  const pinSource=readFileSync(checkedPath(root,'apps/desktop/src/main/muxboost/pins.ts'),'utf8');
  const pinJs=ts.transpileModule(pinSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports',pinJs)(pinExports);
  const muxboostFiles=['THIRD_PARTY_NOTICES.md','LICENSE-jsdiff.txt'];
  for(const [id,pin] of Object.entries(pinExports.ARTIFACT_PINS)) {
    const manifest=readJson(`apps/desktop/muxboost-assets/${pin.directory}/manifest.json`);
    if(manifest.sha256!==pin.sha256 || manifest.version!==pin.version || manifest.directory!==pin.directory) throw Error('PACKAGE_INPUT: stale MuxBoost inventory: '+id);
    muxboostFiles.push('runtimes/archives/'+pin.filename, pin.directory+'/manifest.json',pin.directory+'/'+(id==='ripgrep'?'LICENSE-PCRE2':'LICENSE.txt'),...manifest.files.map(f=>pin.directory+'/'+f.path));
  }
  return createPackagePolicy({rendererChunks:chunks??readJson('apps/desktop/dist/renderer-chunks.json'),pdfFiles,dependencyNames,providerFiles,muxboostFiles,
    providerDelivery:expectedProviderDelivery({runtime,sdk,owner,powershell:ps})});
}

// Used at both the source extra-resource and copied-resource boundaries. The
// canonical entry is checked before a bounded read; links never get followed.
export function resourceEntryWithContent(base, entry, prefix = '') {
  if(entry.path!==prefix+PROVIDER_DELIVERY_PATH || entry.kind==='directory') return entry;
  const file=checkedPath(base,entry.path),stat=lstatSync(file);
  if(!stat.isFile() || stat.size>MAX_DELIVERY_BYTES) throw Error('PACKAGE_INPUT: invalid/oversized provider delivery file');
  return {...entry,content:readFileSync(file)};
}

export function validateResourceInputs(base, policy) {
  const entries=[];
  for(const resource of ['provider-engines','muxboost-assets'])
    walkChecked(checkedPath(base,resource),e=>{
      const entry=resourceEntryWithContent(base,{...e,path:resource+'/'+e.path});
      policy.assertEntry(entry,'resources');entries.push(entry);
    });
  policy.assertEntries(entries,'resources');
  if(policy.requiresProviderDelivery && !entries.some(e=>e.path===PROVIDER_DELIVERY_PATH && e.kind==='file'))
    throw Error('PACKAGE_INPUT: required provider delivery metadata missing');
}

export function validateSourceInputs(appDir = join(ROOT,'apps/desktop'), policy) {
  // Reject unknown top-level files BEFORE opening any generated inventories.
  const preliminary=policy??createPackagePolicy();
  for(const e of readdirSync(checkedPath(appDir),{withFileTypes:true})) {
    const entry={path:e.name,kind:e.isSymbolicLink()?'link':e.isDirectory()?'directory':'file'};
    if(excludedSourcePath(entry.path)) continue;
    preliminary.assertEntry(entry);
  }
  const current=policy??loadPackagePolicy();
  walkChecked(appDir,e=>sourceCopyDecision(e,current));
  validateResourceInputs(appDir,current);
  return current;
}

export function forgeIgnore(appDir, policy) {
  return raw => {
    if(raw==='') return false; // Packager's one documented app-root sentinel.
    if(typeof raw!=='string'||!raw.startsWith('/')||raw.startsWith('//')) throw Error('PACKAGE_INPUT: invalid Forge relative path');
    const rel=canonicalPath(raw.slice(1));
    if(excludedSourcePath(rel)) return true;
    const stat=lstatSync(checkedPath(appDir,rel));
    return !sourceCopyDecision({path:rel,kind:stat.isDirectory()?'directory':stat.isFile()?'file':'special'},policy());
  };
}
