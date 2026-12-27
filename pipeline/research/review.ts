/**
 * Owner approval and rejection (M3-B5, docs/REVIEW_WORKSPACE.md): writes hash-bound review blocks
 * into research/ YAML.
 *
 * OWNER ONLY. Agents (Claude, Codex, subagents) must never call this on research/ (CLAUDE.md).
 * The `candef review` CLI additionally requires an interactive terminal and a typed confirmation.
 * Tests exercise this function only on temporary synthetic corpora.
 *
 * Guarantees:
 *   - the review hash is computed by the same function the compiler uses (`reviewHashFor`);
 *   - a round is decided together with its disclosures and participations;
 *   - records that would fail their evidence rule are refused (approving them publishes nothing);
 *   - after writing, the corpus is re-loaded and every new review must validate, or all edited
 *     files are restored and the call fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Document, isMap, parseDocument, type YAMLMap } from "yaml";
import type { Assertion, Corpus, ReviewBasis } from "../../src/domain/schema/corpus";
import { FactIndex } from "../compile/facts";
import { hasIntactReview, reviewHashFor } from "../compile/hash";
import { AuthoringError, loadValid } from "./authoring";
import { loadResearchCorpus, type Origin } from "./load";
import { approvalOrgs, ownerRecords, partsOf, proposedRecords } from "./records";

/** Reviewer names that must never sign an approval. */
export const NOT_A_REVIEWER = /^(demo-fixture|agent:|pipeline:)|claude|codex|gemini|gpt|bot\b/i;

export interface ReviewRequest {
  ids: string[];
  reviewer: string;
  /** ISO date of the review. */
  at: string;
  /** How each approval was reached (D-21), by record ID; a round's basis covers its parts. */
  bases?: Record<string, ReviewBasis>;
}

export interface RejectRequest extends ReviewRequest {
  /** The owner's reason per record ID (required, at most 500 characters). */
  reasons: Record<string, string>;
}

/**
 * Proposed records that could be approved as they stand: facts passing their evidence rule, and
 * rounds, agreements and acquisitions that cite evidence.
 */
export function approvableRecords(corpus: Corpus, today: string): { id: string; orgs: string[] }[] {
  const facts = new FactIndex(corpus, today);
  const sources = new Set(corpus.sources.map((s) => s.id));
  return proposedRecords(corpus)
    .filter(({ kind, record }) =>
      kind === "assertion"
        ? facts.meetsEvidenceRule(record)
        : record.evidence.length > 0 && record.evidence.every((e) => sources.has(e.sourceId)),
    )
    .map((r) => ({ id: r.record.id, orgs: approvalOrgs(r) }));
}

/** One organization's approvable records: the same IDs in the report and in `candef review --org`. */
export const approvableIds = (corpus: Corpus, orgId: string, today: string): string[] =>
  approvableRecords(corpus, today)
    .filter((r) => r.orgs.includes(orgId))
    .map((r) => r.id);

export function reviewRecords(root: string, req: ReviewRequest): { reviewed: string[] } {
  const verdicts = req.ids.map((id) => ({
    id,
    outcome: "verified" as const,
    basis: req.bases?.[id],
  }));
  return { reviewed: writeReviews(root, verdicts, req).verified };
}

/**
 * OWNER ONLY, like `reviewRecords`: marks records `rejected` with a hash-bound review carrying the
 * owner's reason. Rejected records are never published and stay in research/ as history.
 */
export function rejectRecords(root: string, req: RejectRequest): { rejected: string[] } {
  const verdicts = req.ids.map((id) => ({
    id,
    outcome: "rejected" as const,
    reason: req.reasons[id],
  }));
  return { rejected: writeReviews(root, verdicts, req).rejected };
}

/**
 * The first record of each ID. Edits land where the last one was authored, so the reload check in
 * `writeReviews` refuses an ID that two records share.
 */
const partsById = (corpus: Corpus) =>
  new Map(
    ownerRecords(corpus)
      .reverse()
      .map((r) => [r.record.id, partsOf(r)]),
  );

export interface Verdict {
  id: string;
  outcome: "verified" | "rejected";
  /** Why it is rejected (required, at most 500 characters). */
  reason?: string;
  /** How an approval was reached. */
  basis?: ReviewBasis;
}

