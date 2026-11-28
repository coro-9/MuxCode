# Changelog

## 1.0.2 · First Public Beta for Windows x64

This release brings the coding workspace, Studio, Personal MuxBot, provider connections and MuxBoost together in a Windows x64 desktop application.

- **Provider consent.** Choose **Connect** before a native provider can reuse a sign-in. A successful connection can be restored across launches. A canceled or failed connection leaves automatic restoration off.
- **Installed identity.** The Windows installer uses MuxCode artwork. Installed files, the branded app icon and launch shortcuts were checked on the qualified candidate.
- **Update enrollment.** The Windows installer sets up signed updates and scheduled policy renewal for the installed account after Windows administrator approval.
- **PDF handling.** PDF.js extracts text and Chromium renders page previews under fixed resource limits. Documents above 5 MiB or 20 pages are outside the beta reader’s limits.
- **Privacy.** Fresh-profile checks found zero old user records across 19 categories before and after enrollment, including conversations, projects, provider accounts, plugin connections and browser data.

[Release assets](https://github.com/coro-9/MuxCode/releases/tag/v1.0.2) · [Installation](docs/INSTALL.md) · [Known limitations](docs/KNOWN_LIMITATIONS.md)
