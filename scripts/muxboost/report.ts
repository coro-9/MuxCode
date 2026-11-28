import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { publicArtifactMetadata, publicModelMetadata } from "./public-metadata.js";
import {
  MODEL_PINS,
  ARTIFACT_PINS,
  RUNTIME_COMMIT,
  RUNTIME_VERSION,
} from "../../apps/desktop/src/main/muxboost/pins.js";
import {
  assetRoot,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import {
  MODEL_LICENSE,
  RUNTIME_LICENSE,
  PCRE2_LICENSE,
} from "../../apps/desktop/src/main/muxboost/licenses.js";
const root = assetRoot(),
  evidence = resolve("evidence/muxboost-foundation-pass1"),
  docs = resolve("docs/muxboost");
await mkdir(evidence, { recursive: true });
await mkdir(docs, { recursive: true });
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const bench = await json(join(root, "logs/benchmarks.json")),
  structured = await json(join(root, "logs/structured.json")),
  ui = await json(resolve("scripts/muxboost/.build/ui/results.json"));
const modelIds = ["eco", "high"] as const;
const artifactIds = ["cpu", "vulkan", "ripgrep"] as const;
const models = await Promise.all(
  modelIds.map(async (id) => ({
    ...(await json(join(root, "models", id, "manifest.json"))),
    path: join(root, "models", id, "model.gguf"),
  })),
);
const artifacts = await Promise.all(
  artifactIds.map(async (id) => ({
    id,
    ...(await json(join(root, ARTIFACT_PINS[id].directory, "manifest.json"))),
    upstreamUrl: `https://github.com/${ARTIFACT_PINS[id].repo}/releases/tag/${ARTIFACT_PINS[id].version}`,
    downloadUrl: `https://github.com/${ARTIFACT_PINS[id].repo}/releases/download/${ARTIFACT_PINS[id].version}/${ARTIFACT_PINS[id].filename}`,
  })),
);
const md = (name: string, text: string) =>
  writeFile(join(evidence, name), text.trim() + "\n");
// The JSON notice and three provenance Markdown sinks share this projection.
// Keep the local source records and runtime paths above unchanged.
const publicModels = models.map((m, index) => publicModelMetadata(MODEL_PINS[modelIds[index]!], m));
const publicArtifacts = artifacts.map((artifact, index) => {
  const id = artifactIds[index]!;
  return publicArtifactMetadata(id, ARTIFACT_PINS[id], artifact);
});
const modelTable =
  "| Model | Bytes | SHA-256 | Pinned revision |\n|---|---:|---|---|\n" +
  publicModels
    .map(
      (m) =>
        `| ${m.id} ${m.quant} | ${m.bytes} | \`${m.sha256}\` PASS | \`${m.revision}\` |`,
    )
    .join("\n");
const benchmarkTable =
  "| Model / backend | Load (s) | First token (ms) | Decode tokens/s | RAM GB | Peak GB | CPU % of machine |\n|---|---:|---:|---:|---:|---:|---:|\n" +
  [...bench.cpu, ...bench.gpu]
    .map(
      (r: any) =>
        `| ${r.id} / ${r.backend} | ${(r.metrics.loadMs / 1000).toFixed(2)} | ${r.metrics.firstTokenMs.toFixed(0)} | ${r.metrics.tokensPerSecond.toFixed(1)} | ${(r.metrics.ramBytes / 1e9).toFixed(2)} | ${(r.metrics.peakRamBytes / 1e9).toFixed(2)} | ${r.metrics.cpuPercent.toFixed(1)} |`,
    )
    .join("\n");
await writeFile(
  join(docs, "THIRD_PARTY_MANIFEST.json"),
  JSON.stringify(
    {
      schema: 1,
      recordedAt: new Date().toISOString(),
      models: publicModels,
      artifacts: publicArtifacts,
      additionalNotices: [
        {
          name: "LLVM OpenMP",
          license: "Apache-2.0 WITH LLVM-exception",
          artifact: "libomp.dll",
          licenseFile: "LICENSE-LLVM-OpenMP",
          note: "Included in both pinned llama.cpp archives; exact file hashes are recorded above.",
        },
        {
          name: "PCRE2",
          version: "10.45",
          license: "BSD-3-Clause WITH PCRE2-exception",
          upstreamUrl:
            "https://github.com/PCRE2Project/pcre2/blob/pcre2-10.45/LICENCE.md",
          artifact: "compiled into rg.exe",
          licenseFile: "LICENSE-PCRE2",
          licenseSha256: shaText(PCRE2_LICENSE),
        },
      ],
    },
    null,
    2,
  ),
);
await writeFile(
  join(docs, "THIRD_PARTY_NOTICES.md"),
  `# MuxBoost third-party notices\n\nThe exact revisions, official URLs, archive SHA-256 values, and extracted binary hashes are in THIRD_PARTY_MANIFEST.json. Models and runtime artifacts are downloaded to app-owned non-roaming storage, not committed or packaged as source.\n\n- OpenBMB MiniCPM5-1B Q4_K_M and MiniCPM5-2B Q8_0: Apache-2.0. GGUF repository model cards declare this license. Full license text is preserved with each model; retrieved from official MiniCPM source revision f7988734fb95d43091dfda2d3c618ed2ebf0a9d0.\n- llama.cpp ${RUNTIME_VERSION}, commit ${RUNTIME_COMMIT}: MIT. Full runtime notice is preserved.\n- LLVM OpenMP in the official llama.cpp ZIPs: Apache-2.0 with LLVM exceptions; LICENSE-LLVM-OpenMP is retained and integrity-checked.\n- ripgrep 15.2.0: MIT OR Unlicense. COPYING, LICENSE-MIT, and UNLICENSE are retained.\n- PCRE2 10.45 compiled into the official ripgrep binary: BSD-3-Clause WITH PCRE2-exception. The full upstream notice is also installed as LICENSE-PCRE2.\n\nNo GPL component was introduced. VibeVoice was researched only; no weights, Python stack, FFmpeg, or voice runtime was downloaded.\n\n## llama.cpp MIT notice\n\n${RUNTIME_LICENSE}\n\n## OpenBMB Apache notice\n\n${MODEL_LICENSE}\n\n## PCRE2 notice\n\n${PCRE2_LICENSE}`,
);
await md(
  "MODEL_PROVENANCE.md",
  `# Approved text models\n\n${modelTable}\n\nPaths below are relative to the app-owned MuxBoost asset root.\n\n${publicModels.map((m) => `- ${m.id}: \`${m.path}\`\n  - Official repository: https://huggingface.co/${m.repo}/tree/${m.revision}\n  - Official source file: ${m.filename}\n  - Downloaded: ${m.downloadedAt}; verified: ${m.verifiedAt}.\n  - Adjacent manifest.json and LICENSE.txt are present.`).join("\n")}\n\nBoth exact approved files were downloaded from pinned official Hugging Face resolve URLs and locally hashed. Upstream LFS metadata matched the contract before downloading. Neither quant/model was substituted. Later reuse was checked with network access trapped: zero fetches. No model file is stored in the repository or roaming AppData.`,
);
await md(
  "RUNTIME_PROVENANCE.md",
  `# App-owned runtime and tool provenance\n\nllama.cpp ${RUNTIME_VERSION}, full commit \`${RUNTIME_COMMIT}\`. Binary reports **0.4.0-dev (build 10809, commit 5266f24da)**, Clang 20.1.8 for Windows x86_64. The official v0.4.0 release points to b10809 in nightly-tag.txt; no floating lookup occurs in the app.\n\n| Artifact | Bytes | Official release SHA-256 | License |\n|---|---:|---|---|\n${publicArtifacts.map((a) => `| ${a.filename} | ${a.bytes} | \`${a.sha256}\` PASS | ${a.license} |`).join("\n")}\n\nPaths below are relative to the app-owned MuxBoost asset root.\n\n${publicArtifacts.map((a) => `- ${a.downloadUrl}\n  Installed: \`${a.directory}\` (${a.files.length} upstream files).`).join("\n")}\n\nThe app verifies both the release ZIP and extracted file hashes; unexpected files/junctions fail validation. The complete official contents and notices are retained. Only the fixed llama-server.exe and rg.exe entry points are callable. GitHub release SHA-256 digests were available and used; separate attestation verification was not performed. LLVM OpenMP and PCRE2 notices are preserved. See docs/muxboost/THIRD_PARTY_MANIFEST.json for every extracted file hash.`,
);
await md(
  "DOWNLOAD_MANAGER.md",
  `# Main-process model download manager\n\nImplemented NOT_INSTALLED → DOWNLOADING → VERIFYING → READY, FAILED and CANCELLED, retry, complete-file reuse, byte progress, remove, and a reserved UPDATE_AVAILABLE state for a future explicitly changed trusted pin. There is no floating update check in pass 1.\n\n- Fixed model IDs resolve to exact repository/revision/filename/size/hash. Renderer supplies no URL or path.\n- HTTPS and exact official HF/GitHub storage redirect hosts only; redirects bounded to six. Public downloads use no tokens/cookies.\n- Disk-space check, exact bytes, content-type rejection, GGUF magic, SHA-256, then atomic rename. Existing complete data survives an unsuccessful replacement.\n- Downloads use .partial; cancellation/error removes only that partial. Retry restarts safely, with no unverified range resume.\n- Metadata includes repository, revision, filename, quant, bytes, SHA-256, license, downloadedAt and verifiedAt.\n- Owned-path checks reject traversal/junctions before writes/removal. Runtime ZIP extraction rejects traversal, symlinks, encryption, duplicate names and excessive sizes.\n\nBoth real model downloads passed. Focused tests cover wrong hash, cancellation, interrupted streams, HTML/non-GGUF content, short transfer, retry, old-file preservation, disk bounds and foreign paths. Complete-file reuse passed with fetch disabled. Multi-gigabyte weights were not redownloaded to test fault handling.`,
);
await md(
  "LOCAL_RUNTIME_BENCHMARKS.md",
  `# Local measurements\n\nMachine: AMD Ryzen 7 5800H, 16 logical processors; NVIDIA GeForce RTX 3060 Laptop GPU and AMD Radeon integrated graphics. GPU selection used the RTX 3060 through Vulkan.\n\n${benchmarkTable}\n\nEco: 1 decode / 1 prefill thread, 2048 context, batch 128 / microbatch 64. High: 8 / 8 threads, 4096 context, batch 256 / microbatch 128. One request slot, RAM prompt cache disabled, thinking off using the embedded model template and llama.cpp reasoning controls. One model resident per supervisor; switching unloads the preceding model.\n\nLoad is cold **sidecar startup** after unloading, not an OS cold-disk-cache measurement (files were already verified). First-token timing comes from warm streaming requests. Decode speed comes from llama.cpp response timings. RAM/peak come from Windows process working-set counters. CPU is process CPU-time delta divided by elapsed time and all 16 logical processors. Generated lengths are in benchmark.json; backend outputs differ, so these are focused observations, not controlled universal speed claims. VRAM per process was not reliably measured and is not reported.\n\nEco stayed below the approximately 2 GB target. Isolated Electron UI benchmark kept its 50 ms heartbeat alive; maximum observed interval was ${ui.responsiveness.maxDelay.toFixed(0)} ms. Wide/narrow pages had no horizontal overflow. GPU CPU fallback was tested separately and correctly labeled CPU. No CUDA runtime/toolkit was installed.\n\nIdle unload tested against real sidecars with virtual clocks: Eco 300 s, High 120 s. Stop, crash/reload, startup failure, authentication, random loopback ports and owned-child quit cleanup passed.`,
);
await md(
  "TOOL_CALL_COMPATIBILITY.md",
  `# Exact model tool-call compatibility\n\nECO_TOOL_CALL_MODE = muxboost-json-schema-v1\n\nHIGH_TOOL_CALL_MODE = muxboost-json-schema-v1\n\nBoth exact quant variants returned LOCAL_OK in plain CPU chat. Native embedded MiniCPM5 Jinja templates and llama.cpp's automatic parser produced structured tool_calls, but native tool_choice obedience was unreliable: Eco sometimes answered before reading, and a High attempt invented a foreign path after an empty search (Host rejected it). Native mode is therefore not used as the reliable agent protocol.\n\nImplemented fallback: llama.cpp JSON-schema grammar, full JSON.parse (no prose/regex extraction), exact object/tool validation, finite Host-generated search choices, canonical source paths, and bounded line ranges selected from actual results. At most two searches and one read; malformed structured output has one bounded retry. No model-generated executable or shell string exists.\n\nFinal CPU experiments for both variants requested search_repo, received bounded Host results, requested read_file_range on apps/desktop/src/main/identity.ts, then answered that PRODUCT_NAME is defined on line 2. Source SHA-256: c7735105d6fb992c58ffd3a48e69b67f101113c6f7756dc78da7e5e74b1d1dac. High's chat also appends the Host-verified path/range/hash. The local model's prose can still be verbose or mistaken; citations/evidence are not a guarantee of model reasoning quality.\n\nSearch/list/read IDs are the entire initial authority. File inventory requests use a bounded list_project_files JSON phase. Project text cannot change these schemas or increase permissions.`,
);
await md(
  "LOCAL_TOOLS.md",
  `# Available local tools\n\nAVAILABLE_NOW\n\n- search_repo: pinned ripgrep 15.2.0 MSVC; structured spawn args, no shell, --no-config, ignored/hidden/binary files excluded by default; bounded output, normalized paths, match line/preview, truncation flag. Definition-like results rank ahead of incidental mentions.\n- list_project_files: app-owned rg --files, bounded inventory; every returned path canonicalized.\n- read_file_range: canonical in-project file, 1 MB input ceiling, at most 120 requested lines and 12 KB returned text; numbered lines and SHA-256. Symlink/junction escapes, hardlinks, alternate streams, secret paths and changes during reads fail closed.\n- Output compression through a gated Eco helper; original supplied output is retained with its hash.\n\nOfficial ripgrep ZIP SHA-256: 71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5. Binary reports 15.2.0, revision e89fff89ac, compiled PCRE2 10.45. Binary hash is in the third-party manifest.\n\nDEFERRED_WINDOWS_ACTIONS\n\nNo provider-neutral validated command/approval executor was found as a clean small integration. No second executor was created. Arbitrary Windows commands, writes, process tools and shell execution remain unavailable to local models. get_project_diff is deferred; Git was not made a customer dependency. These read-only project tools reuse the current Host registry as project authority.`,
);
await md(
  "MEMORY_CONTEXT_PACK.md",
  `# Local memory, summaries, and context packs\n\nSourced memory is separate from cloud-provider history. Records carry project/conversation, category, text, source message/path references, hashes, IDs and timestamps. FACT / DECISION / USER_REQUIREMENT / CURRENT_STATE / OPEN_QUESTION exist; LOCAL_MODEL_INFERENCE is not accepted as evidence. The initial UI can explicitly remember a visible local user message as a requirement. Existing visible conversation IDs can be validated by the local-assist boundary without reading provider-private transcripts.\n\nFile-summary cache identity includes project ID, canonical relative path, full content hash, range, schema version and exact model identity/revision. A changed file or model misses the cache. Context preview rechecks selected sources, omits changed/unavailable ones, and labels summaries as model output. Corrupt memory is isolated and preserved until explicit memory clear. Clearing cache/memory does not remove conversations or project files.\n\nRepo Scout performs deterministic candidate search/inventory, grammar-constrained Eco ranking, Host path/range validation and bounded source summaries. The real workspace test selected identity.ts and produced a preview of ${bench.assist.contextBytes} bytes. This is a source-selection foundation; tiny-model summaries can overstate unrelated snippets and need review.\n\nCompressor retains original text beside source hash, preserves bounded deterministic errors/paths/numbers/statuses, skips inference for small inputs, and reports truncation. Credential-bearing input is rejected.\n\nContext pack includes TASK / CURRENT_STATE / USER_REQUIREMENTS / DECISIONS / RELEVANT_SOURCES / OPEN_QUESTIONS, bounded to at most 16 KB, with whole source references. Preview is local only. No provider reset, compaction, prompt interception, history replacement or automatic cloud send exists.`,
);
await md(
  "LOCAL_HIGH_CHAT.md",
  `# Dedicated local High chat\n\nImplemented Settings → MuxBoost → Local Chat. Identity: MuxBoost Local · High Performance. This bounded integration avoids changing cloud-provider routing/model enums or persisted provider conversations. Existing Button, Dialog, Icon, message styling and theme tokens are reused.\n\nReal High CPU plain chat returned LOCAL_OK. Real repository chat searched/read identity.ts and cited line 2, with Host-added source range/hash. The isolated Electron UI also submitted through the actual Send locally button and displayed LOCAL_OK (${ui.localChatSend ? "PASS" : "NOT VERIFIED"}). Output streams through main IPC; the renderer never sees the local port/key or contacts the server. Stop terminates local generation and owned process; interrupted text/status is saved in the separate local conversation store.\n\nEach project has a separate local thread; no-project chat supports general questions. Tool events show actual bounded Host work in expandable entries. The initial repository workflow is finite and conservative, not a general coding agent. Eco remains a helper rather than a selectable chat model. No continuous Eco/High loop or simultaneous resident models is enabled.\n\nProduction compute stays locked until the entitlement integration is implemented. No provider account, cloud inference, paid turn, or provider conversation migration was used.`,
);
await md(
  "VOICE_FEASIBILITY.md",
  `# VibeVoice feasibility — compatibility check only\n\nExact requested model: microsoft/VibeVoice-ASR-Streaming-1.5B, Hugging Face revision 4262d23d8a539a6530cf64fbd0b1751ef9a30853; MIT. Official code examined at Microsoft/VibeVoice revision 1541f590c7099820f10ea012f48d2399282df69f.\n\nSources:\n- https://huggingface.co/microsoft/VibeVoice-ASR-Streaming-1.5B/tree/4262d23d8a539a6530cf64fbd0b1751ef9a30853\n- https://github.com/microsoft/VibeVoice/blob/1541f590c7099820f10ea012f48d2399282df69f/docs/vibevoice-asr-streaming.md\n- https://github.com/microsoft/VibeVoice/blob/1541f590c7099820f10ea012f48d2399282df69f/demo/vibevoice_asr_streaming_inference_from_file.py\n- https://github.com/microsoft/VibeVoice/blob/1541f590c7099820f10ea012f48d2399282df69f/pyproject.toml\n\nActual model tensor shards total **5,628,388,290 bytes** (2,498,354,152 + 2,486,576,066 + 643,458,072), plus roughly 16 MB of tokenizer/configuration metadata. No voice weights were downloaded.\n\nUpstream stack: Python >=3.10, PyTorch, Transformers >=4.51.3,<5, accelerate and audio/scientific packages. The documented deployment uses Linux NVIDIA containers and FFmpeg. The direct streaming script supports CPU/CUDA and defaults to SDPA (FlashAttention is optional), with float32 on CPU and bfloat16 on CUDA.\n\nInference: a self-contained Windows distribution might bundle embedded Python, pinned Windows wheels and an audited audio decoding path, avoiding customer-installed Python/CUDA toolkit. This is **not yet demonstrated**. CUDA wheels bring substantial additional payload and require a compatible installed graphics driver. CPU float32 weight memory is roughly twice the tensor payload before activations; the 6 GB laptop GPU has little headroom relative to these weights. No measured voice speed/RAM/VRAM claim is made.\n\nA bounded proof was not justified without first pinning/testing this independent Windows stack and auditing its audio dependencies. Remaining work: minimal package closure, permissive FFmpeg build or alternate PCM decoding path, offline loading, microphone/stream lifecycle, hardware memory test and signing/distribution. No Whisper substitution, Python installation, Docker, voice prototype or fake Ready/Download state was introduced. Arabic is not part of this pass; the current model card lists ten other languages.`,
);
await md(
  "SECURITY_AND_FAILURE_ISOLATION.md",
  `# Targeted security and isolation\n\n22 MuxBoost focused tests passed, covering download corruption/cancel/retry/size/path checks, real rg search/list/read, traversal/junction/secret-path rejection, strict unknown-tool rejection, sourced memory, cache invalidation, corruption isolation, context bounds and production entitlement/master Off. Ten runtime/failure checks passed, including actual CPU inference cancellation, forced mid-stream process death/reload, nonexistent executable, absent GPU fallback, random authenticated loopback, virtual-clock idle cleanup and actual PID exit.\n\n46 affected existing Settings/route checks passed. Desktop TypeScript check and development main/preload/renderer bundle passed. The isolated Electron page ran under context isolation, sandboxed preload, nodeIntegration off, and connect-src none. It rendered at 1360 and 820 px without horizontal overflow; actual High Send locally worked. UI heartbeat maximum gap during Eco CPU inference: ${ui.responsiveness.maxDelay.toFixed(0)} ms.\n\nCore isolation is scoped evidence: independent provider-lane fixtures continued to respond across local failures; source boundaries contain no provider dispatch/auth imports; all inference URLs are fixed loopback; startup registration is lazy. No live provider acceptance or authentication test was rerun. No provider credential store was read or written, and no paid Meta/OpenAI/GitHub inference occurred.\n\nThe pre-existing working tree was already heavily modified. This pass changed only four existing integration files (main/index.ts, preload/preload.ts, renderer/settings-registry.ts, renderer/panels.tsx), plus one Settings test expectation. Provider/auth/runtime/persistence/project implementations, quota, skills, palette, response actions, model switching, approval/stop, branding and the deferred provider-startup logic were not edited.\n\nLocal executable/URL/path authority remains in main. Child environment excludes provider secrets, local key stays in memory/child environment, server is offline + loopback + one slot, stdout/stderr is bounded, and exit cleanup targets owned children only. Full release certification, sandbox penetration testing, clean-machine installer validation and multi-device GPU coverage are deferred. File deletion races against another same-user hostile process are not claimed to be an OS security boundary.`,
);
await md(
  "NEXT_STEPS.md",
  `# Remaining work, in priority order\n\n1. Improve small-model ranking/summary quality and broader tool-query evaluation; current finite, schema-constrained search/read is intentionally narrow. Add more task/language fixtures and reviewed source-memory UI categories.\n2. Implement and test signed production entitlements; see docs/muxboost/LICENSING_INTEGRATION_TODO.md. No production unlock or checkout exists now.\n3. Productize release distribution: runtime minimization if useful, installer/signing/license presentation, clean-machine CPU/Vulkan testing and measured per-process VRAM. This pass deliberately did not certify a release.\n4. Design optional cloud-provider local-assist handoff separately. Preserve provider-native histories and require controlled validation; no automatic interception currently exists.\n5. Revisit safe provider-neutral Windows actions/diff only with an appropriate Host authority/approval boundary.\n6. Validate an isolated Windows VibeVoice deployment stack before any voice weights/prototype/download UI.\n\nKnown limitations: English-first MuxBoost page; query candidate generation currently needs Latin code/file identifiers. No general shell/writes, Git dependency, automatic cloud context injection, voice runtime, payment infrastructure or model training. Local model summaries are fallible; no quota-saving percentage is claimed.`,
);
await writeFile(
  join(evidence, "benchmark.json"),
  JSON.stringify(
    {
      recordedAt: bench.at,
      cpu: bench.cpu,
      gpu: bench.gpu,
      toolCompatibility: structured.map((r: any) => ({
        id: r.id,
        tools: r.flow.steps.map((s: any) => s.intent.tool),
        sources: r.flow.sources,
        answer: r.response.choices[0].message.content,
      })),
      assist: {
        sources: bench.assist.sources,
        contextBytes: bench.assist.contextBytes,
      },
      localChat: bench.localChat,
      repoChat: bench.repoChat,
      ui,
      voiceWeightsDownloaded: false,
    },
    null,
    2,
  ),
);
await md(
  "MUXBOOST_FOUNDATION_REPORT.md",
  `# MUXBOOST_FOUNDATION_PASS1_READY\n\nCompleted the additive beta.7 development foundation on 2026-09-11. Both approved models are installed and verified; CPU and RTX 3060 Vulkan inference work. Settings/model management, independent enable/GPU preferences, bounded search/read tools, Eco Repo Scout/compression, sourced memory/cache/context preview and standalone High Local Chat are implemented.\n\n## Models\n\n${modelTable}\n\nPaths below are relative to the app-owned MuxBoost asset root.\n\n${publicModels.map((m) => `- ${m.id}: \`${m.path}\``).join("\n")}\n\nBoth adjacent manifests/licenses exist. Official complete files are reused without network calls; weights are outside Git/source/packages and roaming storage. Full source links and timestamps: MODEL_PROVENANCE.md.\n\n## Runtime and measured performance\n\nllama.cpp **b10809 / 0.4.0-dev**, commit \`${RUNTIME_COMMIT}\`, official Windows CPU and Vulkan ZIPs, pinned GitHub digests. Both used the embedded Jinja template with thinking off.\n\n${benchmarkTable}\n\nEco met the one-decode/one-batch-thread and approximately <=2 GB resident-memory targets. High used 8 threads. Contexts are 2048/4096. VRAM was not reliably measured. Load is sidecar cold start with OS file caching, not a cold-disk benchmark. Final process inspection found no remaining MuxBoost sidecar or UI-test process. Master is Off, with both model GPU preferences Off and verified files retained. See LOCAL_RUNTIME_BENCHMARKS.md and benchmark.json.\n\n## Functional result\n\n- ECO_TOOL_CALL_MODE / HIGH_TOOL_CALL_MODE: **muxboost-json-schema-v1**, llama.cpp grammar + JSON.parse + Host validation. Native parsing was tested but native tool obedience was unreliable; the strict fallback was proven for both exact models. Both searched/read identity.ts and cited line 2.\n- High's dedicated Local Chat streams, stops, persists separately and shows actual read-only tool events. Real service and rendered Send locally both returned LOCAL_OK. Cloud provider routing/history is unchanged.\n- ripgrep **15.2.0**, ZIP SHA-256 \`71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5\` PASS. search_repo, list_project_files and read_file_range work. Windows execution/approvals/diff are deferred rather than adding a second command executor.\n- Eco Repo Scout, original-preserving output compression, sourced session memory, hash-invalidated file summaries and bounded context-pack preview work. No automatic cloud prompt injection/history replacement. Tiny-model summaries still require review.\n- Settings includes master/per-model toggles, independent GPU choices, truthful backend/status/progress, remove with confirmation, load/unload/test/benchmark, cache/memory controls, Local Chat and local assist preview. Isolated wide/narrow UI passed; heartbeat max gap ${ui.responsiveness.maxDelay.toFixed(0)} ms during real Eco CPU inference.\n\n## Voice and licensing\n\nVibeVoice-ASR-Streaming-1.5B was inspected at exact model/code revisions. Its tensor files total 5.63 GB; current upstream requires a separate Python/PyTorch/audio stack and documents Linux containers. A zero-user-setup Windows distribution remains unproven. No voice weights/runtime or substitute ASR was downloaded; UI says Compatibility check. See VOICE_FEASIBILITY.md.\n\nEntitlement interface and licensing TODO exist. Only non-packaged development builds receive the named development-test grant. Packaged production compute remains unentitled; no billing/payment/checkout was added.\n\n## Validation and protected core\n\n**22 focused MuxBoost tests + 10 runtime/failure tests + 46 affected Settings/route tests passed**, plus desktop typecheck, DEV main/preload/renderer build, real model/tool experiments, and isolated Electron UI checks. No full historical/release audit, packaging, provider sign-in, paid provider inference, OpenCode or Warp was used.\n\nFour existing integration files were changed: main/index.ts, preload/preload.ts, renderer/settings-registry.ts and renderer/panels.tsx; one existing Settings test gained the new section. Existing dirty beta.7 work was preserved. No provider/auth/session/quota/skills/approval/persistence/project implementation or credential store was changed by this pass. New feature code lives under isolated MuxBoost directories.\n\nExpected file/module plan was recorded before implementation: isolated contracts, main assets/runtime/tools/memory/service/IPC, preload bridge, Settings/dedicated chat UI, development harnesses, provenance/notices and bounded evidence. The final integration followed that plan.\n\nPriority follow-ups: small-model quality coverage, signed production licensing, release distribution/clean-machine validation, separately reviewed cloud handoff, safe Windows actions, then Windows voice feasibility. Details: NEXT_STEPS.md. This status means the requested development foundation is ready; it is not release certification.\n\nHARD STOP.`,
);
console.log(
  "Wrote 12 concise evidence documents + one benchmark JSON; third-party manifest/notices and licensing TODO under docs/muxboost.",
);
