// Personal local-file access (V1: READ ONLY). The approved-roots registry
// lives in the Personal store config; this module enforces it — every path
// is canonicalized, resolved through realpath, and required to stay inside
// an approved root (deny-by-default). No writes, no deletes, no renames, no
// exec, no traversal escape, no secret-shaped filenames. Text-kind files
// only, byte-bounded.

import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { inside } from '../muxboost/owned-paths.js';
import type { PersonalFileEntry, PersonalFileMatch, PersonalFileRead, PersonalFileTools } from './capabilities.js';
import { PersonalCapabilityError } from './capabilities.js';
import type { PersonalFileRoot } from '../../personal/contracts.js';

const MAX_FILE_BYTES = 512 * 1024;
const MAX_READ_CHARS = 64 * 1024;
const MAX_ENTRIES = 400;
const MAX_MATCHES = 50;
const MAX_DEPTH = 5;
const MAX_FILES_SCANNED = 4000;

/** Text-oriented extensions (read/search only — everything else is binary
 * to this lane; document formats can join later through existing facilities). */
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.rst', '.log', '.json', '.jsonl', '.csv', '.tsv',
  '.yaml', '.yml', '.xml', '.ini', '.cfg', '.conf', '.toml', '.env.example',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.java', '.c', '.h',
  '.cpp', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.kt', '.sql',
  '.html', '.htm', '.css', '.scss', '.svg', '.sh', '.bat', '.ps1', '.pl',
]);

/** Secret-shaped names are denied even inside an approved root. */
const SECRET_NAME_RE = /(?:^|[.\-_])(env|credentials?|secrets?|tokens?|passwords?|id_rsa|id_ed25519|id_dsa|id_ecdsa|known_hosts|netrc|npmrc|pypirc|keystore|wallet|kubeconfig|aws_|gcloud|htpasswd)(?:$|[.\-_])|\.(?:pem|key|p12|pfx|kdbx?|asc|gpg|der|jks|keystore|sqlite3?|db|ntds|sam)$/i;

/** Directories never descended into (noise + heavy + often sensitive). */
const SKIP_DIR = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'out', 'build', '.next', '.nuxt',
  '.cache', '.tmp', 'tmp', 'temp', '$recycle.bin', 'system volume information',
  'appdata', 'windows', 'program files', 'program files (x86)', 'programdata',
  'vendor', '__pycache__', '.venv', 'venv', '.idea', '.vscode-server',
]);

function isSecretName(path: string): boolean {
  const name = basename(path).toLowerCase();
  return SECRET_NAME_RE.test(name) || name === '.env' || name.startsWith('.env.');
}

function isTextName(path: string): boolean {
  return TEXT_EXT.has(extname(path).toLowerCase());
}

async function toReal(path: string): Promise<string> {
  const abs = resolve(path);
  return realpath(abs);
}

export interface PersonalLocalFilesDeps {
  /** Live approved roots from the Personal store config. */
  readonly roots: () => readonly PersonalFileRoot[];
  readonly enabledFlag: () => boolean;
}

