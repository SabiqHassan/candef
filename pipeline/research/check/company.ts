/**
 * Is this the right company? What a page or a federal dataset row has to show before a value on it
 * counts for one legal entity. A name alone never identifies a company in a dataset, and "Inc." is
 * not "Ltd.": the same name with another legal element may be a predecessor or an affiliate.
 */
import { append } from "../../../src/domain/collections";
import type { Assertion, Corpus } from "../../../src/domain/schema/corpus";
import { INACTIVE } from "../../compile/facts";
import type { ContractRow, Row } from "../../ingest/gov/tbs";
import { businessNumberRoot, nameKey, nameKeys, postalFsa } from "../names";
import { LEGAL_ELEMENTS } from "./match";
import type { RowFacts } from "./values";

// ---- Names and pages ------------------------------------------------------------------------

/** Accents and case folded. */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const flat = (s: string) => fold(s).replace(/[^a-z0-9]/g, "");

/** The legal element of a name: Inc. and Incorporated agree; Inc. and Ltd. do not. */
export function legalFormClass(name: string): string | null {
  const last = /[a-z0-9]+(?=[^a-z0-9]*$)/.exec(fold(name))?.[0] ?? "";
  return LEGAL_ELEMENTS.get(last) ?? null;
}

const liveFacts = (corpus: Corpus, orgId: string) =>
  corpus.assertions.filter((a) => a.subjectId === orgId && !INACTIVE.has(a.verification));

/** A record the owner has not approved yet: what rests on it can only be approved with it. */
const undecided = (a: Assertion) => (a.verification === "verified" ? null : a.id);

/** A name of an entity, and the legal-name record that still has to be approved for it, if any. */
export interface KnownName {
  name: string;
  proposed: string | null;
}

/**
 * Every name the entity is recorded under (display name and every live legal name). `except` is the
 * record being checked: a proposed name must not vouch for itself.
 */
export function knownNames(corpus: Corpus, orgId: string, except?: string): KnownName[] {
  const legal = liveFacts(corpus, orgId).filter(
    (a) => a.predicate === "legal_name" && a.id !== except,
  );
  const org = corpus.organizations.find((o) => o.id === orgId);
  return [
    { name: org?.name ?? "", proposed: null },
    ...legal.map((a) => ({ name: String(a.value), proposed: undecided(a) })),
  ].filter((n) => n.name);
}

/** The proposed names it takes for the entity's names to satisfy `test`; null when they do not. */
export function restsOnNames(
  known: KnownName[],
  test: (names: string[]) => boolean,
): string[] | null {
  if (!test(known.map((n) => n.name))) return null;
  if (test(known.filter((n) => !n.proposed).map((n) => n.name))) return [];
  return known.flatMap(({ name, proposed }) => (proposed && test([name]) ? proposed : []));
}

/** The recorded name a page carries (legal form ignored), or null. */
export function entityInText(text: string, names: string[]): string | null {
  const t = flat(text);
  const named = names.find((n) => {
    const key = flat(nameKey(n));
    return key.length >= 3 && t.includes(key);
  });
  return named ?? null;
}

/**
 * Whether a corporation is one of the recorded names. The legal element counts as soon as one is
 * recorded for that name.
 */
export function isRecordedName(corporation: string, names: string[]): boolean {
  const same = names.filter((n) => nameKey(n) === nameKey(corporation));
  const forms = same.flatMap((n) => legalFormClass(n) ?? []);
  const form = legalFormClass(corporation);
  return same.length > 0 && (!form || !forms.length || forms.includes(form));
}

/** Ends each of the names a registry page writes after one another ("X Inc. X Inc. (French)"). */
const NAME_END = new RegExp(`.+?\\b(?:${[...LEGAL_ELEMENTS.keys()].join("|")})\\b\\.?|.+$`, "g");

/** The names of the one corporation a normalized federal registry page is about; null = no such page. */
export function corporationOf(page: string): string[] | null {
  const written = /corporate name: (.+?) status:/.exec(page)?.[1];
  return written?.match(NAME_END)?.map((n) => n.trim()) ?? null;
}

/** First-party source: the evidence URL is on the company's own website. */
export function sameSite(url: string, website: string | null): boolean {
  if (!website) return false;
  try {
    const [page, own] = [url, website].map((u) => new URL(u).hostname.replace(/^www\./, ""));
    return page === own || page!.endsWith(`.${own}`);
  } catch {
    return false;
  }
}

