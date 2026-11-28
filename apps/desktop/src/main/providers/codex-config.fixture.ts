// Captured from the selected signed Codex 0.153.4 Windows binary before the P0 fix.
// Empty private home, exact production CODEX_ARGS; no authentication or inference.
export const CODEX_01534_CAPTURE = {
  "binarySha256": "444a3f0008050605cae73cd9b7a2dcac61294062dfaab56dd20430fd6498518b",
  "source": "actual selected official Codex 0.153.4 Windows config/read; empty synthetic private CODEX_HOME; production CODEX_ARGS",
  "config": {
    "model_provider": "openai",
    "openai_base_url": null,
    "chatgpt_base_url": "https://chatgpt.com/backend-api/",
    "model_providers": {
      "openai": null
    },
    "features": {
      "plugins": false,
      "remote_plugin": false,
      "skill_search": false,
      "skill_mcp_dependency_install": false
    },
    "skills": {
      "include_instructions": false
    }
  }
} as const;
export const officialCodexConfig = CODEX_01534_CAPTURE.config;
