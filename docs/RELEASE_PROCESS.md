# Windows release contents and verification

The versioned GitHub release carries the integrated Windows installer, protected-update package, signed metadata and policy, corresponding source and notices, software inventory, Squirrel release manifest and checksums. The Git repository contains the public MuxCode application sources, documentation and numbered signed policies.

| File | Use |
| --- | --- |
| `MuxCode-Desktop-Windows-Setup-x64.exe` | Per-user Windows x64 installer with built-in protected update enrollment. Verify the published SHA-256 before running. |
| `muse_code_desktop_windows-1.0.2-full.nupkg`, `RELEASES` | Full update package and Squirrel manifest. The internal name preserves installed-product compatibility. |
| `muxcode-update.json`, `policy.json` | Signed release envelope and root-signed key policy consumed by protected updates. |
| `MuxCode-1.0.2-source-and-notices.zip` | Corresponding source archives, third-party notices and redistribution materials. |
| `MuxCode-1.0.2-Windows-x64-sbom.cdx.json` | CycloneDX inventory for the Windows candidate. |
| `SHA256SUMS.txt` | Checksums of the seven other release files. |

The release feed uses the exact repository and stable numeric version. The publisher must keep the signed release statement and initial policy current, retain consecutive signed policy revisions under `main/update-policies/` and verify anonymous access to the required files. An expired statement requires a renewed signature even if Setup and the package bytes remain identical.

[Official release](https://github.com/coro-9/MuxCode/releases/tag/v1.0.2) · [Installation and verification](INSTALL.md) · [Update security](UPDATES.md) · [Notices](../THIRD_PARTY_NOTICES.md)
