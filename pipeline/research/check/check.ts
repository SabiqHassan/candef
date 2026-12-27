/**
 * The check (docs/VERIFICATION.md): six questions about every proposed record, and one of three
 * results. It is the only automated judgement of a record before the owner decides.
 *
 * - passes: every check passed. Accepted with the batch, if the owner's audit of 10 finds no error.
 * - needs_you: the owner decides, with a recommendation when nothing speaks against the record.
 * - fix_first: homework for whoever prepared the record; it cannot be approved.
 *
 * Pure: copies, rows, reads and answers come in through `CheckInputs`. Nothing here writes research/,
 * approves or publishes; `candef apply-decisions` (owner only) is the only writer.
 */
import { append, groupBy } from "../../../src/domain/collections";
import type {
  Agreement,
  Assertion,
  Corpus,
  Evidence,
  Source,
} from "../../../src/domain/schema/corpus";
import { canonicalJson, sha256 } from "../../compile/hash";
import { FactIndex, INACTIVE, SINGLE_VALUED } from "../../compile/facts";
import { reconcileNumbers } from "../../ingest/gov/identity";
import type { MigrationPlan } from "../../ingest/gov/migration";
import type { DatasetKind } from "../../ingest/gov/tbs";
import { unique } from "../../ingest/gov/util";
import type { ReviewUnit } from "../decisions";
import { approvedCorpus } from "../records";
import { readsHolding, type VerificationReadFile } from "../verificationRead";
import { kindOf } from "../verifyGovClaims";
import type { Answers } from "./answers";
import { claimCode, claimsOf } from "./claims";
import {
  corporationOf,
  anchorRows,
  entityInText,
  isAnchor,
  isRecordedName,
  knownNames,
  restsOnNames,
  sameSite,
  websiteOf,
} from "./company";
import {
  checkAgreement,
  citedRows,
  DATASET_SOURCES,
  legalFormRisks,
  type FederalRows,
} from "./government";
import { duplicateRounds, namedCurrencies, roundNormalization } from "./sane";
import {
  captureProblem,
  evidenceOf,
  findValues,
  recordParts,
  recordsById,
  type FoundValue,
  type ReadCapture,
  type ResearchRecord,
} from "./values";

/** Stored in every review the check leads to, with the batch hash. */
export const CHECK_VERSION = "check@1";

export const CHECK_LABEL = {
  source: "Source",
  value: "Value",
  company: "Right company",
  sane: "Makes sense",
  conflict: "No conflict",
  outside: "Outside check",
};
export interface Check {
  check: keyof typeof CHECK_LABEL;
  /** `unanswered`: the outside check is still to be done. */
  result: "pass" | "waived" | "needs_you" | "fix_first" | "unanswered";
  reason: string;
}
export type Result = "passes" | "needs_you" | "fix_first";

export interface CheckInputs {
  corpus: Corpus;
  today: string;
  readCapture: ReadCapture;
  /** One-time verification reads (P-61), by source ID. */
  reads: Map<string, VerificationReadFile>;
  /** The federal rows the records cite; null = a dataset file is not in the cache. */
  govRows: FederalRows | null;
  datasetSources?: Record<DatasetKind, string>;
  /** The latest reconciliation plan (GOV_LINKAGE runbook step 2); null = none generated. */
  plan: MigrationPlan | null;
  /** Outside answers by claim code. */
  answers: Answers;
}

// ---- What is always the owner's -------------------------------------------------------------

const STRUCTURE = new Set(["subsidiary_of", "managed_by", "division_of", "predecessor_of"]);

/** Why a record is the owner's decision whatever the checks say; null when it is not. */
function judgementOf(record: ResearchRecord, corpus: Corpus): string | null {
  if ("targetId" in record) return "An acquisition is always your decision.";
  if ("parties" in record)
    return kindOf(record)
      ? null
      : "This agreement is not from the federal datasets, so there is no row to compare it with.";
  if (!("predicate" in record)) return null;
  if (isAnchor(record))
    return "This is an identity anchor: government rows with this number or postal area will count as this company's.";
  if (record.predicate === "eligibility" || record.predicate === "classified_as")
    return "This is CANDEF's own assessment.";
  if (STRUCTURE.has(record.predicate)) return "Who owns whom is always your decision.";
  if (record.epistemic !== "sourced_fact")
    return "This is CANDEF's interpretation, not a fact a source states.";
  const otherName = (o: Assertion) =>
    o.id !== record.id &&
    o.subjectId === record.subjectId &&
    o.predicate === "legal_name" &&
    !INACTIVE.has(o.verification);
  if (
    record.predicate === "legal_name" &&
    (record.validTo !== null || corpus.assertions.some(otherName))
  )
    return "The company has more than one legal name on record.";
  return recordParts(record) === null ? "Code cannot look this kind of fact up." : null;
}

