# Architecture

MuxCode runs a React interface inside Electron. Coding, Studio and Personal share a desktop shell, while their stores and job lifecycles stay distinct.

| Boundary | Responsibility and entry points |
| --- | --- |
| Renderer | Displays the composer, code changes, results, workers and bots. It interacts with the host through a typed preload API. [Renderer](../apps/desktop/src/renderer) |
| Preload and contracts | Expose narrowly defined operations across the renderer/main boundary. Main-process checks bind requests to the authorized workspace or conversation. [Preload](../apps/desktop/src/preload) · [Shared contracts](../packages/shared-contracts) |
| Provider adapters | Own connection and turn lifecycles, translate runtime events, and surface the provider’s real model and usage information. [Adapters](../apps/desktop/src/main/providers) |
| Studio and Personal | Coordinate requests, workers, approvals and deliveries. Personal bots keep their own configuration and conversations. [Studio and MuxBot](../apps/desktop/src/main/muxbot) · [Personal](../apps/desktop/src/main/personal) |
| MuxBoost | Provides bounded local tools, local inference and optional routing. Host policy remains responsible for permissions. [MuxBoost implementation](../apps/desktop/src/main/muxboost) |
| Local data | Stores the user’s projects, conversation state and attachments with scoped access and bounded reads. [Persistence package](../packages/persistence) · [PDF boundary](../apps/desktop/src/main/pdf-service.ts) |
| Windows updates | Discovers candidates at startup, verifies signed metadata and full package bytes, and coordinates staging and safe handoff with the protected authority. [Windows orchestration](../apps/desktop/src/main/update-auto.ts) · [Authority integration](../apps/desktop/src/main/windows-protected-update-authority.ts) |

## Following a coding turn

A user selects a project and model, then submits a message through the renderer. The host resolves the conversation’s provider and attaches only the authorized inputs. Provider events return through the adapter. Tool requests, results, approvals and cancellation continue to reference that run. When a model or provider change requires a new conversation, the original conversation keeps its context.

## Following a Studio delivery

Studio adds coordination around the same idea. A manager receives a brief, workers contribute to it, and the final delivery carries its status with it. The film's launch-kit example uses a sequential handoff. The operator can inspect the result before using it externally. [Recorded workflow](media/README.md)

## Engineering checks

The beta’s qualification included installed-process identity, normal exit, signed policy renewal and a read after service restart under a second Windows authentication session. Fresh-profile audits checked Coding, Personal, Studio, MuxBot, provider and browser state before and after enrollment. The coding study uses a different test design and is documented separately. [Updates](UPDATES.md) · [Performance methodology](performance/README.md)
