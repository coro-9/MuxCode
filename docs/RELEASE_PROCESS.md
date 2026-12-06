# Windows release contents and verification

The versioned GitHub release carries the integrated Windows installer, protected-update package, signed metadata and policy, corresponding source and notices, software inventory, Squirrel release manifest and checksums. The Git repository contains the public MuxCode application sources, documentation and numbered signed policies.

| File | Use |
| --- | --- |
| `MuxCode-Desktop-Windows-Setup-x64.exe` | Per-user Windows x64 installer with built-in protected update enrollment. Verify the published SHA-256 before running. |
| `muse_code_desktop_windows-<version>-full.nupkg`, `RELEASES` | Full update package and Squirrel manifest. The internal name preserves installed-product compatibility. |
| `muxcode-update.json`, `policy.json` | Signed release envelope and root-signed key policy consumed by protected updates. |
| `MuxCode-<version>-source-and-notices.zip` | Corresponding source archives, third-party notices and redistribution materials. |
| `MuxCode-<version>-Windows-x64-sbom.cdx.json` | CycloneDX inventory for the Windows candidate. |
| `muxcode-installer.json` | Starting with 1.0.4, a detached Ed25519 statement binds the final integrated Setup executable, its byte count, version and exact full package digest to the official release. |
| `SHA256SUMS.txt` | Checksums of the other release files, including the installer statement when present. |

The release feed uses the exact repository and stable numeric version. The publisher must keep the signed release statement and initial policy current, retain consecutive signed policy revisions under `main/update-policies/` and verify anonymous access to the required files. An expired statement requires a renewed signature even if Setup and the package bytes remain identical.

## Building the Windows package

The Windows package builder takes the protected launcher's bytes from the official 1.0.2 full NUPKG. Supply its local path through `MUXCODE_PREVIOUS_UPDATE_PACKAGE` or put the package under its SHA-256 filename in `.runtime-artifact-cache`. The builder authenticates the complete previous package and its launcher against the released fingerprints. The raw maker gate verifies the new application resources on its generated stub. The final package uses the exact launcher expected by the installed policy service and verifies every other application file against the new build. The builder regenerates `RELEASES` and the inner Setup payload for those final bytes.

## Renewing an approved release

The Windows publisher can renew metadata for an unchanged package using an owner-controlled signing service. The original release ceremony approves the package. A separate renewal grant pins the SHA-256 of its original signed envelope, the current root-signed policy revision and the SHA-256 of that policy's decoded body. The publisher keeps the grant in protected operator configuration. Each new root policy requires another grant. The installed limits are 24 hours per release statement and seven days per root policy.

The renewal job must read the active grant, the current GitHub Latest tag, the signed release asset and the current numbered policy from the publisher's approved release state. A newer policy, release withdrawal or changed tag ends the old grant. Keep the original signed envelope byte-for-byte for the lifetime of the grant. The signer must enforce the approved package identity on its side of the signing boundary. An unrestricted signing credential held by a general-purpose runner cannot enforce that scope.

Use `renewReleaseMetadata` on the protected signer. It verifies the original and current statements, matches every non-time field, checks the root policy and revocations, issues a statement at the current time and caps its expiry at the earliest of the 24-hour limit, policy expiry and signing-key expiry. It checks the signature returned by the owner’s signing capability and re-reads the grant, release and policy before returning the envelope. The owner retains the policy root separately. [Renewal implementation](../scripts/windows/release-renewal.ts)

For a split signing ceremony, bundle the public-input CLI with the project's esbuild. `prepare` emits exact unsigned metadata bytes on stdout. `verify` checks the returned envelope against the same inputs and the current clock. In both commands, supply the expected grant-file digest independently of the input directory.

```text
esbuild scripts/windows/release-renewal-cli.ts --bundle --platform=node --format=cjs --outfile=renew.cjs
node renew.cjs prepare grant.json GRANT_SHA256 original.json current.json policy.json vVERSION
node renew.cjs verify grant.json GRANT_SHA256 original.json current.json policy.json vVERSION renewed.json
```

A daily operating cycle needs a provisioned owner-controlled signer and publisher. Run the metadata check twice daily, serialize asset replacements, confirm the tag, grant and previous asset digest immediately before replacement, update the published checksums and verify the resulting asset anonymously. Alert on failed renewal or less than twelve hours remaining. Renew the numbered root policy before its weekly deadline with enough overlap for the recipient's daily task. These tools provide the request and signature checks. The publishing service and its signing capability require separate provisioning.

[Latest official release](https://github.com/coro-9/MuxCode/releases/latest) · [Installation and verification](INSTALL.md) · [Update security](UPDATES.md) · [Notices](../THIRD_PARTY_NOTICES.md)