/** OWNER ONLY. Writes approvals and rejections together: either all of them are applied or none. */
export function writeReviews(
  root: string,
  verdicts: Verdict[],
  { reviewer, at }: { reviewer: string; at: string },
): Record<Verdict["outcome"], string[]> {
  if (!reviewer.trim() || NOT_A_REVIEWER.test(reviewer))
    throw new AuthoringError(`"${reviewer}" cannot sign reviews; approvals are the owner's`);
  const { corpus, origins } = loadValid(root);
  const facts = new FactIndex(corpus, at);
  const parts = partsById(corpus);

  const targets = verdicts.flatMap(({ id, outcome, reason, basis }) => {
    const origin = origins.get(id);
    const covered = parts.get(id);
    if (!origin || !covered) throw new AuthoringError(`unknown or unreviewable record ${id}`);
    const note = reason?.trim();
    if (outcome === "rejected") {
      if (!note) throw new AuthoringError(`rejecting ${id} needs a reason`);
      if (note.length > 500)
        throw new AuthoringError(`the reason for ${id} is over 500 characters`);
    } else {
      // Only approvals need the evidence rule; a claim can always be rejected.
      const { kind, record } = covered[0];
      if (kind === "assertion" && !facts.meetsEvidenceRule(record as Assertion))
        throw new AuthoringError(
          `${id} fails its evidence rule (missing source, related-link only, anonymous source, or city-level HQ without first-party evidence); approving it would publish nothing`,
        );
      const bare = covered.find(
        ({ record: r }) => r.evidence.length === 0 && r.epistemic === "sourced_fact",
      );
      if (bare) throw new AuthoringError(`a ${bare.kind} in ${origin.file} has no evidence`);
    }
    return covered.map((part, index) => ({
      ...part,
      id,
      index,
      outcome,
      review: { by: reviewer, at, hash: reviewHashFor(part.kind, part.record), note, basis },
      origin: { file: origin.file, path: [...origin.path, ...part.path] },
    }));
  });

  const restore = editRecords(root, targets, (node, doc, { outcome, review }) => {
    node.set("verification", outcome);
    node.set("review", doc.createNode(review));
  });

  // Post-condition: the reloaded corpus must carry exactly the reviews just written.
  const after = loadResearchCorpus(root).corpus;
  const reloaded = after && partsById(after);
  // Also by their own ID: two rounds can hold a disclosure with the same one.
  const named = new Map([...(reloaded?.values() ?? [])].flat().map((p) => [p.record.id, p.record]));
  const intact = targets.every(({ id, index, kind, outcome, record: { id: ownId } }) => {
    const record = ownId ? named.get(ownId) : reloaded?.get(id)?.[index]?.record;
    return record?.verification === outcome && hasIntactReview(kind, record);
  });
  if (!intact) {
    restore();
    throw new AuthoringError(
      "a written review did not validate after reload; all edits were reverted",
    );
  }
  const written = (outcome: Verdict["outcome"]) =>
    targets
      .filter((t) => t.outcome === outcome)
      .map((t) => t.record.id ?? `${t.origin.file}:${t.origin.path.join(".")}`);
  return { verified: written("verified"), rejected: written("rejected") };
}

/**
 * Edits records where they were authored, keeping comments and layout. Nothing is written until every
 * edit has been made; a failed write restores the files, as does the returned function.
 */
export function editRecords<T extends { origin: Origin }>(
  root: string,
  targets: T[],
  edit: (node: YAMLMap, doc: Document, target: T) => void,
): () => void {
  const files = new Map<string, { original: string; doc: Document }>();
  for (const target of targets) {
    const { file, path } = target.origin;
    if (!files.has(file)) {
      const original = readFileSync(join(root, file), "utf8");
      files.set(file, { original, doc: parseDocument(original) });
    }
    const { doc } = files.get(file)!;
    const node = doc.getIn(path, true);
    if (!isMap(node)) throw new AuthoringError(`${file}:${path.join(".")} is not a mapping`);
    edit(node, doc, target);
  }
  const restore = () => {
    for (const [file, { original }] of files) writeFileSync(join(root, file), original);
  };
  try {
    for (const [file, { doc }] of files) writeFileSync(join(root, file), doc.toString());
  } catch (e) {
    restore();
    throw e;
  }
  return restore;
}
