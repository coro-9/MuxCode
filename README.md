<p align="center"><img src="apps/desktop/assets/brand/app-tile-128.png" width="72" height="72" alt="MuxCode logo"></p>

<h1 align="center">MuxCode</h1>

<p align="center"><strong>Code with an assistant, direct a Studio team, and give repeat jobs to personal bots.</strong><br>Public Beta · Windows x64</p>

<p align="center"><a href="https://github.com/coro-9/MuxCode/releases/latest/download/MuxCode-Desktop-Windows-Setup-x64.exe"><img src="docs/media/download-windows.svg" width="360" alt="Download the MuxCode installer for Windows x64"></a></p>

<p align="center"><a href="https://github.com/coro-9/MuxCode/releases/latest"><img src="https://img.shields.io/github/v/release/coro-9/MuxCode?display_name=tag&amp;label=Latest%20release" alt="Latest official MuxCode release"></a></p>

<p align="center">Click the button above, then open <strong>MuxCode-Desktop-Windows-Setup-x64.exe</strong> from Downloads.<br>GitHub’s “Code → Download ZIP” contains source files for developers.</p>

<p align="center"><a href="docs/INSTALL.md">Installation guide &amp; checksum</a> · <a href="docs/media/muxcode-launch.mp4">Watch the 38-second demo</a></p>

![MuxCode Studio’s Office view. Studio Lead sits in Management, with Copywriter and Launch Reviewer in Development. The project sidebar and task, activity, and results tabs are visible.](docs/media/muxcode-studio-workspace.png)

*Inside MuxCode Studio. A manager and two workers are ready for a brief in a synthetic project. This screenshot and the launch film were captured in MuxCode 1.0.1.*

## Why MuxCode exists

A code change starts with a conversation, but the work lives in a project. MuxCode keeps the conversation, file changes, tool approvals and delivered results together on your Windows desktop. Use a coding assistant for a patch, hand a multi-step brief to Studio, or give a recurring job to a bot that remembers its own conversation.

## Install the Public Beta

