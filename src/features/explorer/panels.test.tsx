/** What the panels, the dossier's source list and the address bar state say today, on the demo data. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { sealDemoCorpus } from "../../../pipeline/compile/hash";
import { compile } from "../../../pipeline/compile/compile";
import { generateDemoCorpus } from "../../../pipeline/demo/generate";
import { indexSnapshot, type SnapshotIndex } from "../../domain";
import type { GraphEdgeView, Snapshot } from "../../domain/schema/snapshot";
import { DossierPage } from "../company/DossierPage";
import { useExplorerState } from "./explorerState";
import { InstitutionPanel } from "./InstitutionPanel";
import { RelationshipPanel } from "./RelationshipPanel";
import { timeStatus } from "./TimeControl";

const built = compile(sealDemoCorpus(generateDemoCorpus({ companies: 60 }), "2026-10-16"), {
  today: "2026-10-16",
}).snapshot!;
let snap: Snapshot;
let index: SnapshotIndex;
vi.mock("../../app/DataContext", () => ({ useData: () => index }));
beforeEach(() => {
  snap = structuredClone(built);
  index = indexSnapshot(snap);
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");

describe("relationship panel", () => {
  const edge = (over: Partial<GraphEdgeView>): GraphEdgeView => ({
    id: "e",
    source: snap.organizations[0]!.id,
    target: snap.organizations[1]!.id,
    kind: "capital",
    recordIds: ["a"],
    style: "solid",
    weight: 1,
    valueCad: null,
    ...over,
  });
  const panel = (edges: GraphEdgeView[], year?: number) =>
    text(
      renderToStaticMarkup(
        <RelationshipPanel
          edges={edges}
          time={year ? { mode: "active", year } : null}
          onClose={() => {}}
        />,
      ),
    );

  it("counts the records behind each kind of line", () => {
    const two = ["a", "b"];
    for (const [over, says] of [
      [{}, "1 verified financing round"],
      [{ recordIds: two, style: "dashed" }, "2 verified financing rounds; independent reporting"],
      [{ kind: "lineage" }, "1 verified corporate event"],
      [{ kind: "grant", recordIds: two }, "2 grant or contribution agreements"],
      [{ kind: "procurement" }, "1 procurement contract"],
      [{ kind: "bundle", weight: 7 }, "Aggregate: 7 portfolio companies in this sector"],
      [{ kind: "bundle", weight: 1 }, "Aggregate: 1 portfolio company in this sector"],
      [
        { kind: "bundle", family: "grant", weight: 2 },
        "2 companies with grants or contributions in this sector",
      ],
    ] as [Partial<GraphEdgeView>, string][])
      expect(panel([edge(over)])).toContain(says);
  });

  it("names the anchor sector and offers a choice between overlapping lines", () => {
    const sector = index.sectors[0]!;
    const html = panel([
      edge({ kind: "bundle", target: `anchor:${sector.id}` }),
      edge({ id: "f" }),
    ]);
    expect(html).toContain("2 overlapping relationships");
    expect(html).toContain("Several lines pass under the pointer. Choose one.");
    expect(html).toContain(`${snap.organizations[0]!.name} and ${sector.label}`);
    expect(panel([edge({})], 2020)).toContain("Showing relationships active during 2020 only.");
  });

  it("lists agreements with their period and never attributes a consortium total", () => {
    const e = snap.graph.lenses.contracts.edges.find((x) => x.kind === "procurement")!;
    const g = snap.agreements.find((x) => x.id === e.recordIds[0])!;
    Object.assign(g, { programName: "Fictional programme", startOn: "2024-03-02" });
    g.rows = [{ ...g.rows[0]!, endOnAsStated: "2025-04-01" }];
    expect(panel([e])).toContain("(Fictional programme), 2 Mar 2024 to 1 Apr 2025");
    for (const a of g.attributions) Object.assign(a, { basis: "consortium_undisclosed" });
    expect(panel([e])).toMatch(/Consortium; total [^,]+, share undisclosed/);
  });
});

describe("institution panel", () => {
  it("summarizes a portfolio, and agreements in the other lenses", () => {
    const [id, companies] = [...index.portfolio].sort((a, b) => b[1].size - a[1].size)[0]!;
    const org = index.org.get(id)!;
    const panel = (lens: "capital" | "contracts", o = org) =>
      text(renderToStaticMarkup(<InstitutionPanel org={o} lens={lens} />));
    expect(panel("capital")).toContain(
      `Documented portfolio${companies.size}companies with a verified investment`,
    );
    const g = snap.agreements.find((x) => x.family === "procurement" && x.counterpartyId)!;
    const body = panel("contracts", index.org.get(g.counterpartyId!)!);
    expect(body).toMatch(/Procurement contracts\d+ CA\$[\d.]+[KMB]? current disclosed value/);
    expect(body).toContain("Grants are funding, not purchases; recipients are not customers.");
  });
});

describe("dossier sources", () => {
  const dossier = (slug: string) =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[`/company/${slug}`]}>
        <Routes>
          <Route path="/company/:slug" element={<DossierPage />} />
        </Routes>
      </MemoryRouter>,
    );
  it("say how a record was verified, what is withheld, and never link an unsafe address", () => {
    const org = index.companies[0]!;
    const [assertionId] = org.hq.assertionIds.length
      ? org.hq.assertionIds
      : org.legalName.assertionIds;
    snap.verification = { [assertionId!]: { kind: "draft", label: "Fictional check", at: null } };
    snap.withheldByOrg = { [org.id]: 2 };
    for (const s of Object.values(snap.sources)) s.url = "javascript:alert(1)";
    const html = dossier(org.slug);
    expect(html).toContain("Fictional check");
    expect(html).toContain("2 records are not shown in this edition");
    expect(html).toContain("Link unavailable.");
    expect(html).not.toContain("javascript:");
    snap.withheldByOrg = { [org.id]: 1 };
    expect(dossier(org.slug)).toContain("1 record is not shown in this edition");
  });
});

describe("time filter sentence", () => {
  it("counts what is shown and says why records are left out", () => {
    const stats = { shown: 1, undated: 1, noEnd: 1, outside: 0 };
    expect(timeStatus({ mode: "active", year: 2020 }, stats)).toBe(
      "Showing relationships active during 2020: 1 record. 1 record has no date and is not placed in time. 1 agreement has no disclosed end date, so it is not counted as active. Cards, dossiers and the list show current facts.",
    );
    expect(
      timeStatus({ mode: "began", year: 2020 }, { shown: 2, undated: 3, noEnd: 4, outside: 0 }),
    ).toBe(
      "Showing relationships that began by the end of 2020: 2 records. 3 records have no date and are not placed in time. 4 agreements have no disclosed end date, so they are not counted as active. Cards, dossiers and the list show current facts.",
    );
  });
});

describe("explorer address", () => {
  const read = (search: string) => {
    let state: Record<string, unknown> = {};
    const Probe = () => {
      state = { ...useExplorerState().state };
      return null;
    };
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[`/${search}`]}>
        <Probe />
      </MemoryRouter>,
    );
    return state;
  };
  it("reads every setting, and falls back on anything it does not know", () => {
    expect(
      read(
        "?lens=contracts&q=a&sector=s&province=ON&stage=seed&market=public&sel=o&view=list&mode=2d&grants=0&dir=0&asof=2020&tmode=active&rel=a,,b",
      ),
    ).toMatchObject({
      ...{ lens: "contracts", q: "a", sector: "s", province: "ON", stage: "seed" },
      ...{ market: "public", sel: "o", view: "list", mode: "2d", grants: false },
      ...{ directory: false, asof: 2020, tmode: "active", rel: ["a", "b"] },
    });
    expect(read("?lens=x&view=x&mode=x&asof=1850&tmode=x")).toMatchObject({
      ...{ lens: "capital", q: "", sector: "", province: "", stage: "", market: "", sel: null },
      ...{ view: "graph", mode: null, grants: true, directory: true, asof: null },
      ...{ tmode: "began", rel: [] },
    });
  });
});
