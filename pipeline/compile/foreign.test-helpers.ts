import type { Agreement, Corpus, Organization } from "../../src/domain/schema/corpus";
import { generateDemoCorpus } from "../demo/generate";
import { party, recorder, statement } from "../demo/records";
import { compile } from "./compile";

/** Entirely fictional; used only by compiler and rendered UI tests. */
export function foreignFixture(): { corpus: Corpus; agreement: Agreement; companyId: string } {
  const corpus = generateDemoCorpus({ companies: 5 });
  const companyId = compile(corpus, { today: "2026-10-16" }).snapshot!.organizations.find(
    (o) => o.scope === "universe",
  )!.id;
  const { addSource, addAssertion, addAgreement } = recorder(corpus, "demo", 5);
  const publicBody = (id: string, name: string) => {
    const slug = name.toLowerCase().replaceAll(" ", "-");
    const kind = "government_body";
    const body: Organization = { id, name, slug, kind, isDemo: true, mergedInto: null };
    corpus.organizations.push(body);
    return body;
  };
  const agency = publicBody("org_fictional_foreign", "Fictional Foreign Agency");
  publicBody("org_fictional_unrelated_foreign", "Fictional Unrelated Agency");
  addSource("gov_disclosure", agency.name, "Fictional award notice", null, {
    id: "src_fictional_foreign",
    tier: "T1",
    url: "https://example.invalid/fictional-foreign-award",
  });
  const evidence = [
    {
      sourceId: "src_fictional_foreign",
      locator: "award notice, sections 1 and 2",
      locatorQuality: "body" as const,
    },
  ];
  const country = { city: null, region: null, province: null, country: "US" };
  addAssertion(agency.id, "hq_location", country, evidence, {
    id: "asr_fictional_foreign_country",
  });
  const value = {
    amount: "123456",
    currency: "USD",
    disclosure: "disclosed" as const,
    asStated: "USD 123456",
  };
  corpus.agreements = [];
  addAgreement({
    id: "agr_fictional_foreign",
    title: "Fictional orbital research award",
    family: "procurement",
    type: "contract_award",
    currency: "USD",
    externalIds: [{ system: "fictional-agency:award", value: "FICT-001" }],
    parties: [
      party(agency, "buyer"),
      party(
        corpus.organizations.find((o) => o.id === companyId)!,
        "prime",
      ),
    ],
    valueStatements: [statement(value, "awarded", evidence)],
    evidence,
  });
  return { corpus, agreement: corpus.agreements[0]!, companyId };
}
