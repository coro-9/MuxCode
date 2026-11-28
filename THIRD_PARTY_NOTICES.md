# Third-party software, source and marks

MuxCode original work is licensed under Apache 2.0. Copyright 2026 Abdulaziz Alakhras. Existing copyrights, licenses and notices apply to the individual components. [LICENSE](LICENSE) · [NOTICE](NOTICE) · [Historical MIT notice](LICENSE-MIT-HISTORICAL)

## Windows 1.0.2 distribution

The versioned release provides a [source and notices companion](https://github.com/coro-9/MuxCode/releases/download/v1.0.2/MuxCode-1.0.2-source-and-notices.zip) and [CycloneDX software inventory](https://github.com/coro-9/MuxCode/releases/download/v1.0.2/MuxCode-1.0.2-Windows-x64-sbom.cdx.json). The companion includes upstream archives, component licenses, build credits and an internal file manifest. Consult the individual terms when redistributing.

| Component | Attribution and delivery |
| --- | --- |
| Electron, Chromium and Node.js | Electron is MIT licensed and embeds Chromium and Node.js, each with its own third-party notices. The Windows distribution includes the Chromium notices. |
| UI and document rendering | React, react-markdown, remark-gfm, Shiki, Recharts and beautiful-mermaid are MIT licensed. DOMPurify is supplied under its dual terms. Mozilla PDF.js is Apache-2.0. Chromium canvas renders PDF pages. The installer artwork build uses @napi-rs/canvas under MIT. |
| Diagram layout | elkjs 0.11.1 is EPL-2.0. Copyright 2017 Kiel University and others and 2021 Kiel University and others. The source companion includes the exact elkjs revision, the upstream Java and JavaScript build sources and the identified Eclipse Layout Kernel revisions. [Bundled license and source notices](apps/desktop/assets/legal/elkjs) |
| Rendered charts and diagrams | The Mermaid presentation adapts an assistant-ui reference, copyright 2025 AgentbaseAI Inc. The chart presentation draws on a shadcn/ui reference, copyright 2023 shadcn. Both are MIT licensed. [assistant-ui license](docs/notices/assistant-ui-LICENSE.txt) · [shadcn license](docs/notices/shadcn-LICENSE.txt) |
| Charting and data | KLineChart Core 10.0.1 is Apache-2.0. Its notices include KLineChart, copyright 2019 lihu, and TradingView Lightweight Charts, copyright 2019 TradingView, Inc. Market data supplied by a service has separate terms. [KLineChart license and notices](apps/desktop/assets/legal/klinecharts) |
| Native provider runtimes | See the [pinned runtime manifests and vendor notices](apps/desktop/assets/runtime). Codex carries its Apache-2.0 license and NOTICE. The voice runtime includes separately licensed components and redistribution materials in the source companion. Copilot CLI is subject to the GitHub Copilot CLI License. Microsoft runtime files retain their applicable redistribution terms. The official Muse executable is provided separately. |
| Local assistance | Optional models, llama.cpp, ripgrep, LLVM OpenMP, PCRE2 and other tools have individual licenses and distribution modes. [MuxBoost component notices](docs/muxboost/THIRD_PARTY_NOTICES.md) · [Bundled component credits and historical notices](apps/desktop/assets/legal/muxcode/THIRD_PARTY_NOTICES.md) |
| Optional Kimi and Grok adapters | The desktop can obtain the pinned vendor executables after explicit setup. These executable distributions are excluded from the MuxCode installer. [Vendor information](apps/desktop/assets/runtime/ACP_RUNTIME_DISTRIBUTION.md) |

The Windows installer bundles the Node.js runtime used for protected enrollment and policy verification. See the source-and-notices bundle for the runtime license and the update validator notices. Original application names and the marks used to identify integrations belong to their respective owners. [Trademark guidance](TRADEMARKS.md) · [Launch media credits](docs/media/README.md)
