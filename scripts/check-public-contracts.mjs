// check-public-contracts.mjs — public-contract regression gate.
// Fails from a clean build if any required internal-package symbol or
// subpath the desktop app consumes cannot be resolved. Covers:
//   runtime-manager managed-host helpers, domain/auth, domain/squirrel,
//   domain/onboarding (+lifecycle), shared auth types, shared host/runtime
//   status types, shared turn event types, PreloadApi methods, IPC method
//   channels, bridge event channels.
//
// Two layers: (1) runtime resolution of values through the package exports
// maps (catches missing exports entries and missing dist output); (2) text
// assertions over the emitted .d.ts (catches type-only drift that values
// cannot observe: PreloadApi, LoginResult.challenge, RuntimeStatusReport.auth,
// BridgeEventChannel, AuthEvent/TurnEvent payload shapes).
// Run: node scripts/check-public-contracts.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const require = createRequire(join(repoRoot, "package.json"));
let failures = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failures += 1;
    console.error(
      `FAIL - ${name}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function pkgJson(name) {
  // Read via fs, not require(): './package.json' is not (and must not be) a
  // public exports entry, and NodeNext resolution enforces that.
  const scopeDir = join(repoRoot, "node_modules", ...name.split("/"));
  return JSON.parse(readFileSync(join(scopeDir, "package.json"), "utf8"));
}

function distDts(packageDir, file) {
  return readFileSync(
    join(repoRoot, "packages", packageDir, "dist", file),
    "utf8",
  );
}

async function importSubpath(spec) {
  return import(pathToFileURL(require.resolve(spec)).href);
}

// ── 1. Subpath export maps ────────────────────────────────────────────────
check("domain exports ./auth ./squirrel ./onboarding ./lifecycle ./installer", () => {
  const exportsMap = pkgJson("@muse-code-desktop/domain").exports;
  for (const sub of ["./auth", "./squirrel", "./onboarding", "./lifecycle", "./installer", "./preferences", "./projects", "./registry-views", "./capability-matrix"]) {
    assert.ok(exportsMap[sub], `missing exports entry ${sub}`);
    assert.ok(exportsMap[sub].types, `missing types target for ${sub}`);
    assert.ok(exportsMap[sub].default, `missing runtime target for ${sub}`);
  }
});

check("shared-contracts exports ./safety", () => {
  const exportsMap = pkgJson("@muse-code-desktop/shared-contracts").exports;
  assert.ok(exportsMap["./safety"], "missing exports entry ./safety");
});

// ── 2. runtime-manager native-host helpers ────────────────────────────────
const runtime = await importSubpath("@muse-code-desktop/runtime-manager").catch(
  (e) => {
    check("runtime-manager resolves", () => {
      throw e;
    });
    return null;
  },
);
if (runtime) {
  for (const fn of [
    "nativeServeArgs",
    "nativeVersionProbeArgs",
    "parseNativeMuseCandidates",
    "isMuseVersionOutput",
    "nativeMuseSkillsArgs",
    "parseSkillsList",
    "parseSkillsInspect",
    "validateManifest",
    "classifyHostExit",
  ]) {
    check(`runtime-manager ${fn} is callable`, () => {
      assert.equal(typeof runtime[fn], "function");
    });
  }
  check("runtime-manager native serve argv is direct (no WSL)", () => {
    const serve = runtime.nativeServeArgs("C:\\Tools\\muse.exe");
    assert.equal(serve.exe, "C:\\Tools\\muse.exe");
    assert.deepEqual([...serve.args], ["serve"]);
    const probe = runtime.nativeVersionProbeArgs("C:\\Tools\\muse.exe");
    assert.deepEqual([...probe.args], ["--version"]);
  });
  check("runtime-manager where.exe parsing rejects WSL paths", () => {
    assert.deepEqual(runtime.parseNativeMuseCandidates("\\\\wsl$\\Ubuntu\\muse\r\n"), []);
    assert.deepEqual(runtime.parseNativeMuseCandidates("C:\\Tools\\muse.exe\r\n"), ["C:\\Tools\\muse.exe"]);
  });
  check("runtime-manager native skills argv is direct (no WSL)", () => {
    const cmd = runtime.nativeMuseSkillsArgs("C:\\Tools\\muse.exe", "list");
    assert.equal(cmd.exe, "C:\\Tools\\muse.exe");
    assert.deepEqual([...cmd.args], ["skills", "list", "--json"]);
  });
}

// ── 3. domain subpaths ────────────────────────────────────────────────────
const auth = await importSubpath("@muse-code-desktop/domain/auth").catch(
  (e) => {
    check("domain/auth resolves", () => {
      throw e;
    });
    return null;
  },
);
if (auth) {
  for (const fn of [
    "classifyLoginExit",
    "isAllowedAuthUrl",
    "parseLoginOutput",
    "resolveLaunchAuthState",
    "looksLikeAuthRevocation",
    "shouldSkipSignIn",
  ]) {
    check(`domain/auth ${fn} is callable`, () => {
      assert.equal(typeof auth[fn], "function");
    });
  }
}

const squirrel = await importSubpath(
  "@muse-code-desktop/domain/squirrel",
).catch((e) => {
  check("domain/squirrel resolves", () => {
    throw e;
  });
  return null;
});
if (squirrel) {
  for (const fn of ["classifySquirrelArgv", "shortcutOperation"]) {
    check(`domain/squirrel ${fn} is callable`, () => {
      assert.equal(typeof squirrel[fn], "function");
    });
  }
}

const installer = await importSubpath(
  "@muse-code-desktop/domain/installer",
).catch((e) => {
  check("domain/installer resolves", () => {
    throw e;
  });
  return null;
});
if (installer) {
  for (const fn of [
    "squirrelUpdateExeArgs",
    "flatStartMenuShortcutPath",
    "stableShimTarget",
    "buildStartMenuAliasScript",
    "evaluateShortcutPair",
    "findProductUninstallEntry",
    "validateProductMetadata",
  ]) {
    check(`domain/installer ${fn} is callable`, () => {
      assert.equal(typeof installer[fn], "function");
    });
  }
  check("domain/installer shortcut argv coherence", () => {
    const create = installer.squirrelUpdateExeArgs("muse-code.exe", "install");
    const updated = installer.squirrelUpdateExeArgs("muse-code.exe", "updated");
    assert.deepEqual(create, ["--createShortcut", "muse-code.exe"]);
    assert.deepEqual(updated, create);
    assert.deepEqual(
      installer.squirrelUpdateExeArgs("muse-code.exe", "uninstall"),
      ["--removeShortcut", "muse-code.exe"],
    );
    assert.equal(
      installer.squirrelUpdateExeArgs("muse-code.exe", "obsolete"),
      null,
    );
  });
}

const onboarding = await importSubpath(
  "@muse-code-desktop/domain/onboarding",
).catch((e) => {
  check("domain/onboarding resolves", () => {
    throw e;
  });
  return null;
});
if (onboarding) {
  for (const fn of [
    "onboardingReduce",
    "startOnboarding",
    "startOnboardingAt",
    "isTerminal",
  ]) {
    check(`domain/onboarding ${fn} is callable`, () => {
      assert.equal(typeof onboarding[fn], "function");
    });
  }
  check("domain/onboarding full flow welcome->chat", () => {
    let s = onboarding.startOnboarding();
    s = onboarding.onboardingReduce(s, "CONTINUE");
    s = onboarding.onboardingReduce(s, "RESOLVE_OK");
    s = onboarding.onboardingReduce(s, "CONTINUE");
    s = onboarding.onboardingReduce({ ...s, busy: true }, "RESOLVE_OK");
    s = onboarding.onboardingReduce(s, "PROJECT_CHOSEN");
    assert.equal(s.phase, "chat");
    assert.ok(onboarding.isTerminal(s));
  });
}

// ── 4. shared-contracts runtime surface ───────────────────────────────────
const contracts = await importSubpath(
  "@muse-code-desktop/shared-contracts",
).catch((e) => {
  check("shared-contracts resolves", () => {
    throw e;
  });
  return null;
});
if (contracts) {
  check("IPC method channels include auth + runtime surfaces", () => {
    for (const m of [
      "auth:beginLogin",
      "auth:cancel",
      "auth:status",
      "auth:signOut",
      "runtime:status",
      "runtime:repair",
      "shell:openExternal",
      "attach:pickFiles",
      "attach:stageFile",
      "attach:stageBytes",
      "attach:previewText",
      "attach:previewImage",
      "attach:recordSent",
      "attach:budget",
      "attach:candidates",
      "attach:purge",
      "attach:sweep",
      "project:probe",
    ]) {
      assert.ok(contracts.IPC_METHODS.includes(m), `missing ${m}`);
      assert.ok(contracts.isAllowedIpcMethod(m), `not allowlisted ${m}`);
    }
  });
  check("IPC allowlist stays narrow (no generic channel)", () => {
    assert.ok(!contracts.isAllowedIpcMethod("execute:command"));
    assert.ok(!contracts.isAllowedIpcMethod("shell:exec"));
  });
}

// ── 5. emitted declarations: type-only contract surface ───────────────────
check("shared-contracts d.ts exposes auth/host/turn types", () => {
  const dts = distDts("shared-contracts", "index.d.ts");
  for (const t of [
    "AuthChallenge",
    "AuthEvent",
    "AuthFailureDetail",
    "AuthLoginTarget",
    "AuthStatusReport",
    "HostStatusReport",
    "TurnEvent",
    "LoginResult",
    "RuntimeStatusReport",
    "PreloadApi",
    "BridgeEventChannel",
    "IpcMethod",
  ]) {
    assert.ok(dts.includes(t), `missing declaration ${t}`);
  }
  assert.ok(
    dts.includes("auth:event"),
    "BridgeEventChannel missing auth:event",
  );
  assert.ok(dts.includes("auth:cancel"), "IPC_METHODS missing auth:cancel");
  assert.ok(dts.includes("auth:status"), "IPC_METHODS missing auth:status");
  for (const s of ["NewSessionResult", "isNewSessionResult", "sessionErrorInfo",
    "AppPreferences", "PreferencesPatch", "ProjectEntry", "ConversationEntry",
    "ChatMessage", "RegistrySnapshot", "ProjectUpdate", "ConversationUpdate",
    "SessionUsageReport", "TokenTotals", "ContextReading", "ModelCatalogReport",
    "ModelView", "PermissionReport", "ProductPermission", "SkillListReport",
    "SkillView", "SkillDetail", "ApprovalPrompt", "ApprovalChoiceView"]) {
    assert.ok(dts.includes(s), `missing declaration ${s}`);
  }
  for (const m of ["project:add", "project:update", "project:remove", "session:resume",
    "session:list", "session:usage", "conv:add", "conv:update", "model:list",
    "model:select", "perms:get", "perms:set", "skills:list", "skills:inspect",
    "skills:set", "skills:import", "settings:get", "settings:set",
    "approval:requested", "approval:resolved"]) {
    assert.ok(dts.includes(m), `missing channel/variant ${m}`);
  }
  assert.ok(dts.includes("newSession"), "PreloadApi missing newSession");
  assert.ok(dts.includes("repairRuntime"), "PreloadApi missing repairRuntime");
  assert.ok(dts.includes("cancelLogin"), "PreloadApi missing cancelLogin");
  assert.ok(dts.includes("signOut"), "PreloadApi missing signOut");
  assert.ok(dts.includes("openExternal"), "PreloadApi missing openExternal");
  assert.ok(dts.includes("challenge"), "LoginResult missing challenge");
  assert.ok(dts.includes("deleteConversation"), "PreloadApi missing deleteConversation");
  assert.ok(dts.includes("probeProject"), "PreloadApi missing probeProject");
  assert.ok(dts.includes("isPathFailureCode"), "missing isPathFailureCode");
  assert.ok(dts.includes("windowsPath?: string"), "ProjectUpdate missing windowsPath");
  assert.ok(dts.includes("bulkArchiveConversations"), "PreloadApi missing bulkArchiveConversations");
  assert.ok(dts.includes("pickFilesForAttachment"), "PreloadApi missing pickFilesForAttachment");
  assert.ok(dts.includes("stageFileAttachment"), "PreloadApi missing stageFileAttachment");
  assert.ok(dts.includes("stageBytesAttachment"), "PreloadApi missing stageBytesAttachment");
  assert.ok(dts.includes("previewAttachmentText"), "PreloadApi missing previewAttachmentText");
  assert.ok(dts.includes("previewAttachmentImage"), "PreloadApi missing previewAttachmentImage");
  assert.ok(dts.includes("recordAttachmentSent"), "PreloadApi missing recordAttachmentSent");
  assert.ok(dts.includes("attachmentBudget"), "PreloadApi missing attachmentBudget");
  assert.ok(dts.includes("attachmentCandidates"), "PreloadApi missing attachmentCandidates");
  assert.ok(dts.includes("purgeAttachments"), "PreloadApi missing purgeAttachments");
  assert.ok(dts.includes("sweepAttachmentOrphans"), "PreloadApi missing sweepAttachmentOrphans");
  assert.ok(dts.includes("AttachmentRetention"), "missing declaration AttachmentRetention");
  assert.ok(dts.includes("AttachmentRetentionDays"), "missing declaration AttachmentRetentionDays");
  assert.ok(dts.includes("attachmentRetentionDays"), "AppPreferences missing attachmentRetentionDays");
  assert.ok(dts.includes("conv:remove"), "IPC_METHODS missing conv:remove");
  assert.ok(dts.includes("conv:bulkArchive"), "IPC_METHODS missing conv:bulkArchive");
});

const identityContracts = await importSubpath("@muse-code-desktop/shared-contracts").catch((e) => {
  check("project identity catalogs resolve", () => {
    throw e;
  });
  return null;
});
const identityProjects = await importSubpath("@muse-code-desktop/domain/projects").catch(() => null);
if (identityContracts && identityProjects) {
  check("project identity catalogs match domain validation", () => {
    assert.deepEqual([...identityContracts.PROJECT_ICONS], [...identityProjects.PROJECT_ICONS]);
    assert.deepEqual([...identityContracts.PROJECT_COLORS], [...identityProjects.PROJECT_COLORS]);
  });
}

check("runtime-manager d.ts exposes native-host helpers", () => {
  const dts = distDts("runtime-manager", "index.d.ts");
  for (const s of [
    "nativeServeArgs",
    "nativeVersionProbeArgs",
    "parseNativeMuseCandidates",
    "isMuseVersionOutput",
    "nativeMuseSkillsArgs",
    "parseSkillsList",
    "parseSkillsInspect",
    "validateManifest",
    "classifyHostExit",
  ]) {
    assert.ok(dts.includes(s), `missing declaration ${s}`);
  }
  for (const s of [
    "managedMuseTarget",
    "managedServeDefaultUserArgs",
    "MANAGED_DISTRO_NAME",
    "wslpathArgs",
    "resolveWslProjectPath",
    "declare function museSkillsArgs(",
    "decodeWslListOutput",
  ]) {
    assert.ok(!dts.includes(s), `WSL remnant still declared: ${s}`);
  }
});

check("domain d.ts exposes auth/squirrel/onboarding/lifecycle/installer", () => {
  for (const [mod, sym] of [
    ["auth", "parseLoginOutput"],
    ["auth", "diagnoseLoginFailure"],
    ["auth", "summarizeLoginOutput"],
    ["auth", "sanitizeLoginOutputText"],
    ["squirrel", "classifySquirrelArgv"],
    ["onboarding", "onboardingReduce"],
    ["lifecycle", "decideBootAction"],
    ["installer", "squirrelUpdateExeArgs"],
    ["installer", "findProductUninstallEntry"],
    ["installer", "validateProductMetadata"],
    ["preferences", "validatePreferences"],
    ["preferences", "routeStartup"],
    ["preferences", "patchPreferences"],
    ["preferences", "cleanAttachmentRetention"],
    ["preferences", "ATTACHMENT_RETENTION_DEFAULT"],
    ["preferences", "cleanNotificationPreference"],
    ["preferences", "cleanWindowCloseBehavior"],
    ["activity", "buildActivityIndex"],
    ["activity", "countAnnounceable"],
    ["activity", "pickResumeStrip"],
    ["projects", "validateRegistry"],
    ["projects", "searchConversations"],
    ["projects", "addProject"],
    ["projects", "updateConversation"],
  ]) {
    const dts = distDts("domain", `${mod}.d.ts`);
    assert.ok(dts.includes(sym), `domain/${mod}.d.ts missing ${sym}`);
  }
});

check("path-mapper d.ts exposes mount-root mapping", () => {
  const dts = distDts("path-mapper", "mapper.d.ts");
  for (const s of ["windowsToWsl", "windowsToWslUnderRoot", "classifyWindowsPath"]) {
    assert.ok(dts.includes(s), `path-mapper/mapper.d.ts missing ${s}`);
  }
});

if (failures > 0) {
  console.error(`check-public-contracts: ${failures} failure(s)`);
  process.exit(1);
}
console.log("check-public-contracts: all contract surfaces resolve");
