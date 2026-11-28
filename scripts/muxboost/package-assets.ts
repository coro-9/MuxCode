/** Build-time staging, fixed pinned archives only. Never reads model/provider data directories. */
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {ARTIFACT_PINS,type ArtifactId} from "../../apps/desktop/src/main/muxboost/pins.js";
import {Artifacts,installExeBytes,installZipBytes} from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {assetRoot,owned,removeOwned,shaFile} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import {packagedArtifactManifest} from "./packaged-manifest.js";
const target=resolve("apps/desktop/muxboost-assets"),parent=resolve("apps/desktop");
await removeOwned(parent,"muxboost-assets");
await mkdir(target,{recursive:true});
for(const [id,pin] of Object.entries(ARTIFACT_PINS)) {
  const from=await owned(assetRoot(),"runtimes/archives",pin.filename),bytes=await readFile(from);
  if(bytes.length!==pin.bytes || await shaFile(from)!==pin.sha256)throw Error("Missing/corrupt pinned MuxBoost archive: "+id);
  const archive=await owned(target,"runtimes/archives",pin.filename);await mkdir(join(target,"runtimes/archives"),{recursive:true});await writeFile(archive,bytes,{flag:"wx"});
  const install=pin.kind==="exe"?installExeBytes:installZipBytes;
  await install(target,id as ArtifactId,bytes,new AbortController().signal);
  const manifestPath=await owned(target,pin.directory,"manifest.json");
  await writeFile(manifestPath,JSON.stringify(packagedArtifactManifest(JSON.parse(await readFile(manifestPath,"utf8"))),null,2)+"\n");
}
await writeFile(join(target,"THIRD_PARTY_NOTICES.md"),await readFile("THIRD_PARTY_NOTICES.md"));
await writeFile(join(target,"LICENSE-jsdiff.txt"),await readFile("node_modules/diff/LICENSE"));
// beta.12: isomorphic-git removed (LGPL-marked zenfs path code vs
// permissive-only notices). Git history reads are dependency-free now
// (node builtins in git-reads.ts); no git license text is staged.
const artifacts=new Artifacts(target);
for(const id of Object.keys(ARTIFACT_PINS) as Array<keyof typeof ARTIFACT_PINS>)if(!await artifacts.verify(id))throw Error("Packaged MuxBoost asset verification failed: "+id);
console.log(`MuxBoost: ${Object.keys(ARTIFACT_PINS).length} pinned assets verified and staged; no model weights.`);