/** Evidence that is right but, as the owner ruled, does not prove this predicate on its own. */
const OFFICE_RULING =
  "It rests only on a registered office or a dateline (P-63): a registered office may stand when no statement by the company itself exists, a dateline may not.";
const RULINGS: Partial<Record<Assertion["predicate"], { only: RegExp; reason: string }>> = {
  founded_year: {
    only: /governing legislation|certificate of (continuance|amalgamation)|incorporat|anniversary/i,
    reason:
      "It rests only on an incorporation date, and the founding year means the year the business started (P-62).",
  },
  hq_location: { only: /registered.office|dateline/i, reason: OFFICE_RULING },
  operations_location: { only: /registered.office|dateline/i, reason: OFFICE_RULING },
};

// ---- Shared by all records ------------------------------------------------------------------

/** Assertions the compiler reports as disputed when every proposed record is approved. */
function disputedAssertions(corpus: Corpus, today: string): Set<string> {
  const facts = new FactIndex(approvedCorpus(corpus, today), today);
  return new Set(
    corpus.assertions
      .filter((a) => a.verification === "proposed" && SINGLE_VALUED.has(a.predicate))
      .flatMap((a) => {
        const fact = facts.fact(a.subjectId, a.predicate);
        return fact.state === "disputed" ? fact.assertionIds : [];
      }),
  );
}

/** The lookups every record needs, built once. */
function indexed(inputs: CheckInputs) {
  const { corpus, today } = inputs;
  const active = corpus.agreements.filter((g) => !INACTIVE.has(g.verification));
  const founded = corpus.assertions.filter(
    (a) => a.predicate === "founded_year" && !INACTIVE.has(a.verification),
  );
  return {
    ...inputs,
    records: recordsById(corpus),
    sources: new Map(corpus.sources.map((s) => [s.id, s])),
    disputed: disputedAssertions(corpus, today),
    foundedYear: new Map(founded.map((a) => [a.subjectId, Number(a.value)])),
    claims: groupBy(claimsOf(corpus), (c) => c.recordId),
    duplicates: new Map(
      reconcileNumbers(active).cases.flatMap((c) =>
        c.ids.map((id) => [
          id,
          `${c.classification} with ${c.ids.filter((x) => x !== id).join(", ")}`,
        ]),
      ),
    ),
  };
}
type Index = ReturnType<typeof indexed>;

/** The distinct sources and captures of a record, with the hashes the batch is bound to. */
function sourceRefs(record: ResearchRecord, sources: Map<string, Source>) {
  const refs = evidenceOf(record).map(({ sourceId, captureId = null }) => {
    const s = sources.get(sourceId);
    const copy = s?.captures?.find((c) => c.id === captureId) ?? s?.fingerprints?.at(-1);
    const { rawSha256 = null, textSha256 = null } = copy ?? {};
    return [`${sourceId}@${captureId}`, { sourceId, captureId, rawSha256, textSha256 }] as const;
  });
  return [...new Map(refs).values()];
}

const sentence = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1) + (/[.?!]$/.test(text) ? "" : ".");

// ---- One record -----------------------------------------------------------------------------

