# THIRD_PARTY_NOTICES.md

Original MuxCode material in this release: Apache-2.0 (LICENSE), copyright 2026 Abdulaziz Alakhras. The previous MIT notice is preserved in LICENSE-MIT-HISTORICAL. Third-party license terms are preserved.

Key runtime dependencies (see package-lock.json + SBOM at release):
- @muse-code/sdk 1.4.9 — MIT (Meta) — official protocol client. This version
  is checked against the selected root/app manifests and installed package.
- Electron — MIT. The exact Windows runtime and its Chromium notices are bound to the release inventory. React 18.3.1 — MIT. TypeScript 5.7.2 — Apache-2.0.
- Node.js (build/dev only) — MIT; Electron carries the end-user runtime.

Machine-generated license inventory is produced at packaging time and stored
with the release manifest. Lockfile inventory does not establish license
clearance or exact installed-payload coverage. The official `muse` host binary is NOT bundled (see
docs/MUSE_RUNTIME_DISTRIBUTION_REVIEW.md).

## Current selected runtime metadata

Current selected versions, archive identities and delivery modes come from
`apps/desktop/assets/runtime/manifest.json` and its companion manifests.
A compatibility reference records the adapter's reference interface; it is not
the selected artifact version or a claim of fresh provider qualification.
`scripts/windows/verify-third-party-notices.mjs` checks the installed SDK and
elkjs notice inputs offline. Exact release bytes, corresponding-source delivery,
and service/brand permissions remain separate REL-004 gates.

The MUX-05 sections below retain the original historical delivery and credit
record. Their historical version numbers are not current runtime selection.

## Historical MUX-05 managed official distributions

MuxCode acquires complete unmodified official Windows x64 distributions on demand
after GUI consent. These vendor executables are not embedded in the MuxCode ASAR.
The pinned artifact origins, release digests, companion inventory and compatibility
are recorded in apps/desktop/assets/runtime/manifest.json.

- OpenAI Codex 0.153.4: Apache-2.0; full license and upstream NOTICE are retained as
  assets/runtime/codex-LICENSE.txt and codex-NOTICE.txt in the application package.
- GitHub Copilot CLI 1.0.83: the separate GitHub Copilot CLI License, including its
  conditions for unmodified redistribution within an independent application with
  additional functionality. Full text is retained as assets/runtime/copilot-LICENSE.md.
  This CLI is not described as licensed under the SDK's MIT license.
- Microsoft PowerShell 7.4.13 portable: MIT; full license is retained as
  assets/runtime/pwsh-LICENSE.txt. The complete official archive is preserved.

The SDK 1.0.13 used to verify Copilot wire compatibility is an author reference,
not an additional installed product client stack. No subscription, trademark,
account access, or provider policy rights are granted by this notice.
Current author inventory and distribution hashes are in
evidence/muxcode-mux05-core-closure/SBOM.cdx.json and manifest-digests.json.

## Historical MUX-05 zero-setup runtime correction — superseding delivery notice

The correction bundles the unchanged Codex 0.153.4 distribution, Copilot SDK
1.0.13 Windows runtime (engine 1.0.83), the unchanged Copilot 1.0.83 device-login
companion, and portable PowerShell 7.4.13 as private MuxCode resources. There is
no separate provider application installation. The earlier on-demand/GUI-consent
description above is historical and superseded for this candidate.

The SDK is MIT licensed; its selected-tag license is included at
assets/runtime/copilot-sdk-LICENSE.txt. The platform package and unchanged CLI
runtime retain all embedded third-party notices, including OneAuthInterop's
license, and the separate Copilot CLI License remains included. The build uses
the pinned SDK resolver and ships its entire 67-file Windows runtime package.
MuxCode's existing SDK-wire adapter remains the client; no second client stack
or global SDK installation is introduced. Codex Apache-2.0 LICENSE and NOTICE
and PowerShell's full distribution notices are retained.

Exact hashes, sources, expanded sizes and limits are recorded under
evidence/muxcode-mux05-core-closure/zero-setup-runtime-correction/.
This candidate is blocked from release by the documented Codex external-skill
discovery limitation; bundling is not a claim of completed product acceptance.

