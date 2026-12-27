import type { ReactNode } from "react";
import { useData } from "../../app/DataContext";
import type { SnapshotIndex } from "../../domain";
import { BASIS_LABEL, formatMoney, formatPartialDate } from "../../domain/format";
import type { Citation, GraphEdgeView } from "../../domain/schema/snapshot";
import { agreementEnd, describeTimeFilter, type TimeFilter } from "../../domain/time";
import { companyNoun, plural, roundAmount } from "../../ui/facts";
import { CitationChips } from "../../ui/provenance";
import { OrgLink, Panel } from "./Panel";
import styles from "./explorer.module.css";

const BUNDLE_NOUN = {
  capital: (n: number) => `portfolio ${companyNoun(n)}`,
  procurement: (n: number) => `${companyNoun(n)} with procurement contracts`,
  grant: (n: number) => `${companyNoun(n)} with grants or contributions`,
};
const RECORD_NOUN = {
  capital: "verified financing round",
  lineage: "verified corporate event",
  grant: "grant or contribution agreement",
  procurement: "procurement contract",
};

/**
 * Lists the documented records behind one or more clicked edges. When several edges overlap under
 * the pointer the user chooses here instead of the app guessing (ARCHITECTURE §4 picking).
 */
export function RelationshipPanel({
  edges,
  time,
  onClose,
}: {
  /** The lines as drawn (already time-filtered), so the panel lists exactly what was clicked. */
  edges: GraphEdgeView[];
  time: TimeFilter | null;
  onClose: () => void;
}) {
  const ix = useData();
  const several = edges.length > 1;
  return (
    <Panel
      title={several ? `${edges.length} overlapping relationships` : "Relationship"}
      subtitle={
        <p className={styles.small}>
          {several ? "Several lines pass under the pointer. Choose one." : ""}
          {time ? ` Showing ${describeTimeFilter(time)} only.` : ""}
        </p>
      }
      closeLabel="Close relationship details"
      onClose={onClose}
    >
      {edges.map((e) => (
        <section key={e.id} className={styles.section}>
          <h3>
            <OrgLink id={e.source} />
            {" and "}
            {e.target.startsWith("anchor:") ? (
              ix.sectors.find((s) => `anchor:${s.id}` === e.target)?.label
            ) : (
              <OrgLink id={e.target} />
            )}
          </h3>
          <p className={styles.small}>
            {e.kind === "bundle"
              ? `Aggregate: ${e.weight} ${BUNDLE_NOUN[e.family ?? "capital"](e.weight)} in this sector`
              : plural(e.recordIds.length, RECORD_NOUN[e.kind])}
            {e.style === "dashed" ? "; independent reporting only" : ""}
          </p>
          {e.kind !== "bundle" && (
            <ul className={styles.records}>
              {e.recordIds.map((id) => {
                const record = describeRecord(ix, e, id);
                return (
                  record && (
                    <li key={id}>
                      <span>{record.what}</span>
                      {record.amount && <span className="num">{record.amount}</span>}
                      <CitationChips citations={record.citations} recordIds={[id]} />
                    </li>
                  )
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </Panel>
  );
}

function describeRecord(
  ix: SnapshotIndex,
  { kind, source, target }: GraphEdgeView,
  id: string,
): { what: ReactNode; amount?: string; citations: Citation[] } | null {
  if (kind === "capital") {
    const r = ix.snap.rounds.find((x) => x.id === id);
    if (!r) return null;
    const what = (
      <>
        {r.label ?? "Round"}, {formatPartialDate(r.date)}
      </>
    );
    return { what, amount: roundAmount(r, "Amount unclear"), citations: r.citations };
  }
  if (kind === "lineage") {
    const event = ix.org
      .get(source)
      ?.lineage?.find((h) => h.assertionIds.includes(id) && h.direction === "predecessor_of");
    if (!event) return null;
    const what = (
      <>
        {ix.org.get(source)?.name} is predecessor of {ix.org.get(target)?.name} (
        {event.event.replaceAll("_", " ")}, {formatPartialDate(event.date)})
      </>
    );
    return { what, citations: ix.snap.assertions[id]?.evidence ?? [] };
  }
  const g = ix.snap.agreements.find((x) => x.id === id);
  if (!g) return null;
  const attribution = g.attributions.find((a) => a.orgId === target);
  const end = agreementEnd(g.rows);
  const what = (
    <>
      {g.title}
      {g.programName ? ` (${g.programName})` : ""}, {formatPartialDate(g.startOn ?? g.announcedOn)}
      {end ? ` to ${formatPartialDate(end)}` : ""}
    </>
  );
  const amount =
    attribution?.basis === "consortium_undisclosed"
      ? `Consortium; total ${formatMoney(g.currentValue)}, share undisclosed`
      : `${formatMoney(attribution?.money ?? g.currentValue)} (${BASIS_LABEL[g.valueBasis] ?? g.valueBasis})`;
  return { what, amount, citations: g.citations };
}
