# Windows updates and publisher trust

MuxCode checks the official repository’s latest stable release for Windows x64. Each version has a tag such as `v1.0.2`. [Official releases](https://github.com/coro-9/MuxCode/releases)

## Installing for the first time

Download the per-user Setup executable and compare its complete SHA-256 with the official release record. The installer has no Authenticode publisher certificate. Update manifests use Ed25519 signatures, and each manifest binds an exact full update package and validity window. [Installation guide](INSTALL.md)

## What Setup configures

Setup installs the app and shortcuts under your Windows account and checks the signed policy and release files from the official release. One Windows administrator prompt authorizes the protected Windows service and the scheduled policy checks for that installation. If approval is canceled or configuration fails, the desktop app may still be available. Rerun the current official Setup to finish configuring updates.

## How policy renewal works

The Windows policy task checks daily for the next root-signed policy revision at the official repository. It stages a valid successor for the protected service. The service activates that revision when the enrolled app next requests a protected update observation. This runs under the authorization granted during Setup. The desktop application checks for an app update once on normal startup.

A computer that misses a required successor’s entire validity window can no longer advance automatically through that revision. Leave the existing installation and update data in place and [contact support](../SUPPORT.md).

On an enrolled 1.0.2 installation, a signed release statement lasts up to 24 hours. If an update is ready, close MuxCode normally while the statement is current. The protected updater checks the time again at handoff. If the statement expires after staging, 1.0.2 retains the accepted version and statement digest. A different statement for the same version cannot replace that record. The next eligible higher release can advance it.

Updating the desktop app preserves the protected Windows service installed during enrollment. An installation that upgrades from 1.0.2 therefore continues to enforce the same signed time limits on future updates. Your installed app can start after a release statement expires. The publisher must provide a current statement for the next automatic upgrade and for protected enrollment on a new installation.

## How a protected update proceeds

1. An enrolled app checks once after a normal startup. A Squirrel installation first-run event suppresses that check until the next normal launch.
2. MuxCode authenticates the offered release and policy, checks validity and version, and verifies the downloaded package before staging it.
3. Work and persistence must reach a safe state before handoff. Protected authorization and an observed parent exit precede application of the update.
4. The installed app reopens using its normal state and trust checks. Invalid, expired or rolled-back inputs are refused. Preserve the original inputs and visible error if an update fails.

## Windows qualification

The 1.0.2 desktop application was verified in a fresh Windows profile, including the installed files and icon. Nineteen privacy checks covered user and provider state before and after protected enrollment.

Windows tests confirmed signed policy renewal for the same installation and confirmed that the app reaches automatic release discovery after a normal start. Public download verification uses the official release and policy endpoints.

[Windows implementation](../apps/desktop/src/main/windows-protected-update-authority.ts) · [Release checks](RELEASE_PROCESS.md) · [Support](../SUPPORT.md)
