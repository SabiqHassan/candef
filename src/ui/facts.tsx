/** Facts and labels that the cards, the dossier, the list and the method page show the same way. */
import { formatMoney } from "../domain/format";
import type { AgreementView, OrgView, RoundView } from "../domain/schema/snapshot";
import { FactRow, FactValue, StateNote } from "./provenance";

export const MARKET_LABEL: Record<OrgView["marketStatus"], string> = {
  public: "Public",
  private: "Private",
  unknown: "Listing status unknown",
};

export const TOPIC_LABEL = {
  identity: "Identity and headquarters",
  financing: "Financing",
  agreements: "Government relationships",
  eligibility: "Eligibility",
};
export const TOPICS = Object.keys(TOPIC_LABEL) as (keyof typeof TOPIC_LABEL)[];

export const HeadquartersRow = ({ org }: { org: OrgView }) => (
  <FactRow
    label="Headquarters"
    fact={org.hq}
    render={(h) => listed(h.city, h.province, h.country === "CA" ? "Canada" : h.country)}
  />
);

/** Only a public company has a listing to show or to miss. */
export const ListingRow = ({ org }: { org: OrgView }) =>
  org.marketStatus === "public" && (
    <FactRow label="Listing" fact={org.listing} render={(l) => `${l.exchange}: ${l.ticker}`} />
  );

export const Classification = ({ org }: { org: OrgView }) => (
  <FactValue fact={org.segment} render={(s) => `${s.sectorLabel}: ${s.label}`} />
);

/** Not looked for yet, or looked for and not found. */
export const NothingListed = ({ research }: { research: OrgView["research"]["financing"] }) => (
  <StateNote
    state={research?.state === "not_researched" ? "not_researched" : "not_found"}
    asOf={research?.lastAt}
  />
);

export const ofFamily = (agreements: AgreementView[], family: AgreementView["family"]) =>
  agreements.filter((g) => g.family === family);

export const roundAmount = ({ resolved }: RoundView, unclear: string) =>
  resolved.status === "unclear" ? unclear : formatMoney(resolved.money);

/** The header row of a table. */
export const Columns = ({ names }: { names: string[] }) => (
  <thead>
    <tr>
      {names.map((name) => (
        <th key={name} scope="col">
          {name}
        </th>
      ))}
    </tr>
  </thead>
);

/** The parts that apply, separated by commas. */
export const listed = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(", ");

/** "company" or "companies", to go with a number. */
export const companyNoun = (n: number) => (n === 1 ? "company" : "companies");

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
