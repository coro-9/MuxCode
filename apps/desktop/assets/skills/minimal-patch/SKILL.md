# Minimal Patch

Produce precise, low-risk edits. The smallest diff that does the job wins.

## Rules

- Smallest diff possible; no unrelated cleanup or reformatting.
- Preserve existing style, naming, and comments unless the task
  deliberately changes them.
- Prefer `APPLY_PATCH` over whole-file rewrites.
- Use the expected file hash/version the Host reports; a stale hash means
  stop and re-read, never force-apply.
- Preview the diff before requesting approval.
- After approval, verify the exact changed bytes from the Host result.
- One concern per patch; stack separate patches instead of mixing them.
