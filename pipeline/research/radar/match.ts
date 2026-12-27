/**
 * Rounds radar (P-68): which CANDEF companies a lead is about.
 *
 * Two strengths, never confused:
 * - `exact-name`: the filer's name and a CANDEF company's name or legal name have the same
 *   normalized key (names.ts). Still a candidate match: the runbook confirms the entity.
 * - `mention`: a distinctive CANDEF company name appears in an announcement's text. A discovery
 *   signal only; the runbook confirms which entity the text means.
 */
import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Corpus } from "../../../src/domain/schema/corpus";
import type { LeadRow } from "../../ingest/gov/ask/leadIndex";
import { canonicalText, nameKey, nameKeys } from "../names";

export interface OrgRef {
  orgId: string;
  slug: string;
  name: string;
}

/**
 * Single-word names that are ordinary words in government releases. Such a company is still found
 * by an exact Form D name match, but never by a text mention.
 */
const GENERIC_WORDS = new Set([
  "PHOTONIC",
  "QUANTUM",
  "SPACE",
  "CANADA",
  "DEFENCE",
  "SECURITY",
  "AEROSPACE",
  "ROBOTICS",
  "SYSTEMS",
  "MISSION",
  "NORTH",
  "VECTOR",
  "SENSOR",
  "REACH",
  "SOLACE",
  "VOLTA",
]);

const distinctive = (key: string) =>
  key.includes(" ") || (key.length >= 5 && !GENERIC_WORDS.has(key));

export function buildNameIndex(corpus: Corpus) {
  const names = new Map<string, string[]>();
  for (const { subjectId, predicate, value, verification } of corpus.assertions)
    if (predicate === "legal_name" && typeof value === "string")
      if (verification === "proposed" || verification === "verified")
        names.set(subjectId, [...(names.get(subjectId) ?? []), value]);
  const byKey = new Map<string, OrgRef[]>();
  /** Canonical phrases searched for in announcement text, longest first. */
  const phrases: { phrase: string; org: OrgRef }[] = [];
  for (const o of corpus.organizations) {
    if (o.kind !== "company" || o.mergedInto || o.isDemo) continue;
    const org: OrgRef = { orgId: o.id, slug: o.slug, name: o.name };
    for (const key of new Set([o.name, ...(names.get(o.id) ?? [])].flatMap(nameKeys))) {
      byKey.set(key, [...(byKey.get(key) ?? []), org]);
      if (distinctive(key)) phrases.push({ phrase: key, org });
    }
  }
  phrases.sort((a, b) => b.phrase.length - a.phrase.length);
  return { byKey, phrases };
}
export type NameIndex = ReturnType<typeof buildNameIndex>;

const uniqueOrgs = (orgs: OrgRef[]) => [...new Map(orgs.map((o) => [o.orgId, o])).values()];

/** Companies whose normalized name equals the reported name's (exact key match only). */
export const matchName = (index: NameIndex, reported: string): OrgRef[] =>
  uniqueOrgs(nameKeys(reported).flatMap((key) => index.byKey.get(key) ?? []));

/** Companies whose distinctive name appears as whole words in the text. */
export function findMentions(index: NameIndex, text: string): OrgRef[] {
  const canon = ` ${canonicalText(text)} `;
  return uniqueOrgs(index.phrases.filter((p) => canon.includes(` ${p.phrase} `)).map((p) => p.org));
}

// ---- Federal rows (grant-ask lead index), for new filers -------------------------------------------

const FEDERAL_FIELDS = [
  "name",
  "tier",
  "dndContractValue",
  "csaValue",
  "grantValue",
  "contractValue",
  "provinces",
] as const;
export type FederalRows = Pick<LeadRow, (typeof FEDERAL_FIELDS)[number]>;

/**
 * Looks names up in the grant-ask lead index (one JSON object per line; see docs/LEADS_SEARCH*.md).
 * Exact normalized-name match only. Returns an empty map when the file is absent.
 */
export async function federalRowsFor(file: string, names: string[]) {
  const out = new Map<string, FederalRows>();
  if (!existsSync(file)) return out;
  const wanted = new Map(names.flatMap((n) => nameKeys(n).map((key) => [key, n])));
  const total = (r: FederalRows | undefined) => (r ? r.grantValue + r.contractValue : -Infinity);
  const lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line) as FederalRows & Partial<LeadRow>;
    const reported = [row.name, ...(row.otherNames ?? [])]
      .map((n) => wanted.get(nameKey(n)))
      .find(Boolean);
    if (reported && total(row) > total(out.get(reported)))
      out.set(
        reported,
        Object.fromEntries(FEDERAL_FIELDS.map((k) => [k, row[k]])) as unknown as FederalRows,
      );
  }
  return out;
}
