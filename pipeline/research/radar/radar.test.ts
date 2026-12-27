import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Corpus } from "../../../src/domain/schema/corpus";
import { limitToRecords } from "../check/run";
import { buildNameIndex, findMentions, matchName } from "./match";
import {
  extractAmounts,
  formDPrimaryDocUrl,
  parseDailyIndex,
  parseFeed,
  parseFormDSubmission,
  inScope,
} from "./parse";
import { isCanadianStateCode } from "./sources";
import { dailyIndexUrl, formDLead, sweep, weekdays } from "./sweep";

// Synthetic test data only: invented companies, numbers and URLs.

const INDEX = `Description:           Daily Index of EDGAR Dissemination Feed by Form Type
Last Data Received:    Oct 29, 2026

Form Type   Company Name                                                  CIK         Date Filed  File Name
---------------------------------------------------------------------------------------------------------------------------------------------
1-A/A            EXAMPLE ARTS RESEARCH, INC.                             1083468     20261029    edgar/data/1083468/0001683168-26-008153.txt
D                Example Robotics Inc.                                    2000001     20261029    edgar/data/2000001/0002000001-26-000001.txt
D/A              Example Fund LP                                          2000002     20261029    edgar/data/2000002/0002000002-26-000002.txt
SC 13G           Some Holder LLC                                          2000003     20261029    edgar/data/2000003/0002000003-26-000003.txt
`;

function submission(o: {
  accession: string;
  cik: string;
  name: string;
  state: string;
  city: string;
  industry?: string;
  fundType?: string;
  sold?: string;
  offered?: string;
  firstSale?: string;
  type?: string;
}) {
  return `<SEC-DOCUMENT>${o.accession}.txt : 20261029
<SEC-HEADER>${o.accession}.hdr.sgml : 20261029
ACCESSION NUMBER:		${o.accession}
CONFORMED SUBMISSION TYPE:	${o.type ?? "D"}
FILED AS OF DATE:		20261029

FILER:

	COMPANY DATA:
		COMPANY CONFORMED NAME:			${o.name}
		CENTRAL INDEX KEY:			000${o.cik}

	BUSINESS ADDRESS:
		STREET 1:		1 EXAMPLE STREET
		CITY:			${o.city}
		STATE:			${o.state}
		ZIP:			K1A 0A1
</SEC-HEADER>
<DOCUMENT>
<TYPE>${o.type ?? "D"}
<TEXT>
<XML>
<?xml version="1.0"?>
<edgarSubmission>
  <submissionType>${o.type ?? "D"}</submissionType>
  <primaryIssuer>
    <entityName>${o.name}</entityName>
    <issuerAddress><city>${o.city}</city><stateOrCountry>${o.state}</stateOrCountry></issuerAddress>
    <jurisdictionOfInc>CANADA</jurisdictionOfInc>
    <yearOfInc><withinFiveYears>true</withinFiveYears><value>2021</value></yearOfInc>
  </primaryIssuer>
  <relatedPersonsList><relatedPersonInfo><relatedPersonName><firstName>Should</firstName><lastName>NotAppear</lastName></relatedPersonName></relatedPersonInfo></relatedPersonsList>
  <offeringData>
    <industryGroup><industryGroupType>${o.industry ?? "Other Technology"}</industryGroupType>${o.fundType ? `<investmentFundInfo><investmentFundType>${o.fundType}</investmentFundType></investmentFundInfo>` : ""}</industryGroup>
    <typeOfFiling><newOrAmendment><isAmendment>${o.type === "D/A" ? "true" : "false"}</isAmendment></newOrAmendment><dateOfFirstSale>${o.firstSale ? `<value>${o.firstSale}</value>` : "<yetToOccur>true</yetToOccur>"}</dateOfFirstSale></typeOfFiling>
    <typesOfSecuritiesOffered><isEquityType>true</isEquityType><isOptionToAcquireType>true</isOptionToAcquireType></typesOfSecuritiesOffered>
    <offeringSalesAmounts><totalOfferingAmount>${o.offered ?? "5000000"}</totalOfferingAmount><totalAmountSold>${o.sold ?? "2500000"}</totalAmountSold></offeringSalesAmounts>
  </offeringData>
</edgarSubmission>
</XML>
</TEXT>
</DOCUMENT>
</SEC-DOCUMENT>`;
}