function checkRecord(unit: ReviewUnit, index: Index) {
  const { corpus, sources, today } = index;
  const { id, orgId, hash } = unit;
  const record = index.records.get(id)!;
  const evidence = evidenceOf(record);
  const judgement = judgementOf(record, corpus);
  const known = knownNames(corpus, orgId, id);
  const names = known.map((n) => n.name);
  const checks: Check[] = [];
  const note = (check: Check["check"], result: Check["result"], reason: string) => {
    checks.push({ check, result, reason });
  };
  /** Notes a failure per problem list, or a pass when it is empty. */
  const verdict = (
    check: Check["check"],
    problems: string[],
    failed: "needs_you" | "fix_first",
    ok: string,
  ) => note(check, problems.length ? failed : "pass", problems.join("; ") || ok);

  /** Every claim of this record with the outside answers about its present content. */
  const answered = (index.claims.get(id) ?? []).map(({ text }) => ({
    text,
    answers: index.answers.get(claimCode(hash, text)) ?? [],
  }));
  const said = (counts: "confirmed" | "objection") =>
    answered.filter((c) => c.answers.some((a) => a.counts === counts));
  const confirmed = said("confirmed");
  const disputed = said("objection");
  const outsideAgrees =
    answered.length > 0 && confirmed.length === answered.length && !disputed.length;

  let values: FoundValue[] = [];
  let dependsOn: string[] = [];
  /** Official records (dataset rows, saved official pages) hold the value, and nothing cited lacks it. */
  let official = false;

  function checkSource(): boolean {
    if (!unit.approvable) {
      const city = "predicate" in record && record.predicate === "hq_location";
      note(
        "source",
        "fix_first",
        city
          ? "A headquarters city needs the company's own page or a filing as evidence."
          : "The evidence is missing, anonymous or only a related link.",
      );
      return false;
    }
    const weak = evidence.filter((e) => {
      const s = sources.get(e.sourceId)!;
      return !/^T[12]$/.test(s.tier) || s.kind === "licensed_database";
    });
    if (weak.length) {
      const publishers = unique(weak.map((e) => sources.get(e.sourceId)!.publisher));
      note("source", "needs_you", `It rests on a secondary source (${publishers.join(", ")}).`);
      return false;
    }
    // Identity anchors keep their own rule: they only say which rows are the company's.
    const ruling = "predicate" in record && !judgement ? RULINGS[record.predicate] : undefined;
    if (ruling && evidence.every((e) => ruling.only.test(e.locator)))
      note("source", "needs_you", ruling.reason);
    else note("source", "pass", "Official or first-party sources only.");
    return true;
  }

  function checkFederalRow(g: Agreement, kind: DatasetKind) {
    const { govRows: rows, plan, datasetSources = DATASET_SOURCES } = index;
    if (!rows) return note("value", "fix_first", "The federal dataset files were not read.");
    const duplicate = index.duplicates.get(id);
    const row = checkAgreement(g, kind, { corpus, rows, datasetSources, plan, duplicate });
    verdict("value", row.value, "fix_first", "Every value and party equals the cited row.");
    official = !row.value.length;
    dependsOn = row.company.problems.length ? [] : row.company.pending;
    // A row matched by business number is this company's whatever name it writes.
    const risks = row.company.byNumber ? [] : otherLegalElement();
    verdict(
      "company",
      [...row.company.problems, ...risks],
      "needs_you",
      dependsOn.length
        ? `The row is the company's through proposed identity anchor(s) ${dependsOn.join(", ")}, once you approve them.`
        : "The row is the company's through an approved identity anchor.",
    );
    const waiting = row.conflict.every((p) => p.startsWith("pending migration"));
    verdict(
      "conflict",
      row.conflict,
      waiting ? "fix_first" : "needs_you",
      "No open reconciliation case.",
    );
  }

  const otherLegalElement = () =>
    legalFormRisks(evidence, index.govRows, names).map(
      (risk) =>
        `cited row ${risk.reference} names "${risk.rowName}", CANDEF records "${risk.entityName}": same name, different legal element (possible predecessor or affiliate)`,
    );

  /**
   * The dataset rows an evidence item cites. Departments reuse contract references: of several rows
   * under one, those that name this company are meant.
   */
  function rowsOf(e: Evidence) {
    const rows = citedRows(e, index.govRows);
    const own = rows.filter((row) => row.names.some((n) => isRecordedName(n, names)));
    return own.length ? own : rows;
  }

  /** The citations of a fact that nobody has seen the whole value in, each with the reason. */
  function unseenIn(parts: Exclude<ReturnType<typeof recordParts>, string | null>): string[] {
    const missing = evidence.flatMap((e) => {
      const only = parts.map((p) => ({ ...p, evidence: [e] }));
      const read = index.reads.get(e.sourceId)?.records[id];
      const seen =
        findValues(only, sources, index.readCapture, rowsOf).every((v) => v.found) ||
        (read?.hash === hash && read.parts.every((p) => p.found));
      return seen ? [] : (unreadable(e) ?? `${e.sourceId}: it does not hold the whole value`);
    });
    return unique(missing);
  }

  /** Looks the key values up in rows, saved copies and one-time reads; the reads used, or null. */
  function checkValue(firstHand: boolean): VerificationReadFile[] | null {
    const parts = recordParts(record);
    if (parts === null) {
      const readable = "predicate" in record && !STRUCTURE.has(record.predicate);
      if (readable) note("value", "waived", "There is no single value for code to look up.");
      else note("value", "needs_you", "Code cannot compare this with the source: read it.");
      return null;
    }
    if (typeof parts === "string") {
      note("value", "fix_first", `The record is incomplete: ${parts}.`);
      return null;
    }
    values = findValues(parts, sources, index.readCapture, rowsOf);
    const absent = values.filter((v) => !v.found);
    if (!absent.length) {
      const unseen = "predicate" in record ? unseenIn(parts) : [];
      official = !unseen.length && values.every((v) => v.official);
      const but = unseen.length ? ` Not seen in every source cited (${unseen.join("; ")}).` : "";
      note(
        "value",
        "pass",
        `${values.length} value(s) found in the saved copies or rows cited.${but}`,
      );
      return [];
    }
    const reads = readsHolding(unit, absent, index.reads);
    if (reads) {
      const on = reads.map((r) => `${r.sourceId} on ${r.readAt.slice(0, 10)}`).join(", ");
      note("value", "pass", `${absent.length} value(s) found in a one-time read (${on}).`);
      return reads;
    }
    const missing = absent.map((v) => `${v.part} "${v.value}"`).join("; ");
    const unread = unique(evidence.flatMap((e) => unreadable(e) ?? [])).join("; ");
    const reason = `Code did not find ${missing} in a saved copy or row it cites${unread && ` (${unread})`}`;
    // A person can settle what code cannot find: when the decision is the owner's anyway, or when an
    // outside checker opened the source and says the value is there. It never passes by itself.
    if (outsideAgrees) note("value", "needs_you", `${reason}, but the outside check did.`);
    else note("value", judgement || !firstHand ? "needs_you" : "fix_first", `${reason}.`);
    return null;
  }

  /** Why an evidence item could not be looked through; null when it was. */
  function unreadable(e: Evidence): string | null {
    const source = sources.get(e.sourceId);
    if (source?.kind === "gov_dataset")
      return rowsOf(e).length ? null : `no row of ${e.sourceId} was read for it`;
    const problem = captureProblem(e, source);
    if (problem) return `${e.sourceId}: ${problem}`;
    return index.readCapture(e.sourceId, e.captureId!) === null
      ? `${e.sourceId}: the saved copy is missing on this computer or was changed`
      : null;
  }

  function checkCompany(reads: VerificationReadFile[] | null) {
    const risks = otherLegalElement();
    if (risks.length) return note("company", "needs_you", risks.join("; "));
    if (!reads) return;
    const others = new Set<string>();
    const problems = new Set<string>();
    const ties = new Set<string>();
    /** Proposed records that vouch for this one. */
    const rests = new Set<string>();
    const named = (test: (names: string[]) => boolean) => {
      const on = restsOnNames(known, test);
      for (const proposed of on ?? []) rests.add(proposed);
      return on !== null;
    };
    const website = websiteOf(corpus, orgId);
    /** A page has to carry a name of the company, or be on its own website. */
    const tiePage = (sourceId: string, holder: string, carries: (names: string[]) => boolean) => {
      if (named(carries)) ties.add(`${holder} names "${names.find((n) => carries([n]))}"`);
      else if (sameSite(sources.get(sourceId)?.url ?? "", website.url)) {
        ties.add("the company's own website");
        if (website.proposed) rests.add(website.proposed);
      } else
        problems.add(
          "The page that holds the value does not name this company and is not its own website.",
        );
    };

    const rows = evidence.flatMap(rowsOf);
    for (const row of rows)
      if (!named((own) => row.names.some((n) => isRecordedName(n, own))))
        others.add(row.names[0] ?? "no name");
    // Another company can have the same name: a number or a postal area has to say it is this one.
    if (rows.length && !others.size) {
      const anchored = anchorRows(rows, orgId, corpus, record as Assertion);
      for (const problem of anchored.problems) problems.add(problem);
      for (const anchor of anchored.pending) rests.add(anchor);
      ties.add("the cited row names the company");
    }
    for (const { sourceId, captureId } of values) {
      if (!captureId) continue;
      const text = index.readCapture(sourceId!, captureId) ?? "";
      // A registry page is about exactly one corporation: its name must be one of this company's
      // with the same legal element, or it is a predecessor's or an affiliate's page.
      const corporation = corporationOf(text);
      if (corporation && !named((own) => corporation.some((n) => isRecordedName(n, own))))
        others.add(corporation.join(" / "));
      else tiePage(sourceId!, "the copy", (own) => entityInText(text, own) !== null);
    }
    // A read says which name the page carries; the name has to count now, for this record.
    for (const { sourceId, entityNamed } of reads)
      tiePage(sourceId, "the page read", (own) => own.includes(entityNamed[orgId] ?? ""));

    if (others.size)
      problems.add(
        `The source is about "${[...others].join('", "')}", which is not a recorded name of this company: a predecessor, an affiliate or somebody else.`,
      );
    if (!problems.size) dependsOn = [...rests];
    verdict("company", [...problems], "needs_you", [...ties].join("; "));
  }

  function checkSense() {
    const malformed = "disclosures" in record ? roundNormalization(record, today) : [];
    if ("predicate" in record && record.predicate === "founded_year") {
      const year = Number(record.value);
      if (!(year >= 1800 && year <= Number(today.slice(0, 4))))
        malformed.push(`year ${String(record.value)} is out of range`);
    }
    verdict("sane", malformed, "fix_first", "Dates, currency and amounts are well formed.");
    const duplicates = "disclosures" in record ? duplicateRounds(record, corpus) : [];
    if (duplicates.length)
      note("sane", "needs_you", `Possible duplicate: ${duplicates.join("; ")}.`);
    if ("disclosures" in record && record.disclosures.some((d) => namedCurrencies(d).length > 1))
      note("sane", "needs_you", "The sources name different currencies for the amount.");
    const founded = index.foundedYear.get(orgId);
    const older = evidence.filter(({ sourceId }) => {
      const published = sources.get(sourceId)?.publishedOn;
      return !judgement && founded && published && Number(published.slice(0, 4)) < founded;
    });
    if (older.length)
      note(
        "sane",
        "needs_you",
        `The evidence is older than the company's founding year ${founded}: ${unique(older.map((e) => e.sourceId)).join(", ")}.`,
      );
  }

  /** What the outside checker said about every claim of this record, at its present content. */
  function checkOutside() {
    if (disputed.length) {
      const words = disputed.flatMap(({ text, answers }) =>
        answers
          .filter((a) => a.counts === "objection")
          .map(
            (a) =>
              `${a.tool} says ${a.verdict} to "${text.slice(0, 120)}"${a.says && ` (it read: "${a.says}")`}`,
          ),
      );
      // An official document outranks an AI answer, but the owner sees that they differ.
      const opposed = official || disputed.every((c) => confirmed.includes(c));
      const opinion = disputed.every((c) =>
        c.answers.every((a) => a.counts !== "objection" || a.verdict === "WEAK_JUDGEMENT"),
      );
      const why = official
        ? " The official record holds CANDEF's value and outranks an AI answer."
        : opposed
          ? " Another outside answer confirms it."
          : "";
      return note(
        "outside",
        opposed || (judgement && opinion) ? "needs_you" : "fix_first",
        `${words.join("; ")}.${why}`,
      );
    }
    if (official && !("disclosures" in record))
      return note("outside", "waived", "Not needed: the value is in an official record.");
    if (outsideAgrees) {
      const tools = unique(answered.flatMap((c) => c.answers.map((a) => a.tool)));
      return note(
        "outside",
        "pass",
        `${tools.join(", ")} opened the source and confirmed all ${answered.length} claim(s).`,
      );
    }
    note(
      "outside",
      "unanswered",
      `No outside check has confirmed it yet (${confirmed.length} of ${answered.length} claim(s)).`,
    );
  }

  const firstHand = checkSource();
  const kind = "parties" in record ? kindOf(record) : null;
  if (kind) checkFederalRow(record as Agreement, kind);
  else {
    checkCompany(checkValue(firstHand));
    checkSense();
    if (index.disputed.has(id))
      note("conflict", "needs_you", "Another CANDEF record gives a different value.");
    else note("conflict", "pass", "No other CANDEF record says otherwise.");
  }
  checkOutside();

  const failing = (result: Check["result"]) =>
    checks.filter((c) => c.result === result).map((c) => c.reason);
  const [fix, ask, unanswered] = [
    failing("fix_first"),
    failing("needs_you"),
    failing("unanswered"),
  ];
  let result: Result = "passes";
  let reasons = ["Every check passed."];
  if (fix.length) [result, reasons] = ["fix_first", fix];
  else if (judgement || ask.length)
    [result, reasons] = ["needs_you", [...(judgement ? [judgement] : []), ...ask, ...unanswered]];
  else if (unanswered.length) [result, reasons] = ["fix_first", unanswered];
  return {
    ...unit,
    result,
    reason: reasons.map(sentence).join(" "),
    /** Nothing speaks against the record, so approving it is recommended. */
    recommended:
      result === "passes" || (result === "needs_you" && !ask.length && !unanswered.length),
    /** The owner's own decision by nature (the review then says so), not only because a check failed. */
    judgement: judgement !== null,
    /** Proposed identity anchors that have to be approved before or with this record. */
    dependsOn,
    checks,
    values,
    sources: sourceRefs(record, sources),
  };
}
export type CheckedRecord = ReturnType<typeof checkRecord>;

