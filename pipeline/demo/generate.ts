/**
 * Fictional demonstration corpus generator.
 *
 * Every organization, person, amount and source produced here is FICTIONAL. Sources use the
 * reserved `example.invalid` domain so no URL can resolve to a real page. The corpus is flagged
 * `isDemo`, and the compiler refuses to mix it with real research (gate `demo-isolation`).
 *
 * The fixture deliberately reproduces the hard patterns found in the M0.5 spike: tranched rounds,
 * firm-plus-fund participation, consortium agreements, cumulative amendment rows (including
 * negative amendments), grants vs procurement, undisclosed amounts, unconfirmed leads,
 * not-researched topics, disputed values, subsidiaries, acquisitions and public companies.
 */
import { fold } from "../../src/domain/search";
import type {
  Assertion,
  Corpus,
  Disclosure,
  Evidence,
  Money,
  Organization,
  Participation,
  ResearchAttempt,
} from "../../src/domain/schema/corpus";
import { sealDemoCorpus } from "../compile/hash";
import { originalRow, party, random, recorder, statement, TODAY } from "./records";

/** Eligible segments (PRODUCT.md §1) with subsectors used for layout and filtering. */
const TAXONOMY = [
  {
    id: "cyber",
    label: "Cybersecurity",
    definition: "Cybersecurity and secure enterprise infrastructure.",
    weight: 16,
    subs: ["Identity and access", "Threat detection", "Secure infrastructure"],
  },
  {
    id: "comms",
    label: "Communications",
    definition: "Communications and networking.",
    weight: 12,
    subs: ["Secure networking", "Radio and spectrum", "Mesh and edge"],
  },
  {
    id: "space",
    label: "Space and earth observation",
    definition: "Space, satellites and earth observation.",
    weight: 14,
    subs: ["Satellite communications", "Earth observation", "Space hardware"],
  },
  {
    id: "logistics",
    label: "Logistics",
    definition: "Logistics and supply-chain technology.",
    weight: 8,
    subs: ["Supply-chain visibility", "Fleet and maintenance"],
  },
  {
    id: "sensors",
    label: "Sensors",
    definition: "Sensors and environmental monitoring with documented security applications.",
    weight: 9,
    subs: ["Maritime sensing", "Optical and RF sensing"],
  },
  {
    id: "robotics",
    label: "Robotics and automation",
    definition: "Non-weaponized robotics and industrial automation.",
    weight: 10,
    subs: ["Autonomous mobile robots", "Inspection robotics"],
  },
  {
    id: "materials",
    label: "Advanced materials",
    definition: "Advanced materials and manufacturing.",
    weight: 8,
    subs: ["Composites", "Additive manufacturing"],
  },
  {
    id: "resilience",
    label: "Infrastructure resilience",
    definition: "Critical-infrastructure resilience.",
    weight: 9,
    subs: ["Grid and energy resilience", "Industrial control security"],
  },
  {
    id: "emergency",
    label: "Emergency response",
    definition: "Emergency response and disaster-support technology.",
    weight: 6,
    subs: ["Incident coordination", "Search and rescue tech"],
  },
];

const PROVINCES = [
  { province: "ON", cities: ["Ottawa", "Toronto", "Waterloo", "Kanata", "Kingston"], weight: 38 },
  { province: "QC", cities: ["Montréal", "Québec City", "Sherbrooke"], weight: 20 },
  { province: "BC", cities: ["Vancouver", "Victoria", "Burnaby"], weight: 15 },
  { province: "AB", cities: ["Calgary", "Edmonton"], weight: 10 },
  { province: "NS", cities: ["Halifax", "Dartmouth"], weight: 6 },
  { province: "NL", cities: ["St. John's", "Mount Pearl"], weight: 4 },
  { province: "MB", cities: ["Winnipeg"], weight: 4 },
  { province: "NB", cities: ["Fredericton", "Moncton"], weight: 3 },
];

