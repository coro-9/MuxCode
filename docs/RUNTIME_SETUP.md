# Provider and runtime setup

Open **Connections** to inspect each integration’s runtime and account status. A local MuxCode profile holds settings and work on this Windows device. Each connected service uses the account, available models and entitlements supplied by that provider.

| Provider | Setup in the Windows beta |
| --- | --- |
| Muse | Use the supported native Windows Muse installation. Follow its official login flow if prompted. |
| OpenAI Codex | Choose **Connect** and complete the official provider sign-in. The desktop runtime manifest records the selected Codex distribution and integrity checks. |
| GitHub Copilot | Choose **Connect**, authorize through GitHub and use a model in the live catalog. The CLI has its own license. |
| Kimi Code and Grok Build | Use the explicit setup flow to obtain the pinned vendor executable under MuxCode-managed storage. These optional binaries are excluded from Setup. |
| Local MuxBoost | Open **Settings → MuxBoost** for the relevant local tools and model assets. High Performance runs OpenBMB’s MiniCPM5-2B for local chat. Eco uses OpenBMB’s MiniCPM5-1B for eligible coding tasks. |
| Jev | Add your own TypeSafe AI credential in the supported settings flow to enable optional hosted routing. Jev’s provider usage is separate from the coding provider. |

A newly installed 1.0.2 profile initializes without automatically connecting to a preexisting provider account. Switching providers starts a new conversation and keeps earlier work with its original provider. Catalogs and usage meters may be incomplete when the provider supplies limited information.

[MuxBoost model versions and provider credits](muxboost/README.md#model-versions-and-provider-credits) · [Runtime manifests](../apps/desktop/assets/runtime) · [Optional Kimi and Grok distribution](../apps/desktop/assets/runtime/ACP_RUNTIME_DISTRIBUTION.md) · [Privacy](../PRIVACY.md)
