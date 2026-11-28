# Code Trace

Trace how a feature or bug flows through the codebase and produce a
compact, evidence-backed map. Never infer call relationships without
source evidence.

## Workflow (source-first, in this order)

1. Find the definition with `find_symbol` or `outline_file`.
2. Read its exact range with `read_file_range`.
3. Read its imports to find the owner module.
4. Find callers and references with exact `search_repo` queries.
5. Walk one hop at a time: definition → callers → callers of callers.
6. Pull related tests and config only when they own behavior.
7. Use `git_log` / `git_file_at` only when history is requested or useful.
8. Acknowledge EVERY search outcome in the answer, using these exact
   forms so the deterministic verifier can check them:
   - hits: cite each hop as path:line inside Host evidence;
   - successful but empty: write "not found: no additional matches
     for <query>";
   - errored/denied tool: write "failed: <tool> <exact error>" and
     treat it as unavailable evidence, never as an empty result.
9. Produce a compact trace covering each requested dimension:
   - definition (path:line inside Host evidence);
   - imports / ownership path when applicable;
   - caller/reference path when applicable — or the explicit sentence
     "No additional callers found" (or equivalent) when the caller
     search completed empty;
   - exact source refs/ranges for every hop;
   - every empty secondary search acknowledged;
   - every failed search acknowledged separately from empty results
     (a tool failure is unavailable evidence, never "no matches");
   - unresolved or missing evidence stated explicitly, never implied.
   A caller is not required when the code genuinely has none — but then
   say so explicitly after a completed search.
10. Read only the ranges each hop requires. Stop when the required
    evidence is complete.

## Rules

- Source tools only for code targets: never substitute `query_json`,
  `query_yaml`, or `query_sqlite` for symbol/caller evidence. Those read
  data documents, not code; the Host refuses them for this skill.
- Prefer `ast-grep` structural matches and the symbol cache over text
  guessing for cross-file references.
- Distinguish observed calls (cited) from suspected ones (labeled as such).
- Distinguish "no additional matches found" (a successful empty search)
  from "tool failed" (unavailable evidence). Never convert either into
  proof of absence beyond what was searched.
- An unacknowledged empty or failed search is a defect in the trace:
  every secondary search ends in either a citation or an explicit
  "not found" / "failed" sentence.
- Stop once the required definition, imports, and callers are proven.
  No broad extra searches just to fill context.
- When requested definition/import/caller evidence is complete, stop
  searching and answer from collected evidence. Do not run extra probes
  merely for more context.
- Stop at module boundaries unless the question crosses them.
