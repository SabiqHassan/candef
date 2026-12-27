/**
 * Value matching in a saved copy: does this page say the amount, date, name, number or place?
 *
 * Deterministic and conservative: a value matches only when its whole normalized form occurs in the
 * page's normalized visible text, with word boundaries. Every match records its offset. A value can
 * still stand on a page for another reason; that is why the check wants every key value of a record,
 * the right company on the page, an outside check and the owner's audit.
 *
 * Pure functions only: no file or network access. Never import React here.
 */

/** `{ inc: ["inc", "incorporated"] }` → a lookup from every variant to its canonical form. */
const variants = (groups: Record<string, string>): Map<string, string> =>
  new Map(
    Object.entries(groups).flatMap(([form, words]) => words.split(" ").map((w) => [w, form])),
  );

// ---- Normalization --------------------------------------------------------------------------

const ENTITIES = variants({
  "&": "amp",
  "<": "lt",
  ">": "gt",
  '"': "quot ldquo rdquo bdquo laquo raquo",
  "'": "apos lsquo rsquo sbquo",
  " ": "nbsp thinsp ensp emsp",
  "-": "ndash mdash",
  "...": "hellip",
  "€": "euro",
  "£": "pound",
  "": "shy",
  ss: "szlig",
  ae: "aelig AElig",
  oe: "oelig OElig",
});

/** Decodes the HTML entities `visibleText` leaves (accented letters, typographic punctuation). */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e.startsWith("#")) return String.fromCodePoint(Number(`0${e.slice(1)}`)); // "0x41" or "065"
    const accented = /^([a-z])(?:acute|grave|circ|uml|cedil|tilde|ring|slash)$/i.exec(e);
    return ENTITIES.get(e) ?? accented?.[1] ?? all;
  });
}

/**
 * Normalized visible text: NFKC, accents folded, case folded, typographic quotes and dashes mapped
 * to plain ones, whitespace collapsed. Offsets refer to this string.
 */
