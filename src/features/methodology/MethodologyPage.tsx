import { useData } from "../../app/DataContext";
import { STATE_LABEL, formatAmount } from "../../domain/format";
import type { FieldState } from "../../domain/schema/snapshot";
import { Columns, plural, TOPIC_LABEL } from "../../ui/facts";
import { Page, Section } from "../../ui/Page";
import { StateNote } from "../../ui/provenance";
import { FEW_LINES } from "../explorer/sceneData";
import styles from "./methodology.module.css";

/** The one contact address authorized for public display (owner decision P-33). */
const CORRECTIONS_EMAIL = "sabiqhassan1234@gmail.com";

const STATE_EXPLAINED: Record<FieldState, string> = {
  verified:
    "Checked by a reviewer against a source that was actually read. Click the source tag to see it.",
  unconfirmed:
    "Something was reported, but it has not been verified. CANDEF withholds the value rather than show an unchecked number.",
  undisclosed:
    "The event is documented, but the amount or term was never made public. CANDEF never estimates it.",
  not_found:
    "Researched in the listed sources and nothing was found, as of the date shown. It may still exist elsewhere.",
  not_researched: "Nobody has looked yet. This says nothing about whether the information exists.",
  disputed:
    "Reviewed sources disagree. Every value is shown with its source until the conflict is resolved.",
  withheld:
    "Verified, but every source behind it is licensed and does not allow sharing outside the licence. It appears only in the private edition.",
};

const QUALITY_LABEL: Record<string, string> = {
  "possible-duplicate-round": "possible duplicate funding rounds",
  "row-arithmetic": "contract disclosures whose amendments do not add up",
  "cross-dataset-duplicate": "contracts possibly listed in two datasets",
  "no-party-of-record-counterparty": "agreements without a documented buyer or funder",
  "stale-research": "research topics past their review date",
  "consortium-attribution": "consortium awards attributed to one company",
};

