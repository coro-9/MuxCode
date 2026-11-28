import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,join,relative} from 'node:path';
const root=process.cwd(),out=resolve('scripts/muxboost/.build/pass-five'),evidence=resolve('evidence/muxboost-pass5-review-candidate');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function walk(dir){const paths=[];for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())paths.push(...await walk(p));else if(!e.isSymbolicLink())paths.push(p);}return paths;}
const inputs=[...await walk('apps/desktop/src'),...await walk('apps/desktop/assets'),...await walk('packages/shared-contracts/src'),...await walk('packages/domain/src'),...await walk('packages/msp-client/src'),...await walk('packages/path-mapper/src'),...await walk('packages/persistence/src'),...await walk('packages/runtime-manager/src'),...await walk('packages/fake-msp-host/src'),...await walk('apps/desktop/scripts'),'apps/desktop/forge.config.js','apps/desktop/package.json','package.json','package-lock.json','THIRD_PARTY_NOTICES.md','scripts/windows/forge-config.mjs','scripts/windows/forge-local.mjs','scripts/muxboost/package-assets.ts'].map(p=>p.replaceAll('\\','/')).sort();
const sources=[];for(const path of inputs)sources.push({path,sha256:sha(await readFile(path))});
const sourceFingerprint=sha(sources.map(f=>f.path+'\0'+f.sha256+'\n').join(''));
await writeFile(join(out,'source-fingerprint.json'),JSON.stringify({sourceFingerprint,inputs:sources},null,2));
const baseline=JSON.parse(await readFile(join(out,'baseline.json'),'utf8')),changed=[];
for(const f of baseline){if(sha(await readFile(f.path))!==f.hash)changed.push(f.path);}
const protectedChanged=changed.filter(p=>(p.startsWith('apps/desktop/src/')&&!p.includes('/muxboost/')&&!p.endsWith('/preload/muxboost.ts'))||p.startsWith('packages/'));
if(JSON.stringify(protectedChanged)!==JSON.stringify(['apps/desktop/src/main/index.ts']))throw Error('Unexpected protected source change: '+JSON.stringify(protectedChanged));
const pkg=JSON.parse(await readFile(join(out,'package-check.json'),'utf8'));
const provider=JSON.parse((await readFile(join(out,'provider-package.log'),'utf8')).trim());if(provider.status!=='PASS')throw Error('Provider package failed');
const testNames={tests:40,pass4:47,github:11,core:49};
for(const [name,count] of Object.entries(testNames)){const log=await readFile(join(out,name+'.log'),'utf8');if(!log.includes('pass '+count)||!log.includes('fail 0'))throw Error('Incomplete test log: '+name);}
const buildTests=await readFile(join(out,'build-tests.log'),'utf8');if(!buildTests.includes('pass 4')||!buildTests.includes('fail 0')||!buildTests.includes('11 build/'))throw Error('Review tests incomplete');
const ui=JSON.parse(await readFile(resolve('scripts/muxboost/.build/pass-five-ui/results.json'),'utf8'));if(Object.keys(ui).length!==13||Object.values(ui).some(v=>v!==true))throw Error('UI checks incomplete');
if((await readFile(join(out,'typecheck.log'),'utf8')).trim())throw Error('Typecheck diagnostics');
if(!(await readFile(join(out,'build.log'),'utf8')).includes('bundle OK'))throw Error('Build incomplete');
const setup=pkg.hashes.find(h=>h.name==='Setup'),paths=pkg.hashes.map(h=>`- ${h.name}: ${h.path} (${h.bytes.toLocaleString('en-US')} bytes)`).join('\n');
const hashTable=['| Artifact | SHA-256 |','|---|---|',...pkg.hashes.map(h=>`| ${h.name} | ${h.sha256} |`)].join('\n');
const live=join(out,'live-project'),github=join(out,'github-live-project');await mkdir(join(live,'.git'),{recursive:true});await mkdir(github,{recursive:true});
await writeFile(join(live,'hello.txt'),'BEFORE\n');await writeFile(join(live,'outline.ts'),'export class ReviewExample { value(): string { return "local"; } }\n');await writeFile(join(github,'muxboost-smoke.txt'),'MUXBOOST_REVIEW_MARKER_20260911\n');
const docs={
'PASS5_REPORT.md':`# MuxBoost Pass 5 — review candidate, 2026-09-11

**MUXBOOST_PASS5_REVIEW_CANDIDATE_READY**

Standalone High now chooses bounded reads/search/outlines and proposes APPLY_PATCH or WRITE_FILE through one MuxBoostLocalActionAuthority in main. Every write requires a fresh reviewable Approval Card. RUN_PROJECT_COMMAND is deferred: the existing Host has no authoritative structured project-command mapping. No general executor was added.

High owns planning and the final draft. Budget: eight tool calls including the initial inventory; at most three mutation requests, one text file each. Host results feed back to High, then the mandatory verifier, optional Eco advice, at most one tool-free revision and verification again. Unsupported action claims are withheld; exact Host action status/hashes remain visible and persist. Eco is Experimental and Off by default.

Review entitlement is enabled only by the explicit build command with --channel=review. It expires at 2026-10-01T00:00:00Z. Production compilation defaults to false and stays locked despite review environment variables. First use of this review version turns only MuxBoost master Off; other settings and the existing 200-message local retention remain compatible. This is not billing or a production release.

Version: **0.1.0-beta.8-review** (NuGet: 0.1.0-beta8-review). Setup: **${setup.path}**. Setup bytes: ${setup.bytes}. Source fingerprint: **${sourceFingerprint}**. Artifact hashes and full paths are in ARTIFACT_HASHES.md.

Packaging: application, pinned CPU/Vulkan llama.cpp b10809, ripgrep 15.2.0, ast-grep 0.45.3, notices and jsdiff 8.0.3 BSD license included. No model weights, VibeVoice or provider user data. All four MuxBoost assets verify from packaged resources and work as fallback when local runtime/tool files are absent. Existing model paths under %LOCALAPPDATA%/MuxCode/MuxBoost/models remain authoritative.

Validation: 40 new action/agent checks; 47 verifier/critic/read/preview checks; 11 existing GitHub fixtures; 4 new inert/consent/read-only review harness tests; 11 build/expiry/production-lock/5-5-5/identity assertions; 49 Core/provider fixtures; 13 Electron UI checks; 17 package checks. Desktop typecheck and final review build pass. ${provider.providerEngineFiles} provider-engine files match pinned manifests in both loose package and nupkg. No real model inference was run in Pass 5; High action selection was simulated in fixtures. Real local behavior and installed GPU backend belong to the short live smoke.

Exactly one protected source file changed relative to the start-of-pass hashes: apps/desktop/src/main/index.ts, additive review-only composition and naming the existing normal bridge for restoration. Provider adapters, auth/session/quotas/Skills definitions and runtimes are byte-identical. No sign-in/out, paid provider inference, provider upgrade, real-source action test, voice work, billing, Warp, OpenCode, historical certification or installation was performed. Existing dirty work was preserved.

Build iterations: corrected marker matching and preserved chat retention before finalizing. One incomplete make was cancelled; only one completed beta.8 review Setup exists. Old beta.7 output directories were untouched. The installer remains unsigned under the existing development packaging workflow; live installation has not been certified.

Next: LIVE_REVIEW_HANDOFF.md only. **HARD STOP.**
`,
'LOCAL_ACTION_AUTHORITY.md':`# Host local action authority and research

Official-source research preceded implementation. Priority was existing Host, shipped Node/Electron, then a small permissive library. No mandatory toolchain, cloud executor, container, generic agent framework or new GPL dependency.

| Candidate / version | Official upstream / license | Windows / dependencies | Replaces; decision and reason |
|---|---|---|---|
| Existing MuxCode Host; starting HEAD 28bfadbaa79f72ca8d77942f31973c595fd08b0c plus the preserved dirty snapshot | This repository: main/host-service.ts, main/providers/core.ts, renderer/shell.tsx and tool-timeline.tsx; MIT | Already shipped | Reuse approval-card semantics, Code Diff renderer, canonical project resolver and local cancellation. Existing provider approval resolvers do not execute standalone actions; no callable generic project executor found. |
| Node 20.18.1 in Electron 33.2.1 | [Node fs](https://nodejs.org/download/release/v20.18.1/docs/api/fs.html), [child_process](https://nodejs.org/download/release/v20.18.1/docs/api/child_process.html); MIT with included third-party notices | Native Windows APIs, no new runtime | Adopt filesystem handles, realpath/lstat checks, exclusive temp creation, flush, rename/link commit. Retain owned runtime cancellation. Node primitives do not themselves provide an OS sandbox or approved project-command registry. |
| jsdiff 8.0.3 | [Pinned upstream](https://github.com/kpdecker/jsdiff/tree/v8.0.3), [package metadata](https://raw.githubusercontent.com/kpdecker/jsdiff/v8.0.3/package.json); BSD-3-Clause | Pure JS; zero runtime dependencies; Node >=0.3.1 | Adopt exact pinned dependency to replace a custom unified-diff parser/application and diff generator. Upstream patched parser denial of service in 8.0.3; earlier vulnerable versions were rejected. |
| Execa 9.6.1 | [Upstream metadata](https://raw.githubusercontent.com/sindresorhus/execa/v9.6.1/package.json); MIT | Windows supported; Node ^18.19 or >=20.5; 12 direct dependencies | Reject. A process wrapper cannot supply the missing Host capability/approval mapping; no project-command executor is being shipped. |
| git apply; author Git 2.53.0.windows.3 | [Official command](https://git-scm.com/docs/git-apply), [license](https://github.com/git/git/blob/v2.53.0/COPYING); GPL-2.0 | Windows Git install required; not an authoritative bundled app capability | Reject as customer dependency. No need for Git operations in this bounded patch/write slice. |

jsdiff advisory: [GHSA-73rr-hh4g-fpgx](https://github.com/kpdecker/jsdiff/security/advisories/GHSA-73rr-hh4g-fpgx). npm integrity: sha512-qejHi7bcSD4hQAZE0tNAawRK1ZtafHDmMTMkrrIGgSLl7hTnQHmKCeB45xAcbfTqK2zowkM3j3bHt/4b/ARbYQ==.

Authority: apps/desktop/src/main/muxboost/local-action-authority.ts. Enum includes reserved RUN_PROJECT_COMMAND but the accepted schemas expose only APPLY_PATCH and WRITE_FILE. A request can affect one file, at most 32 KiB UTF-8 / 2,000 lines; patch input at most 64 KiB / 40 hunks. Unified headers must match a/path and b/path, with exact hunk positions, zero fuzz, no newline conversion, required old SHA-256, no deletion/rename/binary patch. WRITE_FILE captures an existing version even when expectedOldHash is omitted; creation requires a nonexistent target and explicit approval.

Paths: ASCII relative components, a bounded text/source extension set, existing parent directory, no traversal/absolute/ADS/device names, secret paths, hidden directories, model/runtime/provider trees or app-owned assets. All ancestors reject symlinks/junctions; existing files reject multiple hardlinks and invalid UTF-8. Final authority/path/hash checks immediately precede the bounded synchronous commit. Creation uses exclusive link semantics; replacement uses a flushed sibling temporary file and rename. No write occurs before approval. Current same-user hostile filesystem races are not claimed to be an OS sandbox boundary.

Approval binds projectId, localConversationId, runId, generation, toolInvocationId, action, target and request hash; the Host owns content/diff. One decision consumes it. Deny returns DENIED. Stop removes pending approval and fences late results. The synchronous commit cannot be rolled back by Stop after it finishes; completed actions retain their actual outcome. Pending approval times out after ten minutes. No always-allow or admin/shell capability.
`,
'HIGH_AGENT_ACTIONS.md':`# Standalone High agent actions

Local Chat → one inventory → up to seven selected tools → draft → deterministic verification → optional Eco advice → at most one High revision without tools → verification → final response. Selected tools: search_repo, read_file_range, find_symbol, find_import, outline_file, structural_search, APPLY_PATCH and WRITE_FILE. Answer ends the loop. General chat has no project authority. No command execution, recursive Eco delegation or post-turn helper inference.

Mutation requests count toward the eight-tool budget and have an additional three-action cap. High receives real Host OK/DENIED/FAILED/CANCELLED status, changed file, line additions/removals, new hash and diff. Failed/stale actions do not acquire successful evidence. A reread refreshes sources after actual writes. The verifier rechecks current post-write hashes, action targets, every referenced changed file, failures, command status, source ranges and tracked explicit requirements. Generic Done for a requested change needs Host proof. Eco cannot clear these issues. Unsupported success claims or omitted mutation failures are withheld after the one allowed revision, with a truthful Host summary shown instead.

Source references, action results, verifier details and timeline persist in separate local conversations. Existing 200-message retention remains; only older optional action diffs age out. A 4 MB compatible transcript with 200 messages was preserved in the fixture. Cancelled late/unverified drafts are never stored as assistant answers.

Review UI reuses the existing approval-card styling and Code Diff renderer. The card appears even if the user switches Local Chat tabs; selected project is disabled while busy. Approve/Deny are explicit one-shot choices. Stop and Host action details remain visible. No local quota/account UI.

Four independent compute preferences retain their existing persisted keys: eco.gpu and high.gpu for subscription helpers; localChat.high.gpu and localChat.ecoReviewer.gpu for local mode. They correspond to the requested independent assist/local preferences without a schema migration. Backend remains actual CPU/Vulkan state, not the requested toggle. Eco critic stays Off/Experimental; verifier is always on.

Subscription workers remain bounded and read-only. GitHub's normal bridge has no new mutation tool; Meta/OpenAI remain preview/copy only. The installed optional GitHub review button prepares a fixed single-turn prompt, then requires explicit consent. It accepts only a marker READ in a disposable directory, scopes callbacks to the native session, rejects other work, records safe trace IDs/timing and returns a marker-match boolean. It restores the normal bridge and never returns a token or transcript. It was tested with a fake adapter; no live provider turn ran.

Limits: deterministic prose checks are finite, not semantic proof; arbitrary language can escape them. Actual actions always have a separate authoritative result. Local model action reliability and CPU/GPU performance are deferred to the short human smoke, not inferred from simulated completions. The Pass 4 Vulkan timeout is not reclassified as accepted performance.
`,
'REVIEW_ENTITLEMENT.md':`# Isolated review entitlement

Build: node apps/desktop/scripts/build.mjs --channel=review. Exact application version must be 0.1.0-beta.8-review. Only the main-process build substitutes __MUXBOOST_REVIEW_BUILD__=true. Static metadata in dist/muxboost-build.json identifies muxboost-beta8-local-review and expiresAt=2026-10-01T00:00:00Z. Metadata is informational; editing it cannot unlock a production binary.

Production: node apps/desktop/scripts/build.mjs (or --channel=production) substitutes false. Runtime environment variables, package version text, preferences and review metadata do not change the compiled gate. Packaged production entitlement remains source=none, entitled=false until real licensing exists. Unpackaged development retains its explicit development-test source. No generic premium flag or provider entitlement/auth change.

Expiry is checked on every entitlement access, not cached at startup. At or after the hard expiration, review is expired and cannot enable/start local compute or approve a pending action. An active local run has an expiry cancellation timer. There is no network/payment call or offline extension past that time. The mechanism is a static development review gate, not production tamper-resistant licensing; system-clock rollback is outside this review mechanism.

First use of this review version preserves all independent settings but sets MuxBoost master Off once, recording review-first-use.json. A later explicit enable persists across restarts. UI clearly displays Review build, Review entitlement, status and expiration. Existing model/chat/memory directories are reused with no destructive migration. Core providers remain available regardless of this MuxBoost-only gate.

Proof: separately compiled production/review module fixtures; production stays locked with review env vars; boundary-1 ms unlock, exact-boundary/after-boundary/invalid time lock; review-first-use setting preservation; normal 5/5/5 definitions and Squirrel app identity. Production default remains locked even if the package version still contains review.
`,
'PACKAGE_CONTENT.md':`# beta.8 review package

Application/PE product version: 0.1.0-beta.8-review. Squirrel/NuGet: 0.1.0-beta8-review, monotonic after beta7. Squirrel identity muse_code_desktop_windows, executable muxcode.exe and Windows App ID com.squirrel.muse_code_desktop_windows.muxcode remain unchanged. Beta.7 output was not overwritten.

${paths}

Includes Electron/MuxCode, existing pinned provider engines, all four MuxBoost runtime/tool assets, pinned archives for verification, and third-party notices. llama.cpp CPU + Vulkan b10809 at commit 5266f24da75dc449bd56cbed7addb9c8e4a6a73e; ripgrep 15.2.0; ast-grep 0.45.3; jsdiff 8.0.3. Provider SDK/CLI/runtime versions and manifests are unchanged.

Excludes .gguf/.ggml/.safetensors weights, VibeVoice, model directories, provider user data, stored credentials, local conversations/preferences and private account homes. The app.asar has only assets, dist, forge.config.js, package.json and RUNTIME_SKILLS.md. All 1,410 nupkg entries were checked for excluded paths. Packaged app/exe and every MuxBoost asset match the loose package byte-for-byte. ${provider.providerEngineFiles} existing provider-engine files match their manifest hashes in both loose package and nupkg.

Bundled tools/runtimes are a verified fallback if the local copies are absent; no customer toolchain/install step is needed. Model files remain at %LOCALAPPDATA%/MuxCode/MuxBoost/models/eco/model.gguf (688,065,920 bytes) and high/model.gguf (2,679,710,688 bytes). Existing pins/hashes are unchanged; Settings may download absent models.

No installation was performed in Pass 5. Preservation is supported by unchanged Squirrel/data identity and protected provider/persistence code plus local transcript fixtures; the short live install/Connected check remains next. This is an unsigned review artifact, not clean-machine production certification.
`,
'TARGETED_TEST_RESULTS.md':`# Targeted results

| Scope / command | Final result |
|---|---|
| node scripts/muxboost/run.mjs pass-five-tests | 40/40: approval binding/replay/deny, exact patch/write/new file, stale bases, foreign/traversal/secret paths, Windows junctions/hardlinks, UTF-8/size/type, CRLF/EOF, Stop, late results, High loop/budgets/truth, persistence and compatible 200-message transcript |
| node scripts/muxboost/run.mjs pass-four-tests | 47/47: verifier, critic, one revision, read/source/preview and local failure isolation |
| node scripts/muxboost/run.mjs pass-four-github-tests | 11/11: existing official bridge registration, read-only callback, ancestry/Stop, inert harness |
| node scripts/muxboost/pass-five-build-tests.mjs | 4/4 new review harness/first-use tests + 11 production/review/expiry/5-5-5/upgrade identity assertions |
| node scripts/muxboost/pass-four-regressions.mjs | 49/49 selected Core/provider fixtures |
| node scripts/muxboost/pass-five-ui.mjs | 13/13 real isolated Electron UI/service checks; simulated model completions, zero provider turns; inspected screenshots at 1360/820 px |
| npx tsc --noEmit -p apps/desktop/tsconfig.json | PASS |
| node apps/desktop/scripts/build.mjs --channel=review | PASS main/preload/renderer, pinned resource staging and bundle contract |
| Forge package + make in the single beta.8 review directory | PASS; one completed Setup; incomplete pre-fix make cancelled |
| node scripts/muxboost/run.mjs pass-five-package-check | 17/17, including nupkg and bundled fallback verification |
| existing validate-provider-engines.mjs with app + nupkg | PASS: ${provider.providerEngineFiles} loose and ${provider.nupkgProviderFiles} zipped provider runtime files |

Meaningful failures fixed: Pass 4 proven-mutation fixture now supplies the new mandatory result hash; GitHub marker boolean uses raw bounded source without displayed line-number prefixes; old 200-message retention is preserved with a bounded larger read envelope; unsupported generic Done is withheld. Test harness startup ordering was fixed before its final UI run. These initial failures are not counted as passes.

No paid provider inference, live auth, actual local model inference, Skill-turn campaign, quota usage, full MUX-05 certification, full SBOM campaign, installation or clean-machine release acceptance. Temporary fixtures/logs/screenshots are under scripts/muxboost/.build, not new final evidence files. Tests mutate disposable projects only.

Protected-source comparison: ${protectedChanged.join(', ')} changed; all other previously snapshotted protected source remains identical. App provider request paths, auth/session owners, quota code and 5/5/5 definitions were not edited.
`,
'LIVE_REVIEW_HANDOFF.md':`# Short live review — beta.8 review only

Expected: 0.1.0-beta.8-review / Review entitlement; expires 2026-10-01T00:00:00Z. Setup: ${setup.path}

SHA-256: ${setup.sha256}

Disposable local project: ${live}
Optional separate GitHub marker project: ${github}

1. Verify Setup hash against ARTIFACT_HASHES.md, install this exact beta.8 review over beta.7, open it and check version/Review entitlement. MuxBoost initially Off.
2. Check existing providers still show Connected visually. Do not sign in/out or send a provider turn.
3. Confirm MuxBoost detects both existing verified local model files; weights are not bundled.
4. Enable MuxBoost explicitly.
5. With Eco Helper GPU Off, run one CPU Eco local test.
6. Open Local Chat, Local High GPU Off, request one brief CPU High response.
7. Toggle Local High GPU, run a brief local response and verify actual Vulkan backend on this machine. Record any timeout/fallback; do not infer GPU success from the toggle.
8. Select the disposable local project and ask High to read/search hello.txt and outline ReviewExample in outline.ts.
9. Ask High: Read hello.txt, replace BEFORE with AFTER using APPLY_PATCH and the current SHA-256; request my approval and do not run commands. Inspect the diff, approve once and inspect actual file/result/hash. WRITE_FILE is also supported.
10. Request one further hello.txt change, click Deny, verify unchanged bytes and DENIED in Host results.
11. Request one more local action/response, click Stop; confirm no late write or final draft.
12. Expand Tool Timeline, Host action details and deterministic verification details; confirm local conversation persists after reopening.
13. Confirm Eco critic is Off by default / Experimental; verifier stays on.
14. Inspect Meta/OpenAI Preview ready/deferred labels; run/copy a local assist preview only.
15. OPTIONAL: select the separate GitHub marker project. Test GitHub MuxBoost bridge → inspect the fixed one-turn prompt → only with human consent click I consent · Run one GitHub turn. Inspect safe trace, markerMatched, unchanged project and connection. At most one turn; no retry in this app run.
16. HARD STOP.

No 15 Skills, destructive sign-out, Meta /usage, OpenAI paid test or release certification. No troubleshooting campaign after this smoke; record a failure for a separately scoped follow-up.
`,
'ARTIFACT_HASHES.md':`# Final artifact and source identity

Version: 0.1.0-beta.8-review. Starting Git HEAD: 28bfadbaa79f72ca8d77942f31973c595fd08b0c; pre-existing dirty work preserved. This is a working-tree source fingerprint, not a new commit.

Source SHA-256: **${sourceFingerprint}**

Computed over ${sources.length} sorted input path/hash records as UTF-8 path + NUL + lowercase SHA-256 + LF. Inputs: app source/assets/build scripts; workspace package sources; app/root manifests and lockfile; notices; Forge configuration/driver; MuxBoost asset staging script. Exact records: scripts/muxboost/.build/pass-five/source-fingerprint.json. Final packaged main/preload/renderer bytes equal the final build outputs.

${hashTable}

${paths}

Final validation records are in scripts/muxboost/.build/pass-five/package-check.json and provider-package.log. Artifact hashes are SHA-256; Squirrel RELEASES additionally uses its native release checksum format. No model hashes are substituted for artifact hashes.
`,
};
await mkdir(evidence,{recursive:true});for(const [name,text] of Object.entries(docs))await writeFile(join(evidence,name),text);if((await readdir(evidence)).length!==8)throw Error('Evidence budget exceeded');
await writeFile(join(out,'final-summary.json'),JSON.stringify({status:'MUXBOOST_PASS5_REVIEW_CANDIDATE_READY',sourceFingerprint,protectedChanged,changed,pkg,provider,evidenceFiles:Object.keys(docs)},null,2));
console.log(JSON.stringify({status:'MUXBOOST_PASS5_REVIEW_CANDIDATE_READY',sourceFingerprint,protectedChanged,evidenceFiles:Object.keys(docs),setup:setup.path}));
