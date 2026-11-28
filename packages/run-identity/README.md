# MAIN run identity reservations

This module retains profile-wide uniqueness for exact JavaScript ID strings.
Admission still needs the existing native owner, frame, selection epoch,
recipient and runtime checks. A receipt proves only that MAIN consumed an ID;
it never proves user approval, provider completion or cancellation.

`RunIdentityStore(root).reserve(id)` is synchronous. Successful return follows
immutable index-node writes, `fsyncSync(indexFd)`, a checksummed root-header
write, and another `fsyncSync(indexFd)`. The exclusive lock is also written and
fsynced. Close/lock-removal errors prevent a successful return. A crash after
commit and before dispatch consumes the ID, intentionally. No replay eviction,
TTL, historical count ceiling, volatile fallback or network service exists.

## Index and memory

The index is an append-only, copy-on-write treap in one `index.rid` file. The
key is SHA-256 of a versioned domain prefix and the exact UTF-16 bytes of the
ID. IDs are bounded to 1..1024 UTF-16 code units; punctuation, case, composed
and decomposed Unicode, and lone surrogates remain distinct. Authority retains
its narrower existing renderer UUID validation. No raw IDs, owners, prompts,
credentials or messages are written. A SHA-256 collision can deny an unrelated
new ID; it cannot admit a replay. This cryptographic assumption is the same
class of assumption as other SHA-256 provenance checks in the application.

The 128-byte header identifies the format, random store identity, root, live
count and physical record count. Each immutable 96-byte node contains a key,
backward child pointers, subtree size and SHA-256 integrity checksum bound to
the store identity. A second key hash determines treap priority. Search and
copy-on-write insertion have expected O(log N) I/O; paths are limited to 256
nodes and excessive depth fails closed. Startup streams every historical node
and verifies the reachable tree, ordering, heap priorities and subtree counts.
That startup takes O(total historical index bytes), with O(256) working memory.
Normal operations verify the header, actual file size and accessed records.
There is no key cache or lifetime history in memory. Instances retain one
verified store-identity/end marker; an externally changed end triggers full
validation before use.

Disk use is unbounded: approximately O(N log N) immutable records for N IDs.
Copy-on-write deliberately trades disk write amplification for a simple
auditable index without in-place node mutation. File count stays constant:
index, sibling 16-byte initialization anchor, and the transient lock. Existing
history is never compacted or deleted automatically. A future compactor must
preserve every reserved key and require independent crash/corruption review.
The evidence benchmark reports actual bounded measurements; it does not claim
100,000 durable writes were run or extrapolated performance was measured.

## Lock, crash, storage failure and recovery

`reserve.lock` is acquired with the filesystem's exclusive `wx` create. Two
processes cannot both own it. A contender gets `RUN_ID_STORE_BUSY` immediately;
there is no spin, timeout-based takeover or PID-reuse guess. Concurrent first
initialization can also deny a contender while the winning initialization
finishes. The healthy owner removes its lock after closing the index. A
storage error or abrupt process exit can leave a lock, which fails closed
across restart. The lock is not silently stolen.

Truncation, partial/orphan appends, torn headers, invalid checksums, invalid
tree structure, missing index or an interrupted initialization fail closed.
A sibling initialization anchor prevents a missing ledger directory from
being silently recreated. An already-existing directory without an anchor
also fails closed. No operation truncates, resets, restores a backup, or
recreates missing history. A transient I/O error can be retried in a new store
instance after the underlying fault is corrected; an outstanding lock needs
explicit offline inspection first. The errors identify replay, invalid input,
contention, corrupt storage and unavailable storage separately.

For an abandoned lock with a completely committed, intact index, the safe
offline recovery procedure is: ensure all users of that profile store have
stopped under separate authorization; retain the original index, anchor and
lock as evidence; copy the matching **current** index and anchor to an unused
isolated location without the lock; open that copy with `inspect()` (which
validates all records and the live tree); verify previously committed IDs
remain denied before using that complete pair. The focused tests exercise
this copy recovery and preserve the original lock. Replacing production
profile files is outside this mandate and is never automatic. A torn/corrupt
index is rejected by this procedure. If intact history cannot be established,
continued denial is required: restoring an older backup or deleting the
ledger would forget acknowledged IDs. Such corruption needs an independently
reviewed recovery/migration, not a reset button or an automatic truncation.

The application must preserve index and anchor together in backups. Restoring
an older complete pair, deleting both, malicious recomputation of integrity
checksums, hostile filesystem modification, unsupported/network filesystems
and hardware that lies about flush completion are outside this module's
threat contract. No local ledger can detect rollback of every copy of its
authority without an independent monotonic external anchor.

## Durability boundary on this Windows host

The implementation uses the supported Node synchronous filesystem APIs and
actually executes file `fsyncSync`; it does not claim that `writeFile` alone
is durable. Normal MAIN process restart is covered by separate-process tests.
An OS power-loss test was not performed. Node on Windows does not provide a
portable supported directory-fsync contract here, so initial file creation
and lock unlink metadata are not certified against sudden power loss. This
is an explicit filesystem/platform limitation, not a claim of absolute
transactional power-loss durability. Uncertain writes fail closed whenever
their surviving lock/header/size can establish the interruption. Native app
execution and owner-profile access are not part of the offline proof.

## Receipt transfer and lifecycle

The authority reserves once, stores the opaque object on the exact admitted
run, then invokes its listener through `withRunIdentityReceipt(receipt, work,
{sessionId, owner})`. The coordinator calls `claimRunIdentity(id, store?,
expectedSessionId)` before adapter side effects. A matching active receipt
can transfer once to that exact session; it cannot be copied or forged.
Independent nested IDs reserve their own keys. Revoked or exited async scopes
cannot consume any ID, including an independent fallback ID. The authority
can call `revokeRunIdentityReceipt` when its run becomes unusable. A receipt
can enter a listener scope only once. Scope completion invalidates detached
callbacks, including callbacks which retain AsyncLocalStorage after return.

The production default is resolved lazily from MAIN Electron
`app.getPath('userData')/run-identity-v1`. Module import and construction do no
profile I/O. `configureRunIdentityRoot` and constructor injection are MAIN
dependencies for isolated offline fixtures, never renderer arguments. The
module supports Electron's existing Node APIs and does not use host Node 24's
`node:sqlite`, which cannot be assumed available in Electron 33.

First adoption covers IDs reserved by this implementation onward. Lost
volatile IDs from exited predecessor processes cannot be reconstructed by
this module. Authority migration can additionally reject IDs recoverable from
existing admitted message-row provenance; that does not recreate unknown
historical failures. Already open processes retain their current authority;
no live application was replaced, launched or migrated during this task.
