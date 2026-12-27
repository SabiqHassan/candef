/**
 * Rounds radar (P-68): pure parsers for what a sweep downloads. No network, no file access.
 *
 * Form D: only issuer-level fields are read. The "related persons" section (executives and
 * directors) is never parsed, so no personal data enters the leads (D-17).
 */
import { visibleText } from "../capture";

// ---- EDGAR daily form index -----------------------------------------------------------------------

const isoDay = (s: string | null) =>
  s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;

/** Parses an EDGAR daily form index (form.YYYYMMDD.idx): fixed columns separated by 2+ spaces. */
export function parseDailyIndex(text: string) {
  const lines = text.split(/\r?\n/);
  const rule = lines.findIndex((line) => /^-{20,}\s*$/.test(line));
  if (rule < 0) return [];
  return lines.slice(rule + 1).flatMap((line) => {
    const m = /^(\S(?:.*?\S)?)\s{2,}(\S.*?)\s{2,}(\d{1,10})\s+(\d{8})\s+(edgar\/\S+)\s*$/.exec(
      line,
    );
    if (!m) return [];
    return {
      formType: m[1]!,
      company: m[2]!.trim(),
      cik: String(Number(m[3])),
      dateFiled: isoDay(m[4]!),
      /** Path under https://www.sec.gov/Archives/, e.g. edgar/data/123/0001234567-26-000001.txt */
      path: m[5]!,
    };
  });
}

export const FORM_D_TYPES = new Set(["D", "D/A"]);

// ---- Form D full submission (.txt) ---------------------------------------------------------------

const SECURITY_TAGS: [string, string][] = [
  ["isEquityType", "equity"],
  ["isDebtType", "debt"],
  ["isOptionToAcquireType", "option or warrant"],
  ["isSecurityToBeAcquiredType", "security acquired on exercise"],
  ["isPooledInvestmentFundType", "pooled investment fund interest"],
  ["isTenantInCommonType", "tenant-in-common"],
  ["isMineralPropertyType", "mineral property"],
  ["isOtherType", "other"],
];

/** What stands between the first `<name>` and `</name>`. */
const inside = (xml: string, name: string) =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? "";

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return (m && decode(m[1]!).trim()) || null;
}

const headerField = (header: string, name: string) =>
  new RegExp(`^\\s*${name}:\\s*(.+?)\\s*$`, "m").exec(header)?.[1] ?? null;

/** Parses a Form D full submission text file; returns null for anything that is not a Form D. */
export function parseFormDSubmission(text: string) {
  const headerEnd = text.indexOf("</SEC-HEADER>");
  if (headerEnd < 0) return null;
  const header = text.slice(0, headerEnd);
  const submissionType = headerField(header, "CONFORMED SUBMISSION TYPE");
  if (!submissionType || !FORM_D_TYPES.has(submissionType)) return null;
  const filer = header.slice(header.indexOf("FILER:"));
  const business = /BUSINESS ADDRESS:\s*\n((?:[ \t]+\S.*\n?)+)/.exec(filer)?.[1] ?? "";
  const xml = /<edgarSubmission[\s\S]*/.exec(text)?.[0] ?? "";
  const issuer = inside(xml, "primaryIssuer");
  const address = inside(issuer, "issuerAddress");
  const firstSale = inside(xml, "dateOfFirstSale");
  const types = inside(xml, "typesOfSecuritiesOffered");
  return {
    accession: headerField(header, "ACCESSION NUMBER") ?? "",
    cik: String(Number(headerField(header, "CENTRAL INDEX KEY") ?? "0")),
    submissionType,
    filedOn: isoDay(headerField(header, "FILED AS OF DATE")),
    filerName: headerField(header, "COMPANY CONFORMED NAME") ?? "",
    /** Header business address of the first filer (EDGAR state code, e.g. A6 = Ontario). */
    businessState: headerField(business, "STATE"),
    businessCity: headerField(business, "CITY"),
    /** Primary issuer in the XML. */
    entityName: tag(issuer, "entityName"),
    issuerState: tag(address, "stateOrCountry"),
    issuerCity: tag(address, "city"),
    isAmendment: tag(xml, "isAmendment") === "true",
    previousAccession: tag(xml, "previousAccessionNumber"),
    industryGroup: tag(xml, "industryGroupType"),
    investmentFundType: tag(xml, "investmentFundType"),
    /** As filed: a whole number of US dollars, or "Indefinite". */
    totalOfferingAmount: tag(xml, "totalOfferingAmount"),
    totalAmountSold: tag(xml, "totalAmountSold"),
    dateOfFirstSale: tag(firstSale, "value"),
    firstSaleYetToOccur: tag(firstSale, "yetToOccur") === "true",
    securities: SECURITY_TAGS.filter(([t]) => tag(types, t) === "true").map(([, label]) => label),
    jurisdictionOfInc: tag(issuer, "jurisdictionOfInc"),
    yearOfInc: tag(inside(issuer, "yearOfInc"), "value"),
  };
}
export type FormD = NonNullable<ReturnType<typeof parseFormDSubmission>>;

