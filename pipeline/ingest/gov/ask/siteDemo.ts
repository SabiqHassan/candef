/**
 * FICTIONAL demonstration leads for the demo build and the end-to-end tests. Every company, number,
 * reference and project here is invented; none points at a real record. The leads page shows the
 * demo banner for these, never links them to the open-data portal, and the research build never
 * contains them (dataset isolation, vite.config.ts).
 */
import type { LeadsFile, SiteLine } from "../../../../src/domain/leads/siteData";
import { rowTotals } from "./profiles";
import { leadsFile } from "./siteExport";

const DND = { department: "National Defence", ownerOrg: "dnd-mdn" };
const IDEAS = { ...DND, programme: "Innovation for Defence Excellence and Security Program" };

const grant = (l: Omit<SiteLine, "kind">): SiteLine => ({
  ...l,
  kind: "grant",
  title: `${l.title} (demo)`,
  description: `Invented project: ${l.description}`,
});
/** A National Defence contract: a category and no project title. */
const contract = (l: Pick<SiteLine, "date" | "description" | "value" | "ref" | "tags">) => ({
  ...DND,
  ...l,
  kind: "contract" as const,
  programme: "",
  title: "",
});

const lead = (l: {
  slug: string;
  name: string;
  city: string;
  province: string;
  reason: string;
  rule: string;
  lines: SiteLine[];
}) => {
  const totals = rowTotals(l.lines);
  const grants = l.lines.filter((x) => x.kind === "grant");
  const spaceAgency = l.lines.filter((x) => x.ownerOrg === "csa-asc");
  return {
    key: `demo:${l.slug}`,
    name: `${l.name} (fictional)`,
    otherNames: [],
    businessNumber: null,
    cities: [l.city],
    provinces: [l.province],
    tier: "A",
    tags: l.lines[0]!.tags,
    ...totals,
    firstGrantDate: grants[0]?.date ?? null,
    firstTimeGrantRecipient: totals.grantCount === 1,
    grantAgreements: totals.grantCount,
    csaValue: rowTotals(spaceAgency).grantValue,
    reason: l.reason,
    judgeSaidNo: false,
    tierEvidence: [{ rule: l.rule, line: 0 }],
    lines: l.lines,
  };
};

const LEADS = [
  lead({
    slug: "alder-ridge",
    name: "Alder Ridge Robotics",
    city: "Fictionville",
    province: "ON",
    reason: "Funded for uncrewed ground and air vehicle projects",
    rule: "1:defence-programme",
    lines: [
      grant({
        ...IDEAS,
        date: "2025-04-01",
        title: "Cooperative uncrewed ground vehicle swarm navigation",
        description: "coordinated navigation for small uncrewed ground vehicles.",
        value: 250000,
        ref: "DEMO-G-0001",
        tags: ["robotics_autonomy", "uas_drones"],
      }),
    ],
  }),
  lead({
    slug: "northwind-optics",
    name: "Northwind Optics Ltd.",
    city: "Sampletown",
    province: "QC",
    reason: "Optical instruments sold to National Defence",
    rule: "2:strong-category",
    lines: [
      contract({
        date: "2024-11-15",
        description: "Optical sighting and ranging instruments",
        value: 480000,
        ref: "DEMO-C-0002",
        tags: ["sensors_optics_radar"],
      }),
      contract({
        date: "2023-06-02",
        description: "Night vision equipment and parts",
        value: 120000,
        ref: "DEMO-C-0003",
        tags: ["sensors_optics_radar"],
      }),
    ],
  }),
  lead({
    slug: "harbour-sonar",
    name: "Harbour Light Sonar Inc.",
    city: "Portsmouth Bay",
    province: "NS",
    reason: "Underwater sensing work for naval and coast guard users",
    rule: "1:defence-programme",
    lines: [
      grant({
        date: "2024-09-10",
        department: "Atlantic Canada Opportunities Agency",
        ownerOrg: "acoa-apeca",
        programme: "Regional Defence Investment Initiative (RDII)",
        title: "Compact sonar array for small vessels",
        description: "a compact sonar array for small crewed and uncrewed vessels.",
        value: 600000,
        ref: "DEMO-G-0004",
        tags: ["maritime_naval", "sensors_optics_radar"],
      }),
    ],
  }),
  lead({
    slug: "orbit-line",
    name: "Orbit Line Space Systems",
    city: "Fictionville",
    province: "QC",
    reason: "Space Agency funded small satellite subsystems",
    rule: "1:space-agency-grant",
    lines: [
      grant({
        date: "2025-02-20",
        department: "Canadian Space Agency",
        ownerOrg: "csa-asc",
        programme: "Smallsat component development",
        title: "Radiation-tolerant power board for small satellites",
        description: "a radiation-tolerant power board for small satellites.",
        value: 310000,
        ref: "DEMO-G-0005",
        tags: ["space"],
      }),
    ],
  }),
  lead({
    slug: "cipher-mesh",
    name: "Cipher Mesh Security",
    city: "Sampletown",
    province: "ON",
    reason: "Secure communications research funded through IRAP",
    rule: "4:defence-text",
    lines: [
      grant({
        date: "2024-03-12",
        department: "National Research Council Canada",
        ownerOrg: "nrc-cnrc",
        programme: "Industrial Research Assistance Program",
        title: "Encrypted mesh radio for field teams",
        description: "encrypted mesh radio for security and defence field teams.",
        value: 95000,
        ref: "DEMO-G-0006",
        tags: ["cyber", "comms_electronics"],
      }),
    ],
  }),
  lead({
    slug: "prairie-airframes",
    name: "Prairie Airframes Ltd.",
    city: "Fiction Falls",
    province: "AB",
    reason: "Aircraft components for National Defence",
    rule: "2:strong-category",
    lines: [
      contract({
        date: "2022-08-30",
        description: "Aircraft components and accessories",
        value: 2100000,
        ref: "DEMO-C-0007",
        tags: ["aerospace_aviation"],
      }),
    ],
  }),
  lead({
    slug: "tidewater-uas",
    name: "Tidewater UAS Labs",
    city: "Portsmouth Bay",
    province: "NB",
    reason: "Drone payload delivery work with defence funding",
    rule: "1:defence-programme",
    lines: [
      grant({
        ...IDEAS,
        date: "2025-05-05",
        title: "Precision payload drop for uncrewed aircraft",
        description: "a precision payload release system for uncrewed aircraft.",
        value: 180000,
        ref: "DEMO-G-0008",
        tags: ["uas_drones"],
      }),
    ],
  }),
];

export const demoLeadsFile = (): LeadsFile =>
  leadsFile(LEADS, {
    dataDate: "2026-10-13",
    generatedAt: "2026-10-13T00:00:00.000Z",
    tiers: ["A"],
    isDemo: true,
  });