/** The company's website, from its `website` assertion, and that record while it is proposed. */
export function websiteOf(corpus: Corpus, orgId: string) {
  const fact = liveFacts(corpus, orgId).find((a) => a.predicate === "website");
  const value = fact?.value as string | { url?: string } | undefined;
  return {
    url: (typeof value === "string" ? value : value?.url) ?? null,
    proposed: fact ? undecided(fact) : null,
  };
}

// ---- Dataset rows ---------------------------------------------------------------------------

export const isContract = (r: Row): r is ContractRow => "reference_number" in r;
/** Whose a dataset row is, as far as it says. */
type Recipient = Pick<RowFacts, "names" | "businessNumber" | "postalCode">;
export const recipientOf = (r: Row): Recipient =>
  isContract(r)
    ? { names: [r.vendor_name], businessNumber: null, postalCode: r.vendor_postal_code }
    : {
        names: [r.recipient_legal_name, r.recipient_operating_name].filter((n) => !!n),
        businessNumber: r.recipient_business_number,
        postalCode: r.recipient_postal_code,
      };

/** A fact government rows are matched by: a business number, or a place with a postal area. */
export const isAnchor = (a: Assertion): boolean => {
  const v = a.value as { system?: string; postalCode?: string | null } | null;
  if (a.predicate === "registry_id") return v?.system === "cra-bn";
  return /^(operations|hq)_location$/.test(a.predicate) && !!v?.postalCode;
};

/**
 * What identifies a company in the datasets: its names, and the anchors per BN and postal area.
 * `except` is the record being checked, which must not vouch for itself.
 */
function anchorsOf(orgId: string, corpus: Corpus, except?: string) {
  const bns = new Map<string, Assertion[]>();
  const fsas = new Map<string, Assertion[]>();
  for (const a of liveFacts(corpus, orgId).filter((x) => isAnchor(x) && x.id !== except)) {
    const v = a.value as { value?: string; postalCode?: string };
    const isBn = a.predicate === "registry_id";
    const key = isBn ? businessNumberRoot(v.value) : postalFsa(v.postalCode);
    if (key) append(isBn ? bns : fsas, key, a);
  }
  return { names: knownNames(corpus, orgId, except), bns, fsas };
}

/**
 * How a row resolves to the company: by business number, or by name and postal area; a string says
 * why not. `byName`: the name is enough.
 */
function anchorFor(
  row: Recipient,
  { names, bns, fsas }: ReturnType<typeof anchorsOf>,
  byName: boolean,
) {
  const written = (row.businessNumber ?? "").trim();
  const bn = businessNumberRoot(written);
  if (bn && bns.size)
    return bns.has(bn)
      ? { byNumber: true, anchors: bns.get(bn)!, names: [] }
      : `row BN ${bn} differs from the company's BN anchor`;
  // A BN field that is filled but not a valid BN is not "no BN": it may name another business.
  if (!bn && /\d/.test(written) && bns.size)
    return `row BN field "${written}" is not a valid business number`;
  const keys = row.names.flatMap(nameKeys);
  const named = restsOnNames(names, (own) => own.flatMap(nameKeys).some((k) => keys.includes(k)));
  if (!named) return "row recipient name does not match the company";
  const fsa = postalFsa(row.postalCode);
  const anchors = fsas.get(fsa ?? "") ?? (byName ? [] : null);
  return anchors
    ? { byNumber: false, anchors, names: named }
    : `row matches by name only (postal area ${fsa ?? "none"} is not an anchor)`;
}

/**
 * Whether every row is the company's, and the proposed records (anchors, names) that still need the
 * owner. `fact` is the fact read from the rows, if one is.
 */
export function anchorRows(rows: Recipient[], orgId: string, corpus: Corpus, fact?: Assertion) {
  const known = anchorsOf(orgId, corpus, fact?.id);
  // The owner is asked about an anchor itself, so it need not wait for the company's other anchors.
  const byName = !!fact && isAnchor(fact);
  const problems = new Set<string>();
  const pending = new Set<string>();
  let byNumber = true;
  for (const row of rows) {
    const found = anchorFor(row, known, byName);
    if (typeof found === "string") problems.add(found);
    else {
      byNumber &&= found.byNumber;
      for (const id of found.names) pending.add(id);
      if (!byName && !found.anchors.some((a) => a.verification === "verified"))
        for (const a of found.anchors) pending.add(a.id);
    }
  }
  return { problems: [...problems], pending: [...pending], byNumber };
}
