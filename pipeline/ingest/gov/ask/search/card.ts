/**
 * Lead cards: the reader-facing view of one company. Every claim carries the government rows (or web
 * pages) behind it, so the card can be checked line by line. Facts the data does not give are listed
 * as unknowns, never filled in. Rendering to Markdown lives here too.
 */
import type { LeadTier } from "../../../../../src/domain/leads/query";
import { foldAccents, type matchedFields } from "../../../../../src/domain/leads/rank";
import type { LeadLine } from "../../../../../src/domain/leads/search";
import { TAG_LABELS } from "../../../../../src/domain/leads/vocabulary";
import type { LeadRow } from "../leadIndex";
import { money } from "../util";
import { LEAD_LABEL, type Answer, type Claim, type Source, type UnknownField } from "./schema";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** One plain sentence for a government row. */
function describeLine(l: LeadLine): string {
  const facts = `${l.department} ${l.kind} (${l.date || "undated"}, ${money(l.value)})`;
  if (l.kind === "contract") return `${facts} in the category "${clip(l.description, 90)}"`;
  const title = l.title ? `, "${clip(l.title, 90)}"` : "";
  return `${facts} under ${clip(l.programme || "an unnamed programme", 80)}${title}`;
}

const RULE_TEXT: Record<string, string> = {
  "1:candef-organization": "is already a CANDEF organization",
  "1:national-defence-grant": "received a National Defence grant or contribution",
  "1:space-agency-grant": "received a Canadian Space Agency grant",
  "1:defence-programme": "received funding under a defence programme",
  "2:strong-category": "has a contract in a defence, space or security equipment category",
  "2:defence-buyer-category":
    "has a National Defence or Space Agency contract for defence-type equipment",
  "3:medium-category": "has National Defence or Space Agency contracts in technical categories",
  "4:defence-text":
    "has a project or contract whose own text mentions a defence, security or space term",
  "B:defence-supplier": "supplies National Defence or the Space Agency (no stronger link found)",
  "C:public-safety-supplier":
    "supplies a public-safety department (RCMP, Correctional Service, CBSA, Public Safety)",
  "D:judge-only": "was judged a possible lead by the triage reader but has no rule evidence",
};

/** City names that differ only in case or accents are one city (MONTRÉAL, Montreal). */
function distinctCities(cities: string[]): string[] {
  const folded = cities.map((c) => foldAccents(c).toLowerCase());
  return cities.filter((_, i) => folded.indexOf(folded[i]!) === i);
}

/** Build a card. Claims are limited to what the stored rows support. */
export function buildCard(
  row: LeadRow,
  lines: readonly LeadLine[],
  matchedOn: ReturnType<typeof matchedFields> = [],
  score = 0,
) {
  /** The government rows as citable sources: three at most. */
  const cite = (from: readonly number[]): Source[] =>
    from.slice(0, 3).map((line) => {
      const { kind, date, department, programme, description, value, ref } = lines[line]!;
      const base = { key: row.key, line, date, department };
      return kind === "grant"
        ? { kind: "gov_grant", ...base, programme, value, ref }
        : { kind: "gov_contract", ...base, category: description, value, ref };
    });
  const linesWhere = (test: (l: LeadLine) => boolean) =>
    lines.flatMap((l, i) => (test(l) ? [i] : []));
  const claims: Claim[] = [];
  const claim = (from: readonly number[], text: string) => {
    if (from.length) claims.push({ text, sources: cite(from) });
  };

  // Why it is on the list: one claim per distinct rule.
  const tierRules = [...new Set(row.tierEvidence.map((e) => e.rule))];
  for (const rule of tierRules) {
    const fired = new Set(row.tierEvidence.filter((e) => e.rule === rule).map((e) => e.line));
    const from = [...fired].filter((line) => line !== null && line < lines.length) as number[];
    if (!from.length) continue;
    const more = from.length > 1 ? ` (and ${count(from.length - 1, "more row")})` : "";
    claim(from, `${RULE_TEXT[rule] ?? rule}: ${describeLine(lines[from[0]!]!)}${more}`);
  }
  if (tierRules.includes("5:large-defence-total"))
    claim(
      linesWhere((l) => l.ownerOrg === "dnd-mdn"),
      `National Defence contracts total ${money(row.dndContractValue)} across ${count(row.contractCount, "contract")} (stored rows shown)`,
    );
  for (const { tag, line, term } of row.tagEvidence.slice(0, 6))
    claim([line], `Topic "${TAG_LABELS[tag]}": the word "${term}" appears in this row`);

  // First appearance and money.
  const dated = linesWhere((l) => !!l.date).sort((a, b) =>
    lines[a]!.date < lines[b]!.date ? -1 : 1,
  );
  const earliest = dated.length ? lines[dated[0]!]!.date : "";
  const before =
    row.firstDate && row.firstDate !== earliest ? ` (the full record starts ${row.firstDate})` : "";
  claim(
    dated.slice(0, 1),
    `Earliest government row held for this company is dated ${earliest}${before}; this is the first appearance in the data, not the founding date`,
  );
  const grants = linesWhere((l) => l.kind === "grant");
  claim(
    grants,
    `${count(row.grantAgreements, "grant agreement")} totalling ${money(row.grantValue)}${row.firstTimeGrantRecipient ? " (first-time recipient)" : ""}; ${count(grants.length, "row")} shown`,
  );
  const contracts = linesWhere((l) => l.kind === "contract");
  claim(
    contracts,
    `${count(row.contractCount, "government contract")} totalling ${money(row.contractValue)}; ${count(contracts.length, "row")} shown`,
  );

  const unknowns: UnknownField[] = [
    { field: "founding year", state: "not_researched" },
    { field: "what the company makes (beyond project titles)", state: "not_researched" },
    { field: "ownership and headquarters", state: "not_researched" },
  ];
  if (!row.provinces.length)
    unknowns.push({
      field: "province",
      state: "unknown",
      note: "contract-only vendor: contract rows carry no address in this data",
    });
  if (row.grantAgreements > 0 && row.firstGrantDate === null)
    unknowns.push({
      field: "first grant date",
      state: "unknown",
      note: "more rows than the profile stores",
    });

  return {
    key: row.key,
    name: row.name,
    location:
      [distinctCities(row.cities).join(", "), row.provinces.join(", ")].filter(Boolean).join(" ") ||
      "location not in the data",
    tier: row.tier as LeadTier,
    tierRules,
    tags: row.tags,
    firstSeen: row.firstDate,
    firstGrantDate: row.firstGrantDate,
    firstTimeGrantRecipient: row.firstTimeGrantRecipient,
    totals: {
      grantCount: row.grantCount,
      contractCount: row.contractCount,
      grantValue: row.grantValue,
      contractValue: row.contractValue,
      dndContractValue: row.dndContractValue,
      csaValue: row.csaValue,
    },
    triage: { verdict: row.verdict, reason: row.reason, judgeSaidNo: row.judgeSaidNo },
    matchedOn,
    score: Math.round(score * 1000) / 1000,
    claims,
    unknowns,
    label: LEAD_LABEL,
  };
}
export type LeadCard = ReturnType<typeof buildCard>;