1. [Download the Windows x64 installer (.exe)](https://github.com/coro-9/MuxCode/releases/latest/download/MuxCode-Desktop-Windows-Setup-x64.exe) and verify it against the SHA-256 in the [installation guide](docs/INSTALL.md). Windows may show **Unknown publisher** because Setup has no Authenticode certificate.
2. Run Setup under the Windows account that will use MuxCode. Approve the Windows administrator prompt to finish configuring protected updates.
3. Open MuxCode, choose a project folder and select **Connect** for the provider you want to use. Choose an available model and send your first task.

**Windows updates.** Setup enrolls your installation with administrator approval. Windows retrieves signed policy renewals in the background. MuxCode checks for updates on normal startup and offers **Download Update** when it verifies a newer release. [How Windows updates work](docs/UPDATES.md)

## Coding · From a prompt to a patch

Ask for a change against a local project, follow the tool activity and inspect the diff. In the demo, the developer asks for a palette switcher. The assistant edits `palette.mjs`, and a separate project preview imports that module to render the selected palette.

| The request in MuxCode | The applied JavaScript change |
| --- | --- |
| ![Night Signal’s palette-switcher task in the MuxCode composer.](docs/media/muxcode-chat.png) | ![The new palette map and lookup function in the applied change.](docs/media/muxcode-change.png) |

[![The Night Signal project renders the Ember palette as layered amber waves. Open the launch film.](docs/media/muxcode-launch-poster.png)](docs/media/muxcode-launch.mp4)

*Night Signal is the demo project’s output. The film follows the coding task, a personal bot and a Studio delivery.* [Watch the film](docs/media/muxcode-launch.mp4) · [Scenes and credits](docs/media/README.md)

## Studio · From a brief to a delivery

Give a manager a brief and assign workers to write and review it. Follow the handoff in the work log, then open the result with its evidence status. In the demo, the team delivers a launch kit. The manager’s final result still says **Claims unverified**, so you can see which claims need a human check.

![The Studio manager’s delivered launch kit, with its evidence status and a link to the original output.](docs/media/muxcode-studio-delivery.png)

## MuxBot · A workspace for a recurring job

Create a personal bot for work you do often. The demo’s **Release Editor** turns two changes to the fictional Lumen Notes app into a short release note. Its brief, conversation and deliveries stay in its own workspace. Optional plugins and Telegram connections have separate setup and permissions.

![Release Editor at work on a release note in the Personal workspace.](docs/media/muxcode-muxbot.png)

## MuxBoost · How much context reaches the coding model?

**Eco** finds scoped project context and can return compact tool results. **Jev**, when enabled and eligible, chooses which assistance to offer. MuxCode still enforces file access, tool permissions and approvals. [MuxBoost architecture](docs/muxboost/README.md)

**OpenBMB** publishes the local MiniCPM5 models used by Eco and High Performance. **TypeSafe AI** provides Jev, the optional hosted routing service. [Exact models and provider credits](docs/muxboost/README.md#model-versions-and-provider-credits)

[![Zero-based bars show 160,988 Sol input tokens with ordinary Eco and 148,829 with Eco and Jev.](docs/media/muxboost-eco-jev.png)](docs/performance/README.md)

In the 1.0.1 study, adding Jev reduced reported Sol input by **7.55%** against ordinary Eco, across two multi-file tasks run twice per setting. Sol alone used **147,227** input tokens, the lowest of the three. All 12 solutions passed their held-out tests. These totals include cache hits. Jev’s routing tokens are counted separately, and subscription-quota savings were unmeasured. [Full results, timings, limitations and reproducible evidence](docs/performance/README.md)

## Connect a provider

| Connection | What you can use |
| --- | --- |
| Muse | A separately installed native Windows Muse runtime and its account. |
| OpenAI Codex and GitHub Copilot | Supported provider runtimes, their own sign-in and the models available to your account. |
| Kimi Code and Grok Build | Optional ACP integrations that retrieve a pinned runtime when you choose to set one up. |
| Local models and Jev | **High Performance** for local chat, **Eco** for coding assistance, and optional Jev routing with your own TypeSafe AI credential. Local runtimes and models download separately. |

[Provider setup](docs/RUNTIME_SETUP.md) · [How MuxCode handles local data](PRIVACY.md)

## Architecture

```mermaid
flowchart LR
    UI["React workspace<br/>Coding · Studio · Personal"] --> Bridge["Typed preload bridge"]
    Bridge --> Main["Electron main process<br/>validation and approvals"]
    Main --> State["Project and conversation stores"]
    Main --> Team["Studio and MuxBot coordinators"]
    Main --> Tools["Scoped tools and plugins"]
    Main --> Providers["Provider adapters"]
    Main --> Boost["MuxBoost<br/>local models and optional Jev"]
    Main --> Updater["Enrolled Windows update authority"]
```

The renderer sends requests through the preload bridge. The main process checks approvals, controls access to project files and talks to providers. Enrolled installations verify signed update metadata and the full package before installation. [Architecture and source map](docs/ARCHITECTURE.md) · [Windows qualification](docs/UPDATES.md#windows-qualification)

## Security, support and contributing

- **Beta limits.** PDF previews accept up to **5 MiB and 20 pages**. [Known limitations](docs/KNOWN_LIMITATIONS.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Changelog](CHANGELOG.md)
- **Support and security.** Open an ordinary issue for bugs or feature requests. Use the private reporting channel for vulnerabilities. [GitHub Issues](https://github.com/coro-9/MuxCode/issues) · [Security policy](SECURITY.md)
- **Development.** Explore the code, run the local checks and contribute a change. [Contributor guide](CONTRIBUTING.md) · [Development guide](docs/DEVELOPMENT.md)
- **Licensing.** Original MuxCode work is licensed under Apache 2.0. Copyright 2026 Abdulaziz Alakhras. [License](LICENSE) · [NOTICE](NOTICE) · [Trademarks](TRADEMARKS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