function corpus(): Corpus {
  return {
    organizations: [
      {
        id: "org_a",
        kind: "company",
        slug: "example-robotics",
        name: "Example Robotics",
        mergedInto: null,
        isDemo: false,
      },
      {
        id: "org_b",
        kind: "company",
        slug: "photonic-example",
        name: "Photonic",
        mergedInto: null,
        isDemo: false,
      },
      {
        id: "org_c",
        kind: "investor",
        slug: "example-capital",
        name: "Example Capital",
        mergedInto: null,
        isDemo: false,
      },
    ],
    assertions: [
      {
        id: "asr_1",
        subjectId: "org_b",
        predicate: "legal_name",
        value: "Photonic Inc.",
        verification: "proposed",
      },
      {
        id: "asr_2",
        subjectId: "org_a",
        predicate: "legal_name",
        value: "Example Robotics Inc.",
        verification: "proposed",
      },
    ],
    rounds: [],
  } as unknown as Corpus;
}

describe("radar parsers", () => {
  it("parses the daily index, including form types with spaces", () => {
    const e = parseDailyIndex(INDEX);
    expect(e.map((x) => x.formType)).toEqual(["1-A/A", "D", "D/A", "SC 13G"]);
    expect(e[1]).toEqual({
      formType: "D",
      company: "Example Robotics Inc.",
      cik: "2000001",
      dateFiled: "2026-10-29",
      path: "edgar/data/2000001/0002000001-26-000001.txt",
    });
  });

  it("reads issuer-level Form D fields and never the related persons", () => {
    const txt = submission({
      accession: "0002000001-26-000001",
      cik: "2000001",
      name: "Example Robotics Inc.",
      state: "A6",
      city: "OTTAWA",
      firstSale: "2026-10-01",
    });
    const d = parseFormDSubmission(txt)!;
    expect(d).toMatchObject({
      accession: "0002000001-26-000001",
      cik: "2000001",
      submissionType: "D",
      filedOn: "2026-10-29",
      businessState: "A6",
      businessCity: "OTTAWA",
      entityName: "Example Robotics Inc.",
      issuerState: "A6",
      yearOfInc: "2021",
      industryGroup: "Other Technology",
      isAmendment: false,
      dateOfFirstSale: "2026-10-01",
      firstSaleYetToOccur: false,
      totalOfferingAmount: "5000000",
      totalAmountSold: "2500000",
      securities: ["equity", "option or warrant"],
    });
    expect(JSON.stringify(d)).not.toContain("NotAppear");
    expect(
      parseFormDSubmission(
        txt.replace("CONFORMED SUBMISSION TYPE:\tD", "CONFORMED SUBMISSION TYPE:\t10-K"),
      ),
    ).toBeNull();
    expect(formDPrimaryDocUrl("2000001", "0002000001-26-000001")).toBe(
      "https://www.sec.gov/Archives/edgar/data/2000001/000200000126000001/primary_doc.xml",
    );
  });

  it("knows the EDGAR codes for Canada", () => {
    expect(["A0", "A6", "A8", "B0", "Z4", "a6"].every(isCanadianStateCode)).toBe(true);
    expect(["MD", "NY", "X0", "", null].some(isCanadianStateCode)).toBe(false);
  });

  it("parses Atom and RSS feeds, decoding entities and CDATA", () => {
    const atom = parseFeed(
      `<feed><entry><title>Example &amp; Co. gets $2 million</title><id>https://www.canada.ca/a.html</id><summary type="html">&lt;p&gt;Funding for drones&lt;/p&gt;</summary><author><name>National Defence</name></author><category term="news releases"/><updated>2026-10-30T15:07:12-04:00</updated><link href="https://www.canada.ca/a.html"/></entry></feed>`,
    );
    expect(atom).toEqual([
      {
        title: "Example & Co. gets $2 million",
        link: "https://www.canada.ca/a.html",
        published: "2026-10-30T15:07:12-04:00",
        summary: "Funding for drones",
        author: "National Defence",
        category: "news releases",
      },
    ]);
    const rss = parseFeed(
      `<rss><channel><item><title><![CDATA[Example raises $5M]]></title><link>https://example.test/a</link><pubDate>Fri, 30 Oct 2026 10:00:00 +0000</pubDate><description><![CDATA[<p>A seed round</p>]]></description></item></channel></rss>`,
    );
    expect(rss[0]).toMatchObject({
      title: "Example raises $5M",
      link: "https://example.test/a",
      summary: "A seed round",
    });
  });

  it("extracts dollar amounts as written", () => {
    expect(
      extractAmounts(
        "PrairiesCan provides $2,993,348; the US$4.5 million round and C$12M, again $2,993,348.",
      ),
    ).toEqual(["$2,993,348", "US$4.5 million", "C$12M"]);
    expect(extractAmounts("part of a $3.8-billion plan")).toEqual(["$3.8-billion"]);
  });

  it("keeps scope words narrow", () => {
    for (const text of [
      "a contract with the Canadian Space Agency",
      "space-based surveillance",
      "dual-use robotics",
      "Regional Defence Investment Initiative",
      "an IDEaS challenge award",
    ])
      expect(inScope(text), text).toBe(true);
    for (const text of [
      "a food security project in the Arctic",
      "new lab space for the college",
      "strengthening economic sovereignty",
      "new ideas for local businesses",
    ])
      expect(inScope(text), text).toBe(false);
  });
});

