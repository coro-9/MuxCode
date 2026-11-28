# Contributing to MuxCode

A useful contribution starts with a concrete workflow. Describe the project, action and result a developer should see. For UI changes, attach a screenshot from a synthetic profile. For provider changes, specify the runtime, capability and consent state.

## Before opening a pull request

1. Search [GitHub Issues](https://github.com/coro-9/MuxCode/issues) for the behavior. For a security concern, use [private vulnerability reporting](SECURITY.md).
2. Work in an isolated checkout with a disposable project. Use fake providers or local fixtures for regression tests. Keep credentials, conversations, machine paths and generated binaries outside Git.
3. Follow the existing layer boundaries. The renderer uses the typed preload bridge. The main process validates inputs, owns credentials and ties approval decisions to the active run.
4. Add or update the smallest test that proves the change. State what you ran, which platform you used and which cases you could not exercise.

## Working on the code

The repository uses npm workspaces, TypeScript, Electron and React. Follow the [development guide](docs/DEVELOPMENT.md) for the lockfile and Windows commands. The [architecture guide](docs/ARCHITECTURE.md) points to the implementation for each boundary.

**Licensing.** Contributions to MuxCode original source are made under the [Apache License 2.0](LICENSE). Preserve upstream copyright, license and notice files. Document the origin and distribution terms of new components, providers, visual assets or model files.

**Scope.** Keep patches focused. Improvements to privacy, update verification, permission prompts, accessibility or recovery should include a representative failure case and the user-visible outcome.
