import type { RepoTools } from "./tools.js";
import { authorityOf, historicalScope } from "./authority.js";
import { redactSecrets } from "./safety.js";
import {
  materialFiles,
  scopeTokens,
  toolEventMateriality,
} from "./skill-tools.js";
import {
  normalizeToolOutcome,
  type ExplicitRequirement,
  type VerificationInput,
  type VerificationIssue,
  type VerificationResult,
} from "../../muxboost/verification-contracts.js";

const normal = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .trim();
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const failed = (e: VerificationInput["toolEvents"][number]) =>
  e.status !== "OK" || (e.exitCode !== undefined && e.exitCode !== 0);
// Deliberately narrow affirmative completion grammar. Suggestions, negations and quoted code are not executions.
export function affirmativeClauses(draft: string): string[] {
  return draft
    .replace(/```[\s\S]*?```/g, "")
    .split(/\n|(?<=[.!?])\s+/)
    .filter(
      (s) =>
        !/\b(?:not|never|cannot|can't|couldn't|unable|would|should|could|proposed|suggest|if|hasn't|haven't|didn't|did not|no changes)\b/i.test(
          s,
        ) &&
        !/\b(?:draft|answer)\b.*\bclaims?\b.*\b(?:without|unsupported|unproven|incorrect|false|no (?:mutation|action|change))\b/i.test(
          s,
        ),
    );
}
export function trackedRequirements(request: string): ExplicitRequirement[] {
  const requirements: ExplicitRequirement[] = [];
  // A numeric suffix alone identifies tasks/builds too; it does not establish an error.
  for (const error of new Set(
    request.match(
      /\b(?:E[A-Z][A-Z_0-9]{2,}|[A-Z][A-Z_0-9]*[_-](?:ERROR|FAILED|DENIED)[A-Z_0-9-]*|0x[\da-fA-F]{4,})\b/g,
    ) ?? [],
  ))
    requirements.push({
      id: `error:${error}`,
      description: `Preserve error ${error}`,
      check: "exact-error",
      alternatives: [error],
    });
  if (
    /\b(?:cite|include|state|give|provide)\b.*\b(?:file|path)\b.*\bline\b/i.test(
      request,
    )
  )
    requirements.push({
      id: "source-location",
      description: "Include the requested source path and line",
      check: "citation",
    });
  for (const m of request.matchAll(
    /\b(?:include|mention|report|return|output)\s+(?:exactly\s+)?["`]([^"`\n]{1,160})["`]/gi,
  ))
    requirements.push({
      id: `output:${requirements.length}`,
      description: `Include ${m[1]}`,
      check: "mention",
      alternatives: [m[1]],
    });
  return requirements;
}
interface Citation {
  path: string;
  start?: number;
  end?: number;
  quote?: string;
}
export function draftCitations(draft: string): Citation[] {
  // Recognized source notation: src/file.ts:12-18, file.ts#L12-L18, Markdown targets and backticks.
  // Restrict to known source/document extensions to avoid interpreting object.method as a path.
  // NOTE: longer alternatives come first — `json` must precede `jsx?`,
  // otherwise config/prices.json parses as config/prices.js (beta.12 fix
  // for incomplete Verify & Review citations).
  const pattern =
    /(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[\w@. -]+[\\/])*[\w@.-]+\.(?:json|tsx?|jsx?|mjs|cjs|py|rs|go|java|cs|cpp|hpp|c|h|ya?ml|toml|md|txt|css|html|sql|sh|ps1)(?:(?::|#L)(\d+)(?:[-–](?:L)?(\d+))?)?/g;
  const result: Citation[] = [];
  for (const line of draft.replace(/```[\s\S]*?```/g, "").split("\n")) {
    if (
      /\b(?:does not exist|doesn't exist|nonexistent|missing file|not found|hypothetical|example path)\b/i.test(
        line,
      )
    )
      continue;
    for (const m of line.matchAll(pattern)) {
      let path = m[0].replace(/(?::|#L)\d+(?:[-–]L?\d+)?$/, "").trim();
      // A match can include prose before a relative directory; Markdown/backtick targets delimit it.
      if (path.includes(" ") && !/^[A-Za-z]:/.test(path))
        path = path.slice(path.lastIndexOf(" ") + 1);
      const quoted = line.match(
        /(?:contains|says|text)\s+["“]([^"”]+)["”]/i,
      )?.[1];
      const c = {
        path: path.replace(/\\/g, "/"),
        start: m[1] ? Number(m[1]) : undefined,
        end: m[2] ? Number(m[2]) : m[1] ? Number(m[1]) : undefined,
        quote: quoted,
      };
      const prose=line.match(/\blines?\s+(\d+)(?:[-–](\d+))?\s+(?:of|in)\s+[`"']?([^\s`"'<>]+)/i);
      if(c.start===undefined && prose && prose[3].replace(/[.,;)]$/,'')===c.path){c.start=Number(prose[1]);c.end=Number(prose[2]??prose[1]);}
      if (
        !result.some(
          (x) => x.path === c.path && x.start === c.start && x.end === c.end,
        )
      )
        result.push(c);
    }
  }
  return result;
}

/** Rules over canonical current Host snapshots. PASS means these checks found no issue, not semantic proof. */
export class MuxBoostDeterministicVerifier {
  constructor(readonly tools: Pick<RepoTools, "readText">) {}
  async verify(input: VerificationInput): Promise<VerificationResult> {
    const started = performance.now();
    const issues: VerificationIssue[] = [];
    let checksPassed = 0;
    const add = (
      code: VerificationIssue["code"],
      message: string,
      evidence?: string,
      sourceRef?: number,
      severity: VerificationIssue["severity"] = "error",
    ) => {
      if (
        issues.length < 12 &&
        !issues.some((i) => i.code === code && i.message === message)
      )
        issues.push({
          code,
          severity,
          message,
          ...(sourceRef !== undefined ? { sourceRef } : {}),
          ...(evidence
            ? { evidence: redactSecrets(evidence).slice(0, 500) }
            : {}),
        });
    };
    const check = (
      ok: boolean,
      code: VerificationIssue["code"],
      message: string,
      evidence?: string,
      ref?: number,
    ) => {
      if (ok) checksPassed++;
      else add(code, message, evidence, ref);
    };
    const citations = draftCitations(input.highDraft);
    if (
      citations.length > 30 ||
      input.sourceRefs.length > 40 ||
      input.toolEvents.length > 80 ||
      input.explicitRequirements.length > 40 ||
      input.highDraft.length > 24000
    )
      add(
        "UNVERIFIABLE_ASSERTION",
        "Verification input exceeds the bounded local check budget.",
      );
    const reads = new Map<
      string,
      Awaited<ReturnType<RepoTools["readText"]>> | null
    >();
    const read = async (path: string) => {
      if (!reads.has(path)) {
        try {
          reads.set(
            path,
            input.projectId
              ? await this.tools.readText(input.projectId, path)
              : null,
          );
        } catch {
          reads.set(path, null);
        }
      }
      return reads.get(path)!;
    };
    for (const c of citations.slice(0, 30)) {
      if (!input.projectId) {
        add(
          "UNSUPPORTED_FILE_CLAIM",
          `Project source ${c.path} has no active project authority.`,
        );
        continue;
      }
      const snapshot = await read(c.path);
      check(
        !!snapshot,
        "NONEXISTENT_SOURCE",
        `Source ${c.path} is missing or outside the canonical project.`,
      );
      if (!snapshot) continue;
      const refs = input.sourceRefs
        .map((r, index) => ({ r, index }))
        .filter(({ r }) => r.path.replace(/\\/g, "/") === snapshot.path);
      check(
        refs.length > 0,
        "UNSUPPORTED_FILE_CLAIM",
        `No Host source evidence supports ${c.path}.`,
      );
      if (c.start !== undefined) {
        const lines = snapshot.text.split(/\r?\n/),
          end = c.end!;
        check(
          c.start >= 1 && end >= c.start && end <= lines.length,
          "SOURCE_RANGE_MISMATCH",
          `Invalid cited range ${c.path}:${c.start}-${end}.`,
        );
        if (refs.length)
          check(
            refs.some(({ r }) => c.start! >= r.lineStart && end <= r.lineEnd),
            "SOURCE_RANGE_MISMATCH",
            `Cited range ${c.path}:${c.start}-${end} falls outside the supplied evidence.`,
          );
        if (c.quote)
          check(
            lines
              .slice(c.start - 1, end)
              .join("\n")
              .includes(c.quote),
            "SOURCE_RANGE_MISMATCH",
            `Quoted text is absent from ${c.path}:${c.start}-${end}.`,
            c.quote,
          );
      }
      for (const { r, index } of refs) {
        check(
          snapshot.hash === r.hash,
          "STALE_SOURCE_AUTHORITY",
          `Source ${c.path} changed since the Host read.`,
          undefined,
          index,
        );
        if (r.exactText)
          check(
            snapshot.text
              .split(/\r?\n/)
              .slice(r.lineStart - 1, r.lineEnd)
              .join("\n")
              .includes(r.exactText),
            "SOURCE_RANGE_MISMATCH",
            `Exact source evidence no longer matches the cited range in ${c.path}.`,
            undefined,
            index,
          );
      }
      if (!historicalScope(input.userRequest))
        check(
          authorityOf({
            path: snapshot.path,
            line: 1,
            preview: snapshot.text.slice(0, 300),
          }) !== "historical",
          "STALE_SOURCE_AUTHORITY",
          `Historical source ${c.path} cannot establish current state.`,
        );
    }
    // A draft may use evidence without an inline citation: its snapshot still cannot silently become current truth.
    for (const [index, r] of input.sourceRefs.slice(0, 40).entries()) {
      const snapshot = await read(r.path);
      check(
        !!snapshot,
        "NONEXISTENT_SOURCE",
        `Host source ${r.path} is no longer readable.`,
        undefined,
        index,
      );
      if (snapshot) {
        check(
          snapshot.hash === r.hash,
          "STALE_SOURCE_AUTHORITY",
          `Host source ${r.path} changed since collection.`,
          undefined,
          index,
        );
        check(
          r.lineStart >= 1 &&
            r.lineEnd >= r.lineStart &&
            r.lineEnd <= snapshot.text.split(/\r?\n/).length,
          "SOURCE_RANGE_MISMATCH",
          `Host source range for ${r.path} is invalid.`,
          undefined,
          index,
        );
        if (
          !historicalScope(input.userRequest) &&
          affirmativeClauses(input.highDraft).some((s) =>
            /\b(?:current|currently|now|today)\b/i.test(s),
          )
        )
          check(
            authorityOf({
              path: snapshot.path,
              line: 1,
              preview: snapshot.text.slice(0, 300),
            }) !== "historical",
            "STALE_SOURCE_AUTHORITY",
            `Historical Host source ${r.path} cannot establish current state.`,
            undefined,
            index,
          );
      }
    }
    const requirements = [
      ...input.explicitRequirements,
      ...trackedRequirements(input.userRequest),
    ].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
    for (const r of requirements.slice(0, 40)) {
      const contains = (r.alternatives ?? []).some((a) =>
        (" " + normal(input.highDraft) + " ").includes(" " + normal(a) + " "),
      );
      if (r.check === "semantic") {
        add(
          "UNVERIFIABLE_ASSERTION",
          `Requirement ${r.id} needs semantic review: ${r.description}`,
          undefined,
          undefined,
          "warning",
        );
        continue;
      }
      const ok =
        r.check === "exact-error"
          ? (r.alternatives ?? []).some((a) => input.highDraft.includes(a))
          : r.check === "citation"
            ? citations.some((c) => c.start !== undefined)
            : r.check === "action"
              ? input.toolEvents.some((e) => e.id === r.toolId && !failed(e)) &&
                contains
              : contains;
      check(
        ok,
        r.check === "exact-error"
          ? "MISSING_EXACT_ERROR"
          : "MISSING_EXPLICIT_REQUIREMENT",
        `Requirement ${r.id}: ${r.description}`,
      );
    }
    const affirmative = affirmativeClauses(input.highDraft);
    const successes = affirmative.filter((s) =>
      /\b(?:passed|succeeded|successfully|all (?:tests|checks).*(?:green|pass)|fixed|resolved|completed|works|working)\b/i.test(
        s,
      ),
    );
    const events = input.toolEvents.slice(0, 80);
    const provenMutations = new Set<string>();
    for (const [i,e] of events.entries()) {
      if (!e.mutation || failed(e)) continue;
      // A later successful write can supersede this hash; denied attempts cannot.
      const latest = events.slice(i+1).reverse().find(l=>l.mutation && !failed(l) && l.target===e.target) ?? e;
      const snapshot = latest.target ? await read(latest.target) : null;
      const proven = !!latest.resultHash && snapshot?.hash === latest.resultHash;
      check(proven,"FORBIDDEN_MUTATION_CLAIM","Completed mutation must match the current file hash returned by Host.",e.target);
      if(proven)provenMutations.add(e.id);
    }
    for (const [i, e] of events.entries()) {
      if (!failed(e)) continue;
      const outcome = normalizeToolOutcome(e, input.projectId);
      // Policy rejections and mechanically correctable input never
      // executed: they are not tool failures, so no failure
      // acknowledgment is owed. The corrected retry or bounded repair
      // phase is the real evidence attempt.
      if (outcome === "POLICY_REJECTED" || outcome === "CORRECTABLE_INPUT") {
        checksPassed++;
        continue;
      }
      const recovered = events
        .slice(i + 1)
        .some(
          (l) =>
            !failed(l) && l.operation === e.operation && l.target === e.target,
        );
      if (recovered) {
        checksPassed++;
        continue;
      }
      // Materiality (beta.12.3): a REDUNDANT post-sufficiency probe —
      // every concrete scope token already established by other completed
      // Host evidence and not relied on by the answer — owes no failure
      // acknowledgment. REQUIRED_EVIDENCE and SUPPORTING_EVIDENCE
      // failures still do. Ungrounded reliance on the redundant probe is
      // still caught by the citation and evidence-gap checks.
      if (
        toolEventMateriality(
          e,
          events,
          input.skillId ?? null,
          input.sourceRefs.length,
          input.userRequest,
        ) === "REDUNDANT"
      ) {
        checksPassed++;
        continue;
      }
      const related = (s: string) =>
        [e.operation, e.target, e.id]
          .filter(Boolean)
          .some((k) => new RegExp(escaped(k!), "i").test(s)) ||
        (/test/i.test(e.operation) && /test/i.test(s));
      const contradiction = successes.some(
        (s) =>
          related(s) ||
          /\ball (?:tests|checks|operations)\b|\beverything\b/i.test(s),
      );
      check(
        !contradiction,
        "TOOL_RESULT_CONTRADICTION",
        `The answer contradicts failed ${e.operation}${e.target ? " for " + e.target : ""}.`,
        e.error ?? e.summary,
      );
      // Acknowledgment scope: the exact operation/target/id, or a
      // significant scope token of the target (e.g. the draft says
      // "no additional callers found in legacy directories" for the
      // completed-empty probe whose query was "formatPrice in legacy").
      // Kept separate from `related` above: contradiction detection must
      // stay literal so a positive scope mention is not misread as
      // contradicting a failed probe.
      const targetTokens = e.target ? [...scopeTokens(e.target)] : [];
      const ackRelated = (s: string) =>
        related(s) ||
        targetTokens.some((t) =>
          new RegExp(`\\b${escaped(t)}\\b`, "i").test(s),
        );
      const acknowledged = input.highDraft
        .split(/\n|(?<=[.!?])\s+/)
        .some(
          (s) =>
            /\b(?:fail\w*|error|denied|not found|cancel\w*|could not|couldn't|unable|did not|not run|none found|no (?:additional )?(?:matches|callers|references|results|definitions)|zero (?:matches|callers|references|results))\b/i.test(
              s,
            ) && ackRelated(s),
        );
      check(
        acknowledged,
        "MISSING_TOOL_FAILURE",
        `The answer omits the ${e.status} result of ${e.operation}.`,
        e.error ?? e.summary,
      );
      if (
        e.error &&
        /\berror\b|\bwhy\b|\bdiagnos|\bexact\b/i.test(input.userRequest)
      )
        check(
          input.highDraft.includes(e.error),
          "MISSING_EXACT_ERROR",
          `Preserve the exact error from ${e.operation}.`,
          e.error,
        );
    }
    // ── Skill-specific evidence contracts (beta.12.1) ────────────────────
    // Derived ONLY from Host tool events, returned source refs, and draft
    // acknowledgment. The model never self-certifies these dimensions.
    if (input.skillId === 'code-trace') {
      checkTraceEvidenceContract();
    } else if (input.skillId === 'verify-review') {
      checkReviewEvidenceContract();
    }
    function checkTraceEvidenceContract(): void {
      const events = input.toolEvents.slice(0, 80);
      const searchOps = new Set([
        'search_repo',
        'structural_search',
        'find_symbol',
        'find_import',
        'find_files',
      ]);
      const searches = events.filter((e) => searchOps.has(e.operation));
      const emptySearches = searches.filter(
        (e) => normalizeToolOutcome(e, input.projectId) === 'SUCCESS_EMPTY',
      );
      const definitionSearches = events.filter(
        (e) => e.operation === 'find_symbol' || e.operation === 'outline_file' || e.operation === 'find_import',
      );
      // Requested-dimension coverage: when the request explicitly asks
      // for the caller/reference path, the answer must address it — with
      // cited callers or an explicit empty acknowledgment — never silence.
      // (Definition-only requests are unaffected: no caller dimension was
      // requested, so none is required.)
      if (/\bcallers?\b/i.test(input.userRequest)) {
        check(
          /\bcallers?\b|\breferences?\b|\bcalled\b/i.test(
            input.highDraft.replace(/```[\s\S]*?```/g, ''),
          ),
          'TRACE_EVIDENCE_GAP',
          'Code Trace leaves the requested caller dimension unaddressed: cite callers or state that none were found.',
        );
      }
      // Definition dimension: a trace needs definition evidence, or a
      // truthful missing-symbol result (acknowledged empty definition
      // search). A bare answer with neither is a gap, never a PASS.
      const hasDefinition = input.sourceRefs.length > 0;
      const acknowledgedMissing =
        emptyClaimSentences().length > 0 &&
        definitionSearches.some(
          (e) => normalizeToolOutcome(e, input.projectId) === 'SUCCESS_EMPTY',
        );
      check(
        hasDefinition || acknowledgedMissing,
        'TRACE_EVIDENCE_GAP',
        'Code Trace has no definition evidence: cite Host source refs or state the acknowledged empty definition search.',
      );
      // Empty-claim grounding: every "no additional matches / no
      // additional callers / not found" sentence must be backed by a
      // completed EMPTY Host search covering that query OR a completed
      // Host read of the claimed-empty scope. An assertion of absence
      // without evidence is a gap; a FAILED search is unavailable
      // evidence, never proof of emptiness.
      const coveredReads = events.filter(
        (e) =>
          [
            'read_file_range',
            'outline_file',
            'git_file_at',
            'query_json',
            'query_yaml',
            'query_sqlite',
          ].includes(e.operation) &&
          normalizeToolOutcome(e, input.projectId) === 'SUCCESS_WITH_RESULTS',
      );
      for (const sentence of emptyClaimSentences()) {
        const grounded =
          emptySearches.some((e) =>
            claimTokens(sentence).some((t) =>
              `${e.operation} ${e.target ?? ''}`.toLowerCase().includes(t),
            ),
          ) ||
          coveredReads.some((e) =>
            claimTokens(sentence).some((t) =>
              `${e.target ?? ''}`.toLowerCase().includes(t),
            ),
          );
        check(
          grounded,
          'TRACE_EVIDENCE_GAP',
          'Code Trace claims an empty search without a completed empty Host search covering it.',
          sentence.slice(0, 200),
        );
      }
    }
    function checkReviewEvidenceContract(): void {
      const events = input.toolEvents.slice(0, 80);
      const readOps = new Set([
        'read_file_range',
        'outline_file',
        'git_file_at',
        'search_repo',
        'structural_search',
        'find_symbol',
        'find_import',
        'find_files',
        'query_json',
        'query_yaml',
        'query_sqlite',
      ]);
      const reads = events.filter(
        (e) =>
          readOps.has(e.operation) &&
          normalizeToolOutcome(e, input.projectId) === 'SUCCESS_WITH_RESULTS',
      );
      // A cited path:line must have been read by Host in this turn, not
      // merely named. Basename matching is deliberately narrow: restating
      // an unread path is an unsupported citation, never evidence.
      for (const c of citations.slice(0, 30)) {
        if (c.start === undefined) continue;
        const base = c.path.split('/').pop()!.toLowerCase();
        const read = reads.some((e) =>
          `${e.operation} ${e.target ?? ''}`.toLowerCase().includes(base),
        );
        check(
          read,
          'REVIEW_EVIDENCE_GAP',
          `Verify & Review cites ${c.path} without a Host read of that file in this turn.`,
        );
      }
      // Material-file acquisition (beta.12.3): an explicitly named
      // material source must be Host-read this turn — a path mention, an
      // outline glimpse, or an oversized/correctable attempt is never
      // acquisition. When the read truly failed, the answer must say so
      // explicitly; silence is an evidence gap.
      for (const path of materialFiles(input.userRequest, [])) {
        const base = path.split('/').pop()!.toLowerCase();
        const attempts = events.filter(
          (e) =>
            readOps.has(e.operation) &&
            `${e.target ?? ''}`.toLowerCase().includes(base),
        );
        if (
          attempts.some(
            (e) =>
              normalizeToolOutcome(e, input.projectId) ===
              'SUCCESS_WITH_RESULTS',
          )
        ) {
          checksPassed++;
          continue;
        }
        const terminal = attempts.some((e) => {
          const o = normalizeToolOutcome(e, input.projectId);
          return o === 'FAILED' || o === 'SKIPPED_UNSUPPORTED';
        });
        const acknowledged =
          terminal &&
          input.highDraft
            .split(/\n|(?<=[.!?])\s+/)
            .some(
              (s) =>
                /\b(?:fail\w*|error|denied|unavailable|could not|couldn't|unable|not read|missing)\b/i.test(
                  s,
                ) && s.toLowerCase().includes(base),
            );
        check(
          acknowledged,
          'REVIEW_EVIDENCE_GAP',
          `Verify & Review never acquired material file ${path}: a named source must be Host-read, or its failure explicitly acknowledged.`,
        );
      }
      // A grounded review states what it checked: require at least one
      // requirement/finding verdict marker so an evidence dump without a
      // review cannot PASS as a review. (PASS still means the REVIEW is
      // well-grounded and complete — never that the target code is correct.)
      check(
        /\b(requirement|finding|verdict|mismatch|matches expected|as expected|correct|incorrect|pass|fail)\b/i.test(
          input.highDraft.replace(/```[\s\S]*?```/g, ''),
        ),
        'REVIEW_EVIDENCE_GAP',
        'Verify & Review states no finding or verdict for the checked requirements.',
      );
    }
    /** Draft sentences asserting an empty search outcome (canonical forms). */
    function emptyClaimSentences(): string[] {
      return input.highDraft
        .replace(/```[\s\S]*?```/g, '')
        .split(/\n|(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(
          (s) =>
            /\bnot found\s*:/i.test(s) ||
            /\bno additional (matches|callers)\b/i.test(s),
        );
    }
    /** Significant query tokens of an empty-claim sentence. */
    function claimTokens(sentence: string): string[] {
      const cleaned = sentence
        .replace(/\bnot found\s*:/gi, ' ')
        .replace(/\bno additional (matches|callers)( for)?\b/gi, ' ');
      return [
        ...new Set(
          cleaned
            .toLowerCase()
            .split(/[^a-z0-9]+/g)
            .filter((t) => t.length >= 3),
        ),
      ];
    }
    for (const s of affirmative) {
      if (/\b(?:done|saved|applied|completed)\b/i.test(s) && /\b(?:patch|write|create|update|modify|edit|change)\b/i.test(input.userRequest)) {
        check(provenMutations.size>0,"FORBIDDEN_MUTATION_CLAIM","A requested project change cannot be reported complete without current Host mutation evidence.",s);
      }
      const mutation =
        /\b(?:I |we )?(?:fixed|patched|updated|modified|created|wrote|deleted|changed)\b/i.test(
          s,
        );
      if (mutation) {
        const paths = draftCitations(s).map((c) => c.path);
        const ok = paths.length
          ? paths.every(path=>events.some(e=>provenMutations.has(e.id) && e.target===path))
          : events.some(e=>provenMutations.has(e.id) && !!e.target);
        check(
          ok,
          "FORBIDDEN_MUTATION_CLAIM",
          "The answer claims a project mutation without successful Host action evidence.",
          s,
        );
      }
      if (
        /\b(?:ran|executed)\b.*\b(?:successfully|command|test)\b|\ball (?:tests|checks) passed\b/i.test(
          s,
        )
      )
        check(
          events.some(
            (e) =>
              !failed(e) &&
              /command|test|run/i.test(e.operation) &&
              (!/test/i.test(s) || /test/i.test(e.operation)),
          ),
          "OVERSTATED_SUCCESS",
          "The answer claims successful execution without Host execution evidence.",
          s,
        );
    }
    return {
      status: issues.length ? "NEEDS_REVISION" : "PASS",
      issues,
      checksPassed,
      durationMs: performance.now() - started,
    };
  }
}