/** URL of the Form D primary document (the XML the runbook registers and captures as the source). */
export function formDPrimaryDocUrl(cik: string, accession: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/primary_doc.xml`;
}

// ---- Atom and RSS feeds -----------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const decode = (s: string) =>
  s.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi,
    (_all, hex?: string, decimal?: string, name?: string) =>
      name
        ? ENTITIES[name.toLowerCase()]!
        : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)),
  );

function feedText(block: string, name: string): string {
  const raw = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block)?.[1] ?? "";
  // Summaries may carry escaped HTML: decode first, then drop the tags.
  return visibleText(decode(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")));
}

/** Parses an Atom feed (<entry>) or an RSS 2.0 feed (<item>); dates stay as the feed gives them. */
export function parseFeed(xml: string) {
  const blocks = (name: string) =>
    [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);
  const entries = blocks("entry");
  return (entries.length ? entries : blocks("item")).map((block) => {
    /** The first of these elements with text in it. */
    const first = (...names: string[]) => names.map((n) => feedText(block, n)).find(Boolean);
    return {
      title: feedText(block, "title"),
      link: first("link") ?? /<link\b[^>]*href="([^"]+)"/.exec(block)?.[1] ?? feedText(block, "id"),
      published: first("pubDate", "published", "updated") ?? null,
      summary: first("description", "summary", "content") ?? "",
      author: first("dc:creator", "name") ?? null,
      category: first("category") ?? /<category\b[^>]*term="([^"]+)"/.exec(block)?.[1] ?? null,
    };
  });
}

// ---- Amounts and signals in announcement text -----------------------------------------------------

/** Dollar amounts as written ("$2,993,348", "US$4.5 million", "C$12M", "$3.8-billion"); the first six. */
export function extractAmounts(text: string): string[] {
  const re = /(?:US|CA|C|CAD|USD)?\s?\$\s?\d[\d,]*(?:\.\d+)?(?:[\s-]?(?:million|billion|M|B)\b)?/g;
  const amounts = [...text.matchAll(re)].map((m) => m[0].trim().replace(/\s+/g, " "));
  return [...new Set(amounts)].slice(0, 6);
}

/** Money words: the title or summary is worth opening when one of these appears. */
export const FUNDING_SIGNAL =
  /\b(invest(?:s|ed|ing|ment|ments)?|fund(?:s|ed|ing)?|financing|contribution|contracts?|award(?:s|ed)?|million|billion|support(?:s|ed|ing)?|innovat\w*|challenge|selected|procure\w*|raise[sd]?|round)\b|\$/i;

/**
 * Defence, security, space and dual-use words (CANDEF scope, P-01). Deliberately narrow: plain
 * "security" (food security), "space" (lab space), "Arctic" and "sovereignty" matched ordinary
 * regional releases in the first live sweep (2026-10-31), so they need a qualifier or are left out.
 */
const SCOPE_SIGNAL =
  /\b(defen[cs]e|military|armed forces|national security|cyber\w*|space[- ](?:agency|sector|industry|based|domain|situational|station|exploration|systems?|technolog\w*)|outer space|spacecraft|satellites?|lunar|quantum|drones?|uncrewed|unmanned|autonomous|robot\w*|sonar|radar|aerospace|NORAD|dual-use|surveillance|munitions?|naval|Regional Defence Investment Initiative)\b/i;

/** Programme names that are ordinary words in lower case ("ideas", "Diana"): matched with their exact case. */
const SCOPE_PROGRAMMES = /\b(IDEaS|DIANA)\b/;

/** True when the text has a defence, security, space or dual-use word. */
export const inScope = (text: string) => SCOPE_SIGNAL.test(text) || SCOPE_PROGRAMMES.test(text);
