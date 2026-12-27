/**
 * Plain-words verification basis for a published record (docs/VERIFICATION.md section 6).
 * Shown in citation cards and the dossier's evidence list, with the date the check ran.
 */
import type { Evidence, Review, Source } from "../../src/domain/schema/corpus";
import type { VerificationView } from "../../src/domain/schema/snapshot";

/** The row reference in a dataset locator ("ref_number=…" or "reference_number=…"), if any. */
function rowReference(locator: string): string | undefined {
  const reference = /(?:^|;)(?:reference_number|ref_number)=([^;]+)/.exec(locator)?.[1];
  try {
    return reference && decodeURIComponent(reference);
  } catch {
    return reference;
  }
}

export function verificationView(
  recordId: string,
  { at, basis }: Review,
  evidence: Evidence[],
  sources: Map<string, Source>,
): VerificationView {
  const cited = evidence.map((e) => sources.get(e.sourceId)).filter((s) => !!s);
  const first = cited[0];
  if (first && cited.every((s) => s.kind === "licensed_database"))
    return {
      kind: "licensed",
      at,
      label: `Reported by ${first.publisher} (licensed); original source not found`,
    };
  const against = first ? ` against ${first.publisher}` : "";
  const label = {
    tier1_dataset_match: () => {
      const dataset = recordId.startsWith("agr_tbs_c_") ? "contracts" : "grants";
      const row = evidence.map((e) => rowReference(e.locator)).find(Boolean);
      return `Matches the federal ${dataset} dataset${row ? `, row ${row}` : ""}, checked ${at}`;
    },
    tier2_source_check: () =>
      `Confirmed in ${first ? `${first.publisher}'s ${first.title}` : "a saved copy of the source"}; independently re-found, checked ${at}`,
    // Never "reviewed by the owner": the owner accepted the batch, the checks verified the record.
    policy_clearance: () =>
      `Passed CANDEF's verification checks${against}; batch accepted by the owner ${at}`,
    owner_judgement: () => "CANDEF assessment, reviewed by the owner",
    owner_record: () => `Reviewed by the owner${against}`,
  };
  const kind = basis?.kind ?? "owner_record";
  return { kind, at, label: label[kind]() };
}
