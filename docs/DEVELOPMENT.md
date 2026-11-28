# Development

MuxCode is an npm workspace with an Electron desktop app, shared TypeScript packages and Windows-specific runtime tooling. The installed application includes its own runtime. Contributors working from source need Node.js and npm. Node.js 24 x64 is suitable for the development commands below.

## Workspace setup

From the repository root on Windows:

```powershell
npm ci
npm run typecheck
npm test
```

`npm ci` follows the pinned lockfile and downloads development dependencies, including Electron. `typecheck` builds the workspace TypeScript libraries and checks the desktop types. `npm test` runs the focused development regression suite in temporary synthetic state. Results go under `.dev/logs`. Run substantial build and test steps sequentially on memory-constrained machines.

For a small dependency-free check of the development profile resolver:

```powershell
node --test scripts/dev/profile.test.cjs
```

## Local build

```powershell
npm run dev:build
```

The build writes development artifacts on the workstation. The desktop has separate renderer, preload and main outputs. Development engines and provider runtime assets are distinct from the repository source. A developer checkout and its test configuration are separate from a publisher-approved Windows installer.

| Area | Source |
| --- | --- |
| Electron shell and React workspace | [apps/desktop/src](../apps/desktop/src) |
| Feature contracts and domain state | [packages](../packages) |
| Local build and test entry points | [scripts/dev](../scripts/dev) |
| Windows packaging and verification | [scripts/windows](../scripts/windows) |
| MuxBoost checks | [scripts/muxboost](../scripts/muxboost) |

Use a synthetic profile for testing. Keep generated artifacts, credentials and machine-local logs out of contributions. [Architecture](ARCHITECTURE.md) · [How to contribute](../CONTRIBUTING.md)