const SYLLABLES_A = [
  "Kor",
  "Vel",
  "Tes",
  "Hal",
  "Nor",
  "Ary",
  "Qui",
  "Bre",
  "Lum",
  "Sev",
  "Ost",
  "Mar",
  "Cal",
  "Dra",
  "Fen",
  "Gir",
  "Jas",
  "Kel",
  "Mir",
  "Pax",
  "Rho",
  "Sil",
  "Tor",
  "Ul",
  "Var",
  "Wen",
  "Yar",
  "Zel",
  "Bal",
  "Cor",
  "Ith",
  "Ner",
];
const SYLLABLES_B = [
  "ane",
  "ix",
  "aric",
  "en",
  "ova",
  "eth",
  "ium",
  "ora",
  "and",
  "yte",
  "ion",
  "el",
  "ast",
  "ec",
  "ilo",
  "un",
  "ara",
  "ost",
  "ure",
  "iv",
  "esk",
  "olt",
  "am",
  "ith",
];
const ENDINGS = ["a", "o", "ar", "is", "en", "um", "ex", "ia"];

const FIRM_SUFFIXES = ["Ventures", "Capital", "Partners", "Growth", "Innovation Partners"];
const COMPANY_SUFFIXES = [
  "Systems",
  "Technologies",
  "Networks",
  "Robotics",
  "Labs",
  "Dynamics",
  "Analytics",
  "Materials",
  "Aerospace",
  "Security",
];
const DEPARTMENTS = [
  "Department of Continental Security",
  "Federal Space Office",
  "Maritime Research Directorate",
  "National Infrastructure Agency",
  "Northern Operations Command",
  "Public Safety Readiness Office",
  "Federal Research Council",
  "Coastal Services Agency",
  "Digital Government Service",
  "Emergency Preparedness Agency",
  "Provincial Hydro Authority",
  "Regional Transit Commission",
];
/** Program name and the index of its funding department. */
const PROGRAMS = [
  ["Industrial Research Assistance", 6],
  ["Defence Innovation Challenge", 0],
  ["Strategic Innovation Contributions", 2],
  ["Space Technology Development", 1],
  ["Regional Defence Investment", 0],
  ["Export Development Support", 8],
] as const;
const STAGES = [
  { stage: "seed", label: "Seed", amount: 2.5e6 },
  { stage: "series_a", label: "Series A", amount: 9e6 },
  { stage: "series_b", label: "Series B", amount: 24e6 },
  { stage: "series_c", label: "Series C", amount: 55e6 },
  { stage: "series_d_plus", label: "Series D", amount: 110e6 },
] as const;
const NEWS = ["Fictional Tech Daily", "Fictional Venture Wire"];

/**
 * The order of the random draws and of the `nextId` calls decides every id in the output: moving a
 * draw changes the whole corpus.
 */
