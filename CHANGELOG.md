# Changelog

## 1.0.3 · In preparation

- A rejected attachment can be removed from the same conversation. First send adopts only the selected files. Dropping a folder preserves the draft. For a text-only draft, choosing that folder in the project picker keeps the prompt and opens the project with the **Ask** permission setting.
- The GitHub Workspace plugin uses MuxCode’s registered GitHub application for device authorization. The Plugins screen reports the outcome of local tool installations.
- The public Windows app opens Gmail and Drive on their websites. Users can attach selected local exports or open a locally synced Drive folder as a project. Existing valid API connections retain on-device search, previews and key sentences. Approved Drive changes return their completion status to MuxBot.
- The Windows download button opens the current installer directly. The installation guide explains how to verify the installer against the checksums for its release.

## 1.0.2 · First Public Beta for Windows x64

This release brings the coding workspace, Studio, Personal MuxBot, provider connections and MuxBoost together in a Windows x64 desktop application.

- **Provider consent.** Choose **Connect** before a native provider can reuse a sign-in. A successful connection can be restored across launches. A canceled or failed connection leaves automatic restoration off.
- **Installed identity.** The Windows installer uses MuxCode artwork. Installed files, the branded app icon and launch shortcuts were checked on the qualified candidate.
- **Update enrollment.** The Windows installer sets up signed updates and scheduled policy renewal for the installed account after Windows administrator approval.
- **PDF handling.** PDF.js extracts text and Chromium renders page previews under fixed resource limits. Documents above 5 MiB or 20 pages are outside the beta reader’s limits.
- **Privacy.** Fresh-profile checks found zero old user records across 19 categories before and after enrollment, including conversations, projects, provider accounts, plugin connections and browser data.

[Release assets](https://github.com/coro-9/MuxCode/releases/tag/v1.0.2) · [Installation](docs/INSTALL.md) · [Known limitations](docs/KNOWN_LIMITATIONS.md)
