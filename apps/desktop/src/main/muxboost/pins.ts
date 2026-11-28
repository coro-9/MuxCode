/** Reviewed upstream pins, 2026-09-11. Never resolve floating tags at runtime. */
export interface ArtifactPin {
  readonly name: string;
  readonly version: string;
  /** GitHub repo for the standard releases/download URL pattern; empty when url is set. */
  readonly repo: string;
  readonly filename: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly license: string;
  readonly directory: string;
  readonly executable: string;
  /** 'zip' (default) installs archive entries; 'exe' installs one verified executable. */
  readonly kind?: 'zip' | 'exe';
  /** Full download URL override for non-GitHub origins (must be allowlisted in downloads.ts). */
  readonly url?: string;
}
export const MODEL_PINS = {
  eco: {
    id: "eco",
    name: "Smart Eco System",
    repo: "openbmb/MiniCPM5-1B-GGUF",
    revision: "3d55fac80935ae6456986ad2384b5cbcc4d6c948",
    filename: "MiniCPM5-1B-Q4_K_M.gguf",
    quant: "Q4_K_M",
    bytes: 688065920,
    sha256: "81b64d05a23b17b34c475f42b3e72fbde62d4b92cc34541f7a8031d0752deafa",
    license: "Apache-2.0",
  },
  high: {
    id: "high",
    name: "High Performance System",
    repo: "openbmb/MiniCPM5-2B-GGUF",
    revision: "c451f4d674096e6e6f1cc5d0abb6794bda638304",
    filename: "MiniCPM5-2B-Q8_0.gguf",
    quant: "Q8_0",
    bytes: 2679710688,
    sha256: "c5415f8989bf88a8288f1b55a3cc371af53c07b0faa220a63bd7a990cfaba078",
    license: "Apache-2.0",
  },
} as const;
export const RUNTIME_VERSION = "b10809";
export const RUNTIME_COMMIT = "5266f24da75dc449bd56cbed7addb9c8e4a6a73e";
export const ARTIFACT_PINS: Record<'ast-grep' | 'cpu' | 'vulkan' | 'ripgrep' | 'fd' | 'jq' | 'yq' | 'sqlite', ArtifactPin> = {
  "ast-grep": {
    name: "ast-grep",
    version: "0.45.3",
    repo: "ast-grep/ast-grep",
    filename: "app-x86_64-pc-windows-msvc.zip",
    bytes: 14771046,
    sha256: "3751b7d6be7fd39a80df1180ffe7e053903dcf92d3190e5a8336ff1746af9059",
    license: "MIT",
    directory: "tools/ast-grep",
    executable: "ast-grep.exe",
  },
  cpu: {
    name: "llama.cpp CPU",
    version: RUNTIME_VERSION,
    repo: "ggml-org/llama.cpp",
    filename: "llama-b10809-bin-win-cpu-x64.zip",
    bytes: 18407457,
    sha256: "9df3158ed228a641a4b127942d7f459f24c9e13f04682659d05c00c80099b6b5",
    license: "MIT",
    directory: "runtimes/cpu-b10809",
    executable: "llama-server.exe",
  },
  vulkan: {
    name: "llama.cpp Vulkan",
    version: RUNTIME_VERSION,
    repo: "ggml-org/llama.cpp",
    filename: "llama-b10809-bin-win-vulkan-x64.zip",
    bytes: 35221385,
    sha256: "97e50b3ef0cdd2cb4d5afd446a9006b3496bee6c0d0ba7083d32f36075771870",
    license: "MIT",
    directory: "runtimes/vulkan-b10809",
    executable: "llama-server.exe",
  },
  ripgrep: {
    name: "ripgrep",
    version: "15.2.0",
    repo: "BurntSushi/ripgrep",
    filename: "ripgrep-15.2.0-x86_64-pc-windows-msvc.zip",
    bytes: 1789611,
    sha256: "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5",
    license: "MIT OR Unlicense",
    directory: "tools/ripgrep-15.2.0",
    executable: "ripgrep-15.2.0-x86_64-pc-windows-msvc/rg.exe",
  },
  // Beta.11 Host tools, reviewed 2026-09-12. Downloaded asset bytes and
  // SHA-256 verified at author time against the official release origins.
  fd: {
    name: "fd",
    version: "10.5.0",
    repo: "sharkdp/fd",
    filename: "fd-v10.5.0-x86_64-pc-windows-msvc.zip",
    bytes: 1535063,
    sha256: "a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7",
    license: "MIT OR Apache-2.0",
    directory: "tools/fd-10.5.0",
    executable: "fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe",
    url: "https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-x86_64-pc-windows-msvc.zip",
  },
  jq: {
    name: "jq",
    version: "jq-1.8.2",
    repo: "jqlang/jq",
    filename: "jq-windows-amd64.exe",
    bytes: 1035264,
    sha256: "a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627",
    license: "MIT",
    directory: "tools/jq-1.8.2",
    executable: "jq-windows-amd64.exe",
    kind: "exe",
  },
  yq: {
    name: "yq",
    version: "4.53.6",
    repo: "mikefarah/yq",
    filename: "yq_windows_amd64.zip",
    bytes: 5829127,
    sha256: "44806582e2f8c1c586d092fcdb9e78ed48c05e28edaee7371bd3140bafff5989",
    license: "MIT",
    directory: "tools/yq-4.53.6",
    executable: "yq_windows_amd64.exe",
    url: "https://github.com/mikefarah/yq/releases/download/v4.53.6/yq_windows_amd64.zip",
  },
  sqlite: {
    name: "sqlite3",
    version: "3.53.4",
    repo: "",
    filename: "sqlite-tools-win-x64-3530400.zip",
    bytes: 6557792,
    sha256: "f46ee2475de4cbe287e6e5f7d43c838796b14e7379cd216bdbb28d391429f9fc",
    license: "Public-Domain",
    directory: "tools/sqlite-3.53.4",
    executable: "sqlite3.exe",
    url: "https://www.sqlite.org/2026/sqlite-tools-win-x64-3530400.zip",
  },
};
export type ArtifactId = keyof typeof ARTIFACT_PINS;