export function MethodologyPage() {
  const { snap } = useData();
  const c = snap.coverage;
  const { otherTransfers } = c.agreements;
  const stats: [number, string][] = [
    [c.companiesDiscovered, "companies discovered"],
    [c.eligibilityDecided, `with an eligibility decision; ${c.inUniverse} are in the universe`],
    [
      c.researchedByTopic.financing?.researched ?? 0,
      "in the universe with financing researched (all topics in the table below)",
    ],
    [
      c.financing.roundsWithResolvedAmount,
      `of ${c.financing.roundsKnown} verified rounds have a disclosed amount`,
    ],
  ];
  return (
    <Page label="Coverage and method" className={styles.page}>
      <h1>Coverage and method</h1>
      {snap.meta.isDemo && !snap.meta.preview && (
        <p className={styles.demo}>
          This build runs on <strong>fictional demonstration data</strong>. Every company, investor,
          government body, amount and source is invented to exercise the product. The verified
          research pilot replaces it with real, sourced records.
        </p>
      )}

      <Section title="What the dataset covers">
        <p className="small">
          Coverage is reported as four separate numbers, never as one percentage: how many companies
          were found, how many have an eligibility decision, which topics were researched, and how
          much researched financing is disclosed.
        </p>
        <ol className={styles.stats} aria-label="Four coverage numbers">
          {stats.map(([value, label], i) => (
            <li key={label} className={styles.stat}>
              <span className="muted tiny">{i + 1}</span>
              <span className="num">{value}</span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
        <p className="small">
          Outside the universe: {c.notInUniverse.excluded} excluded, {c.notInUniverse.undecided}{" "}
          without a decision yet, and {c.notInUniverse.awaitingEvidence} included in principle but
          awaiting headquarters or classification evidence. Records: {c.agreements.procurement}{" "}
          procurement contracts, {c.agreements.grants} grants and contributions
          {otherTransfers ? `, ${plural(otherTransfers, "other transfer payment")}` : ""}.
        </p>
        {c.quality && Object.keys(c.quality).length > 0 && (
          <p className="small" data-testid="quality-flags">
            Open data-quality flags, each waiting for a human check:{" "}
            {Object.entries(c.quality)
              .map(([check, n]) => `${n} ${QUALITY_LABEL[check] ?? check}`)
              .join("; ")}
            .
          </p>
        )}
        <table className={styles.table}>
          <caption>Research completed, by topic, for companies in the universe</caption>
          <Columns names={["Topic", "Researched", "Not yet researched"]} />
          <tbody>
            {Object.entries(c.researchedByTopic).map(([topic, v]) => (
              <tr key={topic}>
                <th scope="row">
                  {topic in TOPIC_LABEL ? TOPIC_LABEL[topic as keyof typeof TOPIC_LABEL] : topic}
                </th>
                <td className="num">{v.researched}</td>
                <td className="num">{v.notResearched}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small">
          {c.isPilotSample
            ? "These counts describe the dataset, not the whole Canadian market. A pilot sample is not market coverage."
            : ""}{" "}
          Private-company financing is often undisclosed, so disclosed totals understate actual
          capital raised.
        </p>
      </Section>

      <Section title="Who is included">
        <p>
          A company enters the universe only when it has a documented Canadian headquarters and a
          documented reason for a defence-adjacent or dual-use classification. General environmental
          monitoring or a speculative defence application is not enough. Weapons manufacturers are
          in scope; coverage stays at company-level business information.
        </p>
        <p>
          Foreign-owned Canadian subsidiaries, acquired companies and public companies are included
          and labelled. Foreign companies, investors and government bodies appear only as context
          for a documented relationship.
        </p>
      </Section>

      <Section title="How to read a value">
        <dl className={styles.states}>
          {(Object.keys(STATE_LABEL) as FieldState[]).map((s) => (
            <div key={s}>
              <dt>
                <StateNote state={s} />
              </dt>
              <dd>{STATE_EXPLAINED[s]}</dd>
            </div>
          ))}
        </dl>
        <h3>Source tags</h3>
        <p>
          <span className="num">T1</span> official records, <span className="num">T2</span>{" "}
          first-party statements, <span className="num">T3</span> independent reporting. Articles
          repeating the same announcement count as one source. Anonymously sourced financial figures
          are never published.
        </p>
      </Section>

      <Section title="Money rules">
        <ul className={styles.rules}>
          <li>
            Successive closes, extensions or revisions of one round are never added together; the
            latest stated round total is used.
          </li>
          <li>A firm and the fund it invests through count as one investor.</li>
          <li>Totals are shown per currency and never converted.</li>
          <li>
            A consortium contract's total is not attributed to a member unless its share is
            disclosed.
          </li>
          <li>
            Contract values distinguish award, amended total and maximum potential value. Amendments
            can reduce a contract.
          </li>
          <li>Grants and contributions are funding, not purchases; a funder is not a customer.</li>
          <li>
            "Other transfer payments" are a separate category in the government disclosure data:
            neither a grant or contribution nor a purchase. They are listed apart, labelled with the
            source's own classification, never drawn as relationship lines, and their value is the
            amount stated in the agreement record, not a confirmed payment.
          </li>
        </ul>
      </Section>

      <Section title="What the network shows">
        <p>{snap.graph.layout.distanceMeaning}</p>
        <p>
          Lines are drawn only for documented relationships, each from an investor or government
          body to a company. A view with more than {FEW_LINES} relationships starts with lines to
          sectors instead, to stay readable; zooming in shows the companies. The Government view
          draws procurement contracts of {formatAmount(snap.meta.thresholdCad, "CAD")} or more;
          smaller ones are listed in company dossiers. Selecting any company or institution shows
          every documented relationship it has.
        </p>
      </Section>

      <section aria-labelledby="corrections-heading">
        <h2 id="corrections-heading">Corrections and takedowns</h2>
        <p>
          If a value is wrong, a source has changed, or you want information about you or your
          company reviewed or removed, write to{" "}
          <a href={`mailto:${CORRECTIONS_EMAIL}`}>{CORRECTIONS_EMAIL}</a>. Every request is
          acknowledged within five business days; significant factual, legal or privacy concerns are
          handled urgently, and a retracted record stops being published on the next build.
        </p>
      </section>
    </Page>
  );
}
