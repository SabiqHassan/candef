/**
 * Keyword taxonomy for the leads index and the leads search. Plain word lists, no model: a tag is
 * attached to a company only when one of its terms appears in a specific government row (title,
 * description, contract category or programme), and the row is stored as the tag's evidence.
 *
 * Leads only: a tag is a search aid, never a verified fact.
 */
import type { LeadLine } from "../../../../src/domain/leads/search";
import { TAG_IDS, type TagId } from "../../../../src/domain/leads/vocabulary";

/**
 * Lowercase words and phrases per tag, as the inside of a pattern: `*` means "any word ending"
 * (robot* matches robotics, robots) and a space any white space.
 */
const TAG_TERMS: Record<TagId, string[]> = {
  uas_drones: [
    "drone*",
    "uas",
    "uav*",
    "rpas",
    "uncrewed",
    "unmanned",
    "uninhabited",
    "quadcopter*",
    "multirotor*",
    "multi-rotor",
    "remotely piloted",
    "counter( |-)uas",
    "counter-drone*",
    "c-uas",
    "aerial vehicle*",
  ],
  space: [
    "satellite*",
    "spacecraft",
    "space (agency|technology|systems|sector|industry|exploration|robotics|flight)",
    "space( |-)based",
    "spaceflight",
    "outer space",
    "(small|cube|nano)sat*",
    "earth observation",
    "launch (vehicle*|services)",
    "rocket*",
    "orbit*",
    "ground station*",
    "lunar",
    "planetary",
  ],
  cyber: [
    "cyber*",
    "(information|network) security",
    "encryption",
    "cryptograph*",
    "cryptolog*",
    "zero trust",
    "penetration test*",
    "threat detection",
    "malware",
    "secure communication*",
    "post-quantum",
    "quantum( key|-safe)",
    "intrusion detection",
  ],
  robotics_autonomy: [
    "robot*",
    "autonomous",
    "autonomy",
    "cobot*",
    "self-driving",
    "automated guided",
    "unmanned ground",
    "exoskeleton*",
  ],
  aerospace_aviation: [
    "aerospace",
    "aircraft",
    "airframe*",
    "avionics",
    "aviation",
    "helicopter*",
    "gas turbine*",
    "jet engine*",
    "rotorcraft",
    "(rotary|fixed) wing",
    "landing gear",
    "airworth*",
  ],
  maritime_naval: [
    "naval",
    "ship*",
    "vessel*",
    "marine",
    "maritime",
    "underwater",
    "subsea",
    "submarine*",
    "sonar",
    "hydrograph*",
    "auv",
    "rov",
    "hydroacoustic*",
    "ocean technology",
  ],
  land_vehicles: [
    "(armou?red|combat|tactical|military|tracked|wheeled|land) vehicle*",
    "all( |-)terrain",
    "road motor vehicles( - |-)military",
    "combat, assault",
  ],
  weapons_munitions: [
    "weapon*",
    "ammunition",
    "munition*",
    "ordnance",
    "armament*",
    "missile*",
    "explosive*",
    "fire control",
    "bomb*",
    "firearm*",
    "small arms",
    "propellant*",
    "guns?",
    "torpedo*",
  ],
  sensors_optics_radar: [
    "radar",
    "sonar",
    "lidar",
    "sensor*",
    "optic*",
    "night vision",
    "infrared",
    "thermal imag*",
    "electro-optic*",
    "sighting",
    "hyperspectral",
    "imaging",
    "camera*",
    "photonic*",
    "spectromet*",
  ],
  comms_electronics: [
    "communications( equipment|/networking)",
    "networking equipment",
    "radio",
    "antenna*",
    "satcom",
    "microwave",
    "amplifier*",
    "oscilloscope*",
    "wireless",
    "electronic*",
    "electrical and electronic",
    "tactical communication*",
    "telecommunication*",
    "5g",
  ],
  ai_software: [
    "artificial intelligence",
    "(machine|deep) learning",
    "computer vision",
    "data analytics",
    "large language",
    "software",
    "algorithm*",
    "neural network*",
  ],
  simulation_training: [
    "simulat*",
    "training (device*|aids)",
    "virtual reality",
    "synthetic environment*",
    "wargam*",
    "digital twin*",
  ],
  cbrn_medical: [
    "cbrn",
    "chemical( warfare|/biological|, biological)",
    "radiological",
    "decontamination",
    "countermeasure*",
    "biodefen[cs]e",
    "protective equipment",
    "medical \\(r&d\\)",
  ],
  energy_power: [
    "batter*",
    "power (system*|generation|electronics)",
    "fuel cell*",
    "hydrogen",
    "energy storage",
    "generator*",
    "microgrid*",
  ],
  materials_manufacturing: [
    "advanced material*",
    "composite*",
    "additive manufacturing",
    "3d print*",
    "alloy*",
    "machining",
    "fabrication",
    "ballistic*",
    "armou?r",
    "ceramic*",
    "metal*",
  ],
  security_services: [
    "(protection|security|guard) services",
    "(security|access|emanation) control",
    "(physical|border) security",
    "surveillance",
    "perimeter",
    "biometric*",
  ],
  construction_facilities: [
    "construction",
    "buildings?",
    "facilities",
    "engineering works",
    "architectural",
    "plumbing",
    "heating",
    "cleaning",
    "waste disposal",
  ],
  logistics_supply: [
    "logistics",
    "transportation of things",
    "supply chain",
    "warehous*",
    "freight",
    "courier*",
    "fuel",
    "furniture",
    "office supplies",
    "stationer*",
  ],
  food_hospitality: [
    "food",
    "hospitality",
    "catering",
    "ration*",
    "hotel*",
    "restaurant*",
    "beverage*",
  ],
  professional_services: [
    "management consulting",
    "(professional|legal|scientific|engineering) services",
    "engineering and technical",
    "consultant*",
    "translation",
    "advertising",
    "temporary help",
    "research contracts",
  ],
};

