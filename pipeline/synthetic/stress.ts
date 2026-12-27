/**
 * SYNTHETIC STRESS CORPUS: fictional data for scale and robustness testing only.
 *
 * Builds on the demo generator (so every organization, source and amount is fictional, sources use
 * the reserved `example.invalid` domain and the corpus is flagged `isDemo`), then layers the hard
 * cases a real corpus will contain at scale:
 *
 * - renamed companies (a superseded legal name kept as history) and near-identical names declared
 *   distinct (`distinctFrom`);
 * - ownership that changes over time (a parent link that ended, then a new parent);
 * - conflicting evidence (two approved headquarters values, shown as "Sources disagree");
 * - duplicate evidence (the same source and locator cited twice);
 * - incomplete records (undisclosed amounts, unknown currencies, disclosure rows without a total);
 * - records that must never publish: `proposed` and `rejected` assertions, rounds and agreements;
 * - other transfer payments (a distinct agreement family);
 * - hub organizations: one investor in a large share of all rounds and one department with
 *   agreements across a large share of companies.
 *
 * Approvals here are synthetic fixture reviews from `sealDemoCorpus` (reviewer "demo-fixture"); they
 * are not owner approvals, and the compiler refuses them outside demo/synthetic builds.
 *
 * Output never goes to public/: `bench/stress/build.ts` writes it under the gitignored `.stress/`
 * folder, which only the `stress` Vite mode serves.
 */
import type { Assertion, Corpus, Evidence, Source } from "../../src/domain/schema/corpus";
import { sealDemoCorpus } from "../compile/hash";
import { generateDemoCorpus } from "../demo/generate";
import { originalRow, party, random, recorder, TODAY } from "../demo/records";

/** What a twin company copies from the company it resembles. */
const TWIN_FACTS = new Set([
  "eligibility",
  "classified_as",
  "hq_location",
  "legal_name",
  "description",
]);

