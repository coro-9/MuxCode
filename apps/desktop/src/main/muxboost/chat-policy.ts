// Deterministic Host-side tool availability policy for MU-1 chat.
// No inference is used for routing: obvious general chat never reaches
// project tools, so "hi"/"hello" cause zero repo scans. Project tools are
// available only for PROJECT_TASK turns with a project attached.
// Projectless turns always resolve to GENERAL_CHAT tool availability
// (direct answer; project-root operations report PROJECT_REQUIRED).

export type ChatMode = 'GENERAL_CHAT' | 'PROJECT_TASK';

/** Typed limitation when no project is attached but project tools are requested. */
export const PROJECT_REQUIRED = 'PROJECT_REQUIRED';

/** Typed non-fatal result for filtered binary/oversize reads. */
export const SKIPPED_UNSUPPORTED_FILE = 'SKIPPED_UNSUPPORTED_FILE';

const SMALLTALK = /^(hi+|hello+|hey+|yo|sup|good\s?(morning|afternoon|evening|day)|how\s+are\s+you|how'?s\s+it\s+going|what'?s\s+up|what\s+can\s+you\s+do|who\s+are\s+you|what\s+are\s+you|help|thanks?|thank\s+you|bye+|good\s?bye|goodbye)\b[\s!.,?]*$/i;

// Tokens that signal the turn needs project context. Conservative: only
// obvious general chat resolves to GENERAL_CHAT; everything else stays a
// project task so real work is never starved of tools.
const PROJECT_SIGNALS = /(\.[a-z0-9]{2,5}\b|[\\/]|```|[\r\n]{2,}|read\b|write\b|patch\b|search\b|find\b|outline\b|symbol\b|import\b|error\b|bug\b|fix\b|test\b|run\b|build\b|commit\b|fil+es?\b|folder\b|director(y|ies)\b|repositor(y|ies)\b|project\b|my\s+code\b|function\b|class\b|method\b|variable\b|refactor\b|explain\s+\S+\s+(in|of)\s+(this|my|the)\s+(repo|project|code|file))/i;

/**
 * Deterministic per-turn tool availability. Short obvious smalltalk and
 * short generic questions without project signals are GENERAL_CHAT.
 */
export function classifyChatMode(text: unknown): ChatMode {
  if (typeof text !== 'string') return 'PROJECT_TASK';
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized) return 'GENERAL_CHAT';
  if (SMALLTALK.test(normalized)) return 'GENERAL_CHAT';
  if (normalized.length <= 140 && !PROJECT_SIGNALS.test(normalized)) {
    // Generic concept questions ("explain recursion") answer directly.
    if (/^(explain|what|who|why|how|when|where|tell\s+me|describe|define|sum+mari[sz]e)\b/i.test(normalized)) {
      return 'GENERAL_CHAT';
    }
  }
  return 'PROJECT_TASK';
}

/** Known unsupported extensions for project reads (pre-model/tool-loop filter). */
export const UNSUPPORTED_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.zip', '.7z', '.rar',
  '.exe', '.dll', '.node',
  '.woff', '.woff2', '.ttf', '.otf',
  '.mp3', '.wav', '.mp4', '.mov',
  '.gguf',
  '.pdf',
]);

/**
 * Non-null when a project read must be skipped before any I/O: binary or
 * archive/media/font/model formats MU-1 cannot use as text evidence, plus
 * PDF (no safe text extraction path exists for project reads).
 */
export function unsupportedFileReason(relativePath: unknown): string | null {
  if (typeof relativePath !== 'string' || !relativePath.trim()) return 'empty path';
  const lower = relativePath.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';
  if (ext && UNSUPPORTED_FILE_EXTENSIONS.has(ext)) {
    return ext === '.pdf'
      ? 'PDF text extraction is not available for project reads'
      : `unsupported binary format (${ext})`;
  }
  return null;
}

/** Stable identity for one tool call; used by the loop circuit breaker. */
export function toolCallKey(tool: unknown, args: unknown): string {
  return `${String(tool)}:${JSON.stringify(args ?? null)}`;
}