/** The host-side PersonalFileTools implementation. */
export function createPersonalLocalFiles(deps: PersonalLocalFilesDeps): PersonalFileTools {
  async function realRoots(): Promise<{ id: string; path: string; label: string; real: string }[]> {
    const out: { id: string; path: string; label: string; real: string }[] = [];
    for (const r of deps.roots()) {
      try {
        out.push({ ...r, real: await toReal(r.path) });
      } catch {
        /* An unreachable root is skipped — never a permission grant. */
      }
    }
    return out;
  }

  /** Resolve caller-supplied path → real path inside an approved root, or
   * a fail-closed denial. Also accepts a bare relative name to locate
   * inside the first root that contains it. */
  async function resolveAllowed(path: string): Promise<{ real: string; root: string }> {
    const roots = await realRoots();
    if (roots.length === 0) throw new PersonalCapabilityError('FILES_NO_ROOTS', 'No approved folders — add one in MuxBot settings first.');
    const candidate = resolve(path);
    let real: string;
    try {
      real = await realpath(candidate);
    } catch {
      // Fall back: treat it as a name to locate inside the roots.
      const found = await locate(basename(candidate), roots);
      if (found === null) throw new PersonalCapabilityError('FILES_DENIED', 'That path is outside the approved folders or does not exist.');
      return found;
    }
    for (const r of roots) {
      if (inside(r.real, real)) {
        const info = await stat(real).catch(() => null);
        if (info === null || !info.isFile() && !info.isDirectory()) throw new PersonalCapabilityError('FILES_DENIED', 'Only regular files/folders are readable.');
        if (isSecretName(real)) throw new PersonalCapabilityError('FILES_SECRET_DENIED', 'That file looks like a credential store and is never read.');
        return { real, root: r.real };
      }
    }
    throw new PersonalCapabilityError('FILES_DENIED', 'That path is outside the approved folders.');
  }

  async function locate(name: string, roots: { id: string; path: string; label: string; real: string }[]): Promise<{ real: string; root: string } | null> {
    for (const r of roots) {
      let found: string | null = null;
      await walk(r.real, async (abs, info) => {
        if (found === null && basename(abs).toLowerCase() === name.toLowerCase() && !isSecretName(abs)) found = abs;
      }, 1).catch(() => undefined);
      if (found !== null) {
        const real = await realpath(found);
        if (inside(r.real, real)) return { real, root: r.real };
      }
    }
    return null;
  }

  /** Bounded recursive walk over canonical real paths only — depth, entry and
   * skip-dir bounded. EVERY discovered entry is realpath'd and required to
   * remain inside the canonical approved root before it is visited, listed,
   * searched, or descended into; a junction/symlink/reparse point whose
   * canonical target escapes the root is skipped closed (never queued, never
   * read, never named in results). A visited-set over canonical directory
   * paths bounds reparse cycles. */
  async function walk(rootReal: string, visit: (abs: string, info: { isDir: boolean; size: number; mtimeMs: number }) => Promise<void> | void, depthLimit = MAX_DEPTH): Promise<void> {
    let visited = 0;
    let files = 0;
    const seen = new Set<string>([rootReal.toLowerCase()]);
    const queue: { dir: string; depth: number }[] = [{ dir: rootReal, depth: 0 }];
    while (queue.length > 0 && visited < MAX_ENTRIES && files < MAX_FILES_SCANNED) {
      const { dir, depth } = queue.shift()!;
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (visited >= MAX_ENTRIES || files >= MAX_FILES_SCANNED) break;
        if (name.startsWith('.') && name !== '.env.example') continue;
        const abs = join(dir, name);
        // Canonical-target containment: the lexical child path inside the
        // root is not the authority — the resolved target is. Reparse points
        // to outside locations resolve outside rootReal and are skipped.
        let real: string;
        try {
          real = await realpath(abs);
        } catch {
          continue; // vanished/unresolvable between readdir and now — fail closed
        }
        if (!inside(rootReal, real)) continue;
        let info;
        try {
          info = await stat(real);
        } catch {
          continue;
        }
        if (info.isDirectory()) {
          if (SKIP_DIR.has(name.toLowerCase())) continue;
          const key = real.toLowerCase();
          if (seen.has(key)) continue; // reparse loop / already-walked target
          seen.add(key);
          visited += 1;
          await visit(real, { isDir: true, size: 0, mtimeMs: info.mtimeMs });
          if (depth + 1 <= depthLimit) queue.push({ dir: real, depth: depth + 1 });
        } else if (info.isFile()) {
          files += 1;
          await visit(real, { isDir: false, size: info.size, mtimeMs: info.mtimeMs });
        }
      }
    }
  }

  return {
    enabled: () => deps.enabledFlag() && deps.roots().length > 0,

    async list(query: string | null): Promise<PersonalFileEntry[]> {
      const roots = await realRoots();
      if (roots.length === 0) throw new PersonalCapabilityError('FILES_NO_ROOTS', 'No approved folders — add one in MuxBot settings first.');
      const out: PersonalFileEntry[] = [];
      const q = query?.toLowerCase() ?? null;
      for (const r of roots) {
        await walk(r.real, async (abs, info) => {
          if (out.length >= MAX_ENTRIES) return;
          if (isSecretName(abs)) return;
          if (q !== null && !basename(abs).toLowerCase().includes(q)) return;
          out.push({ path: abs, name: basename(abs), dir: info.isDir, size: info.size, modifiedAt: new Date(info.mtimeMs).toISOString() });
        });
      }
      return out;
    },

    async search(query: string): Promise<PersonalFileMatch[]> {
      const q = query.trim().toLowerCase();
      if (q.length === 0) throw new PersonalCapabilityError('FILES_EMPTY_QUERY', 'Tell me what to search for.');
      const roots = await realRoots();
      if (roots.length === 0) throw new PersonalCapabilityError('FILES_NO_ROOTS', 'No approved folders — add one in MuxBot settings first.');
      const matches: PersonalFileMatch[] = [];
      for (const r of roots) {
        await walk(r.real, async (abs, info) => {
          if (matches.length >= MAX_MATCHES) return;
          if (info.isDir || isSecretName(abs)) return;
          const nameHit = basename(abs).toLowerCase().includes(q);
          if (!nameHit && (!isTextName(abs) || info.size > MAX_FILE_BYTES)) return;
          if (nameHit) {
            matches.push({ path: abs, line: 0, excerpt: 'filename match' });
            return;
          }
          let text: string;
          try {
            const buf = await readFile(abs, 'utf8');
            text = buf;
          } catch {
            return;
          }
          const lines = text.split('\n');
          for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
            if (lines[i]!.toLowerCase().includes(q)) {
              matches.push({ path: abs, line: i + 1, excerpt: lines[i]!.trim().slice(0, 200) });
              if (matches.filter((m) => m.path === abs).length >= 4) break;
            }
          }
        });
      }
      return matches;
    },

    async read(path: string): Promise<PersonalFileRead> {
      const { real } = await resolveAllowed(path);
      const info = await stat(real);
      if (!info.isFile()) throw new PersonalCapabilityError('FILES_NOT_FILE', 'That path is a folder — ask to list it instead.');
      if (!isTextName(real) && info.size > 0) {
        // Unknown extension: sniff the first chunk — mostly-printable UTF-8
        // only; binary files are refused honestly.
        const head = await readFile(real).then((b) => b.subarray(0, Math.min(b.length, 4096))).catch(() => null);
        if (head === null || !isProbablyText(head)) throw new PersonalCapabilityError('FILES_BINARY', 'That file is not readable text — only text files can be read here.');
      }
      if (info.size > MAX_FILE_BYTES) throw new PersonalCapabilityError('FILES_TOO_LARGE', `That file is larger than ${MAX_FILE_BYTES / 1024} KB and cannot be read here.`);
      const text = await readFile(real, 'utf8').catch(() => {
        throw new PersonalCapabilityError('FILES_READ_FAILED', 'The file could not be read.');
      });
      return { path: real, text: text.slice(0, MAX_READ_CHARS), truncated: text.length > MAX_READ_CHARS, bytes: info.size };
    },
  };
}

function isProbablyText(buf: Uint8Array): boolean {
  if (buf.length === 0) return true;
  let bad = 0;
  for (const b of buf) {
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) bad += 1;
  }
  return bad / buf.length < 0.02;
}

/** Canonicalize a user-picked folder into an approved-root path. The picker
 * result is the consent; we still normalize + realpath so containment is
 * computed on the real target. Returns null when unresolvable. */
export async function canonicalRootPath(picked: string): Promise<string | null> {
  try {
    const abs = resolve(picked);
    if (abs === sep || /^[A-Za-z]:\\?$/.test(abs)) return null; // Reject a drive root before probing it.
    const real = await realpath(abs);
    const info = await stat(real);
    if (!info.isDirectory()) return null;
    if (real === sep || /^[A-Za-z]:\\?$/.test(real)) return null; // never a drive root
    return real;
  } catch {
    return null;
  }
}
