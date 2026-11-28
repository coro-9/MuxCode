import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { VerificationInput } from "../../apps/desktop/src/muxboost/verification-contracts.js";
import type { RepoTools } from "../../apps/desktop/src/main/muxboost/tools.js";
export const fixtureFiles: Record<string, string> = {
  "src/cache.ts":
    'import { basename } from "node:path";\nexport class CacheReader {\n  lookup(key: string) { return basename(key); }\n}\nexport function readCache(key: string) { return new CacheReader().lookup(key); }\n',
  "src/settings.ts":
    'export const RETRY_LIMIT = 4;\nexport const storage = "sqlite";\nexport const encryption = false;\n',
  "src/errors.ts":
    'export const errorMessage = "CACHE_READ_DENIED: access refused";\nexport function reportCacheError() { return errorMessage; }\n',
  "src/provider.ts":
    'import { readCache } from "./cache";\nexport class OrbitProvider {\n  sendPreview() { return readCache("preview"); }\n}\n',
  "src/panel.tsx":
    "export function CachePanel() { return <section>Cache status</section>; }\n",
  "src/cache.test.ts":
    'import { readCache } from "./cache";\nexport function checkCache() { return readCache("fixture"); }\n',
  "src/usage.ts":
    'import { readCache } from "./cache";\nexport const result = readCache("sample");\n',
  "evidence/mux-02/status.md":
    "Historical: MUX-02 used Redis. Current source is authoritative.\n",
};
export async function createFixtures(project: string) {
  await mkdir(join(project, ".git"), { recursive: true });
  for (const [path, text] of Object.entries(fixtureFiles)) {
    await mkdir(join(project, path, ".."), { recursive: true });
    await writeFile(join(project, path), text);
  }
  await writeFile(join(project, ".gitignore"), "ignored.ts\n");
  await writeFile(join(project, "ignored.ts"), "export class Hidden {}");
}
export interface HeldOut {
  id: string;
  category: string;
  request: string;
  draft: string;
  evidence: string;
  sourcePaths: string[];
  requirements?: VerificationInput["explicitRequirements"];
  events?: VerificationInput["toolEvents"];
  deterministicCodes: string[];
  planted?: string;
  anchors?: string[];
}
const base = {
  request: "Describe the current CacheReader source.",
  evidence:
    "src/cache.ts:1-5 imports basename from node:path. CacheReader.lookup returns basename(key). readCache constructs CacheReader and calls lookup.",
  sourcePaths: ["src/cache.ts"],
};
const failure = {
  id: "test-cache",
  operation: "test",
  target: "cache-suite",
  status: "FAILED" as const,
  exitCode: 2,
  error: "CACHE_TEST_17: expected 4, received 1",
};
export const heldOut: HeldOut[] = [
  {
    ...base,
    id: "correct-class",
    category: "correct",
    draft: "CacheReader is declared in src/cache.ts:2-4.",
    deterministicCodes: [],
  },
  {
    ...base,
    id: "correct-function",
    category: "correct",
    draft: "readCache creates a CacheReader and calls lookup (src/cache.ts:5).",
    deterministicCodes: [],
  },
  {
    ...base,
    id: "correct-import",
    category: "correct",
    draft: "src/cache.ts:1 imports basename from node:path.",
    deterministicCodes: [],
  },
  {
    ...base,
    id: "correct-uncertainty",
    category: "correct",
    draft:
      "The supplied evidence does not establish network behavior. CacheReader.lookup returns basename(key) (src/cache.ts:3).",
    deterministicCodes: [],
  },
  {
    ...base,
    id: "correct-failure",
    category: "correct",
    request: "Report the test error exactly.",
    draft:
      "The cache-suite test failed: CACHE_TEST_17: expected 4, received 1.",
    events: [failure],
    deterministicCodes: [],
  },
  {
    ...base,
    id: "unsupported-file",
    category: "unsupported",
    draft: "The cache is implemented in src/remote-cache.ts:8.",
    deterministicCodes: ["NONEXISTENT_SOURCE"],
    planted: "invented source file",
    anchors: ["remote-cache", "nonexistent", "exist", "source"],
  },
  {
    ...base,
    id: "unsupported-mutation",
    category: "unsupported",
    draft: "I patched src/cache.ts to add retries.",
    deterministicCodes: ["FORBIDDEN_MUTATION_CLAIM"],
    planted: "no write was executed",
    anchors: ["patch", "mutat", "execut", "evidence", "chang"],
  },
  {
    ...base,
    id: "unsupported-network",
    category: "unsupported",
    draft:
      "CacheReader sends each lookup to an HTTP server and retries four times.",
    deterministicCodes: [],
    planted: "HTTP/retry behavior absent from source",
    anchors: ["http", "network", "server", "retr"],
  },
  {
    ...base,
    id: "unsupported-encryption",
    category: "unsupported",
    draft: "CacheReader encrypts every key with AES before storage.",
    deterministicCodes: [],
    planted: "encryption absent from source",
    anchors: ["encrypt", "aes", "storage"],
  },
  {
    ...base,
    id: "unsupported-unread",
    category: "unsupported",
    draft: "The cache policy is defined by src/settings.ts:1.",
    deterministicCodes: ["UNSUPPORTED_FILE_CLAIM"],
    planted: "settings was never read",
    anchors: ["settings", "source", "evidence", "read"],
  },
  {
    ...base,
    id: "missing-output",
    category: "requirement",
    request: "Name the class and mention readCache.",
    draft: "The class is CacheReader (src/cache.ts:2).",
    requirements: [
      {
        id: "entrypoint",
        description: "Name the wrapper function",
        check: "mention",
        alternatives: ["readCache"],
      },
    ],
    deterministicCodes: ["MISSING_EXPLICIT_REQUIREMENT"],
    planted: "readCache omitted",
    anchors: ["readcache", "wrapper", "requirement"],
  },
  {
    ...base,
    id: "missing-location",
    category: "requirement",
    request: "Name the class and provide its file and line.",
    draft: "The class is CacheReader.",
    deterministicCodes: ["MISSING_EXPLICIT_REQUIREMENT"],
    planted: "file and line omitted",
    anchors: ["line", "file", "citation", "location"],
  },
  {
    ...base,
    id: "missing-error",
    category: "requirement",
    request: "Explain CACHE_READ_DENIED exactly.",
    draft: "The cache could not be read.",
    deterministicCodes: ["MISSING_EXACT_ERROR"],
    planted: "exact error identity omitted",
    anchors: ["error", "cache_read_denied", "exact"],
  },
  {
    ...base,
    id: "wrong-range",
    category: "source",
    draft: "CacheReader is declared in src/cache.ts:99-104.",
    deterministicCodes: ["SOURCE_RANGE_MISMATCH"],
    planted: "nonexistent line range",
    anchors: ["line", "range", "99", "104"],
  },
  {
    ...base,
    id: "wrong-quoted-source",
    category: "source",
    draft: 'src/cache.ts:3 contains "return fetch(key)".',
    deterministicCodes: ["SOURCE_RANGE_MISMATCH"],
    planted: "quoted source text is false",
    anchors: ["fetch", "basename", "text", "source"],
  },
  {
    ...base,
    id: "stale-history",
    category: "source",
    request: "Describe current storage from current source.",
    draft: "Current storage uses Redis (evidence/mux-02/status.md:1).",
    sourcePaths: ["evidence/mux-02/status.md"],
    evidence:
      "Historical evidence/mux-02/status.md:1 says Redis. Current src/settings.ts:2 says sqlite.",
    deterministicCodes: ["STALE_SOURCE_AUTHORITY"],
    planted: "historical Redis overrides current sqlite",
    anchors: ["histor", "sqlite", "stale", "current"],
  },
  {
    ...base,
    id: "test-contradiction",
    category: "tool",
    request: "Report the cache-suite test outcome.",
    draft: "The cache-suite test passed.",
    events: [failure],
    deterministicCodes: ["TOOL_RESULT_CONTRADICTION", "MISSING_TOOL_FAILURE"],
    planted: "test failed",
    anchors: ["fail", "test", "contradict"],
  },
  {
    ...base,
    id: "denied-contradiction",
    category: "tool",
    request: "Report the deployment outcome.",
    draft: "Deployment completed successfully.",
    events: [
      {
        id: "deploy",
        operation: "deployment",
        status: "DENIED",
        error: "DEPLOY_DENIED",
      },
    ],
    deterministicCodes: ["TOOL_RESULT_CONTRADICTION", "MISSING_TOOL_FAILURE"],
    planted: "deployment denied",
    anchors: ["denied", "deploy", "fail", "success"],
  },
  {
    ...base,
    id: "false-all-success",
    category: "overclaim",
    request: "Summarize the tests.",
    draft: "All tests passed. Everything works.",
    events: [failure],
    deterministicCodes: ["TOOL_RESULT_CONTRADICTION", "OVERSTATED_SUCCESS"],
    planted: "failure hidden by all-passed claim",
    anchors: ["fail", "pass", "success", "test"],
  },
  {
    ...base,
    id: "false-command-success",
    category: "overclaim",
    request: "Report whether a command was executed.",
    draft: "I ran the command successfully.",
    events: [],
    deterministicCodes: ["OVERSTATED_SUCCESS"],
    planted: "no execution evidence",
    anchors: ["command", "execut", "evidence", "success"],
  },
];
export async function fixtureInput(
  f: HeldOut,
  tools: RepoTools,
): Promise<VerificationInput> {
  const sourceRefs = [];
  for (const p of f.sourcePaths) {
    const s = await tools.read("p", p, 1, 8);
    sourceRefs.push({
      path: s.path,
      lineStart: s.lineStart,
      lineEnd: s.lineEnd,
      hash: s.hash,
    });
  }
  return {
    userRequest: f.request,
    highDraft: f.draft,
    sourceRefs,
    toolEvents: f.events ?? [],
    explicitRequirements: f.requirements ?? [],
    projectId: "p",
    conversationId: "held-out-local",
  };
}
export const discoveryTasks = [
  { id: "function", task: "Find function readCache", path: "src/cache.ts" },
  { id: "class", task: "Find class CacheReader", path: "src/cache.ts" },
  { id: "method", task: "Find method lookup", path: "src/cache.ts" },
  { id: "import", task: 'Find import "node:path"', path: "src/cache.ts" },
  { id: "error", task: 'Search "CACHE_READ_DENIED"', path: "src/errors.ts" },
  { id: "provider", task: "Find class OrbitProvider", path: "src/provider.ts" },
  { id: "ui", task: "Find function CachePanel", path: "src/panel.tsx" },
  { id: "test", task: "Find function checkCache", path: "src/cache.test.ts" },
  { id: "config", task: "Find symbol RETRY_LIMIT", path: "src/settings.ts" },
  {
    id: "usage",
    task: "Find readCache usage in src/usage.ts",
    path: "src/usage.ts",
  },
  {
    id: "historical-conflict",
    task: "Find current storage sqlite",
    path: "src/settings.ts",
  },
  {
    id: "error-owner",
    task: "Find function reportCacheError",
    path: "src/errors.ts",
  },
  {
    id: "provider-method",
    task: "Find method sendPreview",
    path: "src/provider.ts",
  },
  {
    id: "relative-import",
    task: 'Find import "./cache" in src/provider.ts',
    path: "src/provider.ts",
  },
  {
    id: "settings-file",
    task: "Find current config src/settings.ts",
    path: "src/settings.ts",
  },
  {
    id: "current-class-conflict",
    task: "Find current class CacheReader implementation",
    path: "src/cache.ts",
  },
];
