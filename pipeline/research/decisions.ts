/**
 * Owner review decisions (docs/REVIEW_WORKSPACE.md).
 *
 * The workspace (workspace.ts) shows every proposed record as a REVIEW UNIT with a content hash; the
 * owner exports approve/reject decisions to a JSON file; `candef apply-decisions` (OWNER ONLY) plans
 * and applies them. A decision is applied only while the record still has the hash the owner saw.
 *
 * Agents never call `applyDecisions` on research/. Tests use temporary synthetic corpora only.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Corpus, ReviewBasis } from "../../src/domain/schema/corpus";
import { canonicalJson, reviewHashFor, sha256 } from "../compile/hash";
import { AuthoringError, loadValid } from "./authoring";
import type { CheckFile } from "./check/run";
import { loadResearchCorpusUncached } from "./load";
import { approvalOrgs, type OwnerRecord, ownerRecords, partsOf, proposedRecords } from "./records";
import { approvableRecords, writeReviews } from "./review";

export type UnitKind = OwnerRecord["kind"];

export interface ReviewUnit {
  id: string;
  kind: UnitKind;
  /** The organization the claim is about (fact subject, round company, recipient, target). */
  orgId: string;
  /** What an approval binds to; for a round it also covers its disclosures and participants. */
  hash: string;
  /** False when approving would be refused (evidence rule); the unit can still be rejected. */
  approvable: boolean;
}

/** The content hash of a unit, recomputed identically at export and at apply time. */
function unitHash(r: OwnerRecord): string {
  const hashes = partsOf(r).map((p) => reviewHashFor(p.kind, p.record));
  return r.kind === "round" ? sha256(canonicalJson(hashes)) : hashes[0]!;
}

/** The organization a unit is listed under; an agreement without a recipient has its first party. */
const orgOf = (r: OwnerRecord): string =>
  approvalOrgs(r)[0] ?? (r.kind === "agreement" ? r.record.parties[0]?.orgId : undefined) ?? "";

/** Every proposed record, as the units the owner decides on. */
export function reviewUnits(corpus: Corpus, today: string): ReviewUnit[] {
  const known = new Set(corpus.organizations.map((o) => o.id));
  const approvable = new Set(
    approvableRecords(corpus, today)
      .filter((r) => r.orgs.some((org) => known.has(org)))
      .map((r) => r.id),
  );
  return proposedRecords(corpus).map((r) => ({
    id: r.record.id,
    kind: r.kind,
    orgId: orgOf(r),
    hash: unitHash(r),
    approvable: approvable.has(r.record.id),
  }));
}

/** Fingerprint of a workspace: which units, at which content, on which day. */
export function workspaceFingerprint(units: ReviewUnit[], generatedAt: string): string {
  return sha256(canonicalJson({ generatedAt, units: units.map((u) => [u.id, u.hash]) }));
}

