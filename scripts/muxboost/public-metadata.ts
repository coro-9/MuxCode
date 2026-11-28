// Public notice metadata only. Never reads an asset root, profile or model.
// Local manifests remain unchanged; this projection cannot copy arbitrary
// local fields or machine-specific paths into newly generated notices.
import type { ArtifactPin, MODEL_PINS } from '../../apps/desktop/src/main/muxboost/pins.js';

type ModelPin = (typeof MODEL_PINS)[keyof typeof MODEL_PINS];
type RecordValue = Record<string, unknown>;
const PATH_BASE = 'app-owned MuxBoost asset root';

function record(value: unknown): RecordValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw Error('Public metadata requires a manifest object');
  return value as RecordValue;
}

function matchPin(observed: RecordValue, pin: RecordValue, keys: readonly string[]): void {
  for (const key of keys) {
    if (observed[key] !== pin[key])
      throw Error(`Public metadata manifest differs from selected pin: ${key}`);
  }
}

function timestamp(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))) throw Error('Invalid public metadata timestamp');
  return value;
}

function relativeFile(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f:%]/.test(value))
    throw Error('Invalid public metadata relative file path');
  const path = value.replace(/\\/g, '/');
  if (path.normalize('NFC') !== path || path.split('/').some(part =>
    !part || part === '.' || part === '..' || /[. ]$|[<>"|?*~`]/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw Error('Public metadata file path must be relative without aliases or traversal');
  if (/(?:^|\/)(?:users|home|appdata|userprofile|profiles?|private|\.(?:ssh|aws|codex|muse))(?:\/|$)/i.test(path))
    throw Error('Public metadata file path must not contain private profile fragments');
  return path;
}

export function publicModelMetadata(pin: ModelPin, manifest: unknown) {
  const observed = record(manifest);
  matchPin(observed, pin, ['id', 'name', 'repo', 'revision', 'filename', 'quant', 'bytes', 'sha256', 'license']);
  return {
    id: pin.id,
    name: pin.name,
    repo: pin.repo,
    revision: pin.revision,
    filename: pin.filename,
    quant: pin.quant,
    bytes: pin.bytes,
    sha256: pin.sha256,
    license: pin.license,
    downloadedAt: timestamp(observed.downloadedAt),
    verifiedAt: timestamp(observed.verifiedAt),
    pathBase: PATH_BASE,
    path: `models/${pin.id}/model.gguf`,
    licenseFile: `models/${pin.id}/LICENSE.txt`,
    upstreamUrl: `https://huggingface.co/${pin.repo}/tree/${pin.revision}`,
    purpose: pin.id === 'eco' ? 'Repo Scout, compression, local context helpers' : 'Standalone local chat and bounded local tools',
  };
}

export function publicArtifactMetadata(id: string, pin: ArtifactPin, manifest: unknown) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw Error('Invalid public artifact identifier');
  const observed = record(manifest);
  matchPin(observed, { ...pin }, ['name', 'version', 'repo', 'filename', 'bytes', 'sha256', 'license', 'directory', 'executable']);
  if (typeof observed.revision !== 'string' || !/^[A-Za-z0-9.-]+$/.test(observed.revision))
    throw Error('Invalid public artifact revision');
  if (!Array.isArray(observed.files) || observed.files.length === 0 || observed.files.length > 10000)
    throw Error('Public artifact metadata requires a bounded file inventory');
  const seen = new Set<string>();
  const files = observed.files.map(value => {
    const file = record(value);
    const path = relativeFile(file.path);
    if (seen.has(path.toLowerCase())) throw Error('Duplicate or case-aliased public artifact path');
    seen.add(path.toLowerCase());
    if (typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256) ||
      typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0)
      throw Error('Invalid public artifact file identity');
    return { path, sha256: file.sha256, bytes: file.bytes };
  });
  return {
    id,
    name: pin.name,
    version: pin.version,
    repo: pin.repo,
    filename: pin.filename,
    bytes: pin.bytes,
    sha256: pin.sha256,
    license: pin.license,
    directory: relativeFile(pin.directory),
    executable: relativeFile(pin.executable),
    revision: observed.revision,
    installedAt: timestamp(observed.installedAt),
    pathBase: PATH_BASE,
    upstream: pin.url ?? `https://github.com/${pin.repo}`,
    upstreamUrl: pin.repo ? `https://github.com/${pin.repo}/releases/tag/${pin.version}` : pin.url,
    downloadUrl: pin.url ?? `https://github.com/${pin.repo}/releases/download/${pin.version}/${pin.filename}`,
    files,
  };
}
