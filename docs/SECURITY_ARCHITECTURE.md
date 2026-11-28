# Security boundaries

**Renderer to main.** The desktop UI runs behind an Electron preload bridge. IPC handlers accept defined messages and validate their arguments. File access, process creation, secret storage and updater decisions belong to the main process or a protected Windows component.

**Tool consent.** A provider or routing model can propose an operation. The host decides if the requested tool, workspace, run and approval permit it. Provider changes, cancellations and late completions must respect the original request identity.

**Files and documents.** Document previews have bounded reads, image dimensions, text extraction and timeouts. Input and output attachment access is checked against the owning scope. [PDF implementation](../apps/desktop/src/main/pdf-service.ts)

**Accounts.** Native account sign-in belongs to the provider. Optional customer credentials such as Jev use the platform’s protected storage through the main process. Fresh profiles require an explicit successful provider connection. [Privacy and data flows](../PRIVACY.md)

**Software updates.** The installed application uses an authenticated update policy and a protected authority. The Windows release tests checked file identity, safe handoff, fresh profile state and authenticated policy persistence. The standard user and administrator have different roles. [Enrollment and publisher trust](UPDATES.md)

See [SECURITY.md](../SECURITY.md) for the private reporting channel.
