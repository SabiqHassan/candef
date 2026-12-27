import type { ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import { useData } from "../../app/DataContext";
import {
  BASIS_LABEL,
  formatMoney,
  formatPartialDate,
  formatFinancingSummary,
} from "../../domain/format";
import { companyClaims, financingCitations } from "../../domain/claims";
import { governmentJurisdiction } from "../../domain/government";
import type { AgreementView, OrgView, RoundView } from "../../domain/schema/snapshot";
import { Page, Section } from "../../ui/Page";
import { safeHref } from "../../domain/url";
import {
  CitationChips,
  DemoTag,
  EvidenceChips,
  FactRow,
  FactValue,
  isFictional,
  LocatorText,
  StateNote,
  tierLabel,
  verificationLabels,
} from "../../ui/provenance";
import {
  Classification,
  Columns,
  HeadquartersRow,
  ListingRow,
  MARKET_LABEL,
  NothingListed,
  ofFamily,
  roundAmount,
  TOPIC_LABEL,
  TOPICS,
} from "../../ui/facts";
import { explorerReturn } from "../explorer/explorerState";
import styles from "./dossier.module.css";

const IDENTIFIER_LABEL: Record<string, string> = {
  "corporations-canada": "Federal corporation number",
  "cra-bn": "Business number",
  "tbs-owner-org": "TBS department code",
};

const JURISDICTIONS = {
  all: "All jurisdictions",
  canadian: "Canadian government",
  foreign: "Foreign government",
  unknown: "Jurisdiction unknown",
};
type Jurisdiction = keyof typeof JURISDICTIONS;

const AGREEMENT_TABLES: { family: AgreementView["family"]; title: string; note?: string }[] = [
  { family: "procurement", title: "Procurement contracts" },
  {
    family: "grant_contribution",
    title: "Grants and contributions",
    note: "Funding agreements; the funder is not a customer.",
  },
  {
    family: "other_transfer",
    title: "Other transfer payments",
    note: "Other transfer payments are neither a grant or contribution nor a procurement contract, so they are listed apart. The value is the amount stated in the agreement record; it is not a confirmed payment. The funder is not a customer.",
  },
  { family: "partnership", title: "Partnerships and MOUs" },
];

export function DossierPage() {
  const { slug = "" } = useParams();
  const ix = useData();
  const org = ix.bySlug.get(slug);
  const redirect = !org && ix.snap.redirects?.[slug];
  if (redirect) return <Navigate to={`/company/${redirect}`} replace />;
  if (!org || (org.scope !== "universe" && !(org.kind === "company" && org.lineage?.length)))
    return (
      <Page label="Company not found">
        <h1>Company not found</h1>
        <p>
          No company with this address is in the published universe.{" "}
          <Link to="/">Return to the explorer</Link>
        </p>
      </Page>
    );
  const parent = ix.org.get(org.ownership.parentId ?? "");
  return (
    <Page key={org.id} label={`${org.name} dossier`} className={styles.dossier}>
      <article>
        <Link
          // The explorer as it was last seen in this visit: filters, lens and view are kept, also
          // after following links from one dossier to the next.
          to={explorerReturn(org.id)}
          className={styles.back}
        >
          <ArrowLeft size={14} /> Back to the explorer
        </Link>
        <header className={styles.head}>
          <h1>{org.name}</h1>
          <div className={styles.badges}>
            {org.scope === "contextual" && <span>Contextual company history</span>}
            <DemoTag org={org} />
            <span>
              {MARKET_LABEL[org.marketStatus] + (org.marketStatus === "unknown" ? "" : " company")}
            </span>
            {parent && <span>Subsidiary of {parent.name}</span>}
            {org.operating === "acquired" && <span>Acquired</span>}
          </div>
          <p className={styles.lede}>
            <FactValue fact={org.description} />
          </p>
        </header>

        <nav className={styles.toc} aria-label="Dossier sections">
          <a href="#overview">Overview</a>
          <a href="#financing">Financing</a>
          <a href="#government">Government</a>
          <a href="#corporate">Ownership</a>
          <a href="#sources">Sources</a>
          <a href="#quality">Data quality</a>
        </nav>

        <Overview org={org} />
        <Financing org={org} />
        <Government org={org} />
        <Corporate org={org} parent={parent} />
        <Sources org={org} />
        <Quality org={org} />
        <Related org={org} />
      </article>
    </Page>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <span className="muted">{children}</span>;

function Overview({ org }: { org: OrgView }) {
  return (
    <Section id="overview" title="Overview">
      <dl className={styles.facts} data-facts="">
        <FactRow label="Legal name" fact={org.legalName} showHistory />
        <HeadquartersRow org={org} />
        <FactRow label="Founded" fact={org.founded} />
        {!!org.identifiers?.length && (
          <>
            <dt>Identifiers</dt>
            <dd>
              {org.identifiers.map((i) => (
                <span key={`${i.system}:${i.value}`} className={styles.identifier}>
                  {IDENTIFIER_LABEL[i.system] ?? i.system} <span className="num">{i.value}</span>{" "}
                  <EvidenceChips assertionIds={i.assertionIds} />
                </span>
              ))}
            </dd>
          </>
        )}
        <dt>Classification</dt>
        <dd>
          <Classification org={org} />
          {org.secondarySegments.length > 0 && (
            <Muted> Also: {org.secondarySegments.map((s) => s.label).join(", ")}</Muted>
          )}
        </dd>
        <dt>Eligibility</dt>
        <dd>
          {org.eligibility ? (
            <>
              {org.eligibility.decision.replace(/^./, (first) => first.toUpperCase())}
              {". "}
              <Muted>{org.eligibility.rationale}</Muted>{" "}
              <EvidenceChips assertionIds={org.eligibility.assertionIds} basis="interpretation" />
            </>
          ) : (
            <StateNote state="not_researched" />
          )}
        </dd>
        <ListingRow org={org} />
      </dl>
    </Section>
  );
}

function Financing({ org }: { org: OrgView }) {
  const ix = useData();
  const rounds = ix.roundsByCompany.get(org.id) ?? [];
  const { headline, note } = org.financing?.roundsKnown
    ? formatFinancingSummary(org.financing)
    : {
        headline: "No verified rounds",
        note: "the rounds below are reported but not yet verified",
      };
  const research = org.research.financing;
  if (research?.state === "not_researched" || !rounds.length)
    return (
      <Section id="financing" title="Financing history">
        <NothingListed research={research} />
      </Section>
    );
  return (
    <Section id="financing" title="Financing history">
      <p className={styles.summary}>
        <span className="num">{headline}</span>: {note}. Totals are per currency and never
        converted; successive closes of one round are not added together.{" "}
        <CitationChips citations={financingCitations(ix, org).total} basis="derived" />
      </p>
      <table className={styles.table}>
        <Columns names={["Round", "Date", "Amount", "Investors", "Sources"]} />
        <tbody>
          {rounds.map((r) => (
            <RoundRow key={r.id} r={r} />
          ))}
        </tbody>
      </table>
    </Section>
  );
}

const AMOUNT_BASIS: Record<string, string> = {
  cumulative_round_total: "round total",
  incremental: "this tranche",
};

function RoundRow({ r }: { r: RoundView }) {
  const ix = useData();
  if (r.verification !== "verified")
    return (
      <tr className={styles.unverified}>
        <td colSpan={5}>
          <StateNote state="unconfirmed" /> A round was reported but has not been verified; its
          details are withheld.
        </td>
      </tr>
    );
  return (
    <tr>
      <th scope="row">
        {r.label}
        <Muted>{r.eventState === "announced" ? " (announced)" : ""}</Muted>
      </th>
      <td data-label="Date">{formatPartialDate(r.date)}</td>
      <td data-label="Amount">
        <span className="num">{roundAmount(r, "Unclear")}</span>
        {r.resolved.note && <span className={styles.note}>{r.resolved.note}</span>}
        {r.disclosures.length > 1 && (
          <ul className={styles.tranches} aria-label="Disclosures">
            {r.disclosures.map((d) => (
              <li key={d.id}>
                {formatPartialDate(d.date)}: {d.kind.replace("_", " ")},{" "}
                <span className="num">{formatMoney(d.amount)}</span>{" "}
                <Muted>({AMOUNT_BASIS[d.amountBasis] ?? "basis unclear"})</Muted>{" "}
                <CitationChips citations={d.citations} recordIds={[r.id]} />
              </li>
            ))}
          </ul>
        )}
      </td>
      <td data-label="Investors">
        {r.participants.map((p) => (
          <span key={p.investorId} className={styles.investor}>
            {ix.org.get(p.investorId)?.name}
            {p.role === "lead" ? " (lead)" : ""}
            {p.vehicleId && <Muted> via {ix.org.get(p.vehicleId)?.name}</Muted>}
          </span>
        ))}
        {r.participantsCompleteness === "partial_named" && <Muted>Other investors not named</Muted>}
      </td>
      <td data-label="Sources">
        <CitationChips citations={r.citations} recordIds={[r.id]} />
      </td>
    </tr>
  );
}

function Government({ org }: { org: OrgView }) {
  const ix = useData();
  const [params, setParams] = useSearchParams();
  const all = ix.agreementsByOrg.get(org.id) ?? [];
  const jurisdictionOf = (g: AgreementView) =>
    governmentJurisdiction(ix.org.get(g.counterpartyId ?? ""));
  // Labels and the filter appear only once some counterparty has a cited country; otherwise every
  // row would read "not established" (no department carries a country fact yet).
  const showJurisdiction = all.some((g) => ["canadian", "foreign"].includes(jurisdictionOf(g)));
  const asked = params.get("government") ?? "";
  const jurisdiction =
    showJurisdiction && Object.hasOwn(JURISDICTIONS, asked) ? (asked as Jurisdiction) : "all";
  const agreements = all.filter(
    (g) => jurisdiction === "all" || jurisdictionOf(g) === jurisdiction,
  );
  const research = org.research.agreements;
  return (
    <Section id="government" title="Government relationships">
      {showJurisdiction && (
        <p className={styles.jurisdiction}>
          <label htmlFor="government-jurisdiction">Government counterparties </label>
          <select
            id="government-jurisdiction"
            value={jurisdiction}
            onChange={({ target: { value } }) => {
              const next = new URLSearchParams(params);
              if (value === "all") next.delete("government");
              else next.set("government", value);
              setParams(next, { replace: true, preventScrollReset: true });
            }}
          >
            {Object.entries(JURISDICTIONS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>{" "}
          <span data-derived="jurisdiction filter count">
            {agreements.length} of {all.length} agreements
          </span>
        </p>
      )}
      {research?.state === "not_researched" || (!agreements.length && jurisdiction === "all") ? (
        <NothingListed research={research} />
      ) : agreements.length === 0 ? (
        <p>No agreements match this jurisdiction.</p>
      ) : (
        AGREEMENT_TABLES.map(({ family, title, note }) => {
          const rows = ofFamily(agreements, family);
          return (
            rows.length > 0 && (
              <div key={family} className={styles.block}>
                <h3>
                  {title} <span className="num">{rows.length}</span>
                </h3>
                {note && <p className="muted">{note}</p>}
                <table className={styles.table}>
                  <Columns
                    names={[
                      "Agreement",
                      "Counterparty",
                      "Attributable to this company",
                      "Agreement value",
                      "Sources",
                    ]}
                  />
                  <tbody>
                    {rows.map((g) => (
                      <AgreementRow key={g.id} {...{ g, org, showJurisdiction }} />
                    ))}
                  </tbody>
                </table>
              </div>
            )
          );
        })
      )}
    </Section>
  );
}

function AgreementRow({
  g,
  org,
  showJurisdiction,
}: {
  g: AgreementView;
  org: OrgView;
  showJurisdiction: boolean;
}) {
  const ix = useData();
  const attribution = g.attributions.find((a) => a.orgId === org.id);
  const party = g.parties.find((p) => p.orgId === org.id);
  const counterparty = ix.org.get(g.counterpartyId ?? "");
  // Disclosure rows are in the agreement's own currency; never assume CAD.
  const currency = g.currency ?? g.currentValue?.currency ?? "unknown";
  const money = (amount: string | null) =>
    formatMoney({ amount, currency, disclosure: "disclosed", asStated: "" });
  const details = [
    g.programName,
    g.sourceClassification &&
      `source classification: ${g.sourceClassification.label} (${g.sourceClassification.code})`,
    g.repayability !== "unknown" && g.repayability?.replace("_", " "),
    party && !["prime", "recipient"].includes(party.role) && `role: ${party.role}`,
  ];
  return (
    <tr>
      <th scope="row">
        {g.title}
        <span className={styles.note}>
          {g.type.replaceAll("_", " ")}, {formatPartialDate(g.announcedOn ?? g.startOn)}
          {details.filter(Boolean).map((detail) => `; ${detail}`)}
        </span>
        {party && party.reportedName !== org.name && (
          <span className={styles.note}>Contracting entity as reported: {party.reportedName}</span>
        )}
      </th>
      <td data-label="Counterparty">
        {g.counterpartyId ? counterparty?.name : "Not stated"}
        {showJurisdiction && counterparty && <JurisdictionNote org={counterparty} />}
      </td>
      <td className="num" data-label="Attributable to this company">
        {attribution?.basis === "consortium_undisclosed" ? (
          <Muted>Share undisclosed (consortium)</Muted>
        ) : attribution?.basis === "not_applicable" ? (
          "No monetary value"
        ) : (
          formatMoney(attribution?.money ?? null)
        )}
      </td>
      <td data-label="Agreement value">
        <span className="num">{formatMoney(g.currentValue)}</span>
        <span className={styles.note}>
          {BASIS_LABEL[g.valueBasis] ?? g.valueBasis}
          {g.originalValue && g.rows.length > 1 ? `; original ${money(g.originalValue)}` : ""}
        </span>
        {g.rows.length > 1 && (
          <ul className={styles.tranches} aria-label="Amendment history">
            {g.rows.map((r, i) => (
              // One contract can have several rows in the same reporting period.
              <li key={`${r.reportingPeriod}:${i}`}>
                {r.reportingPeriod}: {r.instrument}
                {r.amendmentValue && (
                  <span className="num">
                    {" "}
                    {Number(r.amendmentValue) < 0 ? "−" : "+"}
                    {money(String(Math.abs(Number(r.amendmentValue))))}
                  </span>
                )}
                , total <span className="num">{money(r.totalValue)}</span>{" "}
                <CitationChips
                  citations={r.citation ? [r.citation] : g.citations}
                  recordIds={[g.id]}
                />
              </li>
            ))}
          </ul>
        )}
        {g.valueStatements
          .filter((v) => v.basis.startsWith("maximum"))
          .map((v, i) => (
            <span key={i} className={styles.note}>
              Maximum potential value {formatMoney(v.money)} (options included){" "}
              <CitationChips citations={v.citations} recordIds={[g.id]} />
            </span>
          ))}
      </td>
      <td data-label="Sources">
        <CitationChips citations={g.citations} recordIds={[g.id]} />
      </td>
    </tr>
  );
}

function JurisdictionNote({ org }: { org: OrgView }) {
  const scope = governmentJurisdiction(org);
  if (scope === "other") return null;
  return (
    <span className={styles.note}>
      {scope === "unknown" ? (
        <span data-state="not_found">Government jurisdiction not established</span>
      ) : (
        <>
          {JURISDICTIONS[scope]} ({org.hq.value!.country}){" "}
          <EvidenceChips assertionIds={org.hq.assertionIds} />
        </>
      )}
    </span>
  );
}

function Corporate({ org, parent }: { org: OrgView; parent: OrgView | undefined }) {
  const ix = useData();
  const { ownership } = org;
  const acquisitions = ix.snap.acquisitions.filter(
    (q) => q.targetId === org.id || q.acquirerId === org.id,
  );
  return (
    <Section id="corporate" title="Ownership and corporate events">
      {!!org.lineage?.length && (
        <ul className={styles.events}>
          {org.lineage.map((event) => {
            const counterpart = ix.org.get(event.orgId);
            return (
              <li key={`${event.direction}:${event.assertionIds.join(":")}`}>
                {event.direction === "predecessor_of" ? "Predecessor of " : "Successor of "}
                {counterpart ? (
                  <Link to={`/company/${counterpart.slug}`}>{counterpart.name}</Link>
                ) : (
                  "Company"
                )}
                {` (${event.event.replaceAll("_", " ")}, ${formatPartialDate(event.date)})`}{" "}
                <EvidenceChips assertionIds={event.assertionIds} />
              </li>
            );
          })}
        </ul>
      )}
      <dl className={styles.facts} data-facts="">
        <dt>Ownership</dt>
        <dd>
          {parent ? (
            <>
              Subsidiary of {parent.name}
              {ownership.parentIsForeign ? " (foreign-headquartered parent)" : ""}
              {ownership.since ? ` since ${formatPartialDate(ownership.since)}` : ""}{" "}
              <EvidenceChips assertionIds={ownership.assertionIds} />
            </>
          ) : ownership.parentState ? (
            <>
              Parent company:{" "}
              <StateNote state={ownership.parentState} asOf={ownership.parentAsOf} />
            </>
          ) : (
            <span data-state="none_documented">No parent company documented</span>
          )}
        </dd>
      </dl>
      {acquisitions.length > 0 && (
        <ul className={styles.events}>
          {acquisitions.map((q) => (
            <li key={q.id}>
              {q.targetId === org.id
                ? `Acquired by ${ix.org.get(q.acquirerId)?.name}`
                : `Acquired ${ix.org.get(q.targetId)?.name}`}
              , completed {formatPartialDate(q.completedOn)}. Consideration:{" "}
              {formatMoney(q.consideration)}.
              {q.withheldReports > 0 && (
                <Muted>
                  {" "}
                  {q.withheldReports} anonymously sourced price report withheld; such figures are
                  not published.
                </Muted>
              )}{" "}
              <CitationChips citations={q.citations} recordIds={[q.id]} />
            </li>
          ))}
        </ul>
      )}
      {org.operating === "acquired" && (
        <p className="muted">
          Financing and contract history before the acquisition is preserved above.
        </p>
      )}
    </Section>
  );
}

/** Every cited source with the claims and locators it supports (P-36). */
function Sources({ org }: { org: OrgView }) {
  const ix = useData();
  const { snap } = ix;
  const uses = new Map<string, { label: string; locator: string; checks: string[] }[]>();
  for (const { label, citations, recordIds } of companyClaims(ix, org)) {
    const checks = verificationLabels(snap.verification, recordIds).map((v) => v.label);
    for (const { sourceId, locator } of citations) {
      if (!uses.has(sourceId)) uses.set(sourceId, []);
      uses.get(sourceId)!.push({ label, locator, checks });
    }
  }
  const withheld = snap.withheldByOrg?.[org.id] ?? 0;
  return (
    <Section id="sources" title="Sources">
      {withheld > 0 && (
        <p className="muted" data-withheld={withheld}>
          {withheld} record{withheld === 1 ? " is" : "s are"} not shown in this edition: their
          sources do not allow sharing outside the licence.
        </p>
      )}
      <ul className={styles.sources}>
        {[...uses].map(([id, supported]) => {
          const s = snap.sources[id];
          if (!s) return null;
          const href = safeHref(s.url);
          return (
            <li key={id}>
              <span className={styles.tier}>{s.tier}</span>
              <span>
                <strong>{s.publisher}</strong>, {s.title}. {tierLabel(s.tier)}. Published{" "}
                {formatPartialDate(s.publishedOn)}; retrieved {s.retrievedAt.slice(0, 10)}.
                {isFictional(s.url) ? (
                  <Muted> Fictional source.</Muted>
                ) : href ? (
                  <>
                    {" "}
                    <a href={href} target="_blank" rel="noreferrer noopener">
                      Open
                    </a>
                  </>
                ) : (
                  <Muted> Link unavailable.</Muted>
                )}
                <ul className={styles.supports}>
                  {supported.map((u) => (
                    <li key={`${u.label}|${u.locator}`}>
                      <Muted>Supports</Muted> {u.label}: <LocatorText locator={u.locator} />
                      {u.checks.map((label) => (
                        <span key={label} className={styles.check}>
                          {" "}
                          {label}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const RESEARCH_STATE = {
  researched: "Researched",
  stale: "Due for review",
  not_researched: "Not yet researched",
};

function Quality({ org }: { org: OrgView }) {
  return (
    <Section id="quality" title="Research coverage and data quality">
      <table className={styles.table}>
        <Columns names={["Topic", "Status", "Last researched", "Next review"]} />
        <tbody>
          {TOPICS.map((topic) => {
            const { state, outcome, lastAt, nextReview } = org.research[topic] ?? {};
            const nothing = state === "researched" && outcome === "none_found";
            return (
              <tr key={topic}>
                <th scope="row">{TOPIC_LABEL[topic]}</th>
                <td data-label="Status">
                  {RESEARCH_STATE[state ?? "not_researched"] + (nothing ? "; nothing found" : "")}
                </td>
                <td data-label="Last researched">{lastAt ? formatPartialDate(lastAt) : "Never"}</td>
                <td data-label="Next review">
                  {nextReview ? formatPartialDate(nextReview) : "Not scheduled"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {org.financing?.flags.map((f) => (
        <p key={f} className={styles.flag}>
          {f}
        </p>
      ))}
    </Section>
  );
}

function Related({ org }: { org: OrgView }) {
  const ix = useData();
  const others = ix.companies.filter((c) => c.id !== org.id);
  const shared = new Map<string, number>();
  const investors = (ix.roundsByCompany.get(org.id) ?? []).flatMap((r) =>
    r.participants.map((p) => p.investorId),
  );
  for (const investor of new Set(investors))
    for (const id of ix.portfolio.get(investor) ?? []) shared.set(id, (shared.get(id) ?? 0) + 1);
  const sharedBy = (c: OrgView) => shared.get(c.id) ?? 0;
  return (
    <Section title="Related companies">
      <div className={styles.related}>
        <CompanyLinks
          title="Same subsector"
          companies={others.filter((c) => c.segment.value?.id === org.segment.value?.id)}
        />
        <CompanyLinks
          title="Shared investors"
          companies={others.filter(sharedBy).sort((a, b) => sharedBy(b) - sharedBy(a))}
          note={(c) => `${sharedBy(c)} shared`}
        />
      </div>
    </Section>
  );
}

function CompanyLinks({
  title,
  companies,
  note,
}: {
  title: string;
  companies: OrgView[];
  note?: (c: OrgView) => string;
}) {
  return (
    <div>
      <h3>{title}</h3>
      {companies.length ? (
        <ul>
          {companies.slice(0, 8).map((c) => (
            <li key={c.id}>
              <Link to={`/company/${c.slug}`}>{c.name}</Link> {note && <Muted>{note(c)}</Muted>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None in the dataset.</p>
      )}
    </div>
  );
}
