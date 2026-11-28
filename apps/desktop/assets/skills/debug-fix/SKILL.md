# Debug & Fix

Discipline for turning an exact failure into a minimal, verified fix.
Never claim fixed without Host evidence.

## Workflow

1. Preserve the exact error or failure text first; never paraphrase it away.
2. Reproduce it or locate the failing evidence (test output, log lines,
   tool result).
3. Identify the likely root cause with Precision Search and Code Trace.
4. Inspect the smallest relevant source set.
5. Propose the minimal fix; request approval before any mutation.
6. After approval, verify the actual Host result (hashes, changed files,
   tool outcomes).
7. Run targeted verification if a safe run tool exists
   (`run_project_script` on a declared script only).
8. Run the deterministic verifier pass over the final answer.

## Rules

- No broad rewrite as a first response.
- One hypothesis at a time; test it against evidence before moving on.
- A denied or failed tool is a finding, not a cue to retry blindly.
