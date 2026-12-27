/**
 * The lead page's filters as URL search parameters, so a search can be shared and the back button
 * works. Unknown or malformed values are ignored, never an error.
 */
import type { SearchQuery } from "../../domain/leads/query";
import { TAG_IDS, type TagId } from "../../domain/leads/vocabulary";
import { PROVINCES } from "../../domain/provinces";

/** The filters with one choice each, by state field: [value, label] pairs, "any" first. */
export const CHOICES = {
  province: { label: "Province", choices: [["", "Any"], ...PROVINCES] },
  programme: {
    label: "Funded through",
    choices: [
      ["", "Any programme"],
      ["ideas", "IDEaS (Innovation for Defence Excellence and Security)"],
      ["rdii", "RDII (Regional Defence Investment Initiative)"],
      ["sadi", "SADI (Strategic Aerospace and Defence Initiative)"],
      ["diana", "DIANA (NATO Defence Innovation Accelerator)"],
      ["irap", "IRAP (Industrial Research Assistance Program)"],
    ],
  },
  since: {
    label: "First in the data",
    choices: [
      ["", "Any year"],
      ["2024", "2024 or later"],
      ["2022", "2022 or later"],
      ["2020", "2020 or later"],
      ["2018", "2018 or later"],
    ],
  },
  maxValue: {
    label: "Total government money",
    choices: [
      [0, "Any amount"],
      [100_000, "under CA$100K"],
      [500_000, "under CA$500K"],
      [2_000_000, "under CA$2M"],
      [10_000_000, "under CA$10M"],
    ],
  },
} as const;

/** The value if the filter offers it, else the one that filters nothing. */
const offered = <V>({ choices }: { choices: readonly (readonly [V, string])[] }, value: V): V =>
  (choices.find(([v]) => v === value) ?? choices[0]!)[0];

export function parseState(params: URLSearchParams) {
  const get = (name: string) => params.get(name) ?? "";
  const tags = new Set(get("tag").split(","));
  return {
    q: get("q").slice(0, 200),
    tags: [...tags].filter((t): t is TagId => (TAG_IDS as string[]).includes(t)),
    province: offered<string>(CHOICES.province, get("prov")),
    programme: offered<string>(CHOICES.programme, get("prog")),
    /** Earliest first appearance in the data, as a year ("" = any). */
    since: offered<string>(CHOICES.since, get("since")),
    /** Only companies with exactly one grant so far. */
    firstGrantOnly: get("first") === "1",
    /** Largest total of all government money, in CA$ (0 = any). */
    maxValue: offered<number>(CHOICES.maxValue, Number(get("max"))),
    selected: get("sel").slice(0, 200),
  };
}
export type LeadsState = ReturnType<typeof parseState>;
export const EMPTY_STATE = parseState(new URLSearchParams());

export function toParams(s: LeadsState): URLSearchParams {
  const values = {
    q: s.q.trim() && s.q,
    tag: s.tags.join(","),
    prov: s.province,
    prog: s.programme,
    since: s.since,
    first: s.firstGrantOnly ? "1" : "",
    max: s.maxValue ? String(s.maxValue) : "",
    sel: s.selected,
  };
  return new URLSearchParams(Object.entries(values).filter(([, value]) => value));
}

/** The state as a search query for the shared ranking (the selection is not a filter). */
export const toQuery = (s: LeadsState): Partial<SearchQuery> => ({
  text: s.q.trim() || undefined,
  tags: s.tags.length ? s.tags : undefined,
  provinces: s.province ? [s.province] : undefined,
  programmes: s.programme ? [s.programme] : undefined,
  firstSeenAfter: s.since || undefined,
  firstTimeGrantRecipient: s.firstGrantOnly || undefined,
  maxTotalValue: s.maxValue || undefined,
});

export const activeFilterCount = (s: LeadsState) =>
  s.tags.length +
  [s.province, s.programme, s.since, s.firstGrantOnly, s.maxValue].filter(Boolean).length;
