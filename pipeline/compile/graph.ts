/**
 * The network: relationship lines, their overview bundles and the position of every node. Each line
 * is built from the published records behind it, never from proximity or names.
 */
import { append, groupBy, pick } from "../../src/domain/collections";
import type { Assertion, Corpus, PredecessorValue } from "../../src/domain/schema/corpus";
import type {
  AgreementView,
  GraphEdgeView,
  GraphView,
  OrgView,
  RoundView,
  TimelineEntry,
  Vec3,
} from "../../src/domain/schema/snapshot";
import { agreementEntry, bundleLine, recordLine, roundEntry } from "../../src/domain/time";
import { DISTANCE_MEANING, LAYOUT_VERSION, layoutInstitutions, layoutUniverse } from "./layout";

/** One record's part in the line between an institution or predecessor and a company. */
interface Link extends Pick<GraphEdgeView, "id" | "source" | "target" | "kind"> {
  entry: TimelineEntry;
}

const linesOf = (links: Link[]): GraphEdgeView[] =>
  [...groupBy(links, (link) => link.id).values()].map((group) =>
    recordLine(
      pick(group[0]!, "id", "source", "target", "kind"),
      group.map((link) => link.entry),
    ),
  );

export function buildGraph({
  companies,
  lineage,
  rounds,
  agreements,
  corpus,
  previousPositions,
}: {
  /** Companies of the universe. */
  companies: OrgView[];
  lineage: (Assertion & { event: PredecessorValue })[];
  /** Verified rounds. */
  rounds: RoundView[];
  agreements: AgreementView[];
  corpus: Corpus;
  previousPositions?: Record<string, Vec3>;
}): GraphView {
  const placed = companies.map(({ id, segment: { value } }) => ({
    id,
    sectorId: value!.sectorId,
    subsectorId: value!.id,
  }));
  /** Company → sector; only companies of the universe are in it. */
  const sectorOf = new Map(placed.map((c) => [c.id, c.sectorId]));
  const subsectors = groupBy(corpus.taxonomy, (t) => t.parentId);
  const layout = layoutUniverse({
    sectors: (subsectors.get(null) ?? []).map(({ id, label }) => ({
      id,
      label,
      subsectorIds: (subsectors.get(id) ?? []).map((t) => t.id),
    })),
    subsectorLabels: Object.fromEntries(corpus.taxonomy.map((t) => [t.id, t.label])),
    companies: placed,
    previous: previousPositions,
  });

  // A record is "primary" if at least one official or first-party source supports it; an edge is
  // dashed only when some underlying record rests on independent reporting alone.
  const tiers = new Map(corpus.sources.map((s) => [s.id, s.tier]));
  const evidenceStyle = (sourceIds: string[]): "solid" | "dashed" =>
    sourceIds.some((s) => ["T1", "T2"].includes(tiers.get(s) ?? "")) ? "solid" : "dashed";
  const lineageLines = linesOf(
    lineage.map(({ id, subjectId, event, evidence }) => ({
      id: `lineage:${id}`,
      source: subjectId,
      target: event.orgId,
      kind: "lineage",
      entry: {
        recordId: id,
        companyId: sectorOf.has(subjectId) ? subjectId : event.orgId,
        start: event.date,
        end: null,
        kind: "event",
        style: evidenceStyle(evidence.map((e) => e.sourceId)),
        valueCad: null,
      },
    })),
  );
  const capital = linesOf(
    rounds.flatMap((r) =>
      r.participants.map(({ investorId }) => ({
        id: `cap:${investorId}|${r.companyId}`,
        source: investorId,
        target: r.companyId,
        kind: "capital",
        entry: roundEntry(r, investorId, evidenceStyle(r.sourceIds)),
      })),
    ),
  );
  const contracts = linesOf(
    agreements.flatMap((g) => {
      const source = g.counterpartyId;
      // Partnerships (M1-B) and other transfer payments: dossier and institution panel only. The
      // network draws procurement and grants; an other-transfer line would read as one of them.
      if (!source || g.family === "partnership" || g.family === "other_transfer") return [];
      const kind = g.family === "procurement" ? "procurement" : "grant";
      return g.attributions.map(({ orgId }) => ({
        id: `agr:${kind}|${source}|${orgId}`,
        source,
        target: orgId,
        kind,
        entry: agreementEntry(g, orgId, evidenceStyle(g.sourceIds)),
      }));
    }),
  );

  const positions: Record<string, Vec3> = { ...layout.companies };
  /** `sectors`: per institution, the sector at the other end of each of its lines. */
  const lens = (name: string, edges: GraphEdgeView[], sectors: Map<string, string[]>) => {
    const institutions = layoutInstitutions(sectors, layout.sectorCenters);
    // Institutions may appear in several lenses at different positions; key by lens.
    for (const [id, p] of Object.entries(institutions)) positions[`${name}:${id}`] = p;
    return { institutionIds: Object.keys(institutions), edges };
  };
  const industry = lens(
    "industry",
    lineageLines,
    new Map(
      lineageLines.flatMap(({ source, target }) => {
        const sector = sectorOf.get(source) ?? sectorOf.get(target);
        const outside = [source, target].filter((id) => !sectorOf.has(id));
        return sector ? outside.map((id) => [id, [sector]] as const) : [];
      }),
    ),
  );
  /**
   * One line per institution, sector and family, drawn at overview/region zoom in place of single
   * lines. Split by family so a grant never reads as a paying-customer relationship (P-16).
   */
  const withBundles = (name: string, lines: GraphEdgeView[]) => {
    const sectors = new Map<string, string[]>();
    for (const { source, target } of lines) append(sectors, source, sectorOf.get(target)!);
    const bundles = groupBy(lines, ({ kind, source, target }) =>
      [`bun:${kind === "capital" ? "" : `${kind}|`}${source}`, sectorOf.get(target)].join("|"),
    );
    return {
      ...lens(name, lines, sectors),
      bundles: [...bundles].map(([id, members]) => {
        const { source, target, kind } = members[0]!;
        const family = kind as NonNullable<GraphEdgeView["family"]>;
        const anchor = `anchor:${sectorOf.get(target)}`;
        return bundleLine({ id, source, target: anchor, kind: "bundle" as const, family }, members);
      }),
    };
  };
  const lenses = {
    capital: withBundles("capital", capital),
    contracts: withBundles("contracts", contracts),
    industry,
  };
  return {
    positions,
    anchors: layout.anchors,
    subAnchors: layout.subAnchors,
    lenses,
    layout: {
      method: "taxonomy-shells + institution-shell",
      version: LAYOUT_VERSION,
      distanceMeaning: DISTANCE_MEANING,
    },
  };
}
