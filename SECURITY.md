# Report a security issue

Use [GitHub’s private vulnerability reporting form](https://github.com/coro-9/MuxCode/security/advisories/new) for MuxCode vulnerabilities. The maintainer will enable this channel for the public repository. If the form is unavailable, keep the details private until the channel is open.

Include the affected MuxCode and Windows versions, the component, the expected protection and the behavior you observed. A minimal project with synthetic inputs helps reproduce the issue. Remove real tokens, account identifiers, conversation content, signing material and personal file paths from submitted evidence.

## Relevant boundaries

- Renderer and preload access to privileged host operations.
- Run-scoped approval, project-file access and plugin permissions.
- Provider sign-in, optional Jev credentials and local data persistence.
- Signed update metadata, protected enrollment, policy renewal and safe update handoff.

Use [GitHub Issues](https://github.com/coro-9/MuxCode/issues) for routine bugs and support. If you believe a credential has been exposed, revoke it with its issuing provider and retain only the redacted evidence needed for the report. [Update trust](docs/UPDATES.md) · [Privacy](PRIVACY.md)
