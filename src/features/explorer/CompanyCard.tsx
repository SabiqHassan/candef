import { useContext } from "react";
import { Link } from "react-router";
import { ArrowUpRight, Crosshair } from "lucide-react";
import { useData } from "../../app/DataContext";
import { financingCitations } from "../../domain/claims";
import { formatMoney, formatPartialDate, formatFinancingSummary } from "../../domain/format";
import type { AgreementView, OrgView, RoundView } from "../../domain/schema/snapshot";
import {
  Classification,
  HeadquartersRow,
  ListingRow,
  MARKET_LABEL,
  NothingListed,
  TOPICS,
} from "../../ui/facts";
import {
  CitationChips,
  DemoTag,
  EvidenceChips,
  FactRow,
  FactValue,
  StateNote,
} from "../../ui/provenance";
import { AgreementCounts, Badge, OrgLink, Panel, Section, Select } from "./Panel";
import styles from "./explorer.module.css";

const TOPIC_SHORT = {
  identity: "Identity",
  financing: "Financing",
  agreements: "Government",
  eligibility: "Eligibility",
};

/** `onFocus` is absent in list view, where there is no camera to move. */
export function CompanyCard({ org, onFocus }: { org: OrgView; onFocus?: () => void }) {
  const ix = useData();
  const { ownership } = org;
  const parent = ix.org.get(ownership.parentId ?? "");
  const acquisition = ix.snap.acquisitions.find((q) => q.targetId === org.id);
  return (
    <Panel
      title={org.name}
      subtitle={
        <div className={styles.badges}>
          <DemoTag org={org} />
          <Badge>{MARKET_LABEL[org.marketStatus]}</Badge>
          {ownership.status === "subsidiary" && parent && (
            <Badge>Subsidiary{ownership.parentIsForeign ? " of a foreign parent" : ""}</Badge>
          )}
          {org.operating === "acquired" && <Badge>Acquired</Badge>}
        </div>
      }
      closeLabel="Close company details"
      footer={
        <>
          {onFocus && (
            <button className={styles.secondary} onClick={onFocus}>
              <Crosshair size={14} /> Frame in view
            </button>
          )}
          <Link className={styles.primary} to={`/company/${org.slug}`}>
            Open dossier <ArrowUpRight size={14} />
          </Link>
        </>
      }
    >
      <p className={styles.segment}>
        <Classification org={org} />
      </p>
      <p className={styles.description}>
        <FactValue fact={org.description} />
      </p>
      <dl className={styles.facts} data-facts="">
        <HeadquartersRow org={org} />
        <FactRow label="Legal name" fact={org.legalName} />
        <FactRow label="Founded" fact={org.founded} />
        <ListingRow org={org} />
        {parent && (
          <>
            <dt>Parent company</dt>
            <dd>
              <OrgLink id={parent.id} />
              {ownership.since ? `, since ${formatPartialDate(ownership.since)}` : ""}{" "}
              <EvidenceChips assertionIds={ownership.assertionIds} />
            </dd>
          </>
        )}
        {acquisition && (
          <>
            <dt>Acquisition</dt>
            <dd>
              Completed {formatPartialDate(acquisition.completedOn)}; consideration{" "}
              {acquisition.consideration?.amount
                ? formatMoney(acquisition.consideration)
                : formatMoney(acquisition.consideration).toLowerCase()}{" "}
              <CitationChips citations={acquisition.citations} recordIds={[acquisition.id]} />
            </dd>
          </>
        )}
      </dl>
      <Section id="fin-h" title="Financing">
        <Financing org={org} />
      </Section>
      <Section id="gov-h" title="Government relationships">
        <Government org={org} />
      </Section>
      <Section id="cov-h" title="Research coverage">
        <ul className={styles.coverage}>
          {TOPICS.map((topic) => {
            const { state, lastAt = null } = org.research[topic] ?? {};
            return (
              <li key={topic}>
                <span>{TOPIC_SHORT[topic]}</span>
                <span className={state === "researched" ? "soft" : "muted"}>
                  {state === "researched"
                    ? `Researched ${formatPartialDate(lastAt)}`
                    : state === "stale"
                      ? `Due for review (last ${formatPartialDate(lastAt)})`
                      : "Not yet researched"}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>
    </Panel>
  );
}

function Financing({ org }: { org: OrgView }) {
  const select = useContext(Select);
  const ix = useData();
  const rounds = ix.roundsByCompany.get(org.id) ?? [];
  const { financing, research } = org;
  if (research.financing?.state === "not_researched" || (!financing?.roundsKnown && !rounds.length))
    return <NothingListed research={research.financing} />;
  const flags = financing?.flags.map((f) => (
    <p key={f} className={styles.flag}>
      {f}
    </p>
  ));
  // Reported rounds exist (listed in the dossier); "not found" would be wrong.
  if (!financing?.roundsKnown)
    return (
      <>
        <StateNote state="unconfirmed" />
        {flags}
      </>
    );
  const { latestStage, latestRoundDate } = financing;
  const { headline, note } = formatFinancingSummary(financing);
  const citations = financingCitations(ix, org);
  // One line per investor; a round it led wins over the first one it joined.
  const investors = new Map<string, RoundView["participants"][number]>();
  for (const r of rounds)
    if (r.verification === "verified")
      for (const p of r.participants)
        if (p.role === "lead" || !investors.has(p.investorId)) investors.set(p.investorId, p);
  return (
    <>
      <p className={styles.metric}>
        <span className="num">{headline}</span>
        <CitationChips citations={citations.total} basis="derived" />
        <span className="muted small">{note}</span>
      </p>
      {latestStage && (
        <p className={styles.small}>
          Latest verified round: {latestStage}, {formatPartialDate(latestRoundDate)}{" "}
          <CitationChips citations={citations.latest} />
        </p>
      )}
      {flags}
      {investors.size > 0 && (
        <ul className={styles.chipList} aria-label="Investors">
          {[...investors].map(([id, { role, vehicleId }]) => {
            const vehicle = ix.org.get(vehicleId ?? "");
            return (
              <li key={id}>
                <button className={styles.entityChip} onClick={() => select(id)}>
                  <i className={styles.dotInvestor} aria-hidden="true" />
                  {ix.org.get(id)?.name ?? "Unknown investor"}
                  {role === "lead" && <span className={`${styles.lead} tiny`}>lead</span>}
                </button>
                {vehicle && <span className="muted tiny">via {vehicle.name}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function Government({ org }: { org: OrgView }) {
  const agreements = useData().agreementsByOrg.get(org.id) ?? [];
  const attributionOf = (g: AgreementView) => g.attributions.find((a) => a.orgId === org.id);
  const research = org.research.agreements;
  return (
    <>
      {research?.state === "not_researched" ||
      agreements.every((g) => g.family === "partnership") ? (
        <NothingListed research={research} />
      ) : (
        <dl className={styles.facts} data-facts="">
          <AgreementCounts
            agreements={agreements}
            // Only what is attributable to this company: sole party or disclosed allocation.
            moneyOf={(g) => attributionOf(g)?.money}
            derived="agreements listed in the dossier"
            notes={{
              procurement: (cad, n) => n > 0 && `${cad} attributable across ${n}`,
              grant_contribution: (cad, n) => n > 0 && `${cad} awarded`,
              other_transfer: () =>
                "stated agreement amounts, not confirmed payments; listed in the dossier",
            }}
          />
        </dl>
      )}
      {agreements.some(
        (g) => g.family === "procurement" && attributionOf(g)?.basis === "consortium_undisclosed",
      ) && (
        <p className={styles.flag}>
          Includes consortium awards where this company's share is not disclosed.
        </p>
      )}
    </>
  );
}