The private Windows process supervisor uses Koffi 3.2.1 and
@koromix/koffi-win32-x64 3.2.1 under MIT. Their complete unchanged packages,
including license and bundled dependency notices, are retained under
resources/provider-engines/process-owner/node_modules. This helper owns process
lifetime only; it does not replace or modify a provider engine or authentication.

The bundled PowerShell layout deliberately omits 13 optional XML developer
documentation files beside matching DLLs, which the selected Squirrel packager
removes. The other 909 files, including executables, DLLs, command help and
licenses, are retained unchanged. The full archive provenance and omitted-file
hashes are recorded in assets/runtime/powershell-bundled-manifest.json.

MuxBoost Pass 3 adopts ast-grep 0.45.3 (MIT, copyright 2022 Herrington Darkholme)
from https://github.com/ast-grep/ast-grep/releases/tag/0.45.3. The official Windows
x64 archive app-x86_64-pc-windows-msvc.zip has SHA-256
3751b7d6be7fd39a80df1180ffe7e053903dcf92d3190e5a8336ff1746af9059.
The app-owned optional tool installation retains ast-grep.exe and the complete
MIT text as LICENSE.txt; it omits the identical legacy sg.exe alias. No global
install, floating update or additional tree-sitter stack is introduced.

The author-only MiniCPM parser evaluation adapts the regex fallback from SGLang's
MiniCPM5Detector at commit 0665102ce5e2786ec569dc22c017f2f898a94313, file blob
6e3e041c3b5c3be7b75a2b2a9c6185a7522215b2, under Apache-2.0. Attribution and the full
license accompany scripts/muxboost/minicpm-parser-candidate.ts. This evaluation
code is not imported by the app; no SGLang, Python or Repomix runtime is shipped.
# MuxBoost Pass 5 addition

jsdiff (`diff`), pinned 8.0.3 — BSD-3-Clause. Official upstream: https://github.com/kpdecker/jsdiff/tree/v8.0.3. Used only for bounded text patch parsing/application and review diff generation. No runtime dependencies. The complete license is included as `resources/muxboost-assets/LICENSE-jsdiff.txt` in the review candidate.

# Beta.11 MU-1 Host tools addition

fd 10.5.0 (MIT OR Apache-2.0, copyright 2017-present The fd developers) from
https://github.com/sharkdp/fd/releases/tag/v10.5.0. The official Windows x64
archive fd-v10.5.0-x86_64-pc-windows-msvc.zip has SHA-256
a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7.
The app-owned optional tool installation retains the archive entries and the
complete MIT text as LICENSE.txt. Used only for bounded filename search
inside the authorized project (no shell, argv only).

jq 1.8.2 (MIT-style, copyright (C) 2012 Stephen Dolan; bundled dtoa/decNumber/
NetBSD components retain their permissive notices) from
https://github.com/jqlang/jq/releases/tag/jq-1.8.2. The official Windows x64
executable jq-windows-amd64.exe has SHA-256
a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627.
The app-owned optional tool installation retains the verified executable and
the complete COPYING text as LICENSE.txt. Used only for bounded read-only
queries over project JSON documents (filter as argv, document on stdin).

yq v4.53.6 (MIT, copyright (c) 2017 Mike Farah) from
https://github.com/mikefarah/yq/releases/tag/v4.53.6. The official Windows x64
archive yq_windows_amd64.zip has SHA-256
44806582e2f8c1c586d092fcdb9e78ed48c05e28edaee7371bd3140bafff5989.
The app-owned optional tool installation retains yq_windows_amd64.exe and the
complete MIT text as LICENSE.txt. Used only for bounded read-only queries
over project YAML documents (expression as argv, document on stdin).

