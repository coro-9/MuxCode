/** Task-aware authority, independent of any one release filename. */
export type Authority =
  | "current-source"
  | "marked-current"
  | "accepted-status"
  | "current-docs"
  | "historical";
export interface Candidate {
  path: string;
  line: number;
  preview: string;
  updatedAt?: string;
  authority?: Authority;
  hash?: string;
}
export function historicalScope(task: string): string | undefined {
  return /(?:what happened|history|historical|previous|old|in MUX-\d)/i.test(
    task,
  )
    ? (task
        .match(/MUX[- ]\d+/i)?.[0]
        .replace(" ", "-")
        .toLowerCase() ?? "history")
    : undefined;
}
export function authorityOf(c: Candidate): Authority {
  const path = c.path.replace(/\\/g, "/");
  if (
    /^\s*(?:status:\s*)?(?:archived|superseded|historical)\b/i.test(
      c.preview,
    ) ||
    /(^|\/)(backup|archive)\//i.test(path)
  )
    return "historical";
  if (
    !/(^|\/)(evidence|release)\//i.test(path) &&
    /(^|\/)(src|packages|apps|scripts)\//.test(path) &&
    !/\.(test|spec)\./.test(path)
  )
    return "current-source";
  if (/\bCURRENT\s*(?:STATE|HANDOFF|:)|status:\s*current/i.test(c.preview))
    return "marked-current";
  if (
    /\baccepted\b|status:\s*ready/i.test(c.preview) &&
    /review|status|handoff/i.test(path)
  )
    return "accepted-status";
  if (/(^|\/)(evidence|release)\//i.test(path)) return "historical";
  return "current-docs";
}
export function rankSources<T extends Candidate>(
  task: string,
  candidates: T[],
): (T & { authority: Authority })[] {
  const scope = historicalScope(task),
    words = task.toLowerCase().match(/[a-z_][a-z_0-9]{2,}/g) ?? [];
  const priority: Record<Authority, number> = {
    "current-source": 5,
    "marked-current": 4,
    "accepted-status": 3,
    "current-docs": 2,
    historical: 1,
  };
  const score = (c: T & { authority: Authority }) => {
    const hay = (c.path + " " + c.preview).toLowerCase();
    const relevance = words.filter((w) => hay.includes(w)).length;
    const history =
      scope &&
      (scope === "history"
        ? c.authority === "historical"
        : hay.includes(scope));
    return (
      (history ? 100 : priority[c.authority] * 10) +
      Math.min(relevance, 8) +
      (/export |class |function |const /i.test(c.preview) ? 1 : 0)
    );
  };
  return candidates
    .map((c) => ({ ...c, authority: authorityOf(c) }))
    .sort(
      (a, b) =>
        score(b) - score(a) ||
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
        a.path.localeCompare(b.path) ||
        a.line - b.line,
    );
}