describe("radar matching", () => {
  it("matches filer names exactly and mentions only distinctive names", () => {
    const idx = buildNameIndex(corpus());
    expect(matchName(idx, "EXAMPLE ROBOTICS INC.").map((r) => r.slug)).toEqual([
      "example-robotics",
    ]);
    expect(matchName(idx, "Example Robotics Holdings Inc.")).toEqual([]);
    // Investors are not matched as companies.
    expect(matchName(idx, "Example Capital")).toEqual([]);
    expect(
      findMentions(idx, "Minister announces support for Example Robotics Inc. in Ottawa").map(
        (r) => r.slug,
      ),
    ).toEqual(["example-robotics"]);
    // A single ordinary word is never a mention.
    expect(findMentions(idx, "New photonic sensors for the Arctic")).toEqual([]);
  });

  it("ranks Form D leads: existing, fund, candidate, low", () => {
    const idx = buildNameIndex(corpus());
    const lead = (name: string, extra: Partial<Parameters<typeof submission>[0]> = {}) =>
      formDLead(
        parseFormDSubmission(
          submission({
            accession: "0000000001-26-000001",
            cik: "1",
            name,
            state: "A6",
            city: "TORONTO",
            ...extra,
          }),
        )!,
        idx,
      );
    expect(lead("Example Robotics Inc.").relevance).toBe("existing");
    expect(lead("Example Robotics Inc.").place).toBe("Toronto, ON");
    expect(
      lead("Some Fund LP", { industry: "Pooled Investment Fund", fundType: "Venture Capital Fund" })
        .relevance,
    ).toBe("fund");
    expect(lead("New Sensor Co.").relevance).toBe("candidate");
    expect(lead("Condo Partners Inc.", { industry: "Residential" }).relevance).toBe("low");
  });
});

describe("radar dates", () => {
  it("lists weekdays and builds index URLs", () => {
    expect(weekdays("2026-10-30", "2026-11-02")).toEqual(["2026-10-30", "2026-11-02"]);
    expect(dailyIndexUrl("2026-10-29")).toBe(
      "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261029.idx",
    );
    expect(dailyIndexUrl("2026-01-05")).toContain("/2026/QTR1/form.20260105.idx");
  });
});

