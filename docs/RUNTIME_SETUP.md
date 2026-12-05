# Provider and runtime setup

Open **Connections** to inspect each integration’s runtime and account status. A local MuxCode profile holds settings and work on this Windows device. Each connected service uses the account, available models and entitlements supplied by that provider.

| Provider | Setup in the Windows beta |
| --- | --- |
| Muse | Install Meta's native Windows Muse Code using the Windows instructions, then reopen MuxCode so it can find the executable. Complete the provider's browser sign-in when prompted. [Meta setup guide](https://dev.meta.ai/docs/muse-code) |
| OpenAI Codex | The Windows installer includes the Codex runtime. Choose **Connect** and complete the official provider sign-in. |
| GitHub Copilot | The Windows installer includes the Copilot sign-in tool and SDK. Choose **Connect**, authorize through GitHub and select a model available to your account. |
| Kimi Code | Install Git for Windows with Git Bash, then use Kimi's setup flow in MuxCode to download and verify the pinned vendor runtime. [Git for Windows](https://git-scm.com/downloads/win) |
| Grok Build | Use Grok's setup flow in MuxCode to download and verify the pinned vendor runtime. |
| Local MuxBoost | Open **Settings → MuxBoost** for the relevant local tools and model assets. High Performance runs OpenBMB’s MiniCPM5-2B for local chat. Eco uses OpenBMB’s MiniCPM5-1B for eligible coding tasks. |
| Jev | Add your own TypeSafe AI credential in the supported settings flow to enable optional hosted routing. Jev’s provider usage is separate from the coding provider. |

A newly installed profile initializes without automatically connecting to a preexisting provider account. Switching providers starts a new conversation and keeps earlier work with its original provider. Catalogs and usage meters may be incomplete when the provider supplies limited information.

## Connecting a plugin

Open **Plugins → GitHub Workspace → Set up** and choose **Connect with GitHub**. Enter the displayed device code on GitHub. MuxCode verifies the account with GitHub before reporting **Connected**. This connection is independent of GitHub Copilot sign-in. Supported public repository reads also work anonymously within GitHub’s public API limits.

GitHub requests the `public_repo` scope. In public MuxCode 1.0.3, **Plugins → Gmail or Google Drive → Manage** offers **Open Gmail in browser** or **Open Google Drive in browser**. Sign in on Google’s website. Opening the website grants MuxCode no account access. New Google API connections are unavailable in this release.

To share selected material in a Coding chat, print an individual Gmail message to PDF or save the desired text as a `.txt` file. From Drive, download a supported format such as PDF, DOCX, XLSX or UTF-8 text. In the chat, choose **Attach files** and select the saved file. If you use Drive for desktop, you can select a file available offline in its synced folder, or choose that folder in MuxCode’s project picker to work under the regular project access permissions. Sending an attachment shares the selected content with the chat’s model provider. [Print a Gmail message](https://support.google.com/mail/answer/8255?co=GENIE.Platform%3DDesktop&hl=en) · [Download a file from Drive](https://support.google.com/drive/answer/2423534?co=GENIE.Platform%3DDesktop&hl=en)

If you already have a valid Google API grant, open the connected Gmail or Google Drive plugin. Enter a Gmail search such as `in:inbox` or part of a Drive file name. Choose **View results on this device**, confirm the account, and select a numbered result. In the native preview, **Show key sentences** selects up to three excerpts on your computer. Close the summary or return to the full preview. Both stay outside conversations, bot channels and model prompts.

An existing Drive API grant permits approval-gated changes. MuxBot can append directly to Google Docs and Sheets. For an ordinary UTF-8 text file in Drive, request a named copy, for example `Copy Google Drive "notes.txt" as "notes-revised.txt" and append: Schedule the review for Thursday.` MuxCode checks the source version, checksum and copy permission before creating the new file in My Drive. The source can contain up to 40,000 bytes of UTF-8 text and the addition up to 20,000 bytes.

MuxCode renews a Google grant only when it can verify that it belongs to the configured MuxCode desktop client. Older grants with no recorded client identity remain usable until their access token expires. After expiry, use the website or a selected local export. Disconnect removes the saved local credential.

For VS Code, use its verified Windows Package Manager installation or official download. For Godot, Conda and SWI-Prolog, open the official download page and follow the card’s install-location instructions. Choose **Re-check** after installation.

[MuxBoost model versions and provider credits](muxboost/README.md#model-versions-and-provider-credits) · [Runtime manifests](../apps/desktop/assets/runtime) · [Optional Kimi and Grok distribution](../apps/desktop/assets/runtime/ACP_RUNTIME_DISTRIBUTION.md) · [Privacy](../PRIVACY.md)
