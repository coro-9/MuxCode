# Windows updates and publisher trust

MuxCode checks the official repository’s latest stable release for Windows x64. Each version has a tag such as `v1.0.2`. [Official releases](https://github.com/coro-9/MuxCode/releases)

## Installing for the first time

Download the per-user Setup executable and compare its complete SHA-256 with the official release record. The installer has no Authenticode publisher certificate. Update manifests use Ed25519 signatures, and each manifest binds an exact full update package and validity window. [Installation guide](INSTALL.md)

## What Setup configures

Setup installs the app and shortcuts under your Windows account and checks the signed policy and release files from the official release. One Windows administrator prompt authorizes the protected Windows service and the scheduled policy checks for that installation. If approval is canceled or configuration fails, the desktop app may still be available. Rerun the current official Setup to finish configuring updates.

## Downloading an update from MuxCode 1.0.4

When MuxCode verifies a newer Windows release, **Download Update** appears in the title bar. Choose a folder to save the installer. MuxCode verifies the publisher’s signature, the installer size and SHA-256, and the signed statement linking it to the update package. After verification, Explorer opens with the installer selected. Save your work, quit MuxCode, and open the saved installer from your usual Windows account.

The button stays hidden when your version is current or MuxCode cannot authenticate the offer. A failure while automatically staging the package leaves the manual download check available. Both paths require a valid publisher policy and current signed release metadata.

## How policy renewal works

The Windows policy task checks daily for the next root-signed policy revision at the official repository. It stages a valid successor for the protected service. The service activates that revision when the enrolled app next requests a protected update observation. This runs under the authorization granted during Setup. The desktop application starts an update check on normal startup. In 1.0.4, a temporary service startup or observation failure schedules another check in the same session. Each retry opens a new protected session. Repeated failures use progressively longer intervals, capped at fifteen minutes.

A computer that misses a required successor’s entire validity window can no longer advance automatically through that revision. Leave the existing installation and update data in place and [contact support](../SUPPORT.md).

On an enrolled 1.0.2 installation, a signed release statement lasts up to 24 hours. If an update is ready, close MuxCode normally while the statement is current. The protected updater checks the time again at handoff. If the statement expires after staging, 1.0.2 retains the accepted version and statement digest. A different statement for the same version cannot replace that record. The next eligible higher release can advance it.

Updating the desktop app preserves the protected Windows service installed during enrollment. An installation that upgrades from 1.0.2 therefore continues to enforce the same signed time limits on future updates. Your installed app can start after a release statement expires. The publisher must provide a current statement for the next automatic upgrade and for protected enrollment on a new installation.

## How a protected update proceeds

1. An enrolled app checks once after a normal startup. A Squirrel installation first-run event suppresses that check until the next normal launch.
2. MuxCode authenticates the offered release and policy, checks validity and version, and verifies the downloaded package before staging it.
3. Work and persistence must reach a safe state before handoff. Protected authorization and an observed parent exit precede application of the update.
4. The installed app reopens using its normal state and trust checks. Invalid, expired or rolled-back inputs are refused. Preserve the original inputs and visible error if an update fails.

## Checking an existing 1.0.2 installation

In 1.0.2 and 1.0.3, Help > About always shows the same Windows update warning. Use the local startup record to see what the installed updater actually did. Before starting MuxCode again, open `%APPDATA%\MuxCode\startup-timing.json` in File Explorer. Older installations may use the `muse-code-desktop` or `Muse Code` folder under `%APPDATA%`. The file contains phase names and elapsed times. Each launch replaces it.

| Last update phase in the record | Meaning |
| --- | --- |
| `update-state-disabled-installed-security-capability-unconfigured` | The app could not establish protected update capability for this installation. Keep the preceding provisioning phases for support. |
| `update-state-blocked-github-discovery-rejected` | The client could not retrieve or verify GitHub's release response. Several errors share this code in 1.0.2, including a GitHub API rate limit. |
| `update-state-downloading-approved-download` | The app started downloading the package. Keep it open until preparation finishes. |
| `update-state-current-update-prepared-for-normal-exit` | Save your work and quit MuxCode normally. Open it from the same Windows account after the update applies. |

Opening the application as administrator does not perform Setup's enrollment step. For a retry, use the ordinary Start menu shortcut under the account that installed MuxCode. Keep the existing app and profile in place when reporting a failed automatic upgrade.

When `update-provisioning-authority` goes straight to `update-provisioning-refused`, that launch stopped before GitHub discovery. The 1.0.2 update helper requires the enrolled account’s ordinary Windows token. The same timing sequence can also mean that the protected helper is missing, its permissions could not be verified, the service refused the connection, or its initial time or policy check failed. The per-user Setup result is recorded in `HKEY_CURRENT_USER\Software\MuxCode\Setup` as `LastResult`. A successful Setup records zero.

The 1.0.2 and 1.0.3 installers can open MuxCode before enrollment finishes. The 1.0.4 installer starts the desktop after protected enrollment and policy delivery succeed. A running 1.0.2 process keeps its first enrollment result until it exits. After successful enrollment, fully quit MuxCode and reopen it normally to start a fresh check. Deleting the downloaded Setup file has no effect on the installed updater. Running the 1.0.3 installer would perform a manual upgrade. If enrollment failed, the original 1.0.2 Setup can repair a recognized 1.0.2 installation when its signed enrollment inputs are current.

## Windows qualification

The 1.0.2 desktop application was verified in a fresh Windows profile, including the installed files and icon. Nineteen privacy checks covered user and provider state before and after protected enrollment.

Windows tests confirmed signed policy renewal for the same installation and confirmed that the app reaches automatic release discovery after a normal start. Public download verification uses the official release and policy endpoints.

[Windows implementation](../apps/desktop/src/main/windows-protected-update-authority.ts) · [Release checks](RELEASE_PROCESS.md) · [Support](../SUPPORT.md)
