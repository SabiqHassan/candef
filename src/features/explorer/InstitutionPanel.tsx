import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";
import { useData } from "../../app/DataContext";
import {
  coInvestors,
  compareNames,
  institutionLabel,
  sectorExposure,
  type SnapshotIndex,
} from "../../domain";
import type { OrgView } from "../../domain/schema/snapshot";
import { companyNoun, HeadquartersRow } from "../../ui/facts";
import { DemoTag, EvidenceChips } from "../../ui/provenance";
import type { Lens } from "./explorerState";
import { AgreementCounts, Badge, OrgLink, Panel, Section } from "./Panel";
import styles from "./explorer.module.css";

interface Props {
  org: OrgView;
  lens: Lens;
  /** Absent when there is nothing to frame (list view, or no drawn relationships). */
  onFrame?: () => void;
}

export function InstitutionPanel({ org, lens, onFrame }: Props) {
  const ix = useData();
  // Kept here, not in Portfolio: an open comparison survives a look at another lens.
  const [compared, setCompared] = useState<string | null>(null);
  const funds = ix.snap.organizations.filter((o) => o.managedBy === org.id);
  return (
    <Panel
      title={org.name}
      subtitle={
        <div className={styles.badges}>
          <DemoTag org={org} />
          <Badge>{institutionLabel(org)}</Badge>
          <Badge>Contextual entity</Badge>
        </div>
      }
      closeLabel="Close details"
      footer={
        onFrame && (
          <button className={styles.secondary} onClick={onFrame}>
            <Maximize2 size={14} /> Frame relationships
          </button>
        )
      }
    >
      <dl className={styles.facts}>
        <HeadquartersRow org={org} />
        {funds.length > 0 && (
          <>
            <dt>Funds</dt>
            <dd>
              {funds.map((f) => f.name).join("; ")}{" "}
              <EvidenceChips assertionIds={funds.flatMap((f) => f.managedByAssertionIds ?? [])} />
            </dd>
          </>
        )}
      </dl>
      {lens === "capital" ? (
        <Portfolio id={org.id} compared={compared} onCompare={setCompared} />
      ) : (
        <Agreements id={org.id} />
      )}
    </Panel>
  );
}

const byName = (ix: SnapshotIndex, ids: Iterable<string>): OrgView[] =>
  [...ids].flatMap((id) => ix.org.get(id) ?? []).sort((a, b) => compareNames(a.name, b.name));

interface PortfolioProps {
  id: string;
  compared: string | null;
  onCompare: (id: string | null) => void;
}

function Portfolio({ id, compared, onCompare }: PortfolioProps) {
  const ix = useData();
  const portfolio = useMemo(() => byName(ix, ix.portfolio.get(id) ?? []), [ix, id]);
  const others = useMemo(() => coInvestors(ix, id).slice(0, 8), [ix, id]);
  const shared = others.find((c) => c.id === compared);
  return (
    <>
      <Section id="pf-h" title="Documented portfolio">
        <p className={styles.metric}>
          <span className="num">{portfolio.length}</span>
          <span className="muted small">
            {companyNoun(portfolio.length)} with a verified investment
          </span>
        </p>
        <Exposure companyIds={portfolio.map((c) => c.id)} />
        <Companies companies={portfolio} />
      </Section>
      <Section id="co-h" title="Co-investors">
        {others.length === 0 ? (
          <p className={styles.small}>No shared portfolio companies in the dataset.</p>
        ) : (
          <ul className={styles.compactList}>
            {others.map((c) => (
              <li key={c.id}>
                <button
                  className={styles.linkBtn}
                  aria-pressed={compared === c.id}
                  onClick={() => onCompare(compared === c.id ? null : c.id)}
                >
                  {ix.org.get(c.id)?.name}
                </button>
                <span className="num">{c.companyIds.length} shared</span>
              </li>
            ))}
          </ul>
        )}
        {shared && (
          <div className={styles.overlap}>
            <p className={styles.small}>Shared with {ix.org.get(shared.id)?.name}:</p>
            <ul className={styles.compactList}>
              {shared.companyIds.map((companyId) => (
                <li key={companyId}>
                  <OrgLink id={companyId} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>
    </>
  );
}

function Agreements({ id }: { id: string }) {
  const ix = useData();
  const agreements = ix.agreementsByOrg.get(id) ?? [];
  const companyIds = new Set(agreements.flatMap((g) => g.attributions.map((a) => a.orgId)));
  const companies = byName(ix, companyIds).filter((o) => o.scope === "universe");
  return (
    <Section id="ag-h" title="Documented relationships">
      <dl className={styles.facts}>
        <AgreementCounts
          agreements={agreements.filter((g) => g.counterpartyId === id)}
          moneyOf={(g) => g.currentValue}
          derived="agreements listed on the relationship panel; select a relationship line"
          transfersDerived="agreements listed in the dossiers of the recipients"
          notes={{
            procurement: (cad) => `${cad} current disclosed value`,
            grant_contribution: (cad) => `${cad} awarded`,
            other_transfer: () => "not drawn as relationship lines",
          }}
        />
      </dl>
      <p className={styles.small}>
        Grants are funding, not purchases; recipients are not customers.
      </p>
      <Exposure companyIds={companyIds} />
      {companies.length > 0 && (
        <>
          <h4 className={styles.subhead}>Companies</h4>
          <Companies companies={companies} />
        </>
      )}
    </Section>
  );
}

const FIRST = 30;
/** Companies as links to their cards; a long list opens in full on request. */
function Companies({ companies }: { companies: OrgView[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className={styles.compactList}>
        {companies.slice(0, all ? undefined : FIRST).map((c) => (
          <li key={c.id}>
            <OrgLink id={c.id} />
            <span className="muted">{c.segment.value?.sectorLabel}</span>
          </li>
        ))}
      </ul>
      {!all && companies.length > FIRST && (
        <button className={styles.linkBtn} onClick={() => setAll(true)}>
          Show all {companies.length}
        </button>
      )}
    </>
  );
}

function Exposure({ companyIds }: { companyIds: Iterable<string> }) {
  const rows = sectorExposure(useData(), companyIds);
  if (!rows.length) return null;
  return (
    <ul className={styles.exposure} aria-label="Sector exposure">
      {rows.slice(0, 6).map((r) => (
        <li key={r.label}>
          <span>{r.label}</span>
          <span className={styles.bar} aria-hidden="true">
            <span style={{ width: `${Math.max(4, r.share * 100)}%` }} />
          </span>
          <span className="num">{r.n}</span>
        </li>
      ))}
    </ul>
  );
}
