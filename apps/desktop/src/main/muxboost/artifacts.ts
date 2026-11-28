import { inflateRawSync } from "node:zlib";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { ARTIFACT_PINS, type ArtifactId, RUNTIME_COMMIT } from "./pins.js";
import { atomicJson, owned, removeOwned, shaFile } from "./owned-paths.js";
import { downloadPinned } from "./downloads.js";
import { RUNTIME_LICENSE, PCRE2_LICENSE } from "./licenses.js";
import { AST_GREP_LICENSE } from "./ast-grep-license.js";
import { FD_LICENSE, JQ_LICENSE, SQLITE_LICENSE, YQ_LICENSE } from "./tool-licenses.js";

/** Archive entries retained per artifact; default keeps everything verified. */
function entryFilter(id: ArtifactId): (path: string) => boolean {
  if (id === "ast-grep") return (p) => p === "ast-grep.exe";
  // The tools directory keeps only the sqlite3 CLI; companion analysis
  // binaries from the official tools archive are never installed.
  if (id === "sqlite") return (p) => p === "sqlite3.exe";
  return () => true;
}

function licenseText(id: ArtifactId): string {
  if (id === "ripgrep") return PCRE2_LICENSE;
  if (id === "ast-grep") return AST_GREP_LICENSE;
  if (id === "fd") return FD_LICENSE;
  if (id === "jq") return JQ_LICENSE;
  if (id === "yq") return YQ_LICENSE;
  if (id === "sqlite") return SQLITE_LICENSE;
  return RUNTIME_LICENSE;
}

/** Download URL for a pin: explicit non-GitHub origin override or the standard release pattern. */
export function artifactUrl(pin: { repo: string; version: string; filename: string; url?: string }): string {
  if (pin.url) return pin.url;
  return `https://github.com/${pin.repo}/releases/download/${pin.version}/${pin.filename}`;
}

/** Narrow ZIP reader for integrity-pinned official release ZIPs only. No ZIP64/encryption/symlinks. */
export function zipEntries(
  zip: Buffer,
): Array<{ path: string; data: Buffer; sha256: string }> {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--)
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("ARTIFACT_ZIP");
  const count = zip.readUInt16LE(end + 10);
  let pos = zip.readUInt32LE(end + 16),
    total = 0;
  if (count > 2000 || count === 65535) throw new Error("ARTIFACT_ZIP_LIMIT");
  const out: Array<{ path: string; data: Buffer; sha256: string }> = [];
  const names = new Set<string>();
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(pos) !== 0x02014b50)
      throw new Error("ARTIFACT_ZIP_DIRECTORY");
    const flags = zip.readUInt16LE(pos + 8),
      compression = zip.readUInt16LE(pos + 10),
      packed = zip.readUInt32LE(pos + 20),
      size = zip.readUInt32LE(pos + 24);
    const nameLength = zip.readUInt16LE(pos + 28),
      extra = zip.readUInt16LE(pos + 30),
      comment = zip.readUInt16LE(pos + 32),
      attrs = zip.readUInt32LE(pos + 38),
      offset = zip.readUInt32LE(pos + 42);
    const path = zip.subarray(pos + 46, pos + 46 + nameLength).toString("utf8");
    pos += 46 + nameLength + extra + comment;
    if (
      !path ||
      path.includes("\\") ||
      path.startsWith("/") ||
      /[\x00-\x1f:]/.test(path) ||
      path.split("/").some((p) => p === ".." || p === ".") ||
      ((attrs >>> 16) & 0xf000) === 0xa000 ||
      flags & 1
    )
      throw new Error("ARTIFACT_ZIP_PATH");
    if (path.endsWith("/")) continue;
    if (names.has(path.toLowerCase()))
      throw new Error("ARTIFACT_ZIP_DUPLICATE");
    names.add(path.toLowerCase());
    total += size;
    if (size > 200_000_000 || total > 500_000_000)
      throw new Error("ARTIFACT_ZIP_SIZE");
    if (zip.readUInt32LE(offset) !== 0x04034b50)
      throw new Error("ARTIFACT_ZIP_HEADER");
    const start =
      offset +
      30 +
      zip.readUInt16LE(offset + 26) +
      zip.readUInt16LE(offset + 28);
    const raw = zip.subarray(start, start + packed);
    const data =
      compression === 0
        ? raw
        : compression === 8
          ? inflateRawSync(raw, { maxOutputLength: size + 1 })
          : null;
    if (!data || data.length !== size) throw new Error("ARTIFACT_ZIP_CONTENT");
    out.push({
      path,
      data,
      sha256: createHash("sha256").update(data).digest("hex"),
    });
  }
  return out;
}
/**
 * Stage one verified single-executable download into its tool directory.
 * Exported for hermetic tests; production callers go through install().
 */
