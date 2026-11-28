// MUX-03 brand-authority gate: the shipping ICO/PNGs must be byte-exact
// derivatives of the approved official source, and every app-identity
// consumer must point at them (never at the retired Astra kit).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {buildForgeConfig} from '../windows/forge-config.mjs';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=join(dirname(fileURLToPath(import.meta.url)),'..','..');
const assets=join(root,'apps/desktop/assets');
const read=(n)=>readFileSync(join(assets,n));
const sha=(b)=>createHash('sha256').update(b).digest('hex');
const OFFICIAL_SOURCE_SHA256='17057ce0b79de38856c5c01c7cba16b91ba2033a42fd73d137187ed3122f5944';
// 1. Official source exists and matches the approved hash.
const source=readFileSync(join(root,'brand/official/MuxCode_Official_Logo_v1_SOURCE.png'));
assert.equal(sha(source),OFFICIAL_SOURCE_SHA256,'official source hash');
// 2. Manifest agrees with the bytes on disk.
const manifest=JSON.parse(read('icon-manifest.json'));
assert.equal(manifest.source_sha256,OFFICIAL_SOURCE_SHA256,'manifest source hash');
for(const [name,entry]of Object.entries(manifest.files))assert.equal(sha(read(name)),entry.sha256,name);
// 3. ICO retains the required Windows entries.
const ico=read('icon.ico');
// Corrected derivatives are validated against the immutable source and saved mask below.
assert.equal(ico.readUInt16LE(0),0);assert.equal(ico.readUInt16LE(2),1);
const have=new Set();
for(let i=0;i<ico.readUInt16LE(4);i++){const at=6+i*16;have.add(ico[at]||256);}
for(const size of [16,24,32,48,64,128,256])assert.ok(have.has(size),`ICO entry ${size}px`);
// 4. PNG dimensions and corrected manifest bytes.
for(const [name,pkgName,size]of [['icon-16.png','MuxCode_Official_Logo_v1_16x16.png',16],['icon-32.png','MuxCode_Official_Logo_v1_32x32.png',32],['icon-48.png','MuxCode_Official_Logo_v1_48x48.png',48],['icon-256.png','MuxCode_Official_Logo_v1_256x256.png',256],['icon.png','MuxCode_Official_Logo_v1_256x256.png',256],['muxcode-tray-32.png','muxcode-tray-32.png',32],['muxcode-notification-48.png','muxcode-notification-48.png',48],['muxcode-app.png','muxcode-app.png',512]]){
  const png=read(name);
  assert.equal(png.readUInt32BE(16),size,`${name} width`);
  assert.equal(png.readUInt32BE(20),size,`${name} height`);
  assert.equal(sha(png),manifest.files[name].sha256,`${name} corrected derivative bytes`);
}
// 5. Shipping consumers point at the official assets.
const mainSrc=readFileSync(join(root,'apps/desktop/src/main/index.ts'),'utf8');
assert.match(mainSrc,/'assets', 'icon\.png'/,'BrowserWindow icon');
assert.match(mainSrc,/'assets', 'muxcode-notification-48\.png'/,'notification icon');
assert.match(mainSrc,/'assets', 'muxcode-tray-32\.png'/,'tray icon');
assert.doesNotMatch(mainSrc,/tray-negative|tray-positive|app-tile/,'no retired tray/brand-kit refs in main');
const pkgJson=JSON.parse(readFileSync(join(root,'apps/desktop/package.json'),'utf8'));
// 5a. Declarative source stays portable: package.json points at the forge
// config file and keeps relative icon values under config.muxcodeForge.
assert.equal(pkgJson.config.forge,'./forge.config.js');
assert.equal(pkgJson.config.muxcodeForge.packagerConfig.icon,'./assets/icon');
assert.equal(pkgJson.config.muxcodeForge.makers[0].config.setupIcon,'./assets/icon.ico');
// 5b. Effective config (what Forge hands electron-packager / Squirrel) is
// absolute and resolves exactly to the official ICO (MUX-02/MUX-03 repair).
const effective=buildForgeConfig();
assert.equal(realpathSync(effective.packagerConfig.icon+'.ico'),realpathSync(join(assets,'icon.ico')),'effective packager icon');
assert.equal(realpathSync(effective.makers[0].config.setupIcon),realpathSync(join(assets,'icon.ico')),'effective setupIcon');
const gate=spawnSync(process.env.MUXCODE_ICON_PYTHON || 'python',[join(root,'scripts/icon/verify-transparency.py')],{stdio:'inherit',timeout:120000});
if(gate.error)throw gate.error;
assert.equal(gate.status,0,'decoded transparency and source preservation gate');
console.log('verify-icon OK: approved source, corrected tile, decoded ICO, deterministic generation, and consumers.');
