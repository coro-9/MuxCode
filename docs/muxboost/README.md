# MuxBoost

MuxBoost gives a connected coding model optional local assistance. A separate High Performance model provides local chat. Eco can retrieve and narrow project evidence. Jev, when configured, is a customer-funded routing service that can help choose how to assist an eligible request.

```mermaid
flowchart TD
    Task["Coding request and allowed workspace"] --> Model["Connected coding model"]
    Model --> Tools["Eligible assistance tools"]
    Tools --> Eco["Eco local assistance"]
    Tools -. "optional bounded decision" .-> Jev["Jev routing"]
    Jev -. "routing decision" .-> Eco
    Eco --> Result["Scoped tool result"]
    Result --> Model
    Local["Dedicated Local Chat"] --> High["High Performance local model"]
```

The host enforces tool permissions. A routing decision cannot authorize a file read or write beyond the app’s approved scope. Connected providers see the content submitted through their tools and conversations. The optional Jev integration has a separate credential and data flow. [Data handling](../../PRIVACY.md)

## Local assets

Open **Settings → MuxBoost** to install the relevant pinned tools and model assets. They use app-owned non-roaming Windows storage. CPU is the default, and GPU settings depend on the available runtime and hardware. Switching assistance off leaves downloaded assets in place. The GUI exposes separate controls for cache and local memory.

## Model versions and provider credits

| MuxBoost mode | Exact local model in MuxCode 1.0.2 | Publisher |
| --- | --- | --- |
| Eco | MiniCPM5-1B, GGUF `Q4_K_M` (`MiniCPM5-1B-Q4_K_M.gguf`) | [OpenBMB](https://huggingface.co/openbmb/MiniCPM5-1B-GGUF) |
| High Performance | MiniCPM5-2B, GGUF `Q8_0` (`MiniCPM5-2B-Q8_0.gguf`) | [OpenBMB](https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/blob/c451f4d674096e6e6f1cc5d0abb6794bda638304/MiniCPM5-2B-Q8_0.gguf) |

OpenBMB distributes both models under Apache 2.0. MuxCode downloads the pinned files separately when you set up the corresponding local mode. [Model revisions and SHA-256 digests](THIRD_PARTY_MANIFEST.json) · [Third-party model and tool notices](THIRD_PARTY_NOTICES.md)

**TypeSafe AI** provides Jev, the hosted decision model used for optional routing. MuxCode requests the `jev-latest` alias through TypeSafe AI’s System One API with your own credential. All four Jev responses in the launch study reported `jev-1.14.0`. [TypeSafe AI documentation](https://docs.typesafe.ai/introduction/quickstart) · [Recorded study responses](../performance/evidence/run-receipts.json)

## Measuring the effect

The launch study compared Sol alone, Sol with Eco, and Sol with Eco plus Jev on the same tasks. Read the counts for all three settings, the separate routing overhead, the quality gates and the failures before generalizing the difference. [Performance study and reproducible evidence](../performance/README.md) · [MuxBoost implementation](../../apps/desktop/src/main/muxboost) · [Third-party model and tool notices](THIRD_PARTY_NOTICES.md)
