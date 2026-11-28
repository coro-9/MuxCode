import { createWriteStream } from "node:fs";
import { mkdir, open, rename, stat, statfs, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ModelId, ModelStatus } from "../../muxboost/contracts.js";
import { MODEL_PINS } from "./pins.js";
import {
  atomicJson,
  owned,
  readJson,
  removeOwned,
  shaFile,
} from "./owned-paths.js";
import { MODEL_LICENSE } from "./licenses.js";

/** Public upstream and its official storage redirects. No auth headers/cookies. */
export function allowedDownloadUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      (!u.port || u.port === "443") &&
      [
        "huggingface.co",
        "us.aws.cdn.hf.co",
        "eu.aws.cdn.hf.co",
        "cdn-lfs.huggingface.co",
        "cdn-lfs-us-1.huggingface.co",
        "cdn-lfs-eu-1.huggingface.co",
        "cas-bridge.xethub.hf.co",
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
        "www.sqlite.org",
      ].includes(u.hostname)
    );
  } catch {
    return false;
  }
}
export async function officialFetch(
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  for (let redirects = 0; redirects <= 6; redirects++) {
    if (!allowedDownloadUrl(url)) throw new Error("DOWNLOAD_ORIGIN_DENIED");
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      credentials: "omit",
      headers: {
        "User-Agent": "MuxCode-MuxBoost/1",
        "Accept-Encoding": "identity",
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get("location");
      await response.body?.cancel();
      if (!next) throw new Error("DOWNLOAD_REDIRECT");
      url = new URL(next, url).href;
      continue;
    }
    if (!response.ok || response.status !== 200) {
      await response.body?.cancel();
      throw new Error("DOWNLOAD_HTTP_" + response.status);
    }
    return response;
  }
  throw new Error("DOWNLOAD_REDIRECT_LIMIT");
}
export async function downloadPinned(options: {
  root: string;
  path: string;
  url: string;
  bytes: number;
  sha256: string;
  gguf?: boolean;
  signal: AbortSignal;
  progress?: (bytes: number) => void;
  verifying?: () => void;
}): Promise<void> {
  const { root, path, bytes, sha256, signal } = options;
  const target = await owned(root, path),
    partial = await owned(root, path + ".partial");
  await mkdir(dirname(target), { recursive: true });
  try {
    const disk = await statfs(dirname(target));
    if (disk.bavail * disk.bsize < bytes + 64 * 1024 * 1024)
      throw new Error("DOWNLOAD_DISK_SPACE");
  } catch (e) {
    if (
      !["ENOSYS", "ENOTSUP"].includes((e as NodeJS.ErrnoException).code ?? "")
    )
      throw e;
  }
  // A leftover partial is never considered ready or resumed without a range protocol.
  await removeOwned(root, path + ".partial");
  let written = 0;
  try {
    signal.throwIfAborted();
    const response = await officialFetch(options.url, signal);
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (
      (contentLength && contentLength !== bytes) ||
      /text\/html|application\/json/i.test(
        response.headers.get("content-type") ?? "",
      )
    ) {
      await response.body?.cancel();
      throw new Error("DOWNLOAD_CONTENT_MISMATCH");
    }
    if (!response.body) throw new Error("DOWNLOAD_EMPTY");
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        if (written > bytes) return done(new Error("DOWNLOAD_SIZE_LIMIT"));
        options.progress?.(written);
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as never),
      counter,
      createWriteStream(partial, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    if (written !== bytes) throw new Error("DOWNLOAD_SIZE_MISMATCH");
    options.verifying?.();
    signal.throwIfAborted();
    if (options.gguf) {
      const file = await open(partial, "r");
      try {
        const b = Buffer.alloc(4);
        await file.read(b, 0, 4, 0);
        if (b.toString() !== "GGUF") throw new Error("DOWNLOAD_NOT_GGUF");
      } finally {
        await file.close();
      }
    }
    if ((await shaFile(partial, signal)) !== sha256)
      throw new Error(
        "DOWNLOAD_HASH_MISMATCH: upstream drift or corrupt transfer",
      );
    signal.throwIfAborted();
    await owned(root, path);
    await owned(root, path + ".partial");
    // Existing complete file stays intact until a fully verified replacement exists.
    await rename(partial, target);
  } catch (e) {
    await removeOwned(root, path + ".partial").catch(() => undefined);
    throw e;
  }
}
export function initialModelStatus(id: ModelId): ModelStatus {
  return {
    id,
    state: "NOT_INSTALLED",
    bytes: 0,
    totalBytes: MODEL_PINS[id].bytes,
    runtime: "Stopped",
    metrics: {},
  };
}
export class ModelDownloads {
  readonly states = {
    eco: initialModelStatus("eco"),
    high: initialModelStatus("high"),
  };
  private jobs = new Map<
    ModelId,
    { controller: AbortController; promise: Promise<void> }
  >();
  private verified = new Map<ModelId, string>();
  constructor(readonly root: string) {}
  path(id: ModelId): Promise<string> {
    return owned(this.root, "models", id, "model.gguf");
  }
  async verify(id: ModelId): Promise<boolean> {
    const pin = MODEL_PINS[id];
    const s = this.states[id];
    try {
      const path = await this.path(id);
      const info = await stat(path);
      const fingerprint = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
      if (this.verified.get(id) === fingerprint) return true;
      if (info.size !== pin.bytes) throw new Error("MODEL_SIZE_MISMATCH");
      let old: any = null;
      try {
        old = await readJson(this.root, `models/${id}/manifest.json`);
      } catch {}
      // A previously hash-verified manifest for the same pinned bytes is
      // READY without re-hashing multi-GB files on every startup. Any
      // size change or missing manifest falls through to a full hash.
      if (old?.verifiedAt && old?.sha256 === pin.sha256) {
        this.verified.set(id, fingerprint);
        s.state = "READY";
        s.bytes = pin.bytes;
        s.verifiedAt = String(old.verifiedAt);
        delete s.error;
        return true;
      }
      s.state = "VERIFYING";
      if ((await shaFile(path)) !== pin.sha256)
        throw new Error("MODEL_HASH_MISMATCH");
      const now = new Date().toISOString();
      await atomicJson(this.root, `models/${id}/manifest.json`, {
        ...pin,
        downloadedAt: old?.downloadedAt ?? now,
        verifiedAt: now,
      });
      await writeFile(
        await owned(this.root, `models/${id}/LICENSE.txt`),
        MODEL_LICENSE,
      );
      this.verified.set(id, fingerprint);
      s.state = "READY";
      s.bytes = pin.bytes;
      s.verifiedAt = now;
      delete s.error;
      return true;
    } catch (e) {
      s.state =
        (e as NodeJS.ErrnoException).code === "ENOENT"
          ? "NOT_INSTALLED"
          : "FAILED";
      if (s.state === "FAILED")
        s.error = e instanceof Error ? e.message : "Model verification failed";
      this.verified.delete(id);
      return false;
    }
  }
  start(id: ModelId): Promise<void> {
    if (this.jobs.has(id)) return this.jobs.get(id)!.promise;
    const controller = new AbortController();
    const promise = this.run(id, controller.signal).finally(() =>
      this.jobs.delete(id),
    );
    this.jobs.set(id, { controller, promise });
    return promise;
  }
  private async run(id: ModelId, signal: AbortSignal): Promise<void> {
    if (await this.verify(id)) return;
    const pin = MODEL_PINS[id],
      s = this.states[id];
    s.state = "DOWNLOADING";
    s.bytes = 0;
    delete s.error;
    try {
      await downloadPinned({
        root: this.root,
        path: `models/${id}/model.gguf`,
        url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${pin.filename}`,
        bytes: pin.bytes,
        sha256: pin.sha256,
        gguf: true,
        signal,
        progress: (bytes) => {
          s.bytes = bytes;
        },
        verifying: () => {
          s.state = "VERIFYING";
        },
      });
      this.verified.delete(id);
      if (!(await this.verify(id)))
        throw new Error(s.error ?? "MODEL_VERIFY_FAILED");
    } catch (e) {
      s.state = signal.aborted ? "CANCELLED" : "FAILED";
      s.error = signal.aborted
        ? "Download cancelled"
        : e instanceof Error
          ? e.message
          : "Download failed";
    }
  }
  async cancel(id: ModelId): Promise<void> {
    const job = this.jobs.get(id);
    job?.controller.abort();
    await job?.promise;
  }
  async remove(id: ModelId): Promise<void> {
    await this.cancel(id);
    await removeOwned(this.root, "models", id);
    this.verified.delete(id);
    Object.assign(this.states[id], initialModelStatus(id));
  }
  async dispose(): Promise<void> {
    await Promise.all([this.cancel("eco"), this.cancel("high")]);
  }
}
