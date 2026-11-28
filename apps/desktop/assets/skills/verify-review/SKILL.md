# Verify & Review

Check completed work against evidence. The deterministic verifier is
authoritative for structured facts; Eco notes are advisory only.

## Review (read-first, in this order)

1. Read every explicitly named material file with `read_file_range`
   before judging anything.
2. Explicit user requirements — each one, quoted or cited.
3. Actual tool outcomes — hashes, changed files, exact errors.
4. Source claims — every path:line must exist in Host evidence, cited
   with its line range inside the supplied evidence.
5. Regressions — what else could this change affect?
6. Denied and failed actions — acknowledged, not hidden.
7. Test and build results, if available.
8. Stop when each requirement has a grounded verdict or an explicit
   unresolved statement. Never claim completeness with unread files.

## Acknowledgment (required)

The deterministic verifier rejects answers that silently drop tool
outcomes. For EVERY tool event used or seen, write one explicit
sentence in these exact forms:

- success with evidence: cite the outcome (hash, file, path:line);
- successful but empty: write "not found: <what> returned no matches";
- errored/denied/cancelled: write "failed: <tool> <exact error>" and
  name what is therefore unavailable — never treat it as an empty
  result, and never let a later success claim contradict it.
  Name the tool and the exact error, not the evidence path:
  restating an unread path turns it into an unsupported citation.
  ("failed: query_json FILTER_FLAG_DENIED, so the queried document
  is unavailable.")

## Output

Write the review in this compact structure:

1. Requirements checked — each explicit user requirement, quoted or cited.
2. Evidence — path:line ranges actually read this turn, with hashes or
   changed-file facts where relevant.
3. Findings — one verdict per requirement (match, mismatch with exact
   values, or unresolved), each grounded in a cited tool outcome.
4. Tool limitations / unavailable evidence — every failed, denied, or
   empty query named with its exact error.
5. Final status — one verdict sentence for the REVIEW answer itself.

Read the target source file(s) before judging any line's content; never
assert what a line says without a Host read of that file in this turn.
A PASS verdict means this review answer is well-grounded and complete —
it never means the code under review is correct.

## Rules

- Read every explicitly named material file/range before claiming a
  complete review. `read_file_range` returns at most 120 lines per call —
  request bounded ranges (never 1..1000). For a larger file, locate the
  relevant lines first (search/outline), then read that window.
- A material source that cannot be read must be acknowledged as
  unavailable; an attempted oversized read is not acquired evidence.
- Never repeat identical rejected read arguments — correct the range once.
- Never convert lack of evidence into PASS.
- A claim without a cited tool outcome is a guess; label it.
- Distinguish a failed query from an empty result in every finding.
- Explicitly acknowledge unavailable evidence instead of overclaiming
  around it.
- Finish with structured findings: requirement → evidence → verdict.
- Prefer short verdicts with pointers over long prose.
