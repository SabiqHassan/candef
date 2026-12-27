/**
 * Shapes of the leads search's final answer: claims with sources, unknowns, leads. Zod is the
 * source of truth.
 *
 * Rules the shapes enforce (P-36): a claim without a source cannot be built, and a lead is always
 * labelled as an unverified lead from public government data. "Unknown", "not found" and "not
 * researched" are different states and are kept apart.
 */
import { z } from "zod";
import { LeadTier } from "../../../../../src/domain/leads/query";

export const LEAD_LABEL = "Unverified lead from public government data";

const govRow = z.object({
  key: z.string(),
  line: z.number().int().min(0),
  date: z.string(),
  department: z.string(),
  value: z.number(),
  ref: z.string(),
});
const Source = z.discriminatedUnion("kind", [
  govRow.extend({ kind: z.literal("gov_grant"), programme: z.string() }),
  govRow.extend({ kind: z.literal("gov_contract"), category: z.string() }),
  z.object({
    kind: z.literal("web"),
    url: z.string().url(),
    title: z.string(),
    accessed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);
export type Source = z.infer<typeof Source>;

/** A statement shown to a reader. It cannot exist without at least one source. */
export const Claim = z.object({
  text: z.string().min(1),
  sources: z.array(Source).min(1),
});
export type Claim = z.infer<typeof Claim>;

const UnknownField = z.object({
  field: z.string(),
  state: z.enum(["unknown", "not_found", "not_researched"]),
  note: z.string().optional(),
});
export type UnknownField = z.infer<typeof UnknownField>;

export const Answer = z.object({
  question: z.string(),
  /** One to three sentences; every fact in it is also a cited claim of a lead. */
  summary: z.string(),
  leads: z
    .array(
      z.object({
        key: z.string(),
        name: z.string(),
        tier: LeadTier,
        whyMatched: z.string().min(1),
        claims: z.array(Claim).min(1),
        unknowns: z.array(UnknownField),
      }),
    )
    .max(100),
  searchesRun: z.array(z.string()).default([]),
  notes: z.array(z.string()).default([]),
  label: z.literal(LEAD_LABEL),
});
export type Answer = z.infer<typeof Answer>;
