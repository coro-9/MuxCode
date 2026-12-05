import { createHash, randomUUID } from "node:crypto";
import { retrySharingViolation } from "@muse-code-desktop/persistence";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function assetRoot(): string {
  if (
    process.platform !== "win32" ||
    !process.env.LOCALAPPDATA ||
    !isAbsolute(process.env.LOCALAPPDATA)
  )
    throw new Error("MuxBoost requires Windows local application storage.");
  return join(process.env.LOCALAPPDATA, "MuxCode", "MuxBoost");
}
export function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
  );
}
/** Reject junctions/symlinks anywhere in owned asset paths, including ancestors. */
export async function owned(root: string, ...parts: string[]): Promise<string> {
  const target = resolve(root, ...parts);
  if (!inside(root, target)) throw new Error("MUXBOOST_PATH");
  let current = target;
  while (true) {
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error("MUXBOOST_LINK");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return target;
}
export async function removeOwned(
  root: string,
  ...parts: string[]
): Promise<void> {
  const target = await owned(root, ...parts);
  if (resolve(root) === target) throw new Error("MUXBOOST_ROOT_DELETE_DENIED");
  await rm(target, { recursive: true, force: true });
}
export async function atomicJson(
  root: string,
  path: string,
  value: unknown,
): Promise<void> {
  const target = await owned(root, path);
  await mkdir(dirname(target), { recursive: true });
  const name = path + "." + randomUUID() + ".tmp";
  const partial = await owned(root, name);
  const handle = await open(partial, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2), "utf8");
    } finally {
      await handle.close();
    }
    await retrySharingViolation(async () => {
      await rename(await owned(root, name), await owned(root, path));
    });
  } catch (error) {
    await owned(root, name).then(file => rm(file, { force: true })).catch(() => undefined);
    throw error;
  }
}
export async function readJson(
  root: string,
  path: string,
  maxBytes = 4_000_000,
): Promise<unknown> {
  const target = await owned(root, path);
  const info = await lstat(target);
  if (!info.isFile() || info.size > maxBytes)
    throw new Error("MUXBOOST_STORE_SIZE");
  return JSON.parse(await readFile(target, "utf8"));
}
export async function shaFile(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal }))
    hash.update(chunk);
  return hash.digest("hex");
}
export const shaText = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
export async function projectPath(
  root: string,
  path: string,
): Promise<{ root: string; absolute: string; relative: string }> {
  const blockedSegment = (x: string): boolean =>
    ["..", ".git", ".codex", ".ssh", ".aws", ".azure"].includes(
      x.toLowerCase(),
    );
  if (
    !path ||
    path.length > 512 ||
    /[\x00-\x1f:]/.test(path) ||
    isAbsolute(path) ||
    path.replace(/\\/g, "/").split("/").some(blockedSegment)
  )
    throw new Error("PROJECT_PATH_DENIED");
  const canonicalRoot = await realpath(root);
  const requested = resolve(canonicalRoot, path);
  if (!inside(canonicalRoot, requested)) throw new Error("PROJECT_PATH_DENIED");
  const absolute = await realpath(requested);
  if (!inside(canonicalRoot, absolute)) throw new Error("PROJECT_LINK_ESCAPE");
  const rel = relative(canonicalRoot, absolute).replace(/\\/g, "/");
  if (rel.split("/").some(blockedSegment))
    throw new Error("PROJECT_PATH_DENIED");
  if (
    /(^|\/)(\.env(?:\..*)?|\.(?:npmrc|pypirc|netrc)|credentials(?:\..*)?|(?:auth|secrets|client_secrets)\.json|id_rsa|id_ed25519|[^/]+\.(?:pem|key|p12|pfx))$/i.test(
      rel,
    )
  )
    throw new Error("PROJECT_SECRET_PATH_DENIED");
  return { root: canonicalRoot, absolute, relative: rel };
}
