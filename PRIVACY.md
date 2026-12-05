# MuxCode privacy and local data

This guide describes how MuxCode for Windows stores local work and what it sends when you connect a service.

## Local storage and recovery

MuxCode keeps conversation history, drafts, original attachments, local Profile preferences and connection metadata on this device. Project files remain in their selected project folders. An existing compatible Muse data directory is retained in place. The local Profile is not a cloud account: there is no automatic cloud sync, and signing in to a provider or a future account does not restore unsynced local work.

High Performance is a free selectable local model. Eco is local MuxBoost assistance, not a separate model-picker entry. Local inference alone does not send a model request to a cloud provider, but enabled connected providers, Jev decisions, Plugins and Telegram can send data as described below. There is no automatic analytics or log upload. Copying diagnostics writes to the clipboard; it does not send a report.

## Connected services and permissions

Submitted prompts and selected content go through the selected provider's runtime and service under that customer's provider account and terms. Official provider runtimes retain their own sign-in credentials. MuxCode does not offer token/cookie import as an alternative subscription login. Provider account and usage data remain separate from the local Profile.

Customer Jev keys, customer Telegram bot tokens and configured Plugin credentials are separate explicit settings. Jev and Telegram require protected storage for saved credentials. Plugin OAuth grants are encrypted for the Windows user when the OS vault is available. The Plugins screen indicates when credentials are kept in memory for the current session. A saved Jev key is not returned to the renderer or included in MuxBoost settings exports. Do not share the credential vault or a whole app-data directory as diagnostics.

Tools and Plugins may read, send or change content within the selected capability and approval scope. Host approval remains required where the operation requires it; a Jev decision never grants permission. Stop/revocation prevents further locally authorized work and stale completion, but is not a promise that a remote service deletes or stops processing a request already received.

**Plugin sign-in and model access.** GitHub Workspace uses GitHub device authorization with the `public_repo` scope. In the public Windows 1.0.3 release, the Google Drive and Gmail website buttons open fixed service URLs in your system browser. Opening a website does not share its account or content with MuxCode. If you deliberately attach a local export or make a synced folder available as a project, the chat's usual file permissions and model-provider data handling apply. Existing authorized Google connections can still use their granted scopes for managing existing Drive files or reading Gmail. MuxCode verifies the account with the service and uses valid tokens locally to make API calls. The Google Drive and Gmail viewer sends your search to Google and shows matching files or messages in native windows on your device. MuxCode keeps those previews out of chat history, model prompts and bot deliveries. Approved Drive changes use the Google API. MuxBot receives the operation status, and the local approval history records the action. GitHub tool results, including the account label and repository data, can enter the selected model provider's context under that provider's terms. Credentials are kept out of tool results.

**Google API data in 1.0.3.** MuxCode’s use and transfer of information received from Google APIs follows the Google API Services User Data Policy, including its Limited Use requirements. The Google viewer selects key sentences on your device when you request a summary. Previous chats whose source cannot be verified keep their older messages available locally. MuxCode starts a fresh model context for new messages in those chats. [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)

**Disconnecting.** Disconnect cancels the local sign-in flow, invalidates pending connector writes and deletes that connector's local grant and saved identity-verification record. To revoke the provider's authorization for the MuxCode app, use your GitHub or Google account's connected-app settings. Disconnecting leaves prior chat history and already-delivered tool results in place. [GitHub authorized OAuth apps](https://github.com/settings/applications) · [Google account connections](https://myaccount.google.com/connections)

Customer-owned Telegram uses direct local outbound polling of Telegram's official API and a paired bot chat. It requires the configured bot token. Telegram messages and generated replies pass through Telegram; any selected generation provider receives the content needed for its turn. No mandatory MuxCode Telegram relay is part of this direct-local path.

## Customer Jev / TypeSafe decisions

Jev is an optional customer-funded decision engine, not a generic model API or a developer-paid shared key. Calls go directly to TypeSafe using the customer's saved key. Customer service terms, permitted application use, quota and possible external costs apply independently of MuxCode being free. Exact distribution/application rights remain a separate release requirement; this document does not grant them.

The five existing decision interfaces send different bounded inputs when their workflow invokes them:

| Interface | Data sent to TypeSafe |
| --- | --- |
| Capability selection (`capability_bundle`) | Up to 4,000 characters of the initial request, plus project-attached and Eco-available flags. |
| Local review selection (`eco_review`) | Up to 800 characters of the request, plus task, tool-outcome, verifier, source/citation and draft-size facts. The full draft is not sent by this interface. |
| Local amplification (`local_amplification`) | Structured task class, language, phase, requested-work, availability, consultation and failure facts. No request text or source code is added by this interface. |
| Local deliberation (`local_deliberation`) | Allowlisted task, plan/progress, test, candidate and bounded count/boolean facts; no request text, source, plans, paths or raw errors. |
| MuxBot coordination (`muxbot_choice`) | Up to 4,000 characters of the task objective, up to 1,000 characters of the choice question, and up to eight option IDs with label/description text capped at 400 characters each. |

These are input bounds, not a guarantee that user-supplied text contains no private information. Avoid putting secrets into requests, objectives or choice descriptions. A single turn does not necessarily invoke all five interfaces. Jev returns a bounded choice; it does not author the answer, execute tools or override Host approval.

Saving a key makes no service call. **Test connection** sends a fixed sample decision with no project/chat content and may consume the customer's TypeSafe quota. Deleting/replacing the key invalidates MuxCode's current credential leases; local deletion does not revoke the credential in the TypeSafe account or erase data already received there. Revoke a compromised credential through the customer's TypeSafe account as well. Local High and deterministic fallbacks remain available without a Jev key; MuxBot may ask the user when a decision cannot be made.

## Diagnostics and support

Use the built-in diagnostics copy controls and review the result before sharing. Recovery diagnostics omit session identifiers and free-text error details, retaining allowlisted states, known error categories and counts. Screenshots, raw logs and manually added context can still contain personal or project data; remove them unless specifically needed and safe to share. Use [support and recovery](SUPPORT.md) for ordinary issues and [private security reporting](SECURITY.md) for suspected vulnerabilities.
