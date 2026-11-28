# Update security

The Windows update path authenticates the offered release with Ed25519-signed metadata, an authorized key policy, bounded trusted time and the protected machine-local authority. The offer must match the configured repository, release identity, version and full package digest. An enrolled installation performs discovery at normal startup.

**Before download and staging.** The app checks the proposed metadata and policy against their validity windows and the installation’s trusted state. A digest protects integrity within this signed statement. A bare hash from an untrusted source cannot establish publisher identity.

**Before execution.** The app checks active work, approvals and persistence state. The authority binds authorization to the installed identity and the actual exiting parent process. Interrupted work and a rejected update must preserve a recoverable state. User-writable preferences cannot supply a new trust root.

**Windows qualification.** Tests exercised protected enrollment and signed renewal for the same installation. Setup requests Windows administrator approval for enrollment and the scheduled policy checks. The first Setup download has no Authenticode certificate. [Setup and publisher trust](UPDATES.md) · [Known limits](KNOWN_LIMITATIONS.md)

[Updater controller](../apps/desktop/src/main/update-auto.ts) · [Key policy](../apps/desktop/src/main/update-key-policy.ts) · [Security ledger](../apps/desktop/src/main/update-security-ledger.ts) · [Private reporting](../SECURITY.md)