export function generateStressCorpus({
  companies,
  seed = 4242,
}: {
  companies: number;
  seed?: number;
}) {
  const corpus: Corpus = generateDemoCorpus({ companies, seed });
  const { rand, chance, pick } = random(seed + 1);
  const { nextId, count, provenance, addSource, addAssertion, addAgreement } = recorder(
    corpus,
    "stress",
    6,
  );

  const factsOf = new Map<string, Assertion[]>();
  for (const a of corpus.assertions)
    if (a.verification === "verified")
      factsOf.set(a.subjectId, [...(factsOf.get(a.subjectId) ?? []), a]);
  const fact = (orgId: string, predicate: Assertion["predicate"]) =>
    factsOf.get(orgId)?.find((a) => a.predicate === predicate);
  const ofKind = (kind: string) => corpus.organizations.filter((o) => o.kind === kind);
  const included = ofKind("company");
  const parents = ofKind("corporate");
  const departments = ofKind("government_body");
  const hubInvestor = ofKind("investor_firm")[0]!;
  const hubDepartment = departments[0]!;

  /** Ids of the hard cases (checked by tests and the browser harness). */
  const manifest = {
    /** Records that must never reach a published snapshot. */
    unpublishable: [] as string[],
    /**
     * Distinctive text that appears only in unpublishable records and in the titles of sources cited
     * only by them. None of it may appear anywhere in a published snapshot.
     */
    leakMarkers: [
      "Proposedville",
      "Series Z (unreviewed)",
      "Unreviewed contract lead",
      "Unreviewed lead",
      "Rejected lead",
      "Unreviewed financing lead",
    ],
    renamed: [] as string[],
    twins: [] as [string, string][],
    disputedHq: [] as string[],
    hubInvestor: hubInvestor.id,
    hubDepartment: hubDepartment.id,
    otherTransfers: [] as string[],
    /** Companies with hundreds of agreements (large suppliers): the heaviest dossiers. */
    heavyCompanies: [] as string[],
  };

  const source = (title: string, kind: Source["kind"] = "company_release") => {
    const number = count() + 1;
    return addSource(kind, "Synthetic publisher", `${title} (synthetic)`, null, {
      url: `https://example.invalid/stress/${number}`,
      originGroup: `og:stress-${number}`,
    });
  };
  const evidence = (
    sourceId: string,
    locator = "synthetic record",
    locatorQuality: Evidence["locatorQuality"] = "body",
  ): Evidence => ({ sourceId, locator, locatorQuality });

  // ---- Renamed companies: the old legal name is superseded history, the new one is current ----
  for (const c of included) {
    if (!chance(0.05)) continue;
    const current = fact(c.id, "legal_name")!;
    current.supersedes = addAssertion(
      c.id,
      "legal_name",
      `${String(current.value).replace(/ Inc\.$/, "")} Systems Ltd.`,
      [evidence(source("Registry extract", "registry"))],
      { verification: "superseded", validTo: "2021-06" },
    );
    current.validFrom = "2021-06";
    manifest.renamed.push(c.id);
  }

  // ---- Near-identical names declared distinct ----------------------------------------------
  const twinsWanted = Math.max(2, Math.round(included.length * 0.01));
  for (let i = 0; i < twinsWanted; i++) {
    const original = pick(included);
    const twin = {
      ...original,
      id: nextId("org"),
      slug: `${original.slug}-tech`,
      name: `${original.name} Tech`,
      distinctFrom: [original.id],
    };
    if (corpus.organizations.some((o) => o.slug === twin.slug)) continue;
    corpus.organizations.push(twin);
    const website = source("Company website");
    for (const { predicate, value, primary, epistemic } of factsOf.get(original.id)!)
      if (TWIN_FACTS.has(predicate))
        addAssertion(
          twin.id,
          predicate,
          predicate === "legal_name" ? `${String(value)} Tech` : value,
          [evidence(website, `section ${predicate}`)],
          { primary, epistemic },
        );
    original.distinctFrom = [twin.id];
    manifest.twins.push([original.id, twin.id]);
  }

  // ---- Ownership that changes over time ------------------------------------------------------
  for (const c of included) {
    if (!chance(0.02)) continue;
    const [first, second] = [pick(parents), pick(parents)];
    if (first.id === second.id) continue;
    addAssertion(c.id, "subsidiary_of", first.id, [evidence(source("Parent release"))], {
      validFrom: "2016",
      validTo: "2020-03",
    });
    addAssertion(c.id, "subsidiary_of", second.id, [evidence(source("Acquirer release"))], {
      validFrom: "2020-03",
    });
  }

  // ---- Conflicting and duplicate evidence ----------------------------------------------------
  for (const c of included) {
    if (chance(0.03)) {
      const hq = fact(c.id, "hq_location")?.value as { city: string | null } | undefined;
      if (hq) {
        addAssertion(c.id, "hq_location", { ...hq, city: `${hq.city ?? "Unknown"} East` }, [
          evidence(source("Company profile page"), "address block"),
        ]);
        manifest.disputedHq.push(c.id);
      }
    }
    if (chance(0.03)) {
      const cited = evidence(source("Company newsroom"), "para 1");
      addAssertion(c.id, "description", "Synthetic description cited twice.", [cited, cited]);
    }
  }

  // ---- Records that must never publish -------------------------------------------------------
  for (const c of included) {
    if (chance(0.05))
      manifest.unpublishable.push(
        addAssertion(
          c.id,
          "hq_location",
          { city: "Proposedville", region: null, province: "ON", country: "CA" },
          [evidence(source("Unreviewed lead"))],
          { verification: "proposed" },
        ),
      );
    if (chance(0.02))
      manifest.unpublishable.push(
        addAssertion(c.id, "founded_year", 1901, [evidence(source("Rejected lead"))], {
          verification: "rejected",
        }),
      );
    if (chance(0.03)) {
      const id = nextId("fin");
      corpus.rounds.push({
        id,
        companyId: c.id,
        eventState: "reported",
        roundLabelAsStated: "Series Z (unreviewed)",
        stage: null,
        instrument: "unknown",
        proceeds: "unknown",
        participantsCompleteness: "unknown",
        disclosures: [],
        participations: [],
        ...provenance(
          [evidence(source("Unreviewed financing lead"))],
          chance(0.5) ? "proposed" : "rejected",
        ),
      });
      manifest.unpublishable.push(id);
    }
  }

  // ---- Hubs: one investor in many rounds, one department with many agreements ---------------
  for (const r of corpus.rounds) {
    if (r.verification !== "verified" || !chance(0.3)) continue;
    if (r.participations.some((p) => p.investorId === hubInvestor.id)) continue;
    r.participations.push({
      reportedName: hubInvestor.name,
      investorId: hubInvestor.id,
      vehicleId: null,
      role: "participant",
      disclosureIds: [],
      ...provenance(r.evidence),
    });
  }
  const amount = () => String(50_000 + Math.floor(rand() * 900_000));
  const hubDataset = source("Disclosure dataset (hub department)", "gov_dataset");
  for (const c of included) {
    if (!chance(0.5)) continue;
    const id = nextId("agr");
    const contract = chance(0.5);
    addAgreement({
      id,
      family: contract ? "procurement" : "grant_contribution",
      type: contract ? "contract_award" : "contribution",
      title: "Hub department agreement",
      externalIds: [{ system: "stress-ref", value: `HUB-${count()}` }],
      parties: [
        party(hubDepartment, contract ? "buyer" : "funder"),
        party(c, contract ? "prime" : "recipient"),
      ],
      disclosureRows: [
        {
          ...originalRow("2025-2026-Q1", amount()),
          // Some rows state no total: a gap, never a zero.
          totalValue: chance(0.05) ? null : amount(),
        },
      ],
      announcedOn: "2025",
      evidence: [evidence(hubDataset, `row ${count()}`)],
    });
  }

  // ---- Heavy companies: large suppliers with hundreds of agreements across departments -------
  for (const c of included.slice(0, 3)) {
    manifest.heavyCompanies.push(c.id);
    const dataset = source("Disclosure dataset (large supplier)", "gov_dataset");
    for (let k = 0; k < 300; k++) {
      const id = nextId("agr");
      const year = `20${10 + (k % 15)}`;
      const original = originalRow(`${year}-Q1`, String(25_000 + k * 1_000), null);
      const disclosureRows = [original];
      const rowEvidence = [evidence(dataset, `row ${count()}-a`, "metadata")];
      if (k % 4 === 0) {
        disclosureRows.push({
          ...original,
          reportingPeriod: `${year}-Q3`,
          instrument: "amendment",
          amendmentValue: "-5000",
          totalValue: String(20_000 + k * 1_000),
        });
        rowEvidence.push(evidence(dataset, `row ${count()}-b`, "metadata"));
      }
      addAgreement({
        id,
        family: "procurement",
        type: "contract_award",
        title: `Support services task ${k + 1}`,
        externalIds: [{ system: "stress-ref", value: `HEAVY-${count()}` }],
        parties: [party(departments[k % departments.length]!, "buyer"), party(c, "prime")],
        disclosureRows,
        announcedOn: year,
        evidence: rowEvidence,
      });
    }
  }

  // ---- Other transfer payments and unpublishable agreements ---------------------------------
  for (const c of included) {
    if (chance(0.02)) {
      const id = nextId("agr");
      addAgreement({
        id,
        family: "other_transfer",
        type: "other_transfer_payment",
        sourceClassification: {
          system: "stress:agreement_type",
          code: "O",
          label: "Other transfer payment",
        },
        title: "Synthetic other transfer",
        parties: [party(hubDepartment, "funder"), party(c, "recipient")],
        disclosureRows: [originalRow("amendment 0 (2024-04-01)", "2500000")],
        repayability: "unknown",
        startOn: "2024-04-01",
        evidence: [evidence(source("Other transfer disclosure"))],
      });
      manifest.otherTransfers.push(id);
    }
    if (chance(0.02)) {
      const id = nextId("agr");
      addAgreement({
        ...corpus.agreements.at(-1)!,
        id,
        family: "procurement",
        type: "contract_award",
        sourceClassification: null,
        title: "Unreviewed contract lead",
        parties: [party(hubDepartment, "buyer"), party(c, "prime")],
        verification: chance(0.5) ? "proposed" : "rejected",
        evidence: [evidence(source("Unreviewed contract lead"))],
      });
      manifest.unpublishable.push(id);
    }
  }

  return { corpus: sealDemoCorpus(corpus, TODAY), manifest };
}