const RecordId = z.string().regex(/^[A-Za-z0-9_:#.-]{1,200}$/);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Reason = z.string().max(500).optional();

export const Decision = z.strictObject({
  id: RecordId,
  kind: z.enum(["assertion", "round", "agreement", "acquisition"]),
  hash: Hash,
  decision: z.enum(["approve", "reject"]),
  reason: Reason,
  /** Whether the owner opened at least one of the unit's sources or captures in the workspace. */
  sourceOpened: z.boolean(),
});
export type Decision = z.infer<typeof Decision>;

const HEADER = {
  format: z.literal("candef-review-decisions"),
  workspace: z.strictObject({ fingerprint: Hash, generatedAt: z.string().max(40) }),
};
const BODY = {
  exportedAt: z.string().max(40),
  decisions: z.array(Decision).max(20_000),
};

function refuseDuplicates(entries: { id: string }[], what: string, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const { id } of entries) {
    if (seen.has(id))
      ctx.addIssue({ code: "custom", message: `two ${what} for ${id}; export again` });
    seen.add(id);
  }
}

function requireReasons(decisions: Decision[], ctx: z.RefinementCtx) {
  for (const d of decisions)
    if (d.decision === "reject" && !d.reason?.trim())
      ctx.addIssue({ code: "custom", message: `rejecting ${d.id} needs a reason` });
}

const PlainFile = z.strictObject({ ...HEADER, version: z.literal(1), ...BODY });

/**
 * Version 2 comes from the page `candef check` writes: the decisions, plus the answers on the audit
 * sample. The key `tiers` names the batch; it is as old as the page's export and kept so that one
 * format serves both.
 */
const CheckedFile = z.strictObject({
  ...HEADER,
  version: z.literal(2),
  tiers: z.strictObject({ batch: Hash }),
  ...BODY,
  audit: z
    .array(
      z.strictObject({
        id: RecordId,
        hash: Hash,
        verdict: z.enum(["confirm", "wrong"]),
        reason: Reason,
        sourceOpened: z.boolean(),
      }),
    )
    .max(1000),
});

export const DecisionsFile = z
  .discriminatedUnion("version", [PlainFile, CheckedFile])
  .superRefine((f, ctx) => {
    const audit = f.version === 2 ? f.audit : [];
    refuseDuplicates([...f.decisions, ...audit], audit.length ? "entries" : "decisions", ctx);
    requireReasons(f.decisions, ctx);
    for (const a of audit)
      if (a.verdict === "wrong" && !a.reason?.trim())
        ctx.addIssue({ code: "custom", message: `marking ${a.id} wrong needs a reason` });
  });
export type DecisionsFile = z.infer<typeof DecisionsFile>;

/** Reads and strictly validates a decisions file (untrusted input). */
export function readDecisionsFile(path: string): DecisionsFile {
  const text = readFileSync(path, "utf8");
  if (text.length > 10_000_000) throw new AuthoringError("decisions file is too large");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AuthoringError("decisions file is not valid JSON");
  }
  const parsed = DecisionsFile.safeParse(json);
  if (parsed.success) return parsed.data;
  throw new AuthoringError(
    `decisions file is not valid: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
  );
}

const emptyPlan = () => ({
  approve: [] as Decision[],
  reject: [] as Decision[],
  /** Approvals whose sources were never opened in the workspace (need a second confirmation). */
  unopened: [] as Decision[],
  /** Record edited since the workspace was generated: the owner did not see this content. */
  stale: [] as Decision[],
  unknown: [] as Decision[],
  notProposed: [] as Decision[],
  /** Approvals of records that fail their evidence rule, or that the check says to fix first. */
  refused: [] as Decision[],
  /** Accepted because every check passed, but the audit does not vouch for the batch. */
  held: [] as Decision[],
  /** Accepted, but a name or identity anchor they rest on is not approved. */
  waiting: [] as Decision[],
});
export type DecisionPlan = ReturnType<typeof emptyPlan>;

/** Why the audit does not vouch for the batch; null when all of its records were found correct. */
export function auditProblem(file: DecisionsFile, checked: CheckFile): string | null {
  const answers = new Map((file.version === 2 ? file.audit : []).map((a) => [a.id, a]));
  const wrong = [...answers.values()].filter((a) => a.verdict === "wrong");
  if (wrong.length)
    return `the audit found ${wrong.length} wrong record(s): ${wrong.map((a) => a.id).join(", ")}`;
  const hashes = new Map(checked.records.map((r) => [r.id, r.hash]));
  // An answer counts only when the source was opened from the card, at the content shown.
  const open = checked.audit.filter((id) => {
    const answer = answers.get(id);
    return !answer?.sourceOpened || answer.hash !== hashes.get(id);
  });
  return open.length
    ? `the audit is incomplete: ${open.length} of ${checked.audit.length} record(s) have no answer with their source opened (${open.join(", ")})`
    : null;
}

/**
 * Sorts each decision into what will happen to it. Nothing is written. `checked` is the check run
 * again just now (check/run.ts `confirmBatch`); a file from a check page is refused without it.
 */
export function planDecisions(
  corpus: Corpus,
  file: DecisionsFile,
  today: string,
  { checked, includeUnopened = false }: { checked?: CheckFile; includeUnopened?: boolean } = {},
): DecisionPlan {
  if (file.version === 2 && checked?.batch !== file.tiers.batch)
    throw new AuthoringError("these decisions were exported from another check");
  const units = new Map(reviewUnits(corpus, today).map((u) => [u.id, u]));
  const known = new Set(ownerRecords(corpus).map((r) => r.record.id));
  const results = new Map(checked?.records.map((r) => [r.id, r]));
  const audited = checked && auditProblem(file, checked) === null;
  const plan = emptyPlan();
  const fate = (d: Decision): keyof DecisionPlan => {
    const unit = units.get(d.id);
    if (!unit) return known.has(d.id) ? "notProposed" : "unknown";
    if (unit.kind !== d.kind || unit.hash !== d.hash) return "stale";
    if (d.decision === "reject") return "reject";
    const result = checked && (results.get(d.id)?.result ?? "fix_first");
    if (!unit.approvable || result === "fix_first") return "refused";
    // The checks vouch for a record that passed, so its source need not have been opened.
    if (result === "passes") return audited ? "approve" : "held";
    return d.sourceOpened ? "approve" : "unopened";
  };
  // An audited record found correct is approved with the batch.
  const correct = (file.version === 2 ? file.audit : []).flatMap((a): Decision[] => {
    const { kind } = units.get(a.id) ?? {};
    const { id, hash, sourceOpened } = a;
    return kind && a.verdict === "confirm"
      ? [{ id, kind, hash, decision: "approve", sourceOpened }]
      : [];
  });
  for (const d of [...file.decisions, ...correct]) plan[fate(d)].push(d);

  // A record that waits holds back those that rest on it, so this repeats until nothing changes.
  const chosen = includeUnopened ? (["approve", "unopened"] as const) : (["approve"] as const);
  for (;;) {
    const ids = new Set(chosen.flatMap((list) => plan[list].map((d) => d.id)));
    const rests = (d: Decision) => (results.get(d.id)?.dependsOn ?? []).every((a) => ids.has(a));
    const waiting = chosen.flatMap((list) => plan[list].filter((d) => !rests(d)));
    if (!waiting.length) return plan;
    plan.waiting.push(...waiting);
    for (const list of chosen) plan[list] = plan[list].filter(rests);
  }
}

/** How an approval was reached, as the site will say it; undefined = the owner checked the record. */
function basisOf(d: Decision, checked: CheckFile | undefined): ReviewBasis | undefined {
  const r = checked?.records.find((x) => x.id === d.id);
  if (!checked || !r) return undefined;
  let kind: ReviewBasis["kind"] = r.judgement ? "owner_judgement" : "owner_record";
  // Accepted because the checks passed, without looking: never "reviewed by the owner".
  if (r.result === "passes" && !d.sourceOpened) kind = "policy_clearance";
  return { kind, rule: checked.rules, batch: checked.batch };
}

/**
 * OWNER ONLY. Re-plans against the current research/ (so nothing changed between planning and
 * writing), then approves and rejects: all of it, or nothing.
 */
export function applyDecisions(
  root: string,
  file: DecisionsFile,
  req: {
    reviewer: string;
    at: string;
    /** Approve the unopened approvals too (the owner typed the second confirmation). */
    includeUnopened: boolean;
    checked?: CheckFile;
  },
): { approved: string[]; rejected: string[]; plan: DecisionPlan } {
  const { corpus } = loadValid(root, loadResearchCorpusUncached);
  const plan = planDecisions(corpus, file, req.at, req);
  const approve = [...plan.approve, ...(req.includeUnopened ? plan.unopened : [])];
  if (!approve.length && !plan.reject.length) return { approved: [], rejected: [], plan };
  const { verified, rejected } = writeReviews(
    root,
    [
      ...approve.map((d) => ({
        id: d.id,
        outcome: "verified" as const,
        basis: basisOf(d, req.checked),
      })),
      ...plan.reject.map(({ id, reason }) => ({ id, outcome: "rejected" as const, reason })),
    ],
    req,
  );
  return { approved: verified, rejected, plan };
}