export function generateDemoCorpus(options: { seed?: number; companies?: number } = {}): Corpus {
  const { rand, chance, pick, int } = random(options.seed ?? 20261013);
  const weighted = <T extends { weight: number }>(items: readonly T[]): T => {
    let r = rand() * items.reduce((s, i) => s + i.weight, 0);
    return items.find((item) => (r -= item.weight) <= 0) ?? items.at(-1)!;
  };
  const lognormal = (median: number, spread: number) =>
    median * Math.exp((rand() * 2 - 1) * spread);
  const yearMonth = (from: number, to: number) => `${int(from, to)}-0${int(1, 9)}`;

  const usedNames = new Set<string>();
  const coined = () => {
    // The two-syllable pool holds about 8,000 names. Large synthetic corpora (10,000+ companies)
    // exhaust it, so after repeated collisions a third syllable is added; small corpora never get
    // there, which keeps the demo output unchanged.
    for (let attempt = 0; ; attempt++) {
      const extra = attempt > 200 ? pick(SYLLABLES_B) : "";
      const word =
        pick(SYLLABLES_A) + pick(SYLLABLES_B) + extra + (chance(0.35) ? pick(ENDINGS) : "");
      if (!usedNames.has(word)) {
        usedNames.add(word);
        return word;
      }
    }
  };

  const corpus: Corpus = {
    schemaVersion: "0.3",
    isDemo: true,
    taxonomy: TAXONOMY.flatMap(({ id, label, definition, subs }) => [
      { id: `tax:${id}`, parentId: null, label, definition },
      ...subs.map((sub, i) => ({
        id: `tax:${id}.${i + 1}`,
        parentId: `tax:${id}`,
        label: sub,
        definition: `${sub} (${label.toLowerCase()}).`,
      })),
    ]),
    sources: [],
    organizations: [],
    assertions: [],
    rounds: [],
    agreements: [],
    acquisitions: [],
    programs: [],
    research: [],
  };

  const { nextId, provenance, addSource, addAssertion, addAgreement } = recorder(corpus, "demo", 5);

  const evidence = (sourceId: string, locator = "fictional record"): Evidence[] => [
    { sourceId, locator, locatorQuality: "body" },
  ];
  const place = (country: string, province: string | null = null, city: string | null = null) => ({
    city,
    region: null,
    province,
    country,
  });

  const money = (amount: number | null, currency = "CAD", asStated?: string): Money =>
    amount === null
      ? { amount: null, currency, disclosure: "undisclosed", asStated: asStated ?? "not disclosed" }
      : {
          amount: String(Math.round(amount)),
          currency,
          disclosure: "disclosed",
          asStated: asStated ?? `${currency} ${(amount / 1e6).toFixed(1)}M`,
        };

  const org = (kind: Organization["kind"], name: string): Organization => {
    const slug = fold(name).replaceAll(" ", "-");
    const o: Organization = { id: nextId("org"), kind, slug, name, mergedInto: null, isDemo: true };
    corpus.organizations.push(o);
    return o;
  };

  // ---- Institutions ---------------------------------------------------------------------------
  const registry = addSource("registry", "Fictional Corporate Registry", "Registry extract", null);
  const govDataset = addSource(
    "gov_dataset",
    "Fictional Proactive Disclosure Dataset",
    "Contracts and contributions",
    null,
  );

  /** `focus` is the preferred sector; empty = any. */
  const investors: { firm: Organization; funds: Organization[]; focus: string }[] = [];
  for (let i = 0; i < 34; i++) {
    const firm = org("investor_firm", `${coined()} ${pick(FIRM_SUFFIXES)}`);
    addAssertion(firm.id, "hq_location", place("CA", pick(PROVINCES).province), evidence(registry));
    const funds = ["I", "II"].slice(0, chance(0.35) ? int(1, 2) : 0).map((numeral) => {
      const fund = org("fund", `${firm.name} Fund ${numeral}`);
      addAssertion(fund.id, "managed_by", firm.id, evidence(registry));
      return fund;
    });
    investors.push({ firm, funds, focus: pick(TAXONOMY).id });
  }
  // Foreign investors appear as contextual entities (P-17) when they invest in Canadian companies.
  for (let i = 0; i < 6; i++) {
    const firm = org("investor_firm", `${coined()} ${pick(["Capital", "Ventures"])} (US)`);
    addAssertion(firm.id, "hq_location", place("US"), evidence(registry));
    investors.push({ firm, funds: [], focus: pick(TAXONOMY).id });
  }
  const publicBody = (name: string) => org("government_body", `${name} (fictional)`);
  for (const name of [
    "Northern Development Bank",
    "Provincial Investment Corporation",
    "Crown Innovation Fund",
  ])
    investors.push({ firm: publicBody(name), funds: [], focus: "" });
  for (let i = 0; i < 4; i++) {
    const firm = org("corporate", `${coined()} Industries`);
    investors.push({ firm, funds: [], focus: pick(TAXONOMY).id });
    rand(); // An attribute that no longer exists used this draw; dropping it would change every id.
  }

  const departments = DEPARTMENTS.map(publicBody);
  const institutes = [
    "Northern Polytechnic",
    "Atlantic Ocean Institute",
    "Prairie Robotics Lab",
  ].map((name) => org("research_institution", `${name} (fictional)`));
  const programs = PROGRAMS.map(([name, index]) => {
    const funder = departments[index]!;
    const program = { id: nextId("prg"), funderId: funder.id, name: `${name} (fictional)` };
    corpus.programs.push(program);
    return { program, funder };
  });
  const acquirers = ["US", "US", "US", "US", "GB", "GB"].map((country) => {
    const a = org("corporate", `${coined()} ${pick(["Group", "Holdings", "Systems Corp."])}`);
    addAssertion(a.id, "hq_location", place(country), evidence(registry));
    return a;
  });

  // ---- Companies ------------------------------------------------------------------------------
  const companies = Array.from({ length: options.companies ?? 380 }, () => {
    const sector = weighted(TAXONOMY);
    const subIndex = int(1, sector.subs.length);
    const company = org("company", `${coined()} ${pick(COMPANY_SUFFIXES)}`);
    const profile = rand(); // 0 = early, 1 = mature
    const about = (...args: [Assertion["predicate"], unknown, Evidence[], Partial<Assertion>?]) =>
      addAssertion(company.id, ...args);
    const interpreted = { epistemic: "analyst_interpretation" } as const;

    const press = addSource(
      "company_release",
      company.name,
      `${company.name} newsroom`,
      `${int(2016, 2026)}`,
    );
    // Renamed legal entity: the earlier approved name is kept as history (supersession).
    const renamed = chance(0.05)
      ? {
          supersedes: about("legal_name", `${company.name} Technologies Ltd.`, evidence(registry), {
            verification: "superseded",
            asOf: "2019-06",
          }),
          validFrom: "2022-04",
        }
      : {};
    about("legal_name", `${company.name} Inc.`, evidence(registry), renamed);

    const { province, cities } = weighted(PROVINCES);
    const city = pick(cities);
    const hqRoll = rand();
    if (hqRoll < 0.82) {
      about("hq_location", place("CA", province, city), evidence(press, "about page"), {
        primary: true,
      });
    } else if (hqRoll < 0.88) {
      // Disputed city inside one metro (F-11): two verified values.
      about("hq_location", place("CA", province, city), evidence(press, "headline"));
      const deck = addSource("company_release", company.name, "Investor deck", "2025");
      about(
        "hq_location",
        place("CA", province, cities.find((x) => x !== city) ?? `${city} (east)`),
        evidence(deck, "fictional investor deck, company slide"),
      );
    } else if (hqRoll < 0.94) {
      // Province known from a registry, city not evidenced.
      about("hq_location", place("CA", province), evidence(registry));
    } // else: HQ not researched

    if (chance(0.85)) about("founded_year", int(2006, 2023), evidence(press));
    about(
      "description",
      `Fictional ${sector.subs[subIndex - 1]!.toLowerCase()} company created for demonstration; no real-world counterpart.`,
      evidence(press),
      interpreted,
    );
    about("classified_as", `tax:${sector.id}.${subIndex}`, evidence(press), {
      primary: true,
      ...interpreted,
    });
    if (chance(0.18))
      about("classified_as", `tax:${pick(TAXONOMY).id}.1`, evidence(press), interpreted);
    about(
      "eligibility",
      {
        decision: "included",
        rationale:
          "Fictional documented relationship with a security or defence-adjacent institution.",
      },
      evidence(press),
      interpreted,
    );
    if (profile > 0.9 && chance(0.6))
      about(
        "public_listing",
        { exchange: pick(["TSX", "TSXV"]), ticker: company.name.slice(0, 3).toUpperCase() + "D" },
        evidence(registry),
      );

    /** Which topics the fixture researched; the others stay "not researched". */
    const researched: Partial<Record<ResearchAttempt["topic"], ResearchAttempt>> = {};
    for (const topic of ["identity", "financing", "agreements", "eligibility"] as const) {
      if (topic === "financing" && chance(0.12)) continue; // not researched
      if (topic === "agreements" && chance(0.08)) continue;
      researched[topic] = {
        id: nextId("res"),
        subjectId: company.id,
        topic,
        sourcesSearched: ["company newsroom", "fictional disclosure dataset"],
        outcome: "found",
        by: "demo-fixture",
        at: chance(0.1) ? "2025-02" : "2026-09",
        nextReview: chance(0.1) ? "2026-03" : "2027-03",
      };
      corpus.research.push(researched[topic]);
    }
    return { org: company, sectorId: sector.id, profile, researched };
  });

  // ---- Financing rounds -----------------------------------------------------------------------
  for (const c of companies) {
    if (!c.researched.financing) continue;
    if (c.profile < 0.12) {
      c.researched.financing.outcome = "none_found";
      continue;
    }
    const leads = investors.filter((inv) => inv.focus === c.sectorId || inv.focus === "");
    let year = int(2015, 2020);
    for (const { stage, label, amount } of STAGES.slice(0, 1 + Math.floor(c.profile * 4.2))) {
      year = Math.min(2026, year + int(1, 2));
      const currency = chance(0.2) ? "USD" : "CAD";
      const total = amount * (0.5 + rand());
      const undisclosed = chance(0.22);
      const og = { originGroup: `og:${c.org.id}:${stage}` };
      const release = addSource(
        "company_release",
        c.org.name,
        `${label} announcement`,
        `${year}-0${int(1, 9)}`,
        og,
      );
      const press = addSource("news", pick(NEWS), `${c.org.name} raises ${label}`, `${year}`, og);
      // A few rounds are known only from independent reporting (drawn dashed; DESIGN encodings).
      const pressOnly = chance(0.06);
      const primary = pressOnly ? press : release;

      const disclosures: Disclosure[] = [];
      const disclose = (
        date: string,
        kind: Disclosure["kind"],
        value: number | null,
        amountBasis: Disclosure["amountBasis"],
        source: string,
      ) =>
        disclosures.push({
          id: nextId("dis"),
          date,
          kind,
          amount: money(value, currency),
          amountBasis,
          amountNature: "unspecified",
          ...provenance(evidence(source)),
        });
      const pattern = rand();
      if (undisclosed) {
        disclose(`${year}-03`, "single", null, "unknown", primary);
      } else if (pattern < 0.12) {
        // Tranched: first close then cumulative final (must NOT be summed).
        disclose(`${year}-02`, "first_close", total * 0.65, "incremental", press);
        disclose(`${year}-11`, "final", total, "cumulative_round_total", primary);
      } else if (pattern < 0.17) {
        // Two incremental tranches, no cumulative statement: sum is valid.
        disclose(`${year}-02`, "first_close", total * 0.6, "incremental", primary);
        disclose(`${year}-09`, "extension", total - total * 0.6, "incremental", press);
      } else if (pattern < 0.2) {
        // Extension with unknown basis: must resolve to "unclear".
        disclose(`${year}-04`, "unknown", total, "unknown", press);
        disclose(`${year + 1}-01`, "extension", total * 0.15, "incremental", press);
      } else {
        disclose(`${year}-05`, "single", total, "cumulative_round_total", primary);
      }

      const participations: Participation[] = [];
      const participants = int(1, 4);
      for (let p = 0; p < participants; p++) {
        const { firm, funds } = pick(p === 0 ? leads : investors);
        if (participations.some((x) => x.investorId === firm.id)) continue;
        const fund = funds.length > 0 && chance(0.7) ? pick(funds) : null;
        const leadRole = p === 0 && (chance(0.8) ? "lead" : "unknown");
        participations.push({
          reportedName: (fund ?? firm).name,
          investorId: firm.id,
          vehicleId: fund?.id ?? null,
          role: leadRole || "participant",
          disclosureIds: [],
          ...provenance(evidence(primary)),
        });
      }
      const unconfirmed = chance(0.07);
      const support = evidence(press);
      if (!unconfirmed && !pressOnly) support.unshift(...evidence(release));
      corpus.rounds.push({
        id: nextId("fin"),
        companyId: c.org.id,
        eventState: chance(0.85) ? "closed" : "announced",
        roundLabelAsStated: label,
        stage,
        instrument: "equity",
        proceeds: "primary",
        participantsCompleteness: chance(0.3) ? "partial_named" : "complete",
        disclosures,
        participations,
        ...provenance(support, unconfirmed ? "proposed" : "verified"),
      });
    }
  }

  // ---- Agreements -----------------------------------------------------------------------------
  const procurementRows = (original: number, amendments: number[] = []) => {
    const rows = [originalRow("2024-2025-Q1", original.toFixed(2))];
    let total = original;
    amendments.forEach((delta, i) => {
      total += delta;
      rows.push({
        reportingPeriod: `2025-2026-Q${i + 1}`,
        instrument: "amendment",
        originalValue: original.toFixed(2),
        amendmentValue: delta.toFixed(2),
        totalValue: total.toFixed(2),
        endOnAsStated: i === amendments.length - 1 && chance(0.3) ? "2026-12-31" : "2027-03-31",
      });
    });
    return rows;
  };
  const reference = (system: string, prefix: string, id: string) => [
    { system, value: `${prefix}-${id.slice(-5).toUpperCase()}` },
  ];

  for (const c of companies) {
    if (!c.researched.agreements) continue;
    const contracts = chance(0.55) ? int(1, 4) : 0;
    for (let k = 0; k < contracts; k++) {
      const buyer = pick(departments);
      const original = chance(0.4) ? lognormal(40e3, 0.8) : lognormal(900e3, 1.6);
      const amendments = chance(0.3)
        ? Array.from({ length: int(1, 2) }, () =>
            chance(0.2) ? -original * 0.25 : original * (0.2 + rand() * 0.6),
          )
        : [];
      const id = nextId("agr");
      addAgreement({
        id,
        family: "procurement",
        disclosureRows: procurementRows(original, amendments),
        type: chance(0.15) ? "call_up" : "contract_award",
        title: pick([
          "Engineering services",
          "Prototype evaluation",
          "Software licences",
          "Field trial support",
          "Sensor equipment",
          "Data services",
        ]),
        externalIds: reference("demo-procurement-id", "DEMO", id),
        parties: [party(buyer, "buyer"), party(c.org, "prime", `${c.org.name.toUpperCase()} INC.`)],
        announcedOn: yearMonth(2019, 2026),
        evidence: evidence(govDataset, `row ${id}`),
      });
    }
    const grants = chance(0.45) ? int(1, 2) : 0;
    for (let k = 0; k < grants; k++) {
      const { program, funder } = pick(programs);
      const value = lognormal(350e3, 1.3);
      const year = `${int(2019, 2026)}`;
      // A few grants are known only from news coverage, not the disclosure dataset.
      const support = evidence(
        chance(0.06)
          ? addSource("news", pick(NEWS), `${c.org.name} receives ${program.name} funding`, year)
          : govDataset,
      );
      const id = nextId("agr");
      addAgreement({
        id,
        family: "grant_contribution",
        type: chance(0.7) ? "contribution" : "grant",
        title: pick([
          "Technology demonstration",
          "Research collaboration",
          "Scale-up support",
          "Export readiness",
        ]),
        programId: program.id,
        externalIds: reference("demo-gc-agreement", "GC", id),
        parties: [party(funder, "funder"), party(c.org, "recipient")],
        valueStatements: [statement(money(value), "awarded", support)],
        repayability: pick(["non_repayable", "conditionally_repayable", "unknown"]),
        announcedOn: year,
        evidence: support,
      });
    }
    if (chance(0.06)) {
      const partner = pick(institutes);
      const id = nextId("agr");
      const release = addSource("company_release", c.org.name, "Partnership announcement", "2025");
      const support = evidence(release, "fictional announcement, first paragraph");
      addAgreement({
        id,
        family: "partnership",
        type: chance(0.5) ? "mou" : "partnership",
        title: "Research partnership",
        parties: [party(partner, "partner"), party(c.org, "partner")],
        valueStatements: [
          statement(
            { ...money(null, "CAD", "no value (MOU)"), disclosure: "not_applicable" },
            "announced",
            support,
          ),
        ],
        announcedOn: `${int(2021, 2026)}`,
        evidence: support,
      });
    }
  }
  // Consortium agreements: one award, several recipients; allocations only sometimes disclosed.
  for (let k = 0; k < 10; k++) {
    const members = [...new Set(Array.from({ length: int(2, 3) }, () => pick(companies).org))];
    const buyer = pick(departments);
    const total = lognormal(6e6, 0.6);
    const withAllocations = chance(0.4);
    const id = nextId("agr");
    const support = evidence(govDataset, `row ${id}`);
    addAgreement({
      id,
      family: "procurement",
      type: "contract_award",
      title: "Consortium programme award",
      externalIds: reference("demo-procurement-id", "DEMO", id),
      parties: [
        party(buyer, "buyer"),
        ...members.map((m, i) => party(m, i === 0 ? "prime" : "member")),
      ],
      disclosureRows: procurementRows(total),
      valueStatements: [
        statement(
          money(total * 1.3, "CAD", "up to (options included)"),
          "maximum",
          support,
          "included",
        ),
      ],
      allocations: withAllocations
        ? members.map((m, i) => ({
            orgId: m.id,
            money: money(total * (i === 0 ? 0.6 : 0.4 / (members.length - 1))),
            evidence: support,
          }))
        : [],
      announcedOn: `${int(2021, 2026)}`,
      evidence: support,
    });
  }

  // Other transfer payments (source type O): a distinct family, never counted as a grant or a
  // purchase. Fixed ids and picks, so the random sequence and every other demo id stay unchanged.
  const { program, funder } = programs[0]!;
  addAgreement({
    id: "agr_demo_other_transfer_1",
    family: "other_transfer",
    type: "other_transfer_payment",
    sourceClassification: {
      system: "demo-disclosure:agreement_type",
      code: "O",
      label: "Other transfer payment",
    },
    title: "Strategic technology programme",
    programId: program.id,
    externalIds: [{ system: "demo-other-transfer", value: "OT-DEMO-1" }],
    parties: [party(funder, "funder"), party(companies[0]!.org, "recipient")],
    disclosureRows: [originalRow("2024-2025-Q1", "4000000.00")],
    announcedOn: "2024",
    evidence: evidence(govDataset, "row other-transfer-1"),
  });

  // ---- Acquisitions ---------------------------------------------------------------------------
  const mature = companies.filter((c) => c.profile > 0.6);
  for (let k = 0; k < 12 && mature.length; k++) {
    const target = mature.splice(Math.floor(rand() * mature.length), 1)[0]!.org;
    const acquirer = chance(0.7) ? pick(acquirers) : pick(companies).org;
    if (acquirer.id === target.id) continue;
    const date = yearMonth(2021, 2026);
    const release = addSource(
      "counterparty_release",
      acquirer.name,
      `${acquirer.name} completes acquisition`,
      date,
    );
    const anonymous = chance(0.3);
    corpus.acquisitions.push({
      id: nextId("acq"),
      targetId: target.id,
      acquirerId: acquirer.id,
      history: [{ state: "completed", date }],
      consideration: chance(0.75)
        ? money(null, "USD", "terms not disclosed")
        : money(lognormal(80e6, 0.7), "USD"),
      reportedConsideration: anonymous
        ? [
            {
              money: money(lognormal(150e6, 0.5), "USD", "reportedly"),
              sourceBasis: "anonymous_sources",
            },
          ]
        : [],
      ...provenance(evidence(release)),
    });
    addAssertion(target.id, "subsidiary_of", acquirer.id, evidence(release), { validFrom: date });
  }

  return sealDemoCorpus(corpus, TODAY);
}