// ---- Markdown ------------------------------------------------------------------------------------

function sourceMd(s: Source): string {
  if (s.kind === "web") return `[web: ${s.title}](${s.url}) (accessed ${s.accessed})`;
  const [kind, under] =
    s.kind === "gov_grant" ? ["grant", s.programme || "no programme"] : ["contract", s.category];
  return `${kind} \`${s.key}\` line ${s.line} (${s.date}, ${s.department}, ${under}, ${money(s.value)}, ref ${s.ref})`;
}

const claimMd = (c: Claim) =>
  [`- ${c.text}`, ...c.sources.map((s) => `  - source: ${sourceMd(s)}`)].join("\n");

function unknownsMd(unknowns: UnknownField[]): string {
  if (!unknowns.length) return "";
  const each = unknowns.map(
    (u) => `${u.field} (${u.state.replace("_", " ")}${u.note ? `: ${u.note}` : ""})`,
  );
  return `Unknown: ${each.join("; ")}`;
}

export function cardMd(c: LeadCard): string {
  const { totals: t, triage } = c;
  return [
    `### ${c.name} — tier ${c.tier}`,
    `*${LEAD_LABEL}.* ${c.location}. Key \`${c.key}\`.`,
    `First seen in government data: ${c.firstSeen ?? "unknown"}${c.firstTimeGrantRecipient ? "; first-time grant recipient" : ""}. Grants ${money(t.grantValue)} (${t.grantCount}), contracts ${money(t.contractValue)} (${t.contractCount}).${c.tags.length ? ` Tags: ${c.tags.join(", ")}.` : ""}`,
    triage.verdict &&
      `Triage reader (an AI opinion, not evidence): ${triage.verdict}${triage.reason ? ` — ${triage.reason}` : ""}${triage.judgeSaidNo ? " (the reader said no; kept because of the rule evidence)" : ""}.`,
    ...c.claims.map(claimMd),
    unknownsMd(c.unknowns),
  ]
    .filter(Boolean)
    .join("\n");
}

export const answerMd = (a: Answer): string =>
  [
    `## ${a.question}`,
    `*${LEAD_LABEL}.*`,
    "",
    a.summary,
    "",
    ...a.leads.flatMap((l) => [
      `### ${l.name} — tier ${l.tier}`,
      `Key \`${l.key}\`. ${l.whyMatched}`,
      "",
      ...l.claims.map(claimMd),
      "",
      unknownsMd(l.unknowns),
      "",
    ]),
    ...(a.notes.length ? ["### Notes and limits", ...a.notes.map((n) => `- ${n}`), ""] : []),
    ...(a.searchesRun.length
      ? ["### Searches run", ...a.searchesRun.map((s) => `- \`${s}\``), ""]
      : []),
  ].join("\n");
