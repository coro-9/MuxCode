# Install MuxCode 1.0.2 · First Public Beta for Windows x64

Setup installs the desktop application for your Windows account and configures protected updates with Windows administrator approval. Connect your providers and download optional local models from MuxCode when needed.

## Download and verify Setup

Download `MuxCode-Desktop-Windows-Setup-x64.exe` and `SHA256SUMS.txt` from the [official v1.0.2 release](https://github.com/coro-9/MuxCode/releases/tag/v1.0.2). In the download folder, run:

```powershell
Get-FileHash -LiteralPath '.\MuxCode-Desktop-Windows-Setup-x64.exe' -Algorithm SHA256
```

For the 1.0.2 Windows x64 installer the full digest is:

```text
e4303e46c3d4967c9a6e5b927c4d0234da992433036f1afa004be9edcba2cd2b
```

If the digest differs, discard that download and verify the release source. Windows may report an unknown publisher. This installer has no Authenticode certificate. MuxCode uses Ed25519 for its update metadata, which serves a different purpose. Keep Windows protections enabled and respect any organization installation policy.

## Install and open a project

1. Save your work and close any running MuxCode window normally.
2. Run Setup under the Windows account that will use MuxCode. Keep its window open while Setup checks the signed release files. Approve the Windows administrator prompt, then let Setup finish.
3. Open **MuxCode** from the Start menu and choose a local project folder. Open **Connections** and explicitly connect any native providers you want to use. A successful connection can be restored on a later launch. Canceling or failing to connect leaves automatic reconnection off.
4. Select an available model and send a small project task. Review any permission requests.

A clean Windows profile starts with empty Coding, Personal, Studio and MuxBot stores. Existing users keep supported local data. If MuxCode reports conflicting app-data directories, leave the originals intact and follow [Troubleshooting](TROUBLESHOOTING.md).

## Updates and removal

**Automatic updates start after Setup completes.** Setup configures the protected Windows service and scheduled policy renewal during the administrator-approved step. MuxCode checks once on each normal startup. [Enrollment and update details](UPDATES.md)

- **For manual updates**, download the newer installer from the [official releases](https://github.com/coro-9/MuxCode/releases), verify that version's checksum, save your work, close MuxCode and run Setup under the same Windows account.
- **If Windows approval was canceled or Setup reported an update-configuration error**, save your work, close MuxCode normally and rerun the current official Setup under the same Windows account.

Close MuxCode before using Windows **Settings → Apps → Installed apps** to uninstall it. Save any project files and local work you want to keep. To revoke external service access, also use the relevant provider’s account controls. [Privacy](../PRIVACY.md)