/** One pattern per tag (in TAG_IDS order), for whole words. ("medical (r&d)" ends without a word to bound.) */
const PATTERNS = TAG_IDS.map((tag) => {
  const terms = TAG_TERMS[tag].join("|").replaceAll("*", "\\w*").replaceAll(" ", "\\s+");
  return new RegExp(`\\b(?:${terms})(?:\\b|(?<=\\)))`, "i");
});

/** The word each tag matches in a text, by position in TAG_IDS. */
const matches = (text: string) => PATTERNS.map((re) => re.exec(text)?.[0].toLowerCase());

/**
 * A grant description that names more different topics than this is a call-for-proposals text shared
 * by every awardee of a challenge (an IDEaS challenge lists quantum, autonomy, counter-UAS, Arctic
 * mobility and energy), not a description of one company's project. Its words are not used as tags.
 */
const GENERIC_DESCRIPTION_TAGS = 3;

/** The word each tag matches in a row: a contract's category, or a grant's title and programme and then its own description. */
function lineTerms(l: LeadLine) {
  const description = matches(l.description);
  if (l.kind === "contract") return description;
  const main = matches([l.title, l.programme].filter(Boolean).join(" | "));
  const generic = description.filter(Boolean).length > GENERIC_DESCRIPTION_TAGS;
  return generic ? main : main.map((term, i) => term ?? description[i]);
}

/** The tags one row carries on its own (same rules as tagLines). */
export function lineTagIds(l: LeadLine): TagId[] {
  const terms = lineTerms(l);
  return TAG_IDS.filter((_, i) => terms[i]);
}

/** Tags for one company, each with its first matching row and the matched text as evidence. */
export function tagLines(lines: readonly LeadLine[]) {
  const rows = lines.map(lineTerms);
  return TAG_IDS.flatMap((tag, i) => {
    const line = rows.findIndex((terms) => terms[i]);
    return line < 0 ? [] : [{ tag, line, term: rows[line]![i]! }];
  });
}

const DEFENCE_WORDS = new RegExp(
  [
    /(?<!self[- ])(?<!non[- ])\b(?:defen[cs]e|military)\b/,
    /(?<!disease |public health |epidemiological |health )\bsurveillance\b/,
    /canadian armed forces|counter[- ]?(?:uas|drone)/,
    /\b(?:uncrewed|unmanned|drones?|satellites?|spacecraft|aerospace|radar|sonar|ballistic)\b/,
    /\b(?:armou?r(?:ed)?|munitions?|border security|tactical|dual[- ]use)\b/,
    /\bspace (?:agency|technology|systems?|industry|sector|exploration|robotics|based|flight)\b/,
    /\bspace-based\b|\bcyber[- ]?(?:security|defen[cs]e|threats?|attacks?)\b/,
  ]
    .map((re) => re.source)
    .join("|"),
  "i",
);
/** Acronyms are matched case-sensitively: "IDEaS" is a programme, "ideas" is a word. */
const DEFENCE_ACRONYMS = /\b(?:DND|CAF|NATO|IDEaS|DIANA|ISR|UAS|UAV|RPAS|UGV|CBRN|C-UAS)\b/;

/**
 * Defence, security and space words in project text (tier A rule 4). "non-military", "self-defence"
 * and health "surveillance" are excluded. Returns the matched text, or null.
 */
export const defenceTextMatch = (text: string): string | null =>
  (DEFENCE_WORDS.exec(text) ?? DEFENCE_ACRONYMS.exec(text))?.[0].toLowerCase() ?? null;
