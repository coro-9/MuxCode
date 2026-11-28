/** Bundled resources have a build identity, not a recipient installation time.
 * Keep local provisioning receipts untouched and omit only that volatile field
 * from the separate build-time copy. Archive/file hashes remain authoritative. */
export function packagedArtifactManifest(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid packaged artifact manifest');
  const { installedAt, ...manifest } = input as Record<string, unknown>;
  if (typeof installedAt !== 'string' || !Number.isFinite(Date.parse(installedAt))) throw Error('Missing artifact provisioning timestamp');
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw Error('Missing artifact file inventory');
  const files = manifest.files.map(file => {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0)
      throw Error('Invalid artifact file identity');
    return { ...file };
  }).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { ...manifest, files };
}
