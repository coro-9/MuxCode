// forge.config.js — canonical Electron Forge entry for the MuxCode desktop
// app (MUX-03 app-exe icon repair).
//
// Forge 7.4.0 offers exactly one supported injection point for
// PackagerOptions: the forge config FILE (this file), referenced by
// `config.forge` in package.json. `api.package()` accepts no config override
// and `api.make({ overrideTargets })` only replaces maker targets, so the
// relative `packagerConfig.icon` in package.json could never be fixed at the
// call site — it has to be absolute in the config Forge loads from disk.
//
// Derivation lives in scripts/windows/forge-config.mjs (absolute paths from
// the module location, never cwd, never a machine literal); the portable
// declarative table lives in package.json under `config.muxcodeForge`. This
// file is only the pointer Forge requires.
export { buildForgeConfig as default } from '../../scripts/windows/forge-config.mjs';