export function normalize(text: string): string {
  return decodeEntities(text)
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u00b4`]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export interface Match {
  found: boolean;
  /** Offset in the normalized text; null when not found. */
  offset: number | null;
}
const NOT_FOUND: Match = { found: false, offset: null };
const at = (offset: number): Match => ({ found: true, offset });

/** The earliest hit of several patterns. */
function firstOf(text: string, ...patterns: string[]): Match {
  const hits = patterns.map((p) => text.search(new RegExp(p))).filter((i) => i >= 0);
  return hits.length ? at(Math.min(...hits)) : NOT_FOUND;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---- Names ----------------------------------------------------------------------------------

/** The legal element of a name, by class: Inc. and Incorporated agree; Inc. and Ltd. do not. */
export const LEGAL_ELEMENTS = variants({
  inc: "inc incorporated incorporee",
  ltd: "ltd limited ltee limitee", // Ltée (limitée) is the French Limited
  corp: "corp corporation",
  llc: "llc",
  ulc: "ulc",
  plc: "plc",
});

/** Legal-form variants that are equivalent when a name is looked up in a text. */
const LEGAL_FORMS = new Map([...LEGAL_ELEMENTS, ...variants({ co: "company", lp: "sec" })]);

/**
 * Words of a normalized string with their offsets. Periods inside abbreviations are dropped
 * ("s.e.c." → "sec", "u.s." → "us"); "&" is a word; other punctuation separates words.
 */
const tokens = (text: string) =>
  [...text.matchAll(/[a-z0-9]+(?:\.[a-z0-9]+)*|&/g)].map((m) => {
    const word = m[0].replaceAll(".", "");
    return { word: LEGAL_FORMS.get(word) ?? word, start: m.index };
  });

/**
 * The whole name as a run of words (legal forms canonical). Partial names never match: every word
 * of the name must be present, in order, and the run must start and end on word boundaries.
 */
export function matchName(text: string, name: string): Match {
  const want = tokens(normalize(name));
  if (!want.length) return NOT_FOUND;
  const have = tokens(text);
  const start = have.findIndex((_, i) => want.every((w, j) => have[i + j]?.word === w.word));
  return start < 0 ? NOT_FOUND : at(have[start]!.start);
}

// ---- Identifiers ----------------------------------------------------------------------------

/**
 * Digits only, compared exactly: each run of digits (spaces and hyphens allowed inside, as in
 * "1032814-6" or "817 253 867") must equal the identifier's digits. Letters end a run, so a BN with
 * its program account ("702973926RC0001") yields the 9-digit root.
 */
export function matchIdentifier(text: string, id: string): Match {
  const want = id.replace(/\D/g, "");
  if (want.length < 4) return NOT_FOUND;
  for (const run of text.matchAll(/\d(?:\d|[ -](?=\d))*/g)) {
    // A run may join several numbers ("702973926 1032814-6"). Spaces separate candidates; a
    // hyphenated group ("1234567-8") is one identifier and is never matched in part.
    const groups = [...run[0].matchAll(/\d+(?:-\d+)*/g)];
    for (const [i, first] of groups.entries()) {
      let joined = "";
      for (let j = i; j < groups.length && joined.length < want.length; j++)
        joined += groups[j]![0].replaceAll("-", "");
      if (joined === want) return at(run.index + first.index);
    }
  }
  return NOT_FOUND;
}

/** A ticker as a whole word. */
export function matchTicker(text: string, ticker: string): Match {
  const t = escape(normalize(ticker));
  return t ? firstOf(text, `(?<![a-z0-9])${t}(?![a-z0-9])`) : NOT_FOUND;
}

// ---- Years and dates ------------------------------------------------------------------------

const MONTHS = [
  "january|jan|janvier|janv",
  "february|feb|fevrier|fevr|fev",
  "march|mar|mars",
  "april|apr|avril|avr",
  "may|mai",
  "june|jun|juin",
  "july|jul|juillet|juil",
  "august|aug|aout",
  "september|sep|sept|septembre",
  "october|oct|octobre",
  "november|nov|novembre",
  "december|dec|decembre",
];

/** A year as a whole word (not part of a longer number). */
export function matchYear(text: string, year: number | string): Match {
  return /^\d{4}$/.test(String(year)) ? firstOf(text, `(?<![\\d.,])${year}(?!\\d)`) : NOT_FOUND;
}

/**
 * A date (YYYY, YYYY-MM or YYYY-MM-DD) in any common English or French form: 2023-04-13,
 * April 13, 2023, Apr. 13 2023, 13 April 2023, 13 avril 2023, 1er juin 2020; April 2023.
 */
export function matchDate(text: string, date: string): Match {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(date);
  if (!m) return NOT_FOUND;
  const [, y, mo, d] = m;
  if (!mo) return matchYear(text, y!);
  const month = `(?:${MONTHS[Number(mo) - 1]})\\.?`;
  if (!d) return firstOf(text, `${y}-${mo}(?![\\d-])`, `(?<![a-z])${month},? ${y}(?!\\d)`);
  const day = `0?${Number(d)}(?:st|nd|rd|th|er|e)?`;
  return firstOf(
    text,
    `(?<!\\d)${date}(?!\\d)`,
    `(?<![a-z])${month} ${day},? ${y}(?!\\d)`,
    `(?<!\\d)${day} ${month},? ${y}(?!\\d)`,
  );
}

// ---- Places ---------------------------------------------------------------------------------

/** Full names (matched anywhere) and abbreviations (matched only in an address context). */
const PROVINCES: Record<string, { names: string[]; short: string[] }> = {
  ON: { names: ["ontario"], short: ["on", "ont"] },
  QC: { names: ["quebec"], short: ["qc", "que", "pq"] },
  NS: { names: ["nova scotia", "nouvelle-ecosse"], short: ["ns"] },
  NB: { names: ["new brunswick", "nouveau-brunswick"], short: ["nb"] },
  NL: { names: ["newfoundland", "terre-neuve-et-labrador"], short: ["nl", "nfld"] },
  PE: { names: ["prince edward island", "ile-du-prince-edouard"], short: ["pe", "pei"] },
  MB: { names: ["manitoba"], short: ["mb", "man"] },
  SK: { names: ["saskatchewan"], short: ["sk", "sask"] },
  AB: { names: ["alberta"], short: ["ab", "alta"] },
  BC: { names: ["british columbia", "colombie-britannique"], short: ["bc"] },
  YT: { names: ["yukon"], short: ["yt"] },
  NT: { names: ["northwest territories", "territoires du nord-ouest"], short: ["nt"] },
  NU: { names: ["nunavut"], short: ["nu"] },
};

/**
 * A province by full name anywhere, or by standard abbreviation in an address context only: right
 * after the city ("Ottawa, ON") or right before a postal code ("ON K2K 2A9"). Abbreviations such as
 * "on" or "que" are ordinary words, so they never match on their own.
 */
export function matchProvince(text: string, code: string, city?: string | null): Match {
  const p = PROVINCES[code.toUpperCase()];
  if (!p) return NOT_FOUND;
  // "ns" also matches "n.s." and "n.s".
  const short = `(?:${p.short.map((a) => a.replace(/./g, "$&\\.?")).join("|")})`;
  const postal = String.raw`\s?\(?[a-z]\d[a-z] ?\d[a-z]\d`;
  const hits = [
    ...p.names.map((n) => matchName(text, n)),
    firstOf(text, `(?<![a-z])${short}(?=${postal})`),
  ];
  if (city)
    hits.push(firstOf(text, `(?<=(?<![a-z])${escape(normalize(city))},? )${short}(?![a-z])`));
  const offsets = hits.flatMap((h) => h.offset ?? []);
  return offsets.length ? at(Math.min(...offsets)) : NOT_FOUND;
}

/** A postal area (the first three characters of a postal code), alone or in a whole code. */
export function matchPostalArea(text: string, area: string): Match {
  return firstOf(text, `(?<![a-z0-9])${area.toLowerCase()}(?: ?\\d[a-z]\\d)?(?![a-z0-9])`);
}

// ---- Money ----------------------------------------------------------------------------------

interface Mention {
  /** Exact value in cents, as a bigint (no floating point). */
  cents: bigint;
  /** Precision as written, in cents: 1n = to the cent, 100n = whole dollars, 10^7 = 0.1 million. */
  precision: bigint;
  start: number;
  end: number;
}

/** Scale words by power of ten. */
const SCALES = variants({
  3: "thousand k",
  6: "million millions mln mm m",
  9: "billion billions bn b milliard milliards g",
});

const UNITS =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen";
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety";
const NUMBER_WORDS = new Map([
  ...UNITS.split(" ").map((w, i) => [w, i + 1] as const),
  ...TENS.split(" ").map((w, i) => [w, (i + 2) * 10] as const),
]);

/**
 * One number as written. A comma, space or period followed by groups of exactly three digits is a
 * thousands separator, the same one throughout: "2,772 209,477 271" (table text) is not a number.
 */
const NUMBER_FORMS = [
  /^(?<whole>\d{1,3}([, .])\d{3}(?:\2\d{3})*)(?:(?!\2)[.,](?<fraction>\d+))?$/,
  /^(?<whole>\d+)(?:[.,](?<fraction>\d+))?$/,
];

const DIGITS = String.raw`\d{1,3}(?:[, .]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,]\d+)?(?!\d)`;
const DIGIT_MONEY = new RegExp(
  String.raw`(?<![\d.,])(${DIGITS})(?:\s?(thousand|millions?|milliards?|billions?|mln|bn)(?![a-z])|(mm|k|m|b|g)(?![a-z])|\s(mm|k|m|b|g)(?=\s?\$))?`,
  "g",
);
const WORD_MONEY = new RegExp(
  String.raw`(?<![a-z])((?:(?:${[...NUMBER_WORDS.keys()].join("|")}|hundred|and)[ -]?)+?)\s?(thousand|million|billion)(?![a-z])`,
  "g",
);

/**
 * Every money-like mention in normalized text: digits with an optional scale ("$92 million",
 * "US$92M", "92 M$", "92,000,000"), then English number words with a scale ("thirty-two million").
 * A one-letter scale (m, b, k, g) counts only when attached to the number or followed by "$", so
 * "5 m" (metres) is not five million.
 */
function* mentions(text: string): Generator<Mention> {
  /** `digits` times ten to the `power`, in cents. */
  const mention = (m: RegExpExecArray, digits: string | number, power: number): Mention => {
    const precision = 10n ** BigInt(power);
    const end = m.index + m[0].length;
    return { cents: BigInt(digits) * precision, precision, start: m.index, end };
  };
  for (const m of text.matchAll(DIGIT_MONEY)) {
    const written = NUMBER_FORMS.map((re) => re.exec(m[1]!)?.groups).find(Boolean);
    if (!written) continue;
    const { whole, fraction = "" } = written;
    const scale = Number(SCALES.get(m[2] ?? m[3] ?? m[4] ?? "") ?? 0);
    const power = scale - fraction.length + 2;
    // Finer than a cent is not money as written.
    if (power >= 0) yield mention(m, whole!.replace(/\D/g, "") + fraction, power);
  }
  for (const m of text.matchAll(WORD_MONEY)) {
    let current = 0;
    for (const w of m[1]!.split(/[ -]+/))
      current = w === "hundred" ? (current || 1) * 100 : current + (NUMBER_WORDS.get(w) ?? 0);
    if (current) yield mention(m, current, Number(SCALES.get(m[2]!)) + 2);
  }
}

/** Currency markers (word markers need word boundaries; "cad" must not match "cadence"). */
const CURRENCY_MARKERS: Record<string, RegExp> = {
  USD: /(?<![a-z])(?:us ?\$|u\.s\. ?\$|\$ ?us(?![a-z])|usd(?![a-z])|us dollars?(?![a-z])|u\.s\. dollars?(?![a-z])|american dollars?(?![a-z]))/g,
  CAD: /(?<![a-z])(?:ca ?\$|c ?\$|cdn ?\$|can ?\$|\$ ?ca[dn]?(?![a-z])|cad(?![a-z])|cdn(?![a-z])|canadian dollars?(?![a-z])|dollars? canadiens?(?![a-z]))/g,
  EUR: /€|(?<![a-z])(?:eur|euros?)(?![a-z])/g,
  GBP: /£|(?<![a-z])(?:gbp|pounds? sterling)(?![a-z])/g,
};

/** A plain "$" or "dollars" that is not part of a marker such as US$, C$, CA$ or "US dollars". */
const BARE_DOLLAR =
  /(?<!(?:us|ca|cdn|can|u\.s\.|c) ?)\$(?! ?(?:us|ca|can|cad)(?![a-z]))|(?<!(?:us|u\.s\.|american|canadian) )(?<![a-z])dollars?(?! (?:us|canadiens?|americains?)(?![a-z]))(?![a-z])/;

/** How far (in characters) from a mention a currency marker still belongs to it. */
const WINDOW = 40;

/** The currency marker nearest to the mention at `start`..`end` of `nearby`, or null. */
function nearestCurrency(nearby: string, start: number, end: number): string | null {
  let nearest = Infinity;
  let currency: string | null = null;
  for (const [code, re] of Object.entries(CURRENCY_MARKERS))
    for (const hit of nearby.matchAll(re)) {
      const distance = Math.max(0, start - hit.index - hit[0].length, hit.index - end);
      if (distance < nearest) [nearest, currency] = [distance, code];
    }
  return currency;
}

export interface MoneyValue {
  /** Decimal string, as stored ("402505000", "4655725.77"). */
  amount: string;
  /** ISO code or "unknown". */
  currency: string;
  /** The amount as the source wrote it: sets the allowed rounding and whether a bare "$" counts. */
  asStated: string;
}

/**
 * The amount in any common written form. The page may round it, but never more coarsely than the
 * record's `asStated` (or whole dollars when `asStated` has no number). When the record has a
 * currency, the nearest currency marker within 40 characters must be that currency; with no marker,
 * a bare "$" counts only when `asStated` itself uses a bare "$" (or "dollars").
 */
export function matchMoney(text: string, money: MoneyValue): Match {
  const amount = /^-?(\d+)(?:\.(\d{1,2})0*)?$/.exec(money.amount);
  if (!amount) return NOT_FOUND;
  const exact = BigInt(amount[1]! + (amount[2] ?? "").padEnd(2, "0"));
  const stated = normalize(money.asStated);
  const [statedMention] = mentions(stated);
  const tolerance = statedMention?.precision ?? (exact % 100n === 0n ? 100n : 1n);
  const bareAllowed = BARE_DOLLAR.test(stated);
  for (const m of mentions(text)) {
    if (m.precision > tolerance) continue;
    const rounded = ((exact + m.precision / 2n) / m.precision) * m.precision;
    if (m.cents !== exact && m.cents !== rounded) continue;
    if (money.currency !== "unknown") {
      const from = Math.max(0, m.start - WINDOW);
      const nearby = text.slice(from, m.end + WINDOW);
      const near = nearestCurrency(nearby, m.start - from, m.end - from);
      if (near ? near !== money.currency : !(bareAllowed && BARE_DOLLAR.test(nearby))) continue;
    }
    return at(m.start);
  }
  return NOT_FOUND;
}