export function checkRecords(units: ReviewUnit[], inputs: CheckInputs): CheckedRecord[] {
  const index = indexed(inputs);
  return units.map((unit) => checkRecord(unit, index));
}

// ---- The batch ------------------------------------------------------------------------------

/** Binds the batch: the rules, and every record's content, results and evidence hashes. */
export function batchHash(records: CheckedRecord[]): string {
  return sha256(
    canonicalJson({
      rules: CHECK_VERSION,
      records: records.map(({ id, hash, result, checks, dependsOn, sources }) => ({
        id,
        hash,
        result,
        checks: checks.map((c) => [c.check, c.result, c.reason]),
        dependsOn,
        sources,
      })),
    }),
  );
}

export const AUDIT_SIZE = 10;

/**
 * The records the owner checks by hand before any "passes" record of the batch is accepted: the
 * largest amount, then the others in an order set by the batch hash, so nobody picks the sample.
 * Facts, rounds and agreements take turns: a broken rule in one shows even when another has more.
 */
export function auditSample(records: CheckedRecord[], corpus: Corpus, batch: string): string[] {
  const passed = records.filter((r) => r.result === "passes");
  const rank = new Map(passed.map((r) => [r.id, sha256(`${batch}|${r.id}`)]));
  const shuffled = [...passed].sort((a, b) => (rank.get(a.id)! < rank.get(b.id)! ? -1 : 1));

  const amounts = new Map<string, number[]>();
  for (const r of corpus.rounds)
    for (const d of r.disclosures) append(amounts, r.id, Number(d.amount.amount));
  for (const g of corpus.agreements)
    for (const row of g.disclosureRows) append(amounts, g.id, Number(row.totalValue));
  const amount = (r: CheckedRecord) => Math.max(0, ...(amounts.get(r.id) ?? []));
  const [largest] = [...shuffled].sort((a, b) => amount(b) - amount(a));

  const queues = [...groupBy(shuffled, (r) => r.kind).values()];
  const turns = Math.max(0, ...queues.map((q) => q.length));
  const inTurn = Array.from({ length: turns }, (_, i) => queues.flatMap((q) => q[i] ?? [])).flat();
  return unique([largest, ...inTurn].flatMap((r) => r?.id ?? [])).slice(0, AUDIT_SIZE);
}