describe("record filter of the check", () => {
  it("keeps only listed records, or all without a list", () => {
    const recs = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(limitToRecords(recs, ["c", "a"]).map((r) => r.id)).toEqual(["a", "c"]);
    expect(limitToRecords(recs, null)).toBe(recs);
  });
});

describe("sweep", () => {
  it("reads only allowed paths, writes leads and state, and does not repeat seen items", async () => {
    const pages: Record<string, { status: number; body: string }> = {
      "https://www.sec.gov/robots.txt": {
        status: 200,
        body: "User-agent: *\nDisallow: /cgi-bin\n",
      },
      [dailyIndexUrl("2026-10-29")]: { status: 200, body: INDEX },
      "https://www.sec.gov/Archives/edgar/data/2000001/0002000001-26-000001.txt": {
        status: 200,
        body: submission({
          accession: "0002000001-26-000001",
          cik: "2000001",
          name: "Example Robotics Inc.",
          state: "A6",
          city: "OTTAWA",
          firstSale: "2026-10-01",
        }),
      },
      "https://www.sec.gov/Archives/edgar/data/2000002/0002000002-26-000002.txt": {
        status: 200,
        body: submission({
          accession: "0002000002-26-000002",
          cik: "2000002",
          name: "Example Fund LP",
          state: "NY",
          city: "NEW YORK",
          type: "D/A",
        }),
      },
      "https://api.io.canada.ca/robots.txt": { status: 404, body: "" },
      "https://www.canada.ca/robots.txt": {
        status: 200,
        body: "User-agent: *\nDisallow: /en/sr/srb.html\n",
      },
      "https://www.canada.ca/en/news/a.html": {
        status: 200,
        body: "<html><nav>Menu</nav><main><h1>Support</h1><p>The Minister announced $1,500,000 for Example Robotics Inc. to build uncrewed vehicles for Arctic surveillance.</p></main></html>",
      },
    };
    const feed = `<feed><entry><title>Government invests in Arctic drones</title><summary>Investment in defence innovation</summary><author><name>National Defence</name></author><updated>2026-10-30T10:00:00-04:00</updated><link href="https://www.canada.ca/en/news/a.html"/></entry><entry><title>Minister visits a base</title><summary>A visit</summary><updated>2026-10-30T09:00:00-04:00</updated><link href="https://www.canada.ca/en/news/b.html"/></entry></feed>`;
    const asked: string[] = [];
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      asked.push(url);
      if (url.startsWith("https://api.io.canada.ca/io-server/"))
        return new Response(
          url.includes("dept=departmentnationaldefense") ? feed : "<feed></feed>",
        );
      const p = pages[url];
      return p
        ? new Response(p.body, { status: p.status })
        : new Response("missing", { status: 404 });
    }) as typeof fetch;
    const cacheDir = mkdtempSync(join(tmpdir(), "radar-"));
    const opts = {
      corpus: corpus(),
      cacheDir,
      today: "2026-10-30",
      since: "2026-10-29",
      until: "2026-10-29",
      fetchImpl: fakeFetch,
      sleep: async () => {},
      now: () => Date.parse("2026-10-30T20:15:00Z"),
    };
    const r = await sweep(opts);
    expect(r.dir).toBe(join(cacheDir, "radar", "2026-10-30T2015Z"));
    const round = r.leads.find((l) => l.kind === "private_round")!;
    expect(round).toMatchObject({
      relevance: "existing",
      reportedName: "Example Robotics Inc.",
      place: "Ottawa, ON",
    });
    expect(round.matches.map((m) => m.how)).toEqual(["exact-name"]);
    // The New York fund is read once, then remembered as outside Canada.
    expect(r.leads.filter((l) => l.kind === "private_round")).toHaveLength(1);
    const gov = r.leads.find((l) => l.kind === "government_announcement")!;
    expect(gov).toMatchObject({
      relevance: "existing",
      amounts: ["$1,500,000"],
      department: "National Defence",
    });
    // The release without money words is not opened.
    expect(asked).not.toContain("https://www.canada.ca/en/news/b.html");
    expect(asked.some((u) => u.includes("/cgi-bin"))).toBe(false);
    const md = readFileSync(join(r.dir!, "leads.md"), "utf8");
    expect(md).toContain("## 1. Private rounds at companies already in CANDEF (1)");
    expect(md).toContain("$2,500,000 of $5,000,000");
    expect(md).toContain("## 2. Announcements naming CANDEF companies (1)");
    expect(existsSync(join(cacheDir, "radar", "state.json"))).toBe(true);

    // A second sweep over the same window finds nothing new.
    const again = await sweep({ ...opts, now: () => Date.parse("2026-10-30T21:00:00Z") });
    expect(again.leads).toHaveLength(0);
    expect(again.stats.sec.skippedKnownForeign).toBe(0);
  });

  it("lists new filers and announcements, flags federal rows and reports what went wrong", async () => {
    const filers = [
      { cik: "11", name: "New Sensor Co.", state: "A6", industry: "Computers" },
      { cik: "12", name: "Second Sensor Co.", state: "A8", sold: "Indefinite" },
      { cik: "13", name: "Some Fund LP", state: "A1", fundType: "Venture Capital Fund" },
      { cik: "14", name: "Condo | Partners Inc.", state: "Z4", industry: "Residential" },
      { cik: "15", name: "Missing Co.", state: "A6" },
      { cik: "16", name: "Example Robotics Inc.", state: "A6", type: "D/A" },
    ].map((f) => ({ ...f, city: "TROIS-RIVIERES", accession: `00-26-${f.cik}` }));
    const path = (f: { cik: string; accession: string }) =>
      `edgar/data/${f.cik}/${f.accession}.txt`;
    const row = (f: (typeof filers)[number]) =>
      `D    ${f.name}    ${f.cik}    20261029    ${path(f)}\n`;
    const entry = (n: number, title: string) =>
      `<entry><title>${title}</title><updated>2026-10-2${n}T10:00:00Z</updated><link href="https://www.canada.ca/${n}.html"/></entry>`;
    const pages: Record<string, string> = {
      "https://www.sec.gov/robots.txt": "",
      "https://www.canada.ca/robots.txt": "User-agent: *\nDisallow: /3.html\n",
      [dailyIndexUrl("2026-10-29")]: `${"-".repeat(40)}\n${filers.map(row).join("")}`,
      ...Object.fromEntries(
        filers
          .filter((f) => f.name !== "Missing Co.")
          .map((f) => [`https://www.sec.gov/Archives/${path(f)}`, submission(f)]),
      ),
      "https://www.canada.ca/1.html": "<main>$2 million for satellites</main>",
      "https://www.canada.ca/2.html": "<main>$3 million for a rink</main>",
    };
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("dept=spaceagency"))
        return new Response(
          `<feed>${entry(1, "Funding A")}${entry(2, "Funding B")}${entry(3, "Funding C")}</feed>`,
        );
      if (url.includes("dept=fednor")) return new Response("busy", { status: 503 });
      if (url.includes("dept=")) return new Response("<feed></feed>");
      return url in pages ? new Response(pages[url]) : new Response("", { status: 404 });
    }) as typeof fetch;
    const cacheDir = mkdtempSync(join(tmpdir(), "radar-"));
    const federalIndexFile = join(cacheDir, "leads.jsonl");
    writeFileSync(
      federalIndexFile,
      JSON.stringify({
        name: "Second Sensor Company",
        otherNames: ["SECOND SENSOR"],
        tier: "A",
        dndContractValue: 1_500_000,
        csaValue: 0,
        grantValue: 250_000,
        contractValue: 1_500_000,
        provinces: ["QC"],
      }) + "\n",
    );
    const r = await sweep({
      corpus: corpus(),
      cacheDir,
      today: "2026-10-30",
      federalIndexFile,
      fetchImpl,
      sleep: async () => {},
      now: () => Date.parse("2026-10-30T20:15:00Z"),
      since: "2026-10-28",
      dryRun: true,
    });
    expect(r.dir).toBeNull();
    expect(existsSync(join(cacheDir, "radar"))).toBe(false);
    expect(r.leads[1]!.federal).toEqual({
      name: "Second Sensor Company",
      tier: "A",
      dndContractValue: 1_500_000,
      csaValue: 0,
      grantValue: 250_000,
      contractValue: 1_500_000,
      provinces: ["QC"],
    });
    expect(r.markdown).toMatchInlineSnapshot(`
      "# Rounds radar, sweep 2026-10-30T2015Z

      Internal. **Leads only: nothing here is evidence.** For each lead, follow docs/RADAR.md section 3 (read the primary source, then record). Kept in research-cache/ (never committed).

      Window: Form D from 2026-10-28, government news from 2026-10-28, to 2026-10-30. Requests made: 29.

      ## 1. Private rounds at companies already in CANDEF (1)

      | Filed | CANDEF company | Filer as reported | Place | Sold of offered (USD, as filed) | First sale | Securities | Form D |
      | --- | --- | --- | --- | --- | --- | --- | --- |
      | 2026-10-29 | Example Robotics (example-robotics) | Example Robotics Inc. | Trois-Rivieres, ON | $2,500,000 of $5,000,000 | yet to occur | equity, option or warrant | [D/A (amendment)](https://www.sec.gov/Archives/edgar/data/16/002616/primary_doc.xml) |

      ## 2. Announcements naming CANDEF companies (0)

      None this sweep.

      ## 3. New Canadian companies with private rounds (2 candidates)

      Not in CANDEF. Candidates for a future batch only after the scope check (defence, security, space or dual-use, P-01). Filers with federal defence or space rows are listed first.

      | Filed | Filer | Place | Industry (as filed) | Sold of offered (USD) | Federal rows | Form D |
      | --- | --- | --- | --- | --- | --- | --- |
      | 2026-10-29 | Second Sensor Co. | Trois-Rivieres, QC | Other Technology | Indefinite of $5,000,000 | tier A; DND contracts 1.50M, CSA 0.00M, grants 0.25M (index, not verified) | [D](https://www.sec.gov/Archives/edgar/data/12/002612/primary_doc.xml) |
      | 2026-10-29 | New Sensor Co. | Trois-Rivieres, ON | Computers | $2,500,000 of $5,000,000 | none found in the index | [D](https://www.sec.gov/Archives/edgar/data/11/002611/primary_doc.xml) |

      ## 4. Funding announcements in scope, no CANDEF company named (1)

      | Date | Announcement | From | Amounts in text |
      | --- | --- | --- | --- |
      | 2026-10-21 | [Funding A](https://www.canada.ca/1.html) | spaceagency | $2 million |

      ## 5. Not listed (details in leads.json)

      - Canadian Form D filings by pooled investment funds: 1.
      - Canadian Form D filings in other industries (real estate, finance, mining, health care, retail and similar): 1.
      - Announcements opened without scope words or amounts: 1.

      ## Run notes

      - SEC: 3 weekday(s), 1 daily index file(s), 6 Form D filings, 5 submissions read, 0 skipped (filer known to be outside Canada), 5 Canadian.
      - Government of Canada news: 14 feed(s), 3 new item(s), 2 release(s) opened.
      - News feeds: 0 feed(s), 0 item(s).
      - SEC: edgar/data/15/00-26-15.txt: HTTP 404 (retried next sweep)
      - SEC: no daily index yet for 2026-10-30
      - Government news page https://www.canada.ca/3.html: robots.txt of www.canada.ca disallows /3.html
      - Government news fednor: HTTP 503
      "
    `);
  });
});
