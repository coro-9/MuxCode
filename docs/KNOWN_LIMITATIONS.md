# Known limitations in the Windows beta

| Area | What to expect in 1.0.2 |
| --- | --- |
| PDF preview | The built-in reader accepts up to 5 MiB and 20 pages, and bounds extracted text, image resolution and processing time. Some complex or scanned documents may have incomplete text. Open a larger document in a dedicated viewer, or make a smaller copy of the pages you need. The original file stays in place. |
| Platform and installer | The distributed installer targets Windows x64. It has no Authenticode signature. Windows reputation warnings or organization policy may apply. |
| Local state | Projects, unsynced conversations and preferences belong to the Windows user. A provider sign-in does not provide a cloud backup. |
| Providers and models | Catalogs, usage windows and tools depend on your runtime and account. A connection can report partial or unavailable usage. The app does not infer a global quota. |
| MuxBoost | The measured token figures describe two tasks, two repetitions per setting, and one restricted harness. Jev uses a separate service. No general speed, cost or subscription-quota improvement has been established. |
| Updates | Setup needs Windows administrator approval and current signed release files to finish enrollment. Scheduled policy renewal needs access to the next signed revision during its validity window. Discovery runs once on normal startup. A failed verification leaves the update unapplied. |
| Cancellation | Stop can end local observation or request cancellation according to the provider. Work already completed on disk or accepted by another service may remain. |

[PDF processing limits in source](../apps/desktop/src/shared/pdf-contracts.ts) · [Performance study](performance/README.md) · [Troubleshooting](TROUBLESHOOTING.md)
