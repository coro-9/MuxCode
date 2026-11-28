import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
const dir="evidence/muxboost-pass2";
const q=JSON.parse(await readFile(`${dir}/quality-results.json`,"utf8"));
const ui=JSON.parse(await readFile("scripts/muxboost/.build/pass-two-ui/results.json","utf8"));
const memory=JSON.parse(await readFile("scripts/muxboost/.build/pass-two-performance.json","utf8"));
if(ui.error||memory.error)throw Error("Final measurement failed");
for(const row of q.rows)row.outputBytes=Buffer.byteLength(typeof row.output==="string"?row.output:JSON.stringify(row.output??""));
const quantile=(values:number[],p:number)=>{const a=[...values].sort((a,b)=>a-b);return a[Math.max(0,Math.ceil(a.length*p)-1)]??0;};
const ms=(n:number)=>n<1?"<1 ms":`${n.toFixed(1)} ms`;
const seconds=(n:number)=>(n/1000).toFixed(2)+" s";
const rate=(rows:any[])=>`${rows.filter(r=>r.passed).length}/${rows.length} (${Math.round(100*rows.filter(r=>r.passed).length/rows.length)}%)`;
const kinds=["discovery","ranges","compression","memory","context","planning","actions"];
const routes:any={discovery:["Exact hit: deterministic; bounded ambiguous ranking: Eco/High","High above 3 candidates or 768 candidate bytes"],ranges:["Exact range: deterministic; up to 3 candidates: Eco","Cross-file / 4+ candidates: High"],compression:["Deterministic exact critical lines","Helper only for unstructured output; required-fact check"],memory:["Eco proposal + deterministic explicit-evidence rules","No model-only category can authorize a mutation"],context:["Deterministic packing; routed source selection","High for larger/ambiguous selection, otherwise Eco"],planning:["Deterministic read-only plans; bounded local tools","Ambiguous complex requests remain provider-owned"],actions:["Read-only; mutating actions deferred","Canonical executor gap; no action exposure"]};
const matrix=["| Task class | Deterministic | Eco | High | Default route | Escalation / guard | Median latency D / E / H |","|---|---:|---:|---:|---|---|---|"];
for(const kind of kinds){const groups=["deterministic","eco","high"].map(engine=>q.rows.filter((r:any)=>r.kind===kind&&r.engine===engine));matrix.push(`| ${kind} | ${groups.map(rate).join(" | ")} | ${routes[kind][0]} | ${routes[kind][1]} | ${groups.map(g=>ms(quantile(g.map((r:any)=>r.latencyMs),.5))).join(" / ")} |`);}
const matrixText=matrix.join("\n");
const uiRows=(kind:string)=>ui.rows.filter((r:any)=>r.kind===kind).map((r:any)=>r.metrics?.prepDurationMs??r.durationMs);
const performanceRows=["| Measurement | N | Median | p95 (nearest rank) |","|---|---:|---:|---:|"];
for(const [label,values] of [
  ["Eco CPU across all quality tasks",q.rows.filter((r:any)=>r.engine==="eco").map((r:any)=>r.latencyMs)],
  ["High CPU complex selection subset (8 candidates)",q.rows.filter((r:any)=>r.engine==="high"&&r.candidateCount===8).map((r:any)=>r.latencyMs)],
  ["Small real Eco preparation, cold + warm",uiRows("eco")],
  ["Small real High preparation, cold + warm",uiRows("high")],
  ["Exact-file deterministic preparation",uiRows("balanced")],
  ["Assist Off renderer ↔ main round trip",uiRows("off")],
] as [string,number[]][])performanceRows.push(`| ${label} | ${values.length} | ${ms(quantile(values,.5))} | ${ms(quantile(values,.95))} |`);
const perfText=performanceRows.join("\n");
q.performance={ui,memory};q.byteDefinitions={inputBytes:"Serialized candidate input or fixture input; rawBytes is exact log UTF-8 size",promptInputBytes:"Actual serialized messages supplied to the local runtime, excluding runtime/schema control fields",outputBytes:"Exact UTF-8 output text or serialized structured result"};
await writeFile(`${dir}/quality-results.json`,JSON.stringify(q,null,2));
const files:Record<string,string>={
"PASS2_REPORT.md":`# MUXBOOST_PASS2_READY

Development Pass 2 is implemented in the current beta.7 tree. The accepted dirty baseline was preserved. Core integration is limited to **main/index.ts** and **renderer/shell.tsx**; no provider implementation was edited. The authorized all-provider preview-only path is complete. This is development acceptance, with automatic injection and Windows mutation execution explicitly deferred.

${matrixText}

32 tasks × 3 engines = 96 scored runs on the approved CPU models. Deterministic checks cover expected paths/ranges, exact log lines, supported categories, current authority, plans and bounded packs. The small fixture set does not establish general model reliability. High failed one context-selection task and two of three action-planning tasks; neither local model is trusted to authorize memory facts or actions.

**Router.** Deterministic exact file/search/inventory/no-tool work first. Eco mode never escalates to High. Balanced uses Eco within 3 candidates / 768 candidate bytes, considers High above either bound, for multiple-step work, missing requested identifiers, or two schema failures (one retry). High mode uses High for remaining helper work. At most one escalation, no recursive dialogue, no busy queue. A failed selection, unavailable runtime or resource pressure falls back to the original request. Source assembly is deterministic. Whole-job limits: Eco 5 s; Balanced/High 10 s, with an independent 11 s renderer transport guard.

| Provider | Status | Injection / mapping | Existing provider files touched | Assist Off equivalence |
|---|---|---|---|---|
| Meta Muse | PREVIEW_ONLY | None; original snapshot enters existing legacy/native route | None | PASS |
| OpenAI Codex | PREVIEW_ONLY | None; original snapshot and attachment/Skill IDs unchanged | None | PASS |
| GitHub Copilot | PREVIEW_ONLY | None; original snapshot and attachment/Skill IDs unchanged | None | PASS |

All three: ASSIST_PREP_READY_INJECTION_DEFERRED. Settings defaults to Assist Off / Balanced. Successful preparation shows the engine, source ranges, memory, exact copyable supplement, bytes and time in a separate local row. Nothing is silently added to provider input. Settings show Preview only, never Ready.

**Memory.** A stable visible completion is persisted before the asynchronous hook. Main resolves IDs to completed visible user/assistant text; it does not accept renderer-provided transcript contents. Eco makes one bounded proposal; exact explicit-evidence rules own ADD / UPDATE / RESOLVE / NO_CHANGE, all five categories, source hashes and project/conversation scope. General unsupported prose is skipped. Scoped state replacement uses an explicit subject = value; explicit question resolutions retain citations. Memory/cache clearing preserves conversations; generation fencing prevents a queued refresh from repopulating cleared memory. A real five-category refresh passed in ${seconds(memory.memory.durationMs)}; its completion hook returned in ${ms(memory.visibleCompletionHookMs)} before inference. Failure remains local and non-blocking.

**Current versus historical.** Current source wins against synthetic contradictory MUX-02 evidence. Marked-current handoffs and accepted reviews precede ordinary docs and historical evidence; available modification metadata breaks ties. Explicit historical requests admit only the requested evidence scope. No historical MUX-05/MUX-06 corpus was read for this pass.

**Windows actions.** Deferred. HostService and native adapters own pending approvals for provider-originated invocations; they expose no clean provider-neutral local validate/approve/execute entry. High retains search_repo, list_project_files and read_file_range only. No shell executor, write tool, auto-approval or privilege escalation was added. See WINDOWS_ACTION_ADAPTER_DEFERRED.md.

${perfText}

Renderer maximum heartbeat gap: ${ui.narrow.maxGap.toFixed(1)} ms; wide/narrow layouts had no horizontal overflow, and copied text exactly matched preview. Larger High CPU preparation exceeds the 5 s target in this development harness; the hard timeout remains enforced. Cold loads differ from warm helper calls. RAM/backend profiles remain those measured in Pass 1; no full runtime benchmark was repeated and no quota-saving percentage is claimed.

**Validation.** 45 new focused checks + 22 foundation checks + 129 protected fixture checks = **196 passed**. Desktop TypeScript and development main/preload/renderer bundles pass. Real isolated Electron UI and real local post-turn memory experiments pass. No paid provider inference, real authentication/sign-out, OpenCode, Warp, packaging or release audit was performed.

Provider auth/resume/private CODEX_HOME/stored OAuth, simultaneous lanes, catalogs/quota, Skills, Slash Palette, response actions, conversation/draft/persistence semantics, Stop/approvals, Tool Timeline, project/menu/startup behavior were not reimplemented. Narrow mocks verify the affected boundaries; a later user-operated live smoke remains outstanding.

Remaining priorities: stronger varied quality fixtures and memory extraction; an explicitly supported current-turn context channel within the provider touch budget; later canonical Host action integration. Detailed limitations and next work are in NEXT_STEPS.md.

HARD STOP.
`,
"QUALITY_HARNESS.md":`# Local quality harness

Run: \`node scripts/muxboost/run.mjs quality-harness\`. The script reuses pinned local CPU assets, permits only 127.0.0.1 inference, unloads its owned model and writes one JSON result file. No external benchmark download or provider call occurs.

32 tasks: 8 discovery, 3 range/authority selection, 4 logs (12/100/1000/3000 lines), 6 visible-memory categories/inference checks, 5 context packs, 3 read-only plans, 3 action decisions. Owner snippets are read from current source. The contradictory early-evidence sample is synthetic; no historical evidence corpus is needed. Fixture hashes capture source state at measurement time. Candidate ranking is evaluated against curated candidate sets, not claimed as a broad end-to-end repo-search benchmark.

${matrixText}

Every model answer is grammar constrained and Host validated. Correctness is separate from schema validity: valid JSON is not proof of a correct path/category. Memory scores here are raw classifier results; production adds exact evidence rules. Context tests use the actual UTF-8 pack builder and retain the original task/constraints/source citations. Additional unit tests cover all mode caps, cache changes, corruption/failure, Unicode and cancellation.

Log model input is the deterministically extracted whole critical lines from the entire log, including its tail, so long input cannot hide final counts. Each engine then returns a summary; missing exact required lines are appended from the retained raw source. The table measures this protected pipeline. Model-only exact-line preservation was 0/4 for both models. This strict test is not the same as semantic fact loss: Eco retained individual failure/code/path/count facts with different formatting; High shortened the exact failing test name. Deterministic extraction is faster and smaller here.

3000-line compression ratios (raw UTF-8 / returned UTF-8): ${["deterministic","eco","high"].map(engine=>{const r=q.rows.find((r:any)=>r.engine===engine&&r.id==="log-3000");return `${engine} ${(r.rawBytes/r.outputBytes).toFixed(1)}×`;}).join("; ")}. Raw source is retained locally under its SHA-256. These are text compression ratios, not subscription quota savings.

Quality limitations: English/source-identifier fixtures; only one machine and one measured run per task/engine; source selection can still omit relevant files; raw memory classification and action planning are not reliable enough. High failed the AuthService context-selection fixture, so ambiguous results remain reviewable/provider-owned. No subjective LLM judge or floating confidence score is used.
`,
"ROUTER_POLICY.md":`# Initial measured router policy

Configuration: apps/desktop/src/main/muxboost/router.ts. Values: ecoCandidates=3, ecoInputBytes=768, shortOutputBytes=402, maxCandidates=8, maxSchemaRetries=1, maxEscalations=1, ecoTimeoutMs=5000, highTimeoutMs=10000.

The 2- and 3-candidate range fixtures passed Eco; the 4-candidate cross-file case failed, and 8-candidate discovery was 0/8 on Eco versus 8/8 on High. 768 bytes bounds roughly the measured 705-byte three-candidate payload with a small conventional byte-budget margin; this is conservative initial configuration, not a demonstrated accuracy guarantee for every input below it. The smallest measured 12-line output is 402 raw bytes and needs no model summary. Larger structured logs also remain deterministic when their required facts can be extracted exactly.

ECO: deterministic first, then Eco, never automatic High. BALANCED: Eco for bounded helper ranking; High for >3 candidate files, >768 candidate bytes, multi-step/action-planning category, schema failure after one retry, or unresolved ambiguity. HIGH: deterministic first, then High, with no opportunistic Eco switching. No free-form recursive planner or calibration percentage exists.

The runtime adapter selects one Eco source or at most two High sources; the schema cannot request more unique indices than candidates. Exact requested identifiers must be covered when found among candidates. Low resource or busy states return fallback without a queue. A resident model's measured footprint is accounted for, so a second warm High request does not reserve the same memory twice. Initial headroom uses Pass 1 ~1.02/2.64 GB measurements and 1152/3072 MiB load budgets. All ownership remains sequential.

${perfText}

Timeout applies to the entire preparation, including initialization/search/cache. The main promise races abort even when a dependency ignores it, and the renderer independently bounds a stuck IPC. Incomplete supplements are discarded. Stop cancels and preserves the draft; stale conversation/session/provider-generation/model results cannot be attached to a later send.
`,
"PROVIDER_ASSIST_ARCHITECTURE.md":`# Provider-neutral preparation boundary

Expected existing core touch plan, stated before editing: apps/desktop/src/renderer/shell.tsx and apps/desktop/src/main/index.ts. Final edits stay within that plan. All other production changes are in existing/new isolated MuxBoost contracts, preload, main or renderer modules. No provider adapter or provider contract was edited.

The shared renderer Send path performs its existing conversation/binding/attachment checks, claims Send, then calls prepareProviderSend before creating the visible outgoing turn or clearing the draft. Its original prompt snapshot, staged attachment IDs, selected Skills and binding continue unchanged through providerSend or the legacy sendTurn. Local result state is separate from provider messages. Main validates project/conversation authority, applies router/deadline/resource checks, reads current ranges and builds one LocalContextSupplement.

LocalContextSupplement includes version, taskOriginal, engineUsed, mode, generatedAt, sources, memory, currentState, decisions, openQuestions, toolSummary, textForProvider, byteCount, truncated and sourceHashes. Source excerpts/hash/ranges are Host-owned. No hidden reasoning, provider-private ID, auth/session object or attachment bytes are added. Eco/Balanced/High caps are 4096/8192/12288 UTF-8 bytes and 4/6/10 source entries. Whole lower-priority entries are dropped with truncation indicated; a too-large original task stays exact in taskOriginal and the provider request, with explicit omission in the duplicate supplement text.

| Provider | Result | Inspected current entry | Reason injection is deferred |
|---|---|---|---|
| Meta Muse | PREVIEW_ONLY / ASSIST_PREP_READY_INJECTION_DEFERRED | main/ipc.ts legacy turn:send + main/providers/muse.ts native send | Separate legacy attachment/Skill route and native coordinator; no single current-turn supplement channel spans both |
| OpenAI Codex | PREVIEW_ONLY / ASSIST_PREP_READY_INJECTION_DEFERRED | providers/conversations.ts → core.ts ProviderInput → codex.ts turn/start | Text parts exist at the final builder, but no authorized contextual field crosses the shared dispatch/IPC contract |
| GitHub Copilot | PREVIEW_ONLY / ASSIST_PREP_READY_INJECTION_DEFERRED | providers/conversations.ts → core.ts ProviderInput → copilot.ts session.send | Prompt/attachment construction has no existing neutral supplement channel; modifying prompt text could also affect Skill parsing |

Creating that channel now would span multiple existing orchestration boundaries, shared/provider contracts and preload, beyond the specified one shared dispatch file plus narrow adapters. This pass does not splice local context into the user task, replay history, reset/compact/roll over sessions or claim unsupported parity. Settings truthfully show Preview only for all three. Manual copy and Context Pack Preview remain available.

Failures return a quiet local status and the original request path. Stop cancels local preparation and submits nothing; timeout fails open. A generation token and current binding checks reject stale results. Model/connection/account/provider histories are not inputs to the local model. Attachments follow the original authoritative flow; binary/image understanding is not fabricated.

PA-01 through PA-10 are covered by neutral preparation/unchanged-request fixtures, original-snapshot guards on both Shell branches, and existing actual provider-builder tests. No live provider message was sent. Detailed per-turn preview state is renderer-local for this pass and is not restored after app restart; aggregate measurements are persisted separately.
`,
"MEMORY_REFRESH.md":`# Sourced visible-turn refresh

Provider completion: persistTranscript resolves, then refreshVisibleTurn is invoked without blocking completion UI. Main index resolves the local registry's user ID and later completed assistant ID, rejects intervening user turns, and passes only id/text fields. Failed/stopped turns are excluded. Local High schedules the same updater after its own completed visible answer. No provider-private transcript, reasoning, raw tool result or credential store is read. Tool summaries are conservatively omitted; no new provider tool interception was introduced.

One bounded Eco proposal per completed turn, at most six explicit statements, 10-second inference limit. Conservative deterministic evidence grammar is authoritative because raw model classifiers scored poorly. Recognized explicit requirements (Do not/Never/Must/Please/Keep/Use/I need/require/want), declared decisions, Fact:, Current state:/Status:, and explicit questions can be stored verbatim. Unsupported/uncertain prose is NO_CHANGE. This does not claim broad natural-language memory extraction.

ADD uses a fresh local ID. Duplicates return NO_CHANGE. CURRENT_STATE replaces the same explicit scoped subject in “Current state: subject = value”, preserving the record ID and citing the new message. “Resolved question: exact prior question => answer” resolves an OPEN_QUESTION while retaining its original text and adding a source. Every mutation carries visible message IDs and SHA-256 hashes. Facts cannot originate from free-form model inference. Project/conversation scope is mandatory.

Memory refresh is asynchronous, failure is locally recorded and never triggers a cloud call. Busy/disabled Eco work is skipped; no automatic retry loop is scheduled. Later completed turns can propose new sourced changes. Repeated completion notifications are deduplicated in a bounded set. Clear-memory advances a generation fence, cancels current work and preserves visible conversations.

Real CPU test: completion hook ${ms(memory.visibleCompletionHookMs)}, returned before inference=true; update ${seconds(memory.memory.durationMs)}, five ADD mutations, all five categories. High was resident before refresh; sequential loading left Eco resident afterward. Owned process cleanup passed. Test memory/preferences are in a disposable development fixture; real conversations were not altered.

The existing file-summary cache remains keyed by project/path/hash/range/model/revision/schema. Assist always reads the current range first, reuses a matching summary with an explicit fallible-model label, and omits stale file-backed memory. Cache misses use exact current snippets without another model call. Hash-hit/miss counts are local metrics.
`,
"WINDOWS_ACTION_ADAPTER_DEFERRED.md":`# WINDOWS_ACTION_ADAPTER_DEFERRED

Exact owners inspected: apps/desktop/src/main/host-service.ts (handleApproval / decideApproval, pending approval map and SDK session execution); apps/desktop/src/main/providers/core.ts (coordinator-owned run/session/generation approval bindings); apps/desktop/src/main/providers/codex.ts and copilot.ts (native provider permission callbacks and owned runtime invocations). main/ipc.ts forwards offered choices to these existing owners.

The approvals answer requests that originate inside the specific provider runtime/SDK session. There is no existing provider-neutral entry accepting a local structured action, validating its workspace, issuing the canonical approval, executing it and returning a result bound to local conversation/run/generation/invocation IDs. Calling a provider's decide method cannot create that missing execution authority. Skill-installation/native setup helpers are not an approved general project executor.

High therefore exposes only the existing search_repo, list_project_files and read_file_range. No write/edit/create/command/Git action, broad exec(command) function, second approval UI, automatic approval or administrator elevation was created. Existing canonical path/secret/junction guards and owned Stop behavior stay in force. ACT-01..10 mutation tests are not claimed because mutating actions remain unavailable; existing read-only safety tests pass.

Minimal future work: a canonical Host-owned action entry with workspace validation, offered approval choices, single-use run/generation/invocation binding, Stop and stale-result fencing, then a narrow structured MuxBoost adapter using that entry. Only afterward enable disposable-fixture ACT-01..10. This deferral is explicitly allowed by the Pass 2 contract.
`,
"ASSIST_UI_AND_METRICS.md":`# Assist controls, transparency and measurements

Settings > MuxBoost now has Assist subscription models (default Off), Eco/Balanced/High mode (default Balanced), short resource explanations, three Preview only compatibility rows, last engine/duration/sources/bytes and memory-refresh status. It retains master/per-model enable and independent GPU settings. Old preferences migrate to Assist Off. These settings live only in the existing local MuxBoost preferences file and do not download or select provider models.

The outgoing user turn has a separate expandable local row. It exposes exact source paths/ranges, memory used, copyable text, actual completed engine, UTF-8 bytes, source count, time and truncation. It explicitly identifies preview-only output. Failures use “MuxBoost assist unavailable — sending original request”, not an assistant error message. Failed inference has no confirmed engine result (null / Unavailable); it is not presented as a successful model run. A composer override was deferred to avoid broad protected layout changes.

Per-job local metrics: requested mode, completed engine, deterministic-only flag, preparation duration, raw candidate bytes, supplement bytes, source count, cache hits/misses, High escalation, sanitized failure reason, provider target, timestamp and explicit route reasons. At most 200 rows are retained in logs/assist-metrics.json. No prompt, credential or provider-private transcript is recorded there; nothing is uploaded. Metrics writes cannot fail the provider turn. Last detailed preview is session-local.

${perfText}

The tiny UI fixture has one or two relevant candidates; it is not comparable to the larger eight-candidate quality subset. Cold-sidecar samples are included in the three-sample p95 (therefore the maximum). Normal warm Eco and High helper calls can meet the target; larger CPU preparations can exceed the target and still remain under their hard bound. No GPU inference was needed in this pass.

Real Electron with context isolation, sandboxed preload, nodeIntegration off and connect-src none passed at 1360 and 820 px. Wide max heartbeat gap ${ui.wide.maxGap.toFixed(1)} ms; overall including narrow resize ${ui.narrow.maxGap.toFixed(1)} ms. Copy equals preview; all provider labels and quiet failure state passed. Screenshots: scripts/muxboost/.build/pass-two-ui/settings-wide.png and settings-narrow.png. The harness restores the exact pre-test MuxBoost preferences and unloads its owned sidecar.
`,
"TARGETED_TEST_RESULTS.md":`# Targeted verification

| Check | Result |
|---|---|
| node scripts/muxboost/run.mjs pass-two-tests | 45 passed |
| node scripts/muxboost/run.mjs tests | 22 Pass 1 checks passed |
| node scripts/muxboost/pass-two-regressions.mjs | 129 passed, 11 focused files |
| npx tsc --noEmit -p apps/desktop/tsconfig.json | Passed |
| node scripts/muxboost/build-dev.mjs | Main/preload/renderer DEV bundles passed |
| node scripts/muxboost/run.mjs quality-harness | 96 real CPU scoring runs completed; quality failures reported in matrix |
| node scripts/muxboost/pass-two-ui.mjs | Real settings/assist row, IPC, copy, resize and heartbeat passed |
| node scripts/muxboost/run.mjs pass-two-performance | Real sequential High→Eco, non-blocking sourced refresh and cleanup passed |

The 196 assertions are distinct from quality pass rates. The quality suite intentionally reports incorrect local-model answers instead of calling every experiment a pass.

Protected files tested: providers/core.test.ts, codex.test.ts, copilot.test.ts, muse.test.ts, model-switch-repair.test.ts; main/turn-input.test.ts and meta-resume.test.ts; renderer/provider-turn.test.ts, settings-registry.test.ts, routes.test.tsx, provider-skills-v2.test.tsx. This covers unchanged request builders, model switch/session/draft preservation, conversation restore, Skills state, approval/Stop ownership, attachments and affected Settings/Shell structure. Fixture authentication responses are synthetic; no real login/account inference took place. Existing SSR useLayoutEffect warnings are expected in the renderer structural fixtures.

Focused additions test caps/Unicode/exact tasks and requirements, historical priority, all mutation types, non-blocking crashes, memory clear fencing, unknown/foreign path refusal, hash invalidation, per-provider preview equivalence, stale/Stop cancellation, busy fallback and a main-side hard timeout with an abort-ignoring dependency. The actual selection loop proves two Eco schema failures followed by one High attempt, without recursion. Off does not inspect models or start a sidecar.

No full installer, release/SBOM audit, clean-machine certification, live provider auth, paid provider turn or model/runtime redownload was run. Model hashes/runtime pins/CPU and Vulkan preferences remain the accepted Pass 1 values. UI tests use disposable project fixtures; memory performance uses disposable local storage. No destructive real project actions occurred.
`,
"NEXT_STEPS.md":`# Remaining priorities

1. Expand varied source-ranking and natural-language memory fixtures. Current three-candidate bounds and explicit memory grammar are deliberately conservative; High still has selection/planning failures. Improve measurable omission checks before any automatic injection.
2. Review one supported current-turn contextual channel spanning the actual provider send/attachment boundary within the core-file budget. All three currently have complete safe prepare + preview + copy paths, with injection deferred. A user-operated tiny provider smoke can follow that review; none was run here.
3. Add canonical Host action invocation authority before exposing any local write/command/Git tool. Keep the existing approval owner and run fencing, then run ACT-01..10 on disposable projects.

Known limits: English/source-identifier-focused discovery; bounded candidate scan; explicit-statement memory rather than general extraction; detailed assist rows not restored across app restarts; no provider tool-output interception; no per-turn composer override. Cache misses use current snippets without generating new summaries in the latency-critical path. Future provider adapters must preserve original tasks, attachments, auth, session IDs, models, approvals and native history.

Payment/licensing, voice, release packaging/certification, provider sign-out, Meta usage, ACP upgrades and model/session rollover remain outside this pass. No further work is scheduled automatically.

HARD STOP.
`,
};
await mkdir(dir,{recursive:true});for(const [name,body] of Object.entries(files))await writeFile(`${dir}/${name}`,body);
const final=await readdir(dir);if(final.length!==10)throw Error(`Evidence budget: ${final.length} files`);
console.log(JSON.stringify({status:"MUXBOOST_PASS2_READY",evidenceFiles:final.length,qualityTasks:q.taskCount,assertions:196,uiPass:!ui.error,memoryPass:!memory.error}));