sqlite3 3.53.4 (public domain; see https://www.sqlite.org/copyright.html) from
https://www.sqlite.org/download.html. The official Windows x64 tools archive
sqlite-tools-win-x64-3530400.zip has SHA-256
f46ee2475de4cbe287e6e5f7d43c838796b14e7379cd216bdbb28d391429f9fc.
The app-owned optional tool installation retains sqlite3.exe only (companion
analysis binaries from the same archive are never installed) and a
public-domain dedication summary as LICENSE.txt. Used only for single
read-only SELECT-style queries over project databases, additionally opened
with the CLI `-readonly` flag (no shell, argv only).

Git history inspection (git_log, git_file_at) is dependency-free in beta.12:
implemented in app source (apps/desktop/src/main/muxboost/git-reads.ts)
with node builtins only (fs, zlib, path, crypto). No git binary, shell,
network, or third-party git library. Reads loose objects plus packed-refs;
packed-only histories report honest unavailability.
Removed in beta.12: isomorphic-git 1.42.2. The beta.11 package audit found
its shipped bundle embeds an LGPL-3.0-or-later declaration for path code
copied from @zenfs/core (node_modules/isomorphic-git/index.js,
"directly copied from @zenfs/core/path"), inconsistent with the former
permissive-only claim above. Rather than hide the marker, the dependency
and its license staging were removed and the git surface re-implemented
without it. No GPL/LGPL marker remains in the shipped tool closure.

## beta.12.6 plugin service marks

The Plugins gallery displays unmodified official service marks downloaded
directly from each vendor's official press/brand site. Each file, source URL,
and SHA-256 is recorded in
evidence/muxcode-beta12-6-cross-review-plugin-polish/PLUGINS_UI_AND_BRAND_ASSETS.md.
Marks remain the trademarks of their respective owners (GitHub, GitLab,
Google, Microsoft, Dropbox, Linear, Sentry/Functional Software). They are used
solely to identify the corresponding services; no vendor endorses MuxCode.

## Source DEV rich-response presentation (2026-09-20)

The rich-response renderer uses react-markdown 10.1.0 (MIT), remark-gfm 4.0.1
(MIT), Shiki 4.4.3 (MIT), Recharts 3.10.1 (MIT), beautiful-mermaid 1.1.3 (MIT),
and DOMPurify 3.4.15 (Apache-2.0 OR MPL-2.0). Exact package integrity, source
hashes, and complete upstream license files are retained in
`evidence/dev-patches/final-ui-rich-output-reasoning/SOURCES.lock.json` and
its `licenses/` directory. Existing dependency notices remain applicable.

The diagram renderer also uses **elkjs 0.11.1**, the Eclipse Layout Kernel
JavaScript library, through beautiful-mermaid. elkjs is licensed under
**EPL-2.0**, independently of beautiful-mermaid's MIT license and this project's
MIT license. Copyright (c) 2017 Kiel University and others; Copyright (c) 2021
Kiel University and others. The full unchanged EPL text, retained attribution,
source retrieval instructions and local input identity are in
`apps/desktop/assets/legal/elkjs/`. The source is available under EPL-2.0;
start with the upstream elkjs `0.11.1` tag at
https://github.com/kieler/elkjs/tree/0.11.1 and the matching ELK/build inputs
described in that directory's `NOTICE.md`. Final selected-byte/source
correspondence and recipient source availability remain **UNVERIFIED under
REL-004**. This notice does not claim that a URL alone fulfills every EPL
distribution obligation or grants a secondary license.

The Mermaid presentation adapts the props-driven assistant-ui MermaidDiagram
reference (MIT, Copyright 2025 AgentbaseAI Inc.). The chart implementation
uses the shadcn/ui chart reference (MIT, Copyright 2023 shadcn) for presentation
conventions. Their full MIT notices and exact matched upstream commits are
included in the same evidence directory. MuxCode uses its own transcript,
Dialog, tokens, capability validation, and approval owners; neither upstream
assistant runtime nor a second UI framework was installed.


## Kimi Code and Grok Build runtime delivery

Kimi Code 2.0.2 (Moonshot AI) and Grok Build 1.0.40 (xAI) are optional managed private downloads from vendor URLs, not bundled executables in this candidate. Exact hashes and source-code license references are recorded in `apps/desktop/assets/runtime/manifest.json` and `ACP_RUNTIME_DISTRIBUTION.md`. Redistribution for these exact vendor binaries is BLOCKED_TERMS_OR_DISTRIBUTION. Repository licenses do not establish binary/service redistribution permission or complete dependency notices. Existing external installations and preferences are not modified.

## KLineChart Core 10.0.1

Apache-2.0. Upstream LICENSE and NOTICE are preserved in apps/desktop/assets/legal/klinecharts. Includes notices for KLineChart, copyright 2019 lihu, and TradingView Lightweight Charts, copyright 2019 TradingView, Inc. https://www.tradingview.com.

Public market data comes from Binance public endpoints. Library licensing does not establish commercial market-data redistribution rights.
