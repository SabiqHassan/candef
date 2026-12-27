/**
 * Candidate discovery for the next research batch, from T1 government data only (never from search
 * results). Streams the local TBS grants and contracts files once and writes, per organization, the
 * defence-relevant evidence found, so a human or agent can choose whom to research next.
 *
 *   npx tsx scripts/research/discover-defence-recipients.ts [--data research-cache/gov-data/<date>]
 *
 * Writes research-cache/discovery/defence-recipients-<date>.json (gitignored). Read-only; it reads
 * the CSV with the importer's reader and changes nothing in research/ or in the importer.
 *
 * Evidence counted per recipient (grouped by business number when the rows have one, else by exact
 * name plus postal area, which is the project's identity rule):
 *   - defence-program contributions: program names containing "defence", IDEaS or RDII;
 *   - National Defence contracts (owner_org dnd-mdn) with a vendor postal area.
 * Individuals (recipient_type P) and government bodies are skipped.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readColumns } from "../../pipeline/ingest/gov/csv";
import { sourceColumns } from "../../pipeline/ingest/gov/tbs";
import { datasetFlag, increment, runAsScript } from "../../pipeline/ingest/gov/util";

const newGroup = (businessNumber: string | null) => ({
  businessNumber,
  names: {} as Record<string, number>,
  postal: new Set<string>(),
  cities: new Set<string>(),
  provinces: new Set<string>(),
  defenceGrants: [] as { value: number; [detail: string]: unknown }[],
  dndContracts: [] as { value: number; [detail: string]: unknown }[],
});
const groups = new Map<string, ReturnType<typeof newGroup>>();
function groupFor(bn: string | null, name: string, postal: string) {
  const key = bn ? `bn:${bn}` : `n:${norm(name)}|${postal}`;
  const group = groups.get(key) ?? newGroup(bn);
  groups.set(key, group);
  increment(group.names, name);
  if (postal) group.postal.add(postal);
  return group;
}

/** Part of the stored group keys, so accents stay word breaks here. */
const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const withoutLegalForm = (name: string) =>
  norm(norm(name).replace(/\b(inc|ltd|limited|corp|corporation|incorporated|ltee)\b/g, ""));
/** Bilingual cells read "English|French". */
const english = (cell: string) => cell.split("|")[0]!.trim();
const postalArea = (code: string) => code.replace(/\s/g, "").slice(0, 3).toUpperCase();

/** Contributions from defence programs. */
function addGrant(cell: (column: string) => string): void {
  const program = cell("prog_name_en");
  const name = english(cell("recipient_legal_name"));
  if (!/defence|defense|ideas|rdii|dnd/i.test(program)) return;
  if (["P", "G"].includes(cell("recipient_type")) || !name) return;
  const bn = cell("recipient_business_number").replace(/\D/g, "").slice(0, 9) || null;
  const group = groupFor(bn, name, postalArea(english(cell("recipient_postal_code"))));
  const city = english(cell("recipient_city"));
  if (city) group.cities.add(city);
  const province = english(cell("recipient_province"));
  if (province) group.provinces.add(province);
  group.defenceGrants.push({
    ref: `${cell("ref_number")};amendment_number=${cell("amendment_number")}`,
    program,
    value: Number(cell("agreement_value")),
    start: cell("agreement_start_date"),
    dept: cell("owner_org"),
  });
}
/** National Defence vendors with a postal area. */
function addContract(cell: (column: string) => string): void {
  const name = cell("vendor_name").trim();
  const postal = postalArea(cell("vendor_postal_code"));
  if (cell("owner_org") !== "dnd-mdn" || !name || !/^[A-Z]\d[A-Z]$/.test(postal)) return;
  groupFor(null, name, postal).dndContracts.push({
    ref: cell("reference_number"),
    value: Number(cell("contract_value")),
    date: cell("contract_date"),
    desc: cell("description_en").trim().slice(0, 60),
  });
}

/** Companies already in research/ (by BN and by normalised name), so they are not proposed twice. */
function knownCompanies() {
  const directory = resolve("research", "orgs");
  const text = readdirSync(directory)
    .map((file) => readFileSync(join(directory, file), "utf8"))
    .join("\n");
  const all = (pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]!);
  return {
    numbers: new Set(all(/value:\s*\{\s*system:\s*cra-bn,\s*value:\s*"?(\d{9})/g)),
    names: new Set(
      [
        ...all(/^\s+name:\s*"?([^"\n]+)"?/gm),
        ...all(/predicate: legal_name\s*\n\s+value:\s*"?([^"\n]+)"?/g),
      ].map(withoutLegalForm),
    ),
  };
}

runAsScript(import.meta.url, async (args) => {
  const data = datasetFlag(args);
  const read = async (file: string, columns: readonly string[], add: typeof addGrant) => {
    for await (const row of readColumns(join(data, file), columns))
      add((column) => row[column] ?? "");
  };
  const grantColumns = [...sourceColumns.grants, "recipient_city", "recipient_province"];
  await read("grants.csv", grantColumns, addGrant);
  await read("contracts.csv", sourceColumns.contracts, addContract);
  const known = knownCompanies();
  const total = (entries: { value: number }[]) =>
    Math.round(entries.reduce((sum, entry) => sum + entry.value, 0));
  const found = [...groups].map(([key, group]) => {
    const name = Object.entries(group.names).sort(([, a], [, b]) => b - a)[0]![0];
    return {
      key,
      name,
      businessNumber: group.businessNumber,
      postalAreas: [...group.postal],
      cities: [...group.cities].slice(0, 3),
      provinces: [...group.provinces],
      alreadyInResearch:
        known.numbers.has(group.businessNumber ?? "") || known.names.has(withoutLegalForm(name)),
      defenceGrantCount: group.defenceGrants.length,
      defenceGrantTotal: total(group.defenceGrants),
      dndContractCount: group.dndContracts.length,
      dndContractTotal: total(group.dndContracts),
      defenceGrants: group.defenceGrants.slice(0, 6),
      dndContracts: group.dndContracts.slice(0, 6),
    };
  });
  const directory = resolve("research-cache", "discovery");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `defence-recipients-${basename(data)}.json`);
  writeFileSync(file, JSON.stringify(found));
  const fresh = found.filter((company) => !company.alreadyInResearch);
  console.log(
    `${found.length} organizations with defence-program grants or National Defence contracts; ${fresh.length} not yet in research/ → ${file}`,
  );
});