export async function installExeBytes(
  root: string,
  id: ArtifactId,
  data: Buffer,
  signal: AbortSignal,
): Promise<void> {
  const pin = ARTIFACT_PINS[id];
  if (pin.kind !== "exe") throw new Error("ARTIFACT_NOT_EXE");
  const staging = pin.directory + ".staging";
  await removeOwned(root, staging);
  signal.throwIfAborted();
  await mkdir(await owned(root, staging), { recursive: true });
  await writeFile(await owned(root, staging, pin.executable), data);
  await writeFile(
    await owned(root, staging, "LICENSE.txt"),
    licenseText(id),
  );
  await atomicJson(root, staging + "/manifest.json", {
    ...pin,
    upstream: pin.url ?? `https://github.com/${pin.repo}`,
    revision: pin.version,
    installedAt: new Date().toISOString(),
    files: [{ path: pin.executable, sha256: pin.sha256, bytes: pin.bytes }],
  });
  signal.throwIfAborted();
  await removeOwned(root, pin.directory);
  await rename(await owned(root, staging), await owned(root, pin.directory));
}

export class Artifacts {
  // Display-only readiness. Never consulted by executable()/verifyLocal().
  private readiness = new Map<ArtifactId, {value: boolean; at: number}>();
  private statusFlights = new Map<ArtifactId, Promise<boolean>>();
  private statusEpoch = 0;
  invalidateReadiness(): void { this.statusEpoch++; this.readiness.clear(); }
  cachedStatus(id: ArtifactId): boolean | undefined {
    const value = this.readiness.get(id);
    return value && Date.now() - value.at < 60_000 ? value.value : undefined;
  }
  status(id: ArtifactId): Promise<boolean> {
    const value = this.cachedStatus(id);
    if (value !== undefined) return Promise.resolve(value);
    const flight = this.statusFlights.get(id);
    if (flight) return flight;
    const epoch = this.statusEpoch;
    const work = this.verify(id).then(value => {
      if (epoch === this.statusEpoch) this.readiness.set(id, {value, at: Date.now()});
      return value;
    }).finally(() => { this.statusFlights.delete(id); });
    this.statusFlights.set(id, work);
    return work;
  }
  private valid = new Map<
    ArtifactId,
    Array<{ path: string; fingerprint: string }>
  >();
  private readonly bundled?: Artifacts;
  constructor(readonly root: string, bundledRoot?: string) { if(bundledRoot)this.bundled=new Artifacts(bundledRoot); }
  async executable(id: ArtifactId): Promise<string> {
    if (!(await this.verifyLocal(id))) {
      if(this.bundled)return this.bundled.executable(id);
      throw new Error(
        `${ARTIFACT_PINS[id].name} missing or corrupt. Install local tools in MuxBoost.`,
      );
    }
    return owned(
      this.root,
      ARTIFACT_PINS[id].directory,
      ARTIFACT_PINS[id].executable,
    );
  }
  async verify(id: ArtifactId): Promise<boolean> {
    return await this.verifyLocal(id) || !!(this.bundled && await this.bundled.verify(id));
  }
  /**
   * Reconcile an installed tool directory against verified archive entries:
   * license text, no links, no foreign files, per-file hashes, executable
   * present. Exported surface for hermetic tests; verify() adds the
   * archive-to-pin check on top.
   */
  async verifyZipEntries(
    id: ArtifactId,
    entries: Array<{ path: string; sha256: string }>,
  ): Promise<boolean> {
    const pin = ARTIFACT_PINS[id];
    const directory = await owned(this.root, pin.directory);
    const notice = id === "ripgrep" ? "LICENSE-PCRE2" : "LICENSE.txt";
    if (
      (await readFile(await owned(this.root, pin.directory, notice), "utf8")) !==
      licenseText(id)
    )
      return false;
    const inventory = (
      await readdir(directory, { recursive: true, withFileTypes: true })
    )
      .filter((e) => !e.isDirectory())
      .map((e) => ({
        path: (
          e.parentPath.slice(directory.length + 1) +
          (e.parentPath === directory ? "" : "/") +
          e.name
        ).replace(/\\/g, "/"),
        link: e.isSymbolicLink(),
      }));
    if (inventory.some((e) => e.link)) return false;
    if (
      inventory.some(
        (e) =>
          !["manifest.json", notice].includes(e.path) &&
          !entries.some((f) => f.path === e.path),
      )
    )
      return false;
    for (const f of entries) {
      const path = await owned(this.root, pin.directory, f.path);
      if ((await shaFile(path)) !== f.sha256) return false;
    }
    if (!entries.some((e) => e.path === pin.executable)) return false;
    return true;
  }
  private async verifyLocal(id: ArtifactId): Promise<boolean> {
    const pin = ARTIFACT_PINS[id];
    try {
      const cached = this.valid.get(id);
      const directory = await owned(this.root, pin.directory);
      const notice = id === "ripgrep" ? "LICENSE-PCRE2" : "LICENSE.txt";
      if (
        (await readFile(
          await owned(this.root, pin.directory, notice),
          "utf8",
        )) !== licenseText(id)
      )
        return false;
      // Single-executable artifacts skip archive-entry reconciliation: the
      // installed binary must hash exactly to the pinned download.
      if (pin.kind === "exe") {
        if (
          (await shaFile(await owned(this.root, pin.directory, pin.executable))) !== pin.sha256
        )
          return false;
        const names = (
          await readdir(directory, { withFileTypes: true })
        ).map((e) => e.name).sort();
        if (names.join("\0") !== [pin.executable, "LICENSE.txt", "manifest.json"].sort().join("\0"))
          return false;
        return true;
      }
      const inventory = (
        await readdir(directory, { recursive: true, withFileTypes: true })
      )
        .filter((e) => !e.isDirectory())
        .map((e) => ({
          path: (
            e.parentPath.slice(directory.length + 1) +
            (e.parentPath === directory ? "" : "/") +
            e.name
          ).replace(/\\/g, "/"),
          link: e.isSymbolicLink(),
        }));
      if (inventory.some((e) => e.link)) return false;
      if (cached) {
        if (
          inventory.some(
            (e) =>
              !["manifest.json", notice].includes(e.path) &&
              !cached.some((f) => f.path === e.path),
          )
        )
          return false;
        let unchanged = true;
        for (const f of cached) {
          const s = await stat(await owned(this.root, pin.directory, f.path));
          if (`${s.size}:${s.mtimeMs}:${s.ctimeMs}` !== f.fingerprint) {
            unchanged = false;
            break;
          }
        }
        if (unchanged) return true;
      }
      const archive = await owned(
        this.root,
        "runtimes",
        "archives",
        pin.filename,
      );
      if (
        (await stat(archive)).size !== pin.bytes ||
        (await shaFile(archive)) !== pin.sha256
      )
        return false;
      const entries = zipEntries(await readFile(archive)).filter((e) => entryFilter(id)(e.path));
      if (!(await this.verifyZipEntries(id, entries))) return false;
      const verified = [];
      for (const f of entries) {
        const s = await stat(await owned(this.root, pin.directory, f.path));
        verified.push({
          path: f.path,
          fingerprint: `${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
        });
      }
      this.valid.set(id, verified);
      return true;
    } catch {
      this.valid.delete(id);
      return false;
    }
  }
  async install(id: ArtifactId, signal: AbortSignal): Promise<void> {
    this.invalidateReadiness();
    // A verification started before repair cannot certify the replacement.
    await Promise.allSettled(this.statusFlights.values());
    try { await this.installVerified(id, signal); }
    finally { this.invalidateReadiness(); }
  }
  private async installVerified(id: ArtifactId, signal: AbortSignal): Promise<void> {
    if (await this.verify(id)) return;
    const pin = ARTIFACT_PINS[id];
    const archivePath = `runtimes/archives/${pin.filename}`;
    let archiveValid = false;
    try {
      archiveValid =
        (await shaFile(await owned(this.root, archivePath))) === pin.sha256 &&
        (await stat(await owned(this.root, archivePath))).size === pin.bytes;
    } catch {}
    if (!archiveValid)
      await downloadPinned({
        root: this.root,
        path: archivePath,
        url: artifactUrl(pin),
        bytes: pin.bytes,
        sha256: pin.sha256,
        signal,
      });
    const staging = pin.directory + ".staging";
    await removeOwned(this.root, staging);
    if (pin.kind === "exe") {
      // The verified download is the executable itself; stage it directly.
      const data = await readFile(await owned(this.root, archivePath));
      await installExeBytes(this.root, id, data, signal);
      this.valid.delete(id);
      if (!(await this.verify(id))) throw new Error("ARTIFACT_VERIFY_FAILED");
      return;
    }
    await installZipBytes(
      this.root,
      id,
      await readFile(await owned(this.root, archivePath)),
      signal,
    );
    this.valid.delete(id);
    if (!(await this.verify(id))) throw new Error("ARTIFACT_VERIFY_FAILED");
  }
}

/**
 * Stage verified archive bytes into a tool directory (no download).
 * Exported for hermetic tests; production callers go through install().
 */
export async function installZipBytes(
  root: string,
  id: ArtifactId,
  data: Buffer,
  signal: AbortSignal,
): Promise<void> {
  const pin = ARTIFACT_PINS[id];
  if (pin.kind === "exe") throw new Error("ARTIFACT_NOT_ZIP");
  const files = zipEntries(data).filter((e) => entryFilter(id)(e.path));
  const staging = pin.directory + ".staging";
  await removeOwned(root, staging);
  for (const f of files) {
    signal.throwIfAborted();
    const path = await owned(root, staging, f.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, f.data);
  }
  if (id !== "ripgrep")
    await writeFile(
      await owned(root, staging, "LICENSE.txt"),
      licenseText(id),
    );
  else
    await writeFile(
      await owned(root, staging, "LICENSE-PCRE2"),
      PCRE2_LICENSE,
    );
  await atomicJson(root, staging + "/manifest.json", {
    ...pin,
    upstream: pin.url ?? `https://github.com/${pin.repo}`,
    revision:
      id === "ripgrep" ||
      id === "ast-grep" ||
      id === "fd" ||
      id === "jq" ||
      id === "yq" ||
      id === "sqlite"
        ? pin.version
        : RUNTIME_COMMIT,
    installedAt: new Date().toISOString(),
    files: files.map(({ path, sha256, data }) => ({
      path,
      sha256,
      bytes: data.length,
    })),
  });
  signal.throwIfAborted();
  await removeOwned(root, pin.directory);
  await rename(await owned(root, staging), await owned(root, pin.directory));
}
