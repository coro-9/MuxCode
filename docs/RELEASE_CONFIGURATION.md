# Public release configuration

| Field | Windows beta |
| --- | --- |
| Repository | `coro-9/MuxCode` |
| First version | `1.0.2` |
| Git tag | `v1.0.2` |
| Discovery | Versioned GitHub release selected as Latest on the stable numeric channel |
| Installer | `MuxCode-Desktop-Windows-Setup-x64.exe` |
| Full package | `muse_code_desktop_windows-1.0.2-full.nupkg` |
| Signed public inputs | `muxcode-update.json` and `policy.json` |
| Reporting | GitHub Issues and GitHub private vulnerability reporting |

Setup installs for the current Windows user and asks for administrator approval to enroll that installation and schedule policy renewal. The numbered root-signed policies are delivered from `main/update-policies/rN.json`. Download-file checksums, signed updater inputs and Windows executable publisher signing serve separate purposes. [Release contents](RELEASE_PROCESS.md) · [Updates](UPDATES.md)
