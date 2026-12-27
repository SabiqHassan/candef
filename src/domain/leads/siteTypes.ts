/** What the site needs of the lead-search data file at run time (its schemas are in siteData.ts). */
import type { SiteLine } from "./siteData";

export const LEADS_FILE_VERSION = 2;
export const LEADS_LABEL = "Unverified leads from public government data";

/** Plain-words reasons for the tier rules, shown on a lead (`tierEvidence[].rule`). */
const RULE_TEXT: Record<string, string> = {
  "1:candef-organization": "Already a CANDEF organization record",
  "1:national-defence-grant": "Received a grant or contribution from National Defence",
  "1:defence-programme": "Funded through a defence programme (IDEaS, RDII, SADI or similar)",
  "1:space-agency-grant": "Received a Canadian Space Agency grant",
  "2:strong-category": "Federal contract in a defence-type goods or services category",
  "2:defence-buyer-category":
    "Contract for equipment a defence buyer typically orders (radio, electronics)",
  "3:medium-category": "National Defence or Space Agency contract in a technical category",
  "4:defence-text": "Defence, security or space wording in a project title or description",
  "5:large-defence-total": "National Defence contracts totalling CA$10 million or more",
  "B:defence-supplier": "Ordinary National Defence or Space Agency supplier",
  "C:public-safety-supplier": "Ordinary public-safety supplier",
  "D:judge-only": "Flagged by the AI judge only; no rule evidence",
};
export const ruleText = (rule: string) => RULE_TEXT[rule] ?? rule;

/**
 * Link to the government's own record of a row, so a reader can check it. Open-data portal pattern:
 * grants `/grants/record/<owner>,<ref>,current`; contracts `/contracts/record/<owner>,<ref>`.
 * Amendment suffixes ("…#1", "…;amendment_number=1") are dropped: the portal keys on the reference.
 */
export function recordUrl(line: Pick<SiteLine, "kind" | "ownerOrg" | "ref">): string | null {
  const ref = line.ref.split(/[;#]/)[0]!.trim();
  if (!ref || !line.ownerOrg) return null;
  const id = encodeURIComponent(`${line.ownerOrg},${ref}`);
  return `https://search.open.canada.ca/${line.kind}s/record/${id}${line.kind === "grant" ? "%2Ccurrent" : ""}`;
}
