# Optional ACP runtimes

These vendor executables are excluded from MuxCode Setup, portable ZIP,
ASAR and nupkg. Explicit setup downloads the pinned artifact directly to
MuxCode private storage, verifies its SHA-256 and inventory, and probes it
with an isolated home. Setup does not import external credentials.

| Runtime | Vendor binary SHA-256 | Delivery | Bundling status |
| --- | --- | --- | --- |
| Kimi Code 2.0.2 | e3042a13f5b0152dbc28c5af9b8f24d0a95d7e4fbd272cb24cf959c93f20a4db | Managed private download | BLOCKED_TERMS_OR_DISTRIBUTION |
| Grok Build 1.0.40 | 034c883fa3962ab6ca409c2d3c7501c642166535dd39fa936ecffe1ac2cad92e | Managed private download | BLOCKED_TERMS_OR_DISTRIBUTION |

Download sources:
- https://code.kimi.com/kimi-code/binaries/2.0.2/kimi-code-win32-x64.exe
- https://x.ai/cli/grok-1.0.40-windows-x86_64.exe

Source-code license references (not binary redistribution clearance):
- https://github.com/MoonshotAI/kimi-cli/blob/main/LICENSE
- https://github.com/xai-org/grok-build/blob/main/LICENSE
- https://github.com/xai-org/grok-build/blob/main/THIRD-PARTY-NOTICES

Service terms and product documentation:
- https://www.kimi.com/code/docs/en/kimi-code-cli/
- https://x.ai/legal/terms-of-service

The source license does not attest which dependencies/notices are embedded
in these exact prebuilt executables. No vendor executable or its dependencies
is redistributed here, so this candidate supplies references and an exclusion
record, not a claim of complete vendor binary license compliance. Binary
bundling requires a separate terms and dependency-notice determination.

Kimi requires working Git Bash on Windows. MuxCode verifies bash.exe and sets
KIMI_SHELL_PATH and KIMI_CODE_NO_AUTO_UPDATE=1 for its own children only.
Grok children receive GROK_DISABLE_AUTOUPDATER=1. User installations and global
PATH/preferences are unchanged.
