# Privacy verification for a Windows release

Keep development profiles, provider credentials, conversation stores, bot and Studio histories, attachments and private signing material out of the repository and shipping payloads. A source review and an installed-profile test answer different questions.

- Verify the public source tree and every commit and object reachable from its publication refs. Keep local development history in private custody.
- Inspect the exact installer, package, embedded application, update companions, notices, media metadata and public documentation. Bind the applicable checks to exact file hashes.
- Install in a fresh test profile. Verify that Coding, Personal, Studio, MuxBot, provider, plugin, browser and attachment state start clean. Recheck after the protected enrollment sequence.
- When real credential exposure is confirmed, revoke or rotate it using the issuing provider. Keep any necessary identifiers in private incident records. A local deletion alone does not revoke remote access.

The independently qualified 1.0.2 candidate passed all 19 fresh-data checks before and after enrollment. Commit and release artifacts are reviewed again when their bytes change. [Release files](RELEASE_PROCESS.md) · [Product privacy](../PRIVACY.md)
