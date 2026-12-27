/**
 * The static data behind the site's lead search, as the page holds it once everything has loaded
 * (packed.ts says how it is stored in files). It is checked against these schemas when it is
 * written. The site imports only the types: zod evaluates code at start-up, which the site's
 * content-security policy forbids.
 *
 * Leads are UNVERIFIED lines from public government data; nothing here is a CANDEF fact, and
 * nothing here comes from `research/`.
 */
import { z } from "zod";
import { LeadTier } from "./query";
import { LEADS_FILE_VERSION, LEADS_LABEL } from "./siteTypes";
import { TAG_IDS } from "./vocabulary";

const tags = z.array(z.enum(TAG_IDS));
const names = z.array(z.string());

const SiteLine = z.object({
  kind: z.enum(["grant", "contract"]),
  date: z.string(),
  department: z.string(),
  /** Department code in the open-data portal (for example dnd-mdn); used to link the record. */
  ownerOrg: z.string(),
  /** Grants: the programme. Contracts: empty (the category is in `description`). */
  programme: z.string(),
  title: z.string(),
  /** Grants: the project description. Contracts: the goods or services category. Trimmed. */
  description: z.string(),
  value: z.number(),
  ref: z.string(),
  /** Topic tags this row supports (precomputed; the keyword lists stay in the pipeline). */
  tags,
});
export type SiteLine = z.infer<typeof SiteLine>;

const SiteLead = z.object({
  key: z.string(),
  name: z.string(),
  otherNames: names,
  businessNumber: z.string().nullable(),
  cities: names,
  /** Two-letter province or territory codes; contract-only vendors have none. */
  provinces: names,
  tier: LeadTier,
  tags,
  /** First and last appearance in government data. NOT the founding date. */
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  firstGrantDate: z.string().nullable(),
  firstTimeGrantRecipient: z.boolean(),
  grantAgreements: z.number(),
  grantCount: z.number(),
  contractCount: z.number(),
  grantValue: z.number(),
  contractValue: z.number(),
  dndContractValue: z.number(),
  csaValue: z.number(),
  /** The triage judge's one-line reason (an AI judgement, shown as such). */
  reason: z.string(),
  judgeSaidNo: z.boolean(),
  /** Tier rules that fired; `line` indexes `lines` (null for company-level rules). */
  tierEvidence: z.array(z.object({ rule: z.string(), line: z.number().nullable() })),
  /** The stored government rows behind the lead (at most ten; the company may have more). */
  lines: z.array(SiteLine),
});
export type SiteLead = z.infer<typeof SiteLead>;

export const LeadsFileSchema = z.object({
  format: z.literal("candef-leads"),
  version: z.literal(LEADS_FILE_VERSION),
  label: z.literal(LEADS_LABEL),
  meta: z.object({
    /** The government data release the leads were built from (YYYY-MM-DD). */
    dataDate: z.string(),
    generatedAt: z.string(),
    tiers: z.array(LeadTier),
    count: z.number(),
    /** Fictional demonstration data (the demo build); never real companies. */
    isDemo: z.boolean(),
    sources: names,
    licence: z.string(),
  }),
  leads: z.array(SiteLead),
});
export type LeadsFile = z.infer<typeof LeadsFileSchema>;
